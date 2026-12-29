"""Risk guards, frozen costs and account boundaries. Temporary databases only."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import engine
import execution
import risk
from server import Desk


LONG = dict(market="perp", symbol="BTC", side="long", type="market", amount=500)
BUY = dict(market="spot", symbol="BTC", side="buy", type="market", amount=100)
OPTIONS = dict(spotMaker=0, perpMaker=.00023, latencyMs=150, dynamic=True, partial=True,
               participation=.005, queuePct=.13)
LIMITS = dict(budgetPct=.25, dailyLimit=7.25, lossStreak=3, cooldown=15, warnLeverage=8)


class RiskGuards(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name)
        self.desk = Desk(self.path, None)
        self.addCleanup(lambda: self.desk.db.close())

    def reopen(self):
        self.desk.db.close()
        self.desk = Desk(self.path, None)

    def submit(self, action, **fields):
        generation = self.desk.wallets["replay"]["generation"]
        return self.desk.action("replay", dict(fields, action=action, generation=generation))

    def configure(self, settings=None, **fields):
        return self.submit("settings", settings=settings or engine.DEFAULT_SETTINGS, **fields)["account"]

    def open(self, order=LONG, **fields):
        return self.submit("order", **dict(order, **fields))["account"]

    def close(self, pid, percent=100):
        return self.submit("close", id=pid, percent=percent)["account"]

    def practice(self, **overrides):
        fields = dict(dataset=self.desk.library.builtin.version, market="perp", symbol="BTC",
                      settings=engine.DEFAULT_SETTINGS, steps=10, blind=False)
        return self.submit("new", **dict(fields, **overrides))

    def test_loss_streak_only_counts_completed_round_trips_and_uses_replay_time(self):
        self.submit("risk", risk=dict(lossStreak=2, cooldown=10))
        first = self.open()["positions"][0]["id"]
        self.assertEqual(self.close(first, 50)["risk"]["streak"], 0)
        self.assertEqual(self.close(first, 50)["risk"]["streak"], 0)
        self.assertEqual(self.close(first)["risk"]["streak"], 1)
        second = self.open()["positions"][0]["id"]
        freeze = self.close(second)["risk"]
        self.assertEqual(freeze["streak"], 2)
        self.assertEqual(freeze["coolMinutes"], 10)
        self.assertFalse(freeze["dailyLocked"])
        with self.assertRaisesRegex(ValueError, "冷静期"):
            self.open(BUY)
        self.reopen()
        self.assertEqual(self.desk.snapshot("replay")["account"]["risk"], freeze)
        midway = self.submit("step")["account"]["risk"]
        self.assertTrue(midway["locked"])
        self.assertEqual(midway["minutesLeft"], 5)
        with self.assertRaisesRegex(ValueError, "冷静期"):
            self.open(side="short")
        end = self.submit("step")["account"]["risk"]
        self.assertFalse(end["locked"])
        self.assertEqual(end["minutesLeft"], 0)
        self.assertEqual(len(self.open()["positions"]), 1)

    def test_same_timestamp_streak_follows_ledger_order_across_id_width_change(self):
        # The built-in BTC contract falls on its first replay bar. Close the
        # profitable short first (#9), then the losing long (#10), same time.
        self.submit("risk", risk=dict(lossStreak=1))
        short = self.open(side="short")["positions"][0]["id"]
        long = self.open()["positions"][1]["id"]
        for _ in range(4):
            self.open(BUY, type="limit", price=1, amount=5)
        self.submit("step")
        self.assertFalse(self.close(short)["risk"]["locked"])
        account = self.close(long)
        loss, profit = account["history"][:2]
        self.assertEqual((profit["id"], loss["id"]), ("9", "10"))
        self.assertEqual(loss["ts"], profit["ts"])
        self.assertLess(loss["pnl"], 0)
        self.assertGreater(profit["pnl"], 0)
        self.assertEqual(account["risk"]["streak"], 1)
        self.assertTrue(account["risk"]["locked"])

    def test_existing_profitable_position_can_close_but_cannot_cancel_cooling_timer(self):
        self.submit("risk", risk=dict(lossStreak=1,cooldown=10))
        long = self.open()["positions"][0]["id"]
        short = self.open(side="short")["positions"][1]["id"]
        self.submit("step")
        self.assertEqual(self.close(long)["risk"]["streak"],1)
        guard = self.close(short)["risk"]
        self.assertEqual(guard["streak"],0)
        self.assertTrue(guard["locked"])
        self.assertEqual(guard["coolMinutes"],10)
        self.submit("step")
        self.assertFalse(self.submit("step")["account"]["risk"]["locked"])

    def test_intrabar_loss_stops_further_entries_in_both_ohlc_branches(self):
        # Next candle falls through 46190 before it reaches the queued buy.
        # A guard checked only at the start of a step would reopen at 46100.
        for config in (dict(dailyLimit=1),dict(lossStreak=1,cooldown=15)):
            with self.subTest(config=config):
                self.submit("reset", confirm="replay")
                self.submit("risk",risk=config)
                self.open(amount=1000,sl=46190)
                before = self.open(amount=1000,type="limit",price=46100)
                self.assertFalse(before["risk"]["locked"])
                after = self.submit("step")["account"]
                self.assertTrue(after["risk"]["locked"])
                self.assertEqual(after["positions"],[])
                self.assertEqual(after["orders"],before["orders"])
                self.assertEqual([h["reason"] for h in after["history"]],["止损平仓","开多"])

    def test_fee_of_first_order_can_freeze_second_at_same_price(self):
        self.submit("risk",risk=dict(dailyLimit=.25))
        self.open(type="limit",price=46100)
        second = self.open(type="limit",price=46100)["orders"][0]
        after = self.submit("step")["account"]
        self.assertTrue(after["risk"]["dailyLocked"])
        self.assertEqual(len(after["positions"]),1)
        self.assertEqual(len(after["history"]),1)
        self.assertEqual(after["orders"],[second])

    def test_live_automatic_exit_commits_but_new_order_is_not_accepted(self):
        # A change in mark between the last automatic poll and the user's
        # submit can activate a stop and start the cooldown in that transaction.
        class SyntheticFeed:
            mark = 100

            def quotes(self):
                return {"perp:BTC":dict(mark=self.mark,bid=self.mark,ask=self.mark,ts=now)}

        def live(action, **fields):
            gen = self.desk.wallets["live"]["generation"]
            return self.desk.action("live",dict(action=action,generation=gen,**fields))

        now = 1_800_000_000_000
        self.desk.feed = SyntheticFeed()
        with patch("server.clock", side_effect=lambda: now):
            live("risk", risk=dict(lossStreak=1, cooldown=5))
            live("order", **LONG, sl=95)
            now += 500
            self.desk.feed.mark = 94
            result = live("order", **LONG)
            self.assertIn("未提交", result["message"])
            a = result["account"]
            self.assertTrue(a["risk"]["locked"])
            self.assertFalse(a["positions"])
            self.assertEqual([h["reason"] for h in a["history"]],["止损平仓","开多"])
            with self.assertRaisesRegex(ValueError, "冷静期"):
                live("order", **LONG)
            self.reopen()
            restored = self.desk.snapshot("live")["account"]
            self.assertEqual(restored["history"],a["history"])
            self.assertTrue(restored["risk"]["locked"])

    def test_daily_stop_only_blocks_exposure_and_survives_deposits(self):
        self.submit("risk", risk=dict(dailyLimit=1))
        self.open(BUY, amount=200)
        queued = self.open(type="limit",price=1,amount=300)["orders"][0]["id"]
        a = self.open(amount=2000)
        position = a["positions"][1]["id"]
        self.assertTrue(a["risk"]["dailyLocked"])
        self.assertAlmostEqual(a["risk"]["dayPnl"], -1.2)
        for order in (LONG, BUY, dict(LONG, type="stop", side="short", triggerPrice=99999)):
            with self.assertRaisesRegex(ValueError, "亏损限额"):
                self.open(order)
        capital = self.configure(dict(engine.DEFAULT_SETTINGS,capital=25_000))
        self.assertEqual(a["risk"],capital["risk"])
        self.assertEqual(capital["history"],a["history"])
        self.assertAlmostEqual(capital["equity"]-a["equity"],15_000)
        self.assertEqual(len(self.submit("cancel",id=queued)["account"]["orders"]),0)
        self.assertTrue(self.close(position, 50)["risk"]["locked"])
        sold = self.open(BUY,side="sell",amount=a["positions"][0]["qty"])
        self.assertEqual(len(sold["positions"]),1)
        closed = self.close(position)
        self.assertEqual(closed["positions"],[])
        self.assertTrue(closed["risk"]["dailyLocked"])
        self.assertAlmostEqual(closed["risk"]["dayPnl"],sum(h["pnl"] for h in closed["history"]))
        self.assertEqual(self.configure()["risk"],closed["risk"])
        self.assertFalse(self.desk.snapshot("live")["account"]["risk"]["locked"])

    def test_recovery_from_intraday_low_does_not_clear_daily_stop(self):
        self.submit("risk", risk=dict(dailyLimit=.25))
        a = self.open(side="short",amount=500)
        self.assertTrue(a["risk"]["dailyLocked"])
        self.submit("step")
        recovered = self.close(a["positions"][0]["id"])["risk"]
        self.assertGreater(recovered["dayPnl"],0)
        self.assertTrue(recovered["dailyLocked"])
        with self.assertRaises(ValueError):
            self.open()

    def test_pending_open_order_stays_frozen_but_its_cancel_is_available(self):
        self.submit("risk", risk=dict(dailyLimit=.25))
        queued = self.open(type="limit",price=46100)["orders"][0]
        self.open()
        state = self.submit("step")["account"]
        self.assertEqual(state["orders"][0]["id"],queued["id"])
        self.assertEqual(len(state["positions"]),1)
        self.assertEqual(len(state["history"]),1)
        self.assertEqual(self.submit("cancel",id=queued["id"])["account"]["reserved"],0)

    def test_nonblind_guard_rolls_over_on_utc_day_boundary(self):
        rows = ["timestamp,open,high,low,close,volume"]
        # 23:00 UTC. Index 10 closes at 23:54:59.999, 12 in the next day.
        rows.extend(f"{1704063600+i*300},100,101,99,100,1000" for i in range(30))
        sample = self.desk.add_sample(dict(source="csv", name="UTC day", symbol="BTC",
                                           market="perp", minutes=5, text="\n".join(rows)))
        self.practice(dataset=sample["id"],start=10,steps=5)
        self.submit("risk", risk=dict(dailyLimit=.25))
        self.assertTrue(self.open()["risk"]["locked"])
        self.assertTrue(self.submit("step")["account"]["risk"]["locked"])
        tomorrow = self.submit("step")["account"]["risk"]
        self.assertFalse(tomorrow["dailyLocked"])
        self.assertEqual(tomorrow["dayPnl"],0)
        self.assertEqual(len(self.open()["positions"]),2)

    def test_blind_daily_clock_does_not_leak_real_midnight(self):
        self.practice(blind=True)
        self.submit("risk", risk=dict(dailyLimit=.25))
        r = self.open()["risk"]
        self.assertEqual(r["minutesLeft"],1440)
        self.assertEqual(self.submit("step")["account"]["risk"]["minutesLeft"],1435)
        wallet = self.desk.wallets["replay"]
        start = wallet["session"]["startTime"]
        self.assertTrue(risk.status(wallet,start+risk.DAY-1)["dailyLocked"])
        self.assertFalse(risk.status(wallet,start+risk.DAY)["dailyLocked"])

    def test_configuration_validation_is_atomic_and_follows_maker_defaults(self):
        self.assertEqual(risk.EXECUTION, execution.DEFAULTS)
        self.assertEqual(risk.execution({}),execution.DEFAULTS)
        self.assertEqual(risk.config({}),risk.DEFAULTS)
        defaults = self.desk.snapshot("replay")["account"]
        self.assertIsNone(defaults["execution"]["spotMaker"])
        self.assertIsNone(defaults["execution"]["perpMaker"])
        for field,bad in (
            ("risk", [None, [], dict(budgetPct=0),dict(cooldown=0), dict(lossStreak=2.5),
                      dict(dailyLimit=.001),dict(dailyLimit=float("nan")),dict(warnLeverage=True),
                      dict(notASetting=True)]),
            ("execution",[None, dict(spotMaker=-.001),dict(perpMaker=.050001),dict(spotMaker=True),
                          dict(spotMaker=.0000001),dict(dynamic=1),dict(partial=None),
                          dict(participation=0),dict(queuePct=1.1),dict(latencyMs=60001),
                          dict(latencyMs=float("inf"))])
        ):
            for value in bad:
                with self.subTest(field=field, value=value):
                    with self.assertRaises(ValueError):
                        self.configure(dict(engine.DEFAULT_SETTINGS, capital=9876), **{field:value})
                    self.assertEqual(self.desk.snapshot("replay")["account"],defaults)
        a = self.configure(execution=dict(spotMaker=0,perpMaker=None))
        self.assertEqual(a["execution"]["spotMaker"],0)
        self.assertIsNone(a["execution"]["perpMaker"])
        self.assertEqual(self.open(BUY,type="limit",price=1)["reserved"],100)

    def test_profiles_restore_with_session_and_retry_uses_initial_values(self):
        original = self.desk.snapshot("replay")["session"]["id"]
        self.configure(execution=OPTIONS,risk=LIMITS)
        first = self.practice()
        self.assertEqual(first["account"]["execution"],OPTIONS)
        self.assertEqual(first["account"]["risk"]["config"],LIMITS)
        ident = first["session"]["id"]
        changed = self.configure(execution=dict(perpMaker=.009),risk=dict(lossStreak=2))
        self.reopen()
        self.assertEqual(self.desk.snapshot("replay")["account"],changed)
        retry = self.submit("retry",id=ident)
        self.assertNotEqual(retry["session"]["id"],ident)
        self.assertEqual(retry["account"]["execution"],OPTIONS)
        self.assertEqual(retry["account"]["risk"]["config"],LIMITS)
        self.assertEqual(self.submit("resume",id=ident)["account"],changed)
        base = self.submit("resume",id=original)["account"]
        self.assertEqual(base["execution"],OPTIONS)
        self.assertEqual(base["risk"]["config"],LIMITS)
        reset = self.submit("reset", confirm="replay")["account"]
        self.assertEqual(reset["risk"]["config"],LIMITS)
        self.assertEqual(reset["execution"],OPTIONS)
        self.assertEqual(self.desk.snapshot("live")["account"]["execution"],risk.EXECUTION)

    def test_challenge_costs_locked_even_when_risk_settings_change(self):
        self.configure(execution=OPTIONS, risk=LIMITS)
        run = self.submit("challenge",dataset=self.desk.library.builtin.version,
                          challenge="small",market="perp",symbol="BTC")
        initial = deepcopy(run["account"]["settings"])
        self.assertEqual(initial["capital"],100)
        self.assertEqual(run["account"]["execution"],risk.EXECUTION)
        self.assertEqual(run["account"]["risk"]["config"],LIMITS)
        with self.assertRaisesRegex(ValueError, "锁定"):
            self.configure(execution=OPTIONS)
        changed = self.submit("risk", risk=dict(warnLeverage=2), execution=OPTIONS,
                              settings=engine.DEFAULT_SETTINGS)["account"]
        self.assertEqual(changed["settings"],initial)
        self.assertEqual(changed["execution"],risk.EXECUTION)
        self.assertEqual(changed["risk"]["config"]["warnLeverage"],2)
        self.reopen()
        self.assertEqual(self.desk.snapshot("replay")["account"], changed)


if __name__ == "__main__":
    unittest.main()
