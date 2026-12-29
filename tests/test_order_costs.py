"""Order execution and persisted cost snapshots. All quotes are synthetic."""
import json
import unittest

import engine


class OrderCosts(unittest.TestCase):
    def setUp(self):
        self.s = engine.new_account(dict(capital=5000, spotFee=.002, perpFee=.001, slippage=.003))
        self.now = 1_800_000_000_000
        self.tick(100)

    def tick(self, price):
        self.now += 1
        self.q = {market + ":BTC": dict(ts=self.now, bid=price, ask=price, mark=price)
                  for market in ("spot", "perp")}
        engine.process(self.s, self.q, self.now)

    def order(self, side, amount, limit=None, **kwargs):
        market = "spot" if side in ("buy", "sell") else "perp"
        self.trade(action="order", market=market, symbol="BTC", side=side, amount=amount,
                   type="market" if limit is None else "limit", price=limit, **kwargs)

    def trade(self, **kwargs):
        engine.trade(self.s, self.q, self.now, kwargs)

    def view(self):
        a = engine.view(self.s, self.q, self.now)
        self.assertAlmostEqual(a["equity"], a["settings"]["capital"] + a["realized"] + a["unrealized"])
        self.assertAlmostEqual(a["fees"], sum(h["fee"] for h in a["history"]))
        return a

    def test_settings_independent_and_costs_can_be_zero(self):
        settings = dict(capital=700, spotFee=0, perpFee=0, slippage=0)
        self.s = engine.new_account(settings)
        settings["capital"] = 100
        self.assertEqual(self.view()["settings"]["capital"], 700)
        self.assertEqual(engine.new_account()["settings"], engine.DEFAULT_SETTINGS)
        for side in ("buy", "long", "short"):
            self.order(side, 700)
            self.assertEqual(self.s["cash"], 0)
            p, = self.s["positions"]
            self.assertEqual(p["entry"], 100)
            self.trade(action="close", id=p["id"])
        self.assertEqual(self.view()["cash"], 700)
        self.assertEqual(self.view()["fees"], 0)

    def test_spot_limit_buy_and_sell_lock_costs_but_manual_sale_uses_current_rates(self):
        self.order("buy", 1000, limit=95)
        self.assertAlmostEqual(self.view()["reserved"], 1002)
        self.s["settings"].update(spotFee=.001, slippage=.002)
        self.tick(90)
        self.assertAlmostEqual(self.view()["history"][0]["price"], 90 * 1.003)
        self.assertEqual(self.view()["fees"], 2)
        self.order("sell", 2, limit=105)
        self.s["settings"].update(spotFee=.003, slippage=.004)
        self.tick(110)
        sale = self.view()["history"][0]
        self.assertAlmostEqual(sale["price"], 110 * .998)
        self.assertAlmostEqual(sale["fee"], 2 * 110 * .998 * .001)
        p, = self.s["positions"]
        self.trade(action="close", id=p["id"])
        close = self.view()["history"][0]
        self.assertAlmostEqual(close["price"], 110 * .996)
        self.assertAlmostEqual(close["fee"], close["qty"] * 110 * .996 * .003)

    def test_perp_max_reserve_and_cancel(self):
        with self.assertRaises(ValueError):
            self.order("short", 5000 / 1.01 + .01, leverage=10)
        self.order("short", 5000 / 1.01, leverage=10, limit=120)
        self.assertAlmostEqual(self.view()["reserved"], 5000)
        self.s["settings"].update(perpFee=0)
        self.trade(action="cancel", id=self.s["orders"][0]["id"])
        self.assertAlmostEqual(self.view()["cash"], 5000)

    def test_perp_order_locks_entry_liquidation_partial_and_stop_costs_across_reload(self):
        self.order("short", 500, leverage=5, limit=110, sl=125)
        self.assertAlmostEqual(self.view()["reserved"], 502.5)
        self.s["settings"].update(perpFee=0, slippage=0)
        self.tick(115)
        self.assertEqual(self.view()["fees"], 2.5)
        self.s = json.loads(json.dumps(self.s))
        engine.ensure_settings(self.s)
        p, = self.view()["positions"]
        self.assertAlmostEqual(p["entry"], 115 * .997)
        self.assertAlmostEqual(p["liq"], 115 * .997 * 1.2 / 1.006)
        self.trade(action="close", id=p["id"], percent=50)
        self.tick(126)
        stop, partial, _ = self.view()["history"]
        self.assertEqual(stop["reason"], "止损平仓")
        for price, fill in ((115, partial), (126, stop)):
            self.assertAlmostEqual(fill["price"], price * 1.003)
            self.assertAlmostEqual(fill["fee"], p["qty"] / 2 * price * 1.003 * .001)
        self.assertFalse(self.s["positions"])

    def test_migration_of_legacy_positions_and_orders_is_idempotent(self):
        self.s = engine.new_account()
        self.order("long", 200, leverage=5)
        self.order("buy", 300, limit=70)
        original = json.loads(json.dumps(self.s))
        del self.s["settings"]
        for item in self.s["positions"] + self.s["orders"]:
            del item["feeRate"], item["slippage"]
        engine.ensure_settings(self.s)
        engine.ensure_settings(self.s)
        self.assertEqual(self.s, original)
        self.s["settings"].update(spotFee=0, perpFee=0, slippage=0)
        self.tick(65)
        liquidation, buy, _ = self.view()["history"]
        self.assertEqual(liquidation["reason"], "强制平仓")
        self.assertAlmostEqual(liquidation["fee"], liquidation["qty"] * 65 * .9999 * .0005)
        self.assertAlmostEqual(buy["fee"], .3)


if __name__ == "__main__":
    unittest.main()
