"""Controlled five-minute bars, independent scratch ledgers, no network."""
from copy import deepcopy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import compare
import engine
from server import Desk


START = 1_800_000_000_000
STEP = 300_000


def flat(count=60):
    return [[START+i*STEP, 100, 100, 100, 100, 2] for i in range(count)]


def holding(bars):
    return dict(take=0, stop=0, hold=bars)


def payload(**changes):
    req = dict(symbol="BTC", market="spot", amount=500, signal="periodic",
               period=12, split=70, rules=[holding(2), holding(2)])
    return dict(req, **changes)


def simulate(rows, funding=None, details=None, **changes):
    req = payload(**changes)
    return compare.run(req, rows, funding, details, engine.DEFAULT_SETTINGS)[req.get("phase", "practice")]


class Comparison(unittest.TestCase):
    def test_same_rules_produce_identical_fills_equity_and_costs(self):
        rows = flat()
        saved = deepcopy(rows)
        batch = simulate(rows)
        self.assertEqual(saved, rows)
        self.assertEqual(batch, simulate(rows))
        self.assertIsNone(batch["firstDifference"])
        a, b = batch["legs"]
        self.assertEqual(a, b)
        self.assertEqual(batch["entries"], 4)
        self.assertEqual((a["fills"], a["rounds"]), (8, 4))
        self.assertEqual(a["history"][0]["ts"], rows[1][0])
        self.assertEqual(a["history"][1]["ts"], rows[3][0]-1)
        self.assertAlmostEqual(a["history"][0]["fee"], .5)
        self.assertAlmostEqual(a["fees"], sum(f["fee"] for f in a["history"]))
        self.assertAlmostEqual(a["net"], sum(f["pnl"] for f in a["history"]))
        self.assertAlmostEqual(a["curve"][-1], 10_000 + a["net"])
        self.assertAlmostEqual(a["drawdown"], -a["returnPct"])
        self.assertEqual(len(a["curve"]), batch["count"]+1)
        json.dumps(batch, allow_nan=False)

    def test_entry_clock_is_shared_when_earlier_leg_can_reenter(self):
        batch = simulate(flat(), period=2, rules=[holding(1), holding(5)])
        a, b = batch["legs"]
        self.assertGreater(batch["busy"], 0)
        self.assertEqual(batch["firstDifference"], 1)
        self.assertEqual(a["history"][::2], b["history"][::2])
        self.assertLess(a["history"][1]["ts"], b["history"][1]["ts"])
        self.assertEqual(batch["entries"]+batch["busy"], batch["candidates"])

    def test_settle_both_unclosed_legs_at_same_end_mark(self):
        rows = flat()
        rows[41][2] = rows[41][4] = 110
        batch = simulate(rows, period=100, rules=[holding(60), holding(80)])
        for leg in batch["legs"]:
            self.assertTrue(leg["open"])
            self.assertEqual(leg["mark"], 110)
            self.assertEqual((leg["rounds"], leg["fills"]), (0, 1))
            opening = leg["history"][0]
            value = (110-opening["price"]) * opening["qty"]
            self.assertAlmostEqual(leg["unrealized"], value)
            self.assertAlmostEqual(leg["net"], value-opening["fee"])

    def test_intrabar_ambiguity_and_minute_detail_resolve_both_sides(self):
        rows = flat()
        rows[1][2:4] = [104, 96]
        rule = dict(take=1, stop=1, hold=2)
        params = dict(rules=[rule, rule], period=100)
        ts = rows[1][0]
        sub = [[ts+i*60000, 100, 100, 100, 100, .4] for i in range(5)]
        sub[1][2], sub[3][3] = 104, 96
        for market in ("spot", "perp"):
            with self.subTest(market=market):
                unknown = simulate(rows, market=market, **params)["legs"][0]
                self.assertEqual(unknown["uncertain"], 1)
                self.assertEqual(unknown["history"][1]["reason"], "止损平仓")
                self.assertEqual(unknown["history"][1]["alternative"]["reason"], "止盈平仓")
                known = simulate(rows, market=market, details={ts:sub}, **params)["legs"][0]
                self.assertEqual(known["uncertain"], 0)
                self.assertEqual(known["history"][1]["reason"], "止盈平仓")
                self.assertGreater(known["net"], unknown["net"])

    def test_validation_and_practice_are_fully_isolated(self):
        rows = flat()
        training = simulate(rows)
        # Replacing the holdout cannot affect practice, even the returned metadata.
        for i in range(42, len(rows)):
            rows[i][1:5] = [1000]*4
        self.assertEqual(simulate(rows, funding={rows[48][0]:.01}), training)
        validation = simulate(rows, phase="validation")
        self.assertEqual(validation["start"], training["end"]+1)
        self.assertEqual(validation["count"], 18)
        self.assertEqual(validation["legs"][0]["curve"][0], 10_000)
        self.assertEqual(validation["legs"][0]["history"][0]["ts"], rows[43][0])
        for i in range(42):
            rows[i][1:5] = [1+i]*4
        self.assertEqual(simulate(rows, phase="validation"), validation)
        self.assertEqual(simulate(rows, phase="validation", signal="cross")["entries"], 0)

    def test_signals_use_only_completed_bars_then_pay_the_next_open(self):
        for m, direction, sign in [("spot", "long", 1), ("perp", "short", -1)]:
            for method in ("cross", "breakout"):
                with self.subTest(market=m, signal=method):
                    rows = flat()
                    rows[3][1:5] = [100+5*sign]*4
                    rows[4][1:5] = [100+8*sign]*4
                    leg = simulate(rows, market=m, direction=direction, period=3, signal=method)["legs"][0]
                    event = leg["history"][0]
                    self.assertEqual(event["ts"], rows[4][0])
                    self.assertAlmostEqual(event["price"], rows[4][1]*(1+sign*.00005)*(1+sign*.0001))

    def test_funding_uses_notional_and_does_not_increase_fill_count(self):
        rows = flat()
        params = dict(market="perp", leverage=5, period=100, rules=[holding(13), holding(13)])
        with_cost = simulate(rows, funding={rows[12][0]:.01}, **params)["legs"][0]
        base = simulate(rows, **params)["legs"][0]
        self.assertEqual((with_cost["fills"], with_cost["rounds"]), (2, 1))
        self.assertAlmostEqual(with_cost["funding"], -with_cost["history"][0]["qty"])
        self.assertAlmostEqual(with_cost["net"], base["net"]+with_cost["funding"])
        self.assertAlmostEqual(with_cost["fees"], base["fees"])
        self.assertAlmostEqual(with_cost["history"][0]["fee"], .25)
        self.assertEqual(with_cost["history"][1]["reason"], "资金费")

    def test_joint_budget_guard_skips_both(self):
        result = simulate(flat(), amount=9990, rules=[holding(1),holding(2)])
        self.assertEqual(result["entries"], 1)
        self.assertEqual(result["insufficient"], result["candidates"]-1)

    def test_invalid_parameters_do_not_start_an_experiment(self):
        for change in [dict(split=91), dict(period=0), dict(period=2.5), dict(amount=True),
                       dict(amount=10000), dict(direction="short"), dict(leverage=2),
                       dict(signal="future"), dict(phase="full"), dict(rules=[holding(1)]),
                       dict(rules=[holding(0),holding(1)]), dict(amount=float("nan")),
                       dict(rules=[dict(take=100, stop=10, hold=0),holding(1)])]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                simulate(flat(), **change)

    def test_practice_ticket_binds_holdout_and_never_changes_wallets(self):
        with TemporaryDirectory() as folder:
            desk = Desk(Path(folder), None)
            try:
                before = deepcopy(desk.wallets)
                req = payload(dataset=desk.library.builtin.version, settings=engine.DEFAULT_SETTINGS.copy())
                practice = desk.comparison(dict(req, phase="practice"))
                self.assertNotIn("validation", practice)
                trial = dict(req, phase="validation", ticket=practice["ticket"])
                for change in (dict(amount=1), dict(split=60), dict(ticket="bad"),
                               dict(settings=dict(engine.DEFAULT_SETTINGS, spotFee=0)),
                               dict(rules=[holding(3), holding(2)])):
                    with self.assertRaises(ValueError):
                        desk.comparison(dict(trial, **change))
                holdout = desk.comparison(trial)
                self.assertEqual(holdout["validation"]["start"], practice["practice"]["end"]+1)
                self.assertEqual(desk.wallets, before)
            finally:
                desk.db.close()


if __name__ == "__main__":
    unittest.main()
