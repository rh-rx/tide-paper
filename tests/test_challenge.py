"""Practice challenges run against disposable wallets, never the user's data."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import challenge
import engine
from server import Desk
import training


PLAN = {"reason": "模拟上行", "exit": "下一步退出", "maxLoss": 10}


def csv(count=650):
    rows = ["timestamp,open,high,low,close,volume"]
    price = 100.0
    for n in range(count):
        close = price * 1.002
        rows.append(f"{1704067200 + 300*n},{price},{close},{price},{close},500")
        price = close
    return "\n".join(rows)


def trade(account, now, plan, protection=False):
    """Open and close one clean paper position on two distinct observations."""
    def send(t, price, **req):
        q = {"perp:BTC": dict(mark=price, ask=price, bid=price, ts=t)}
        engine.trade(account, q, t, req)

    send(now, 100, action="order", symbol="BTC", market="perp", side="long", type="market",
         amount=100, sl=94, plan=plan)
    ident = account["positions"][0]["id"]
    if protection:
        send(now, 100, action="protect", id=ident, sl=92)
    send(now+300_000, 101, action="close", id=ident)


class Challenges(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name)
        self.desk = Desk(self.path, None)
        self.addCleanup(lambda: self.desk.db.close())
        self.sample = self.desk.add_sample(dict(source="csv", symbol="BTC", market="spot",
                                                name="虚构趋势", minutes=5, text=csv()))["id"]

    def submit(self, action, **req):
        return self.desk.action("replay", dict(req, action=action,
                                generation=self.desk.wallets["replay"]["generation"]))

    def begin(self, kind, **overrides):
        args = dict(challenge=kind, dataset=self.sample, market="spot", symbol="BTC")
        return self.submit("challenge", **dict(args, **overrides))

    def buy(self, amount=6000, plan=PLAN):
        return self.submit("order", market="spot", symbol="BTC", type="market", side="buy",
                           amount=amount, plan=plan)

    def step(self, count):
        for _ in range(count):
            state = self.submit("step")
        return state

    def close(self, percent=100):
        pid = self.desk.wallets["replay"]["account"]["positions"][0]["id"]
        return self.submit("close", id=pid, percent=percent)

    def test_seven_server_owned_blind_modes(self):
        self.assertEqual(len(self.desk.library_view()["challenges"]["rules"]), 7)
        for kind, rule in challenge.RULES.items():
            with self.subTest(kind=kind):
                snap = self.begin(kind, blind=False, steps=1, start=0, score=100,
                                  settings=dict(engine.DEFAULT_SETTINGS, capital=1, spotFee=0))
                self.assertTrue(snap["blind"])
                self.assertEqual(snap["now"], training.EPOCH)
                self.assertEqual(snap["end"]-snap["start"], rule["steps"])
                self.assertEqual(snap["account"]["cash"], 100 if kind=="small" else 10_000)
                self.assertEqual(snap["account"]["settings"]["spotFee"], engine.SPOT_FEE)
                self.assertEqual(snap["challenge"]["score"], 0)
                self.assertNotIn("startTime", snap["session"])
                self.assertNotIn("start", snap["challenge"])
                self.assertEqual(self.desk.library_view()["sessions"][0]["challenge"], snap["challenge"])

    def test_invalid_modes_and_short_samples_do_not_switch_wallet(self):
        previous = self.desk.snapshot("replay")["session"]["id"]
        short = self.desk.add_sample(dict(source="csv", symbol="BTC", market="spot", text=csv(30)))["id"]
        for kind, options in [("other", {}), ([], {}), ("daily", dict(dataset=short)),
                              ("extreme", dict(market="perp"))]:
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                self.begin(kind, **options)
        self.assertEqual(self.desk.snapshot("replay")["session"]["id"], previous)

    def test_budget_and_cost_locked(self):
        self.begin("capital")
        with self.assertRaisesRegex(ValueError, "挑战"):
            self.submit("settings", settings=dict(engine.DEFAULT_SETTINGS, capital=99))
        self.assertEqual(self.desk.snapshot("replay")["account"]["cash"], 10000)

    def test_daily_attempt_persists_after_switch_early_end_and_restart(self):
        with patch("challenge._today", return_value="2026-01-01"):
            current = self.begin("daily")
            self.buy()
            self.step(8)
            self.close()
            self.begin("small")
            with self.assertRaisesRegex(ValueError, "今天"):
                self.begin("daily")
            self.desk.db.close()
            self.desk = Desk(self.path, None)
            self.assertEqual(self.desk.library_view()["challenges"]["daily"], current["session"]["id"])
            self.submit("resume", id=current["session"]["id"])
            ended = self.submit("finish", confirm=current["session"]["id"])["challenge"]
            self.assertTrue(ended["early"])
            self.assertFalse(ended["passed"])
            self.assertEqual((ended["xp"], ended["score"]), (0, 0))
            with self.assertRaisesRegex(ValueError, "今天"):
                self.begin("daily")
        with patch("challenge._today", return_value="2026-01-02"):
            self.assertIsNone(self.desk.library_view()["challenges"]["daily"])
            self.assertEqual(self.begin("daily")["challenge"]["day"], "2026-01-02")

    def test_completed_daily_medal_score_and_non_scoring_retry(self):
        start = self.begin("daily")
        self.buy()
        self.step(8)
        self.assertEqual(self.close(50)["challenge"]["trades"], 0)
        self.assertEqual(self.close()["challenge"]["trades"], 1)
        finished = self.step(28)
        result = finished["challenge"]
        self.assertFalse(finished["blind"])
        self.assertTrue(result["passed"])
        self.assertEqual(result["xp"], result["score"]+25)
        self.assertEqual(result["points"]["discipline"], 30)
        awards = self.desk.library_view()["challenges"]
        self.assertEqual(awards["bestByKind"]["daily"], result["score"])
        self.assertEqual(awards["profile"]["badges"], [result["badge"]])
        retry = self.submit("retry", id=start["session"]["id"])
        self.assertIsNone(retry["challenge"])
        self.assertEqual(self.desk.library_view()["challenges"]["profile"], awards["profile"])
        self.submit("resume", id=start["session"]["id"])
        self.assertEqual(self.desk.library_view()["challenges"]["profile"], awards["profile"])

    def test_inactive_open_and_zero_duration_trades_cannot_pass(self):
        self.begin("daily")
        self.buy()
        self.assertEqual(self.close()["challenge"]["trades"], 0)
        self.buy()
        result = self.step(36)["challenge"]
        self.assertEqual((result["score"], result["xp"], result["passed"]), (0, 0, False))
        self.assertIn("尚有持仓或委托", result["problems"])
        self.begin("survival")
        self.assertFalse(self.step(144)["challenge"]["passed"])

    def test_snapshots_capture_intra_step_peak_and_no_recovery_bypass(self):
        self.begin("drawdown")
        wallet = deepcopy(self.desk.wallets["replay"])
        trade(wallet["account"], 1_800_000_000_000, PLAN)
        challenge.update(wallet, 10_500)
        challenge.update(wallet, 10_290)
        wallet["index"] = wallet["session"]["end"]
        wallet["session"]["finished"] = True
        challenge.update(wallet, 10_600)
        result = wallet["session"]["challenge"]
        self.assertAlmostEqual(result["maxDrawdown"], 2)
        self.assertIn("回撤超限", result["problems"])
        self.assertFalse(result["passed"])
        self.assertEqual(result["points"]["risk"], 0)

    def test_twenty_clean_trades_and_violation_breaks_streak(self):
        self.begin("discipline")
        wallet = deepcopy(self.desk.wallets["replay"])
        t = 1_800_000_000_000
        a = wallet["account"]
        for i in range(20):
            trade(a, t+i*600_000, PLAN)
        challenge.update(wallet, 10_010)
        self.assertEqual(wallet["session"]["challenge"]["streak"], 20)
        good = deepcopy(wallet)
        good["session"]["finished"] = True
        good["index"] = good["session"]["end"]
        challenge.update(good, 10_010)
        self.assertTrue(good["session"]["challenge"]["passed"])
        trade(a, t+20*600_000, PLAN, protection=True)
        self.assertEqual(challenge._activity(a)["streak"], 0)
        trade(a, t+21*600_000, PLAN)
        trade(a, t+22*600_000, {"reason":"不完整"})
        self.assertEqual(challenge._activity(a)["streak"], 0)
        self.assertEqual(challenge._activity(a)["disciplined"], 21)

    def test_violent_windows_include_gap_and_reject_flat_data(self):
        rows = [[i, 100, 100, 100, 100, 1] for i in range(100)]
        candidates = list(range(0, 95))
        self.assertEqual(challenge._extreme_windows(rows, candidates, 5), [])
        rows[43][2] = 180
        selected = challenge._extreme_windows(rows, candidates, 5)
        self.assertEqual(selected, list(range(38,43)))
        rows[43][2] = 100
        for r in rows[70:]:
            r[1:5] = [150]*4
        self.assertEqual(challenge._extreme_windows(rows, candidates, 5), list(range(65,70)))

    def test_profile_caps_level_and_deduplicates_awards(self):
        start = self.begin("daily")
        item = dict(start["challenge"], score=98, xp=123, finished=True, eligible=True, passed=True)
        sessions = [dict(id=str(i), challenge=item) for i in range(8)]
        result = challenge.catalog(sessions + sessions)
        self.assertEqual(result["profile"]["badges"], [item["badge"]])
        self.assertEqual(result["profile"]["xp"], 984)
        self.assertEqual(result["profile"]["level"], 6)
        self.assertIsNone(result["profile"]["next"])
        self.assertEqual(result["profile"]["progress"], 100)
        self.assertEqual(result["profile"]["completed"], 8)
