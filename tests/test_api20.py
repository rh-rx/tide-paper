"""Cross-module checks through the V2.0 HTTP and profile boundary, entirely offline."""
import hashlib
from http.client import HTTPConnection
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch
import zipfile

import server


class OfflineAPI(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        httpd = server.build_server(Path(directory.name), port=0, offline=True)
        self.addCleanup(httpd.pool.close)
        self.addCleanup(httpd.server_close)
        worker = Thread(target=httpd.serve_forever, kwargs={"poll_interval": .02}, daemon=True)
        worker.start()
        self.addCleanup(worker.join, 5)
        self.addCleanup(httpd.shutdown)
        self.addr = httpd.addr
        self.port = httpd.server_port
        self.start = self.get("state")
        self.first = self.start["profile"]["id"]

    def call(self, endpoint, body=None, *, profile=None, mode="replay", status=200, headers=None):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=10)
        path = "/api/" + endpoint + "?mode=" + mode
        values = {"X-Tide": "paper", "Origin": "http://"+self.addr}
        if profile:
            values["X-Profile"] = profile
        if body is not None:
            if isinstance(body, bytes):
                values["Content-Type"] = "application/zip"
            else:
                body = json.dumps(body, ensure_ascii=False).encode("utf-8")
                values["Content-Type"] = "application/json"
        for k, v in (headers or {}).items():
            if v is None:
                values.pop(k, None)
            else:
                values[k] = v
        try:
            conn.request("GET" if body is None else "POST", path, body=body, headers=values)
            resp = conn.getresponse()
            raw = resp.read()
            self.assertEqual(resp.status, status, (endpoint, raw[:240]))
            self.assertEqual(resp.getheader("Cache-Control"), "no-store")
            self.assertEqual(resp.getheader("X-Content-Type-Options"), "nosniff")
            if resp.getheader("Content-Type") == "application/zip":
                return raw
            data = json.loads(raw)
            if status >= 400:
                self.assertTrue(data.get("error"))
            return data
        finally:
            conn.close()

    def get(self, endpoint, **kwargs):
        return self.call(endpoint, **kwargs)

    def new_account(self):
        result = self.call("profiles", {"op": "new", "name": "策略对照", "capital": 2500},
                           profile=self.first)
        self.assertNotEqual(self.first, result["active"])
        return result["active"]

    def trade(self):
        return self.call("action", dict(action="order", market="spot", symbol="BTC",
                         side="buy", type="market", amount=500, mood="calm",
                         generation=self.start["generation"]), profile=self.first)

    def test_offline_version_replay_radar_and_live_boundaries(self):
        info = self.get("tide", headers={"X-Tide": None})
        self.assertEqual((info["name"], info["version"]), ("Tide", 2))
        self.assertTrue(self.start["offline"])
        self.assertEqual(self.start["account"]["equity"], 10000)
        live = self.get("state", mode="live")
        self.assertEqual(live["quotes"], {})
        self.call("radar", {}, mode="live", status=400)
        with patch("profiles.check_update") as lookup:
            self.call("update", {}, status=400)
            lookup.assert_not_called()
        chart = {"session": self.start["session"]["id"], "charts": ["spot:BTC"],
                 "keys": ["spot:BTC"], "interval": "5m"}
        radar = self.call("radar", chart)
        self.assertEqual(radar["now"], self.start["now"])
        self.assertEqual(radar["charts"]["spot:BTC"][-1][4], self.start["quotes"]["spot:BTC"]["last"])
        self.call("radar", dict(chart, session="old-session"), status=400)

    def test_switch_explicit_profile_generation_and_archive_do_not_cross_ledgers(self):
        self.trade()
        second = self.new_account()
        default = self.get("state")
        self.assertEqual(default["profile"]["id"], second)
        self.assertFalse(default["account"]["history"])
        self.assertEqual(default["account"]["equity"], 2500)
        self.call("action", dict(action="step", generation=self.start["generation"]),
                  profile=second, status=400)
        a = self.call("action", dict(action="step", generation=self.start["generation"]),
                      profile=self.first)
        self.assertEqual(a["cursor"], self.start["cursor"]+1)
        self.assertEqual(self.get("state")["cursor"], self.start["cursor"])
        self.assertEqual(self.call("coach", {}, profile=second)["fills"], [])
        self.assertEqual(self.get("state", mode="live", profile=self.first)["account"]["history"], [])
        self.call("profiles", dict(op="archive", id=second), profile=second, status=400)
        self.call("profiles", dict(op="archive", id=self.first), profile=second)
        self.get("state", profile=self.first, status=400)
        self.call("profiles", dict(op="switch", id=self.first), profile=second, status=400)
        self.call("profiles", dict(op="unarchive", id=self.first), profile=second)
        self.call("profiles", dict(op="switch", id=self.first), profile=second)
        restored = self.get("state")
        self.assertEqual(restored["profile"]["id"], self.first)
        self.assertEqual(restored["account"], a["account"])

    def test_trade_mood_coach_annotation_and_time_branch_share_only_the_selected_history(self):
        bought = self.trade()
        order = bought["account"]["history"][0]
        report = self.call("coach", {"op": "report"})
        self.assertEqual(report["fills"][0]["mood"], "calm")
        self.assertTrue(report["fills"][0]["atOrder"])
        note = dict(op="annotate", id=order["id"], generation=bought["generation"],
                    mood="calm", note="检查止损", rev=0)
        edited = self.call("coach", note)
        self.assertEqual(edited["fills"][0]["note"], note["note"])
        self.call("coach", note, status=400)
        advanced = self.call("action", dict(action="step", generation=bought["generation"]))
        closed = self.call("action", dict(action="close", id=order["positionId"],
                           generation=advanced["generation"], mood="fear"))
        report = self.call("coach", {})
        self.assertEqual(len(report["groups"]), 1)
        self.assertEqual(report["fills"][0]["mood"], "fear")
        self.assertAlmostEqual(report["groups"][0]["net"], closed["account"]["realized"])
        request = dict(action="fork", book=closed["session"]["id"], seq=order["id"], steps=1,
                       config=dict(name="跳过这笔", choice="skip", exitAt=0), save=True)
        fork = self.call("lab", request)
        self.assertEqual(fork["legs"][1]["net"], 0)
        self.assertAlmostEqual(fork["legs"][0]["net"], closed["account"]["realized"])
        self.assertEqual(self.get("state")["account"], closed["account"])
        second = self.new_account()
        self.call("lab", request, profile=second, status=400)
        self.assertEqual(self.call("coach", {}, profile=second)["fills"], [])

    def test_zip_export_and_restore_confirmation_retire_stale_account_ids(self):
        self.trade()
        second = self.new_account()
        raw = self.get("export")
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            self.assertIsNone(z.testzip())
            self.assertEqual(set(z.namelist()), {"registry.json", self.first+".sqlite3", second+".sqlite3"})
            manifest = json.loads(z.read("registry.json"))
            self.assertEqual(manifest["active"], second)
            for key, expected in manifest["hashes"].items():
                self.assertEqual(hashlib.sha256(z.read(key+".sqlite3")).hexdigest(), expected)
        for _ in range(3):
            self.call("restore", raw, status=400)
        self.call("restore", raw, headers={"X-Confirm":"RESTORE","Content-Type":"text/plain"},status=400)
        self.call("restore", raw[:100], headers={"X-Confirm": "RESTORE"}, status=400)
        self.assertEqual(self.get("state")["profile"]["id"], second)
        restored = self.call("restore", raw, headers={"X-Confirm": "RESTORE"})
        self.assertNotIn(restored["id"], (self.first, second))
        self.get("state", profile=self.first, status=400)
        summary = self.call("profiles", {})
        main = next(p for p in summary["profiles"] if p["name"]=="主交易账户")
        self.assertEqual(self.call("coach", {}, profile=main["id"])["fills"][0]["mood"], "calm")

    def test_local_request_guards_and_invalid_requests_leave_state_unchanged(self):
        self.get("state", headers={"X-Tide": None}, status=403)
        self.get("export", headers={"Origin": "https://example.invalid"}, status=403)
        self.get("tide", headers={"Host": "example.invalid"}, status=403)
        self.get("state", mode="unknown", status=400)
        self.call("profiles", [], status=400)
        self.call("action", {}, headers={"Content-Type": "text/plain"}, status=400)
        self.call("action", {"input": "x"*8192}, status=400)
        self.call("coach", {}, profile="unknown", status=400)
        self.assertEqual(self.get("state")["account"], self.start["account"])


if __name__ == "__main__":
    unittest.main()
