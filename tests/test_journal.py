"""Tests for plan snapshots and grouping; no account database or network."""
from copy import deepcopy
import json
import unittest

import engine
import journal


class JournalTests(unittest.TestCase):
    def setUp(self):
        self.now = 1_800_000_000_000
        self.state = engine.new_account(dict(slippage=0))
        self.price(100)

    def price(self, price, funding=0):
        self.now += 1
        self.quotes = {
            market + ":BTC": dict(ts=self.now, mark=price, bid=price, ask=price, funding=funding)
            for market in ("spot", "perp")}
        engine.process(self.state, self.quotes, self.now)

    def submit(self, **req):
        engine.trade(self.state, self.quotes, self.now, req)

    def order(self, side, amount=100, **more):
        market = "spot" if side in ("buy", "sell") else "perp"
        self.submit(action="order", market=market, side=side, amount=amount, symbol="BTC",
                    type="limit" if "price" in more else "market", **more)

    def results(self):
        saved = deepcopy(self.state)
        report = journal.review(self.state)
        self.assertEqual(saved, self.state)
        self.assertEqual(report, json.loads(json.dumps(report, allow_nan=False)))
        return report

    def test_partial_exits_group_costs_funding_and_original_plan(self):
        self.now = (self.now // engine.HOUR + 1) * engine.HOUR - 2
        self.price(100)
        plan = dict(reason="回踩", exit="触及目标退出", target=110,
                    maxLoss=5, tags="试验,复盘 试验")
        self.order("long", leverage=3, sl=90, tp=110, plan=plan)
        ident = self.state["positions"][0]["id"]
        self.submit(action="protect", id=ident, sl=88, tp=108)
        self.submit(action="protect", id=ident, sl=88, tp=108)
        self.price(98, funding=.001)
        self.submit(action="close", id=ident, percent=25)
        self.submit(action="close", id=ident, percent=50)
        self.assertIsNone(self.results()["groups"][0]["end"])
        self.price(96)
        self.submit(action="close", id=ident)
        report = self.results()
        self.assertEqual(len(report["groups"]), 1)
        g = report["groups"][0]
        self.assertEqual(g["end"], self.now)
        self.assertAlmostEqual(g["exit"], 97.25)
        self.assertAlmostEqual(g["targetDiff"], -12.75)
        self.assertAlmostEqual(g["funding"], -.294)
        self.assertAlmostEqual(g["fees"], self.state["fees"])
        self.assertAlmostEqual(g["net"], self.state["cash"] - 10000)
        self.assertEqual(g["edits"], [0])
        self.assertEqual(g["widened"], [0])
        self.assertTrue(g["planned"])
        self.assertTrue(g["overBudget"])
        self.assertEqual(g["tags"], ["试验", "复盘"])
        original = self.state["history"][0]["plan"]
        self.assertEqual((original["sl"], original["tp"]), (90, 110))
        self.assertEqual(original["cash"], 10000)
        self.assertEqual(original["reason"], "回踩")

    def test_spot_merges_additions_until_flat(self):
        self.order("buy")
        self.price(90)
        self.order("buy", amount=90)
        self.order("sell", amount=.5)
        self.order("sell", amount=1.5)
        self.order("buy", amount=270)
        latest, closed = self.results()["groups"]
        self.assertEqual(closed["entry"], 95)
        self.assertEqual(closed["exit"], 90)
        self.assertEqual(len(closed["fills"]), 4)
        self.assertEqual(len(closed["adds"]), 1)
        self.assertEqual(closed["adds"][0]["basis"], 100)
        self.assertEqual(latest["increased"][0]["previous"], closed["id"])
        self.assertEqual(latest["remaining"], 3)
        self.assertFalse(latest["planned"])
        self.assertIsNone(latest["end"])
        self.assertAlmostEqual(closed["net"] + latest["net"], self.state["realized"])

    def test_independent_lots_and_short_stop_direction(self):
        self.order("short", sl=108)
        self.price(103)
        self.order("short")
        self.order("long")
        a, b, c = self.state["positions"]
        self.submit(action="protect", id=a["id"], sl=112)
        self.submit(action="protect", id=a["id"], sl=110)
        self.submit(action="protect", id=a["id"], sl=None)
        self.submit(action="close", id=b["id"])
        groups = {g["id"]:g for g in self.results()["groups"]}
        self.assertEqual(len(groups), 3)
        self.assertEqual(groups[a["id"]]["widened"], [0, 2])
        self.assertIsNotNone(groups[b["id"]]["end"])
        self.assertEqual(len(groups[b["id"]]["adds"]), 1)
        self.assertFalse(groups[c["id"]]["adds"])

    def test_waiting_order_retains_original_cost_snapshot(self):
        self.order("buy", amount=90, price=90, plan={"tags":"观察"})
        self.state["settings"]["spotFee"] = .002
        self.state["cash"] += 2000
        self.state["settings"]["capital"] += 2000
        self.price(90)
        p = self.state["history"][0]["plan"]
        self.assertEqual((p["capital"], p["cash"], p["feeRate"]), (10000,10000,.001))
        self.assertEqual(p["limit"], 90)
        self.assertFalse(p["planned"])
        self.assertAlmostEqual(self.results()["groups"][0]["net"], -.09)

    def test_legacy_rows_not_guessed(self):
        self.order("long")
        del self.state["history"][0]["positionId"]
        self.submit(action="close", id=self.state["positions"][0]["id"])
        report = self.results()
        self.assertFalse(report["groups"])
        self.assertCountEqual(report["unmatched"], [h["id"] for h in self.state["history"]])

    def test_validate_plan_before_spending_cash(self):
        for bad in (None, [], {"tags":"x "*8}, {"reason":"a"*121}, {"exit":"\n"},
                    {"target":True}, {"maxLoss":float("inf")}, {"maxLoss":-2},
                    {"reason":"\ud800"}, {"target":1e20}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.order("buy", plan=bad)
            self.assertEqual(self.state["cash"], 10000)
            self.assertFalse(self.state["positions"])


if __name__ == "__main__":
    unittest.main()
