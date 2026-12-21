"""Offline integration tests using a temporary ledger and loopback HTTP only."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
import unittest

from server import Desk, LocalHandler, START, clock


BUY = dict(action="order", market="spot", symbol="BTC", type="market",
           side="buy", amount=1_000)


class LocalQuote:
    """A controllable fresh quote for the live wallet with no network access."""
    price = 100

    def quotes(self):
        p = self.price
        return {"spot:BTC": dict(bid=p, ask=p, mark=p, last=p, ts=clock())}


class DeskIntegration(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name)
        self.desk = Desk(self.path, None)
        self.addCleanup(lambda: self.desk.db.close())

    def restart(self):
        self.desk.db.close()
        self.desk = Desk(self.path, self.desk.feed)

    def submit(self, mode="replay", **request):
        generation = self.desk.snapshot(mode)["generation"]
        return self.desk.action(mode, dict(generation=generation, **request))

    def test_restart_keeps_both_position_types_orders_and_replay_clock(self):
        initial = self.desk.snapshot("replay")
        self.assertEqual(initial["account"]["cash"], 10_000)
        self.submit(**BUY)
        self.submit(action="order", market="perp", symbol="ETH",
                    side="short", amount=500, leverage=2, type="market")
        self.submit(**dict(BUY, type="limit", price=1))
        before = self.submit(action="step")
        self.assertEqual(before["cursor"], START + 1)
        self.assertEqual(before["now"], initial["now"] + 300_000)
        self.assertEqual(len(before["account"]["positions"]), 2)
        self.assertEqual(len(before["account"]["orders"]), 1)
        self.restart()
        after = self.desk.snapshot("replay")
        for field in ("account", "cursor", "now", "generation", "quotes"):
            self.assertEqual(before[field], after[field], field)
        for position in after["account"]["positions"]:
            self.submit(action="close", id=position["id"], percent=100)
        end = self.submit(action="cancel", id=after["account"]["orders"][0]["id"])["account"]
        self.assertEqual(end["positions"], [])
        self.assertEqual(end["orders"], [])
        self.assertEqual(len(end["history"]), 4)
        self.assertAlmostEqual(end["cash"], 10_000 + end["realized"])
        self.restart()
        self.assertEqual(end, self.desk.snapshot("replay")["account"])

    def test_live_without_quotes_never_uses_replay_prices(self):
        self.submit(**BUY)
        with self.assertRaises(ValueError):
            self.submit("live", **BUY)
        self.assertEqual(self.desk.snapshot("live")["quotes"], {})
        self.assertEqual(self.desk.snapshot("live")["account"]["equity"], 10_000)
        self.assertEqual(self.desk.series("candles", "live", "spot", "BTC", "5m"), [])

    def test_second_server_cannot_replace_the_same_database(self):
        self.submit(**BUY)
        with self.assertRaisesRegex(RuntimeError, "账户正在使用"):
            Desk(self.path, None)
        self.restart()
        self.assertEqual(len(self.desk.snapshot("replay")["account"]["positions"]), 1)

    def test_readme_walkthrough_on_bundled_sample(self):
        """Keep the published exercise and the shipped five-minute data in sync."""
        eth = dict(action="order", symbol="ETH", type="market")
        self.submit(**eth, market="spot", side="buy", amount=500)
        opened = self.submit(**eth, market="perp", side="short", amount=100, leverage=5)
        self.assertAlmostEqual(opened["account"]["fees"], 0.75)
        for _ in range(3):
            current = self.submit(action="step")["account"]
        self.assertEqual([round(p["pnl"], 2) for p in current["positions"]], [-5.20, 4.78])
        self.assertEqual(round(current["equity"], 2), 9998.83)
        for position in current["positions"]:
            last = self.submit(action="close", id=position["id"], percent=100)["account"]
        self.assertEqual(round(last["equity"], 2), 9997.94)
        self.assertEqual(round(last["fees"], 2), 1.49)

    def test_live_tick_fills_once_without_advancing_replay(self):
        self.desk.feed = LocalQuote()
        replay = self.submit(**BUY)
        pending = self.submit("live", **dict(BUY, type="limit", price=90))
        self.assertEqual(len(pending["account"]["orders"]), 1)
        self.desk.feed.price = 88
        self.desk.tick()
        self.desk.tick()
        self.restart()
        live = self.desk.snapshot("live")["account"]
        self.assertEqual(len(live["positions"]), 1)
        self.assertEqual(len(live["history"]), 1)
        self.assertEqual(live["orders"], [])
        self.assertEqual(self.desk.snapshot("replay")["account"], replay["account"])
        self.assertEqual(self.desk.snapshot("replay")["cursor"], START)
        self.submit(action="reset", confirm="replay")
        self.assertEqual(self.desk.snapshot("live")["account"], live)

    def test_reset_requires_confirmation_and_invalidates_old_tabs(self):
        self.submit(**BUY)
        old = self.submit(action="step")
        with self.assertRaises(ValueError):
            self.submit(action="reset", confirm="live")
        self.assertEqual(self.desk.snapshot("replay")["account"], old["account"])
        new = self.submit(action="reset", confirm="replay")
        self.assertNotEqual(new["generation"], old["generation"])
        self.assertEqual(new["cursor"], START)
        self.assertEqual(new["account"]["equity"], 10_000)
        self.assertFalse(new["account"]["history"])
        self.restart()
        with self.assertRaises(ValueError):
            self.desk.action("replay", dict(BUY, generation=old["generation"]))
        self.assertEqual(self.desk.snapshot("replay")["account"], new["account"])

    def test_replay_exposes_only_completed_steps_and_partial_higher_bars(self):
        snap = self.desk.snapshot("replay")
        for key, rows in self.desk.replay.data.items():
            market, symbol = key.split(":")
            with self.subTest(key=key):
                self.assertEqual(rows[START][0] + 299_999, snap["now"])
                self.assertEqual(snap["quotes"][key]["last"], rows[START][4])
                self.assertEqual(self.desk.series("candles", "replay", market, symbol, "5m"),
                                 rows[:START + 1])
                self.assertFalse(self.desk.series("book", "replay", market, symbol, "5m"))
                # Poison the unseen future in this test's memory only. No derived
                # ticker or aggregate candle may include the sentinels.
                for row in rows[START + 1:]:
                    row[1:] = [1e15, 1e15, 0, 1e15, 1e15]
                for interval in ("15m", "1h", "4h", "1d"):
                    bars = self.desk.series("candles", "replay", market, symbol, interval)
                    t, o, h, low, c, volume = bars[-1]
                    actual = [r for r in rows[:START + 1] if r[0] >= t]
                    self.assertEqual((o, h, low, c), (actual[0][1], max(r[2] for r in actual),
                                                      min(r[3] for r in actual), actual[-1][4]))
                    self.assertAlmostEqual(volume, sum(r[5] for r in actual))
        self.assertEqual(self.desk.snapshot("replay")["quotes"], snap["quotes"])
        with self.assertRaises(ValueError):
            self.desk.series("candles", "replay", "spot", "BTC", "1m")

    def test_replay_stops_at_last_bar_without_wrapping_or_mutating(self):
        wallet = deepcopy(self.desk.wallets["replay"])
        wallet["index"] = self.desk.replay.end - 1
        self.desk.save("replay", wallet)
        last = self.submit(action="step")
        self.assertEqual(last["cursor"], last["end"])
        with self.assertRaises(ValueError):
            self.submit(action="step")
        self.assertEqual(self.desk.snapshot("replay")["account"], last["account"])

    def test_failed_commit_does_not_publish_a_trade(self):
        before = self.desk.snapshot("replay")["account"]
        self.desk.db.execute("PRAGMA query_only = ON")
        with self.assertRaises(sqlite3.OperationalError):
            self.submit(**BUY)
        self.assertEqual(self.desk.snapshot("replay")["account"], before)
        self.restart()
        self.assertEqual(self.desk.snapshot("replay")["account"], before)

    def test_two_tabs_cannot_spend_the_same_cash(self):
        def buy(_):
            try:
                self.submit(**dict(BUY, amount=6_000))
            except ValueError:
                return False
            return True

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sum(pool.map(buy, range(2))), 1)
        self.restart()
        account = self.desk.snapshot("replay")["account"]
        self.assertEqual(len(account["history"]), 1)
        self.assertAlmostEqual(account["cash"], 3_994)

    def test_loopback_http_guards_and_valid_trade(self):
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), LocalHandler)
        self.addCleanup(httpd.server_close)
        httpd.addr = "127.0.0.1:" + str(httpd.server_port)
        httpd.desk = self.desk
        thread = Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(httpd.shutdown)

        def request(path, headers, payload=None):
            conn = HTTPConnection("127.0.0.1", httpd.server_port, timeout=3)
            try:
                body = json.dumps(payload) if payload is not None else None
                conn.request("POST" if body else "GET", path, body=body, headers=headers)
                res = conn.getresponse()
                return res.status, json.loads(res.read())
            finally:
                conn.close()

        state = "/api/state?mode=replay"
        action = "/api/action?mode=replay"
        with self.subTest("offline root enters replay"):
            conn = HTTPConnection("127.0.0.1", httpd.server_port, timeout=3)
            self.addCleanup(conn.close)
            conn.request("GET", "/")
            redirect = conn.getresponse()
            self.assertEqual(redirect.status, 302)
            self.assertEqual(redirect.getheader("Location"), "/?mode=replay")
        valid = {"X-Tide": "paper", "Origin": "http://" + httpd.addr,
                 "Content-Type": "application/json"}
        status, before = request(state, valid)
        self.assertEqual(status, 200)
        self.assertTrue(before["offline"])
        payload = dict(BUY, generation=before["generation"])
        for bad in ({}, dict(valid, Host="foreign.invalid"), dict(valid, Origin="https://foreign.invalid")):
            self.assertEqual(request(action, bad, payload)[0], 403)
        self.assertEqual(request(action, dict(valid, **{"Content-Type": "text/plain"}), payload)[0], 400)
        self.assertEqual(request(state, valid)[1]["account"], before["account"])
        status, result = request(action, valid, payload)
        self.assertEqual(status, 200)
        self.assertEqual(len(result["account"]["positions"]), 1)
        self.assertEqual(request(state, valid)[1]["account"], result["account"])


if __name__ == "__main__":
    unittest.main()
