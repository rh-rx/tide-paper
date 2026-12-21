"""Run from Tide with: python -B -m unittest discover -s tests -v"""
import json
import unittest

import engine


class PaperTrading(unittest.TestCase):
    def setUp(self):
        self.now = 1_800_000_000_000
        self.s = engine.new_account()
        self.set_price(100)

    def set_price(self, price, *, bid=None, ask=None, funding=0, step=1):
        self.now += step
        self.quotes = {
            market + ":BTC": dict(bid=price if bid is None else bid,
                                 ask=price if ask is None else ask,
                                 mark=price, ts=self.now, funding=funding)
            for market in ("spot", "perp")
        }
        engine.process(self.s, self.quotes, self.now)

    def check(self):
        account = engine.view(self.s, self.quotes, self.now)
        self.assertGreaterEqual(account["cash"], 0)
        self.assertAlmostEqual(account["equity"], 10000 + account["realized"]
                               + account["unrealized"], places=7)
        self.assertAlmostEqual(account["realized"], sum(x["pnl"] for x in account["history"]))
        self.assertAlmostEqual(account["fees"], sum(x["fee"] for x in account["history"]))
        self.assertEqual(self.s, json.loads(json.dumps(self.s, allow_nan=False)))
        for p in account["positions"]:
            self.assertGreater(p["qty"], 0)
            self.assertGreaterEqual(p["margin"], 0)
        return account

    def submit(self, action, **kwargs):
        self.now += 1
        engine.trade(self.s, self.quotes, self.now, dict(action=action, **kwargs))
        return self.check()

    def order(self, side, amount=1000, price=None, **kwargs):
        market = "spot" if side in ("buy", "sell") else "perp"
        return self.submit("order", side=side, amount=amount, market=market,
                           type="limit" if price is not None else "market",
                           price=price, symbol="BTC", **kwargs)

    def test_spot_market_uses_spread_slippage_and_fees(self):
        self.set_price(100, ask=101, bid=99)
        a = self.order("buy")
        self.assertEqual(a["cash"], 8999)
        self.assertEqual(a["realized"], -1)
        qty = 1000 / (101 * 1.0001)
        self.assertAlmostEqual(a["positions"][0]["qty"], qty)
        b = self.order("sell", qty)
        self.assertEqual(b["positions"], [])
        self.assertAlmostEqual(b["cash"], 8999 + qty * 99 * 0.9999 * 0.999)
        self.assertEqual(b["history"][0]["side"], "sell")

    def test_spot_average_price_and_partial_sale_after_restore(self):
        self.order("buy", 100)
        self.set_price(200)
        self.s = json.loads(json.dumps(self.s))
        a = self.order("buy", 400)
        self.assertEqual(len(a["positions"]), 1)
        p = a["positions"][0]
        self.assertAlmostEqual(p["entry"], 500 / (3 / 1.0001))
        b = self.order("sell", 1)
        self.assertAlmostEqual(b["positions"][0]["qty"], p["qty"] - 1)
        self.assertEqual(p["entry"], b["positions"][0]["entry"])

    def test_limit_reserves_usd_cancel_without_data(self):
        a = self.order("buy", 5000, price=80)
        self.assertAlmostEqual(a["reserved"], 5005)
        self.assertAlmostEqual(a["cash"], 4995)
        self.assertEqual(a["equity"], 10000)
        with self.assertRaises(ValueError):
            self.order("long", 5000)
        self.quotes = {}
        b = self.submit("cancel", id=a["orders"][0]["id"])
        self.assertEqual(b["cash"], 10000)
        self.assertEqual(b["orders"], [])
        with self.assertRaises(ValueError):
            self.submit("cancel", id=a["orders"][0]["id"])

    def test_spot_limit_sell_reserves_coins_and_fills_once(self):
        self.order("buy", 900, price=90)
        self.set_price(90)
        a = self.order("sell", 6, price=120)
        self.assertEqual(a["positions"][0]["available"], 4)
        with self.assertRaises(ValueError):
            self.order("sell", 5)
        with self.assertRaises(ValueError):
            self.submit("close", id=a["positions"][0]["id"], percent=100)
        self.order("sell", 4)
        self.set_price(120, bid=119, ask=121)
        self.assertEqual(len(self.s["orders"]), 1)
        self.set_price(120)
        self.set_price(121)
        b = self.check()
        self.assertEqual(b["positions"], [])
        self.assertEqual(b["orders"], [])
        self.assertEqual(len(b["history"]), 3)
        self.assertEqual(b["history"][0]["price"], 120)

    def test_marketable_limit_never_worse_than_limit(self):
        a = self.order("buy", price=100.001)
        self.assertEqual(a["orders"], [])
        self.assertAlmostEqual(a["positions"][0]["entry"], 100.001)
        b = self.order("short", price=95, leverage=5)
        self.assertAlmostEqual(b["positions"][1]["entry"], 99.99)

    def test_tiny_pending_sale_survives_selling_all_available_coins(self):
        self.order("buy", 100, price=100)
        self.order("sell", 1e-9, price=150)
        a = self.order("sell", 1 - 1e-9)
        self.assertEqual(a["positions"][0]["qty"], 1e-9)
        self.set_price(151)
        b = self.check()
        self.assertFalse(b["positions"])
        self.assertFalse(b["orders"])

    def test_cash_max_and_combined_market_reservations(self):
        self.order("buy", 1000, price=50)
        self.order("long", 2000, price=90, leverage=10)
        a = self.order("short", self.s["cash"] / 1.05, price=101, leverage=100)
        self.assertAlmostEqual(a["cash"], 0)
        self.assertAlmostEqual(a["reserved"], 10000)
        with self.assertRaises(ValueError):
            self.order("sell", 10)
        self.set_price(101)
        b = self.check()
        self.assertEqual(len(b["positions"]), 1)
        self.assertAlmostEqual(b["reserved"], 3011)
        self.assertAlmostEqual(b["margin"], 6989 / 1.05)

    def test_long_and_short_independent_partial_close(self):
        a = self.order("long", leverage=10)
        self.assertEqual(a["cash"], 8995)
        self.assertEqual(a["margin"], 1000)
        self.assertAlmostEqual(a["positions"][0]["liq"], 100.01 * 0.9 / 0.9945)
        self.order("short", leverage=5)
        self.set_price(105)
        b = self.submit("close", id=a["positions"][0]["id"], percent=25)
        self.assertAlmostEqual(b["margin"], 1750)
        self.assertGreater(b["history"][0]["pnl"], 0)
        self.assertLess(b["positions"][1]["pnl"], 0)
        self.assertAlmostEqual(b["positions"][1]["liq"], 99.99 * 1.2 / 1.0055)
        self.assertAlmostEqual(b["positions"][0]["qty"], 7500 / 100.01)
        self.assertEqual(b["positions"][0]["id"], a["positions"][0]["id"])

    def test_stop_and_take_profit(self):
        a = self.order("long", leverage=2, tp=115, sl=96)
        self.order("short", leverage=2, tp=92, sl=108)
        self.set_price(109)
        self.assertEqual(self.s["history"][-1]["reason"], "止损平仓")
        self.assertEqual(len(self.s["positions"]), 1)
        ident = a["positions"][0]["id"]
        with self.assertRaises(ValueError):
            self.submit("protect", id=ident, tp=105, sl=107)
        self.submit("protect", id=ident, tp=110, sl=107)
        self.set_price(110)
        self.assertEqual(self.s["history"][-1]["reason"], "止盈平仓")
        self.assertFalse(self.check()["positions"])

    def test_remove_protection(self):
        a = self.order("short", tp=92, sl=110)
        self.submit("protect", id=a["positions"][0]["id"], tp="", sl=None)
        self.set_price(80)
        p = self.check()["positions"][0]
        self.assertIsNone(p["sl"])
        self.assertIsNone(p["tp"])

    def test_gap_loss_bounded_by_isolated_margin(self):
        self.order("long", leverage=10, sl=95)
        self.set_price(10)
        a = self.check()
        self.assertEqual(a["cash"], 8995)
        self.assertFalse(a["positions"])
        self.assertEqual(a["history"][0]["reason"], "强制平仓")
        self.order("short", leverage=10)
        self.set_price(500)
        self.assertEqual(self.check()["equity"], 7990)

    def test_funding_once_per_observed_hour_with_sign_and_gap(self):
        self.now = (self.now // engine.HOUR + 1) * engine.HOUR - 2001
        self.set_price(100)
        self.order("long", leverage=3)
        self.order("short", leverage=1)
        self.set_price(100, funding=0.001, step=3000)
        a = self.check()
        expected = (1000 / 99.99 - 3000 / 100.01) * 0.1
        self.assertAlmostEqual(a["funding"], expected)
        self.assertAlmostEqual(a["margin"], 2000 + expected)
        self.set_price(100, funding=0.001)
        self.set_price(100, funding=0.001, step=2 * engine.HOUR)
        self.assertEqual(a["funding"], self.check()["funding"])

    def test_invalid_inputs(self):
        for amount in (0, -1, 0.001, True, "nan", "inf", -float("inf"), {}, []):
            with self.assertRaises(ValueError):
                self.order("buy", amount)
        for leverage in (0, 101, 1.5, None, True):
            with self.assertRaises(ValueError):
                self.order("long", leverage=leverage)
        for price in (0, -100, "inf", [], "nan"):
            with self.assertRaises(ValueError):
                self.order("short", price=price)
        for symbol in ("X", "btc", None, []):
            with self.assertRaises(ValueError):
                self.submit("order", market="spot", side="buy", symbol=symbol,
                            amount=500, type="market")
        self.assertEqual(self.check()["cash"], 10000)

    def test_stale_invalid_book_freezes_automatic_and_manual_trades(self):
        self.order("buy", price=90)
        a = self.order("short", tp=90)
        self.now += 20_000
        for q in self.quotes.values():
            q.update(mark=85, bid=85, ask=85)
        engine.process(self.s, self.quotes, self.now)
        self.assertEqual(len(self.s["orders"]), 1)
        self.assertEqual(len(self.s["positions"]), 1)
        with self.assertRaises(ValueError):
            self.submit("close", id=a["positions"][0]["id"])
        for q in self.quotes.values():
            q.update(ts=self.now, bid=86)
        with self.assertRaises(ValueError):
            self.order("buy")
        self.set_price(85)
        b = self.check()
        self.assertEqual(b["positions"][0]["side"], "buy")
        self.assertEqual(b["history"][0]["reason"], "止盈平仓")
        self.assertEqual(len(b["orders"]), 0)


if __name__ == "__main__":
    unittest.main()
