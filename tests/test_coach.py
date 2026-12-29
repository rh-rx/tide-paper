"""Independent local wallets only. No real feed or account paths."""
import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import coach
import engine
import server
import training


class CaptureTests(unittest.TestCase):
    def setUp(self):
        self.s = engine.new_account(dict(slippage=0))
        self.t = 1800000000000

    def tick(self, p=100, req=None, move=1000):
        self.t += move
        q = {m + ":BTC": dict(ts=self.t, bid=p, ask=p, mark=p) for m in ("spot", "perp")}
        old = copy.deepcopy(self.s)
        if req:
            engine.trade(self.s, q, self.t, req)
        else:
            engine.process(self.s, q, self.t)
        coach.observe(self.s, old, req)
        return self.s["history"]

    def order(self, mood="calm", p=100, side="long", **opts):
        return self.tick(p, dict(action="order", amount=100, symbol="BTC", mood=mood,
                                 market="perp" if side in ("long", "short") else "spot",
                                 type="limit" if "price" in opts else "market", side=side, **opts))

    def test_automatic_fill_and_new_order_do_not_share_mood(self):
        self.order(price=90)
        self.assertEqual(self.s["orders"][0]["mood"], "calm")
        history = self.order("fear", 89)
        self.assertEqual([h["mood"] for h in history], ["calm", "fear"])
        self.assertTrue(all(h["moodAtOrder"] for h in history))

    def test_automatic_exit_does_not_infer_emotion(self):
        self.order(tp=110)
        h = self.order("confidence", p=111)
        self.assertNotIn("mood", h[1])
        self.assertEqual(h[2]["mood"], "confidence")

    def test_short_direction_and_close(self):
        self.order(side="short")
        self.tick(110)
        self.tick(90)
        self.tick(101, dict(action="close", id="1", mood="worry"))
        g = coach._groups(self.s)[0][0]
        self.assertAlmostEqual(g["mae"], -10)
        self.assertAlmostEqual(g["mfe"], 10)
        self.assertEqual(g["mood"], "calm")
        self.assertEqual(g["exitMood"], "worry")
        self.assertAlmostEqual(g["net"], self.s["cash"] - 10000)

    def test_multiple_entries_no_synthetic_excursion(self):
        self.order(side="buy")
        self.order(side="buy", p=80)
        g = coach._groups(self.s)[0][0]
        self.assertIsNone(g["mae"])
        self.assertIsNone(g["mfe"])

    def test_delayed_reduction_preserves_label(self):
        self.order()
        self.s["execution"] = dict(latencyMs=500)
        self.tick(100, dict(action="close", id="1", mood="fear"))
        self.assertEqual(self.s["orders"][0]["mood"], "fear")
        h = self.tick(101)
        self.assertEqual(h[-1]["mood"], "fear")


class CoachDeskTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.desk = server.Desk(Path(self.tmp.name), None)
        self.addCleanup(self.desk.db.close)

    def run_action(self, **req):
        return self.desk.action("replay", dict(generation=self.desk.wallets["replay"]["generation"], **req))

    def open(self, **extra):
        self.run_action(action="order", market="perp", side="long", amount=100, symbol="BTC",
                        type="market", **extra)
        return self.desk.wallets["replay"]["account"]["history"][-1]

    def report(self, **req):
        return coach.handle(self.desk, "replay", req)

    def test_annotation_persisted_and_isolated(self):
        f = self.open(mood="calm")
        generation = self.desk.wallets["replay"]["generation"]
        req = dict(generation=generation, op="annotate", id=f["id"], mood="fear", note="第一行\n第二行")
        revised = self.report(**req)
        with self.assertRaises(ValueError):
            self.report(**req)
        self.assertEqual(revised["fills"][0]["mood"], "fear")
        self.assertFalse(revised["fills"][0]["atOrder"])
        self.assertFalse(coach.handle(self.desk, "live", {})["fills"])
        payload = self.desk.db.execute("SELECT payload FROM accounts WHERE mode='replay'").fetchone()[0]
        self.assertEqual(json.loads(payload)["account"]["history"][0]["reflection"], req["note"])
        self.run_action(action="reset", confirm="replay")
        with self.assertRaises(ValueError):
            self.report(**dict(req, rev=1))
        self.assertEqual(self.report()["fills"], [])

    def test_growth_sources_and_idempotence(self):
        h = self.open(plan=dict(maxLoss=20, reason="test", exit="next"))
        self.run_action(action="step")
        self.run_action(action="close", id=h["positionId"], mood="calm")
        self.assertEqual(self.report()["groups"][0]["exitMood"], "calm")
        with patch("coach.time.time", return_value=86400):
            self.report(op="annotate", generation=self.desk.wallets["replay"]["generation"],
                        id=h["id"], note="one")
        coach.backtested(self.desk)
        coach.backtested(self.desk)
        growth = self.report(op="growth")
        self.assertEqual(growth["counts"]["reviewDays"], 1)
        self.assertEqual(growth["counts"]["trades"], 1)
        self.assertEqual(growth["sources"]["plans"], 3)
        self.assertEqual(growth["xp"], 35)
        self.assertEqual(growth, self.report(op="growth"))

    def test_blind_report_masks_dates(self):
        self.desk.wallets["replay"]["session"]["blind"] = True
        h = self.open()
        out = self.report()
        self.assertEqual(out["groups"][0]["start"], training.EPOCH)
        self.assertEqual(out["fills"][0]["ts"], training.EPOCH)
        self.assertNotIn(str(h["ts"]), json.dumps(out))

    def test_invalid_mood_rolls_back_without_account_mutation(self):
        with self.assertRaises(ValueError):
            self.open(mood="angry")
        self.assertFalse(self.report()["fills"])
        h = self.open()
        for bad in [{"mood":"bad"}, {"note":"x"*501}, {"note":"\x00"}, {"id":"-1"}]:
            req = dict(op="annotate", generation=self.desk.wallets["replay"]["generation"],
                       id=h["id"])
            with self.assertRaises(ValueError):
                self.report(**dict(req, **bad))
        self.assertEqual(self.report()["fills"][0]["rev"], 0)
