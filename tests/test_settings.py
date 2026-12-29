"""Settings, replay and SQLite integration using disposable accounts only."""
from copy import deepcopy
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from server import Desk, START


DEFAULTS = dict(capital=10_000, spotFee=.001, perpFee=.0005, slippage=.0001)
BUY = dict(action="order", market="spot", symbol="BTC", side="buy", type="market", amount=1000)
LIMIT = dict(BUY, type="limit", price=1)


class SettingsIntegration(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name)
        self.desk = Desk(self.path, None)
        self.addCleanup(lambda: self.desk.db.close())

    def restart(self):
        self.desk.db.close()
        self.desk = Desk(self.path, None)

    def submit(self, mode="replay", **payload):
        generation = self.desk.snapshot(mode)["generation"]
        return self.desk.action(mode, dict(payload, generation=generation))

    def configure(self, mode="replay", **changes):
        settings = self.desk.snapshot(mode)["account"]["settings"]
        return self.submit(mode, action="settings", settings=dict(settings, **changes))

    def test_legacy_wallet_keeps_balances_and_locks_old_costs(self):
        self.submit(action="order", market="perp", symbol="ETH", side="long",
                    type="market", amount=100, leverage=2)
        before = self.submit(**LIMIT)["account"]
        old = deepcopy(self.desk.wallets["replay"])
        account = old["account"]
        del account["settings"]
        for item in account["orders"] + account["positions"]:
            del item["feeRate"], item["slippage"]
        self.desk.save("replay", old)
        self.restart()
        migrated = self.desk.snapshot("replay")["account"]
        self.assertEqual(migrated["settings"], DEFAULTS)
        self.assertEqual(migrated, before)
        updated = self.configure(spotFee=0, perpFee=0, slippage=0)["account"]
        for key in ("cash", "equity", "reserved", "orders", "positions", "history", "curve"):
            self.assertEqual(updated[key], before[key], key)
        self.restart()
        self.assertEqual(self.desk.snapshot("replay")["account"], updated)

    def test_limits_independent_modes_and_restart(self):
        original = self.desk.snapshot("live")
        self.assertEqual(original["account"]["settings"], DEFAULTS)
        limits = dict(capital=100_000_000, spotFee=.05, perpFee=.000001, slippage=.05)
        replay = self.configure(**limits)
        self.assertEqual(replay["account"]["curve"], [[replay["now"], limits["capital"]]])
        self.assertEqual(replay["account"]["capitalChanges"], [])
        self.assertEqual(self.desk.snapshot("live")["account"], original["account"])
        live = self.configure("live", capital=1, spotFee=0, perpFee=.05, slippage=0)
        self.assertEqual(live["account"]["cash"], 1)
        self.restart()
        for snap in (live, replay):
            restored = self.desk.snapshot(snap["mode"])
            self.assertEqual(restored["account"], snap["account"])
            self.assertEqual(restored["generation"], snap["generation"])
        self.assertEqual(self.desk.snapshot("replay")["account"]["settings"], limits)

    def test_invalid_or_incomplete_settings_are_atomic(self):
        self.submit(**BUY)
        before = deepcopy(self.desk.wallets["replay"])
        values = dict(DEFAULTS, capital=15000)
        invalid = [None, [], {}, dict(values, unknown=9), dict(capital=9000)]
        for key in values:
            bad = [True, False, None, [], "0", float("inf"), float("nan"), -1]
            bad += [.99, 100_000_001, 2.005] if key == "capital" else [.050001, .0000001]
            invalid.extend(dict(values, **{key: value}) for value in bad)
        for payload in invalid:
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                self.submit(action="settings", settings=payload)
            self.assertEqual(self.desk.wallets["replay"], before)
        self.restart()
        self.assertEqual(self.desk.wallets["replay"], before)

    def test_old_generation_cannot_trade_or_overwrite_new_costs(self):
        stale = self.desk.snapshot("replay")["generation"]
        changed = self.configure(spotFee=.003)
        self.assertNotEqual(stale, changed["generation"])
        for req in (BUY, dict(action="settings", settings=DEFAULTS), dict(action="reset", confirm="replay")):
            with self.assertRaisesRegex(ValueError, "账户已更新"):
                self.desk.action("replay", dict(req, generation=stale))
        self.assertEqual(self.desk.snapshot("replay")["account"], changed["account"])
        trade = self.submit(**BUY)["account"]
        self.assertAlmostEqual(trade["fees"], 3)

    def test_reduction_only_spends_free_cash_and_keeps_reservations(self):
        pending = self.submit(**LIMIT)["account"]
        self.assertAlmostEqual(pending["reserved"], 1001)
        with self.assertRaisesRegex(ValueError, "可用余额不足"):
            self.configure(capital=1000.99, spotFee=0)
        self.assertEqual(self.desk.snapshot("replay")["account"], pending)
        reduced = self.configure(capital=1001, spotFee=0)["account"]
        self.assertAlmostEqual(reduced["cash"], 0)
        self.assertEqual(reduced["orders"], pending["orders"])
        self.assertEqual(reduced["capitalChanges"], [])
        cancelled = self.submit(action="cancel", id=pending["orders"][0]["id"])["account"]
        self.assertAlmostEqual(cancelled["cash"], 1001)
        self.assertEqual(cancelled["realized"], 0)

    def test_two_adjustments_in_one_bar_keep_history_and_net_profit(self):
        self.submit(**BUY)
        start = self.submit(action="step")
        initial = start["account"]
        first = self.configure(capital=12000.25)["account"]
        second = self.configure(capital=11000.10, perpFee=0)["account"]
        after = self.configure(slippage=0)["account"]
        expected = [(10000, 2000.25, initial), (12000.25, -1000.15, first)]
        self.assertEqual(len(after["capitalChanges"]), 2)
        for event, (previous, delta, prior) in zip(after["capitalChanges"], expected):
            self.assertEqual(event["ts"], start["now"])
            self.assertEqual(event["previous"], previous)
            self.assertEqual(event["delta"], delta)
            self.assertAlmostEqual(event["before"], prior["equity"])
        for key in ("history", "positions", "fees", "realized", "unrealized"):
            self.assertEqual(after[key], initial[key], key)
        self.assertEqual(after["curve"], second["curve"])
        self.assertEqual(after["curve"][:-1], initial["curve"][:-1])
        self.assertEqual(after["curve"][-1][0], start["now"])
        self.assertAlmostEqual(after["curve"][-1][1], initial["equity"] + 1000.10)
        self.assertAlmostEqual(after["equity"] - 11000.10, initial["equity"] - 10000)
        self.restart()
        self.assertEqual(self.desk.snapshot("replay")["account"], after)

    def test_reset_keeps_settings_and_clears_previous_activity(self):
        self.submit(**BUY)
        self.submit(**LIMIT)
        self.submit(action="step")
        settings = dict(capital=12000.25, spotFee=.002, perpFee=.003, slippage=0)
        before = self.configure(**settings)
        self.assertTrue(before["account"]["capitalChanges"])
        reset = self.submit(action="reset", confirm="replay")
        self.assertEqual(reset["cursor"], START)
        self.assertNotEqual(reset["generation"], before["generation"])
        self.assertIn("12,000.25", reset["message"])
        self.restart()
        account = self.desk.snapshot("replay")["account"]
        self.assertEqual(account["settings"], settings)
        self.assertEqual(account["cash"], 12000.25)
        self.assertEqual(account["curve"], [[reset["now"], 12000.25]])
        for key in ("history", "orders", "positions", "capitalChanges"):
            self.assertEqual(account[key], [])
        for key in ("fees", "realized", "unrealized", "reserved"):
            self.assertEqual(account[key], 0)

    def test_failed_sqlite_write_preserves_generation_and_account(self):
        self.submit(**BUY)
        before = deepcopy(self.desk.wallets["replay"])
        self.desk.db.execute("PRAGMA query_only = ON")
        with self.assertRaises(sqlite3.OperationalError):
            self.configure(capital=20000, spotFee=0)
        self.assertEqual(self.desk.wallets["replay"], before)
        self.restart()
        self.assertEqual(self.desk.wallets["replay"], before)


if __name__ == "__main__":
    unittest.main()
