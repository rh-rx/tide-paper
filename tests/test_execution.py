"""Deterministic V1.9 execution/ledger regressions. Quotes are entirely synthetic."""
import copy
import json
import unittest

import engine
import execution
import journal


class Execution(unittest.TestCase):
    def setUp(self):
        self.s = engine.new_account(dict(slippage=0, spotFee=.001, perpFee=.001))
        self.cfg = self.s["execution"] = execution.DEFAULTS.copy()
        self.t = 1_800_000_000_000 - 1
        self.q = self.quotes(100.)

    def quotes(self, value, units=10, symbol="BTC", **kwargs):
        return {
            market + ":" + symbol: dict(mark=value, bid=value, ask=value, liquidity=units,
                                       ts=self.t, **kwargs)
            for market in ("spot", "perp")
        }

    def check(self):
        a = engine.view(self.s, self.q, self.t)
        self.assertAlmostEqual(a["equity"], a["settings"]["capital"] + a["realized"] + a["unrealized"])
        self.assertAlmostEqual(a["fees"], sum(h["fee"] for h in a["history"]))
        self.assertAlmostEqual(a["realized"], sum(h["pnl"] for h in a["history"]))
        self.assertGreaterEqual(a["cash"], 0)
        self.assertFalse(any(p["qty"] <= 0 or p["margin"] < 0 for p in a["positions"]))
        self.assertFalse(any(o["qty"] <= 0 or o["reserved"] < 0 for o in a["orders"]))
        self.assertEqual(self.s, json.loads(json.dumps(self.s, allow_nan=False)))
        return a

    def trade(self, action, **req):
        engine.trade(self.s, self.q, self.t, dict(action=action, **req))
        return self.check()

    def order(self, side="long", amount=500, kind="market", symbol="BTC", **kw):
        market = "spot" if side in ("buy", "sell") else "perp"
        return self.trade("order", market=market, side=side, type=kind,
                          symbol=symbol, amount=amount, **kw)

    def tick(self, price=100, units=10, ms=1000, **kwargs):
        self.t += ms
        self.q = self.quotes(price, units, **kwargs)
        engine.process(self.s, self.q, self.t)
        return self.check()

    def step(self, opened, high, low, close, units=10, key="perp:BTC", rate=None):
        bar = [self.t+1, opened, high, low, close, units]
        self.t += 300_000
        engine.advance(self.s, {key:bar}, self.t, {key:rate})
        self.q = self.quotes(close, units)
        return self.check()

    def test_maker_rest_taker_cross_and_snapshot(self):
        self.cfg.update(perpMaker=.0002, spotMaker=0)
        queued = self.order(kind="limit", price=95, leverage=2, tp=105)
        self.assertAlmostEqual(queued["reserved"], 500.2)
        self.s["settings"]["perpFee"] = .05
        self.cfg["perpMaker"] = .03
        entry, = self.tick(95)["history"]
        self.assertEqual((entry["role"],entry["fee"]), ("maker",.2))
        exit_ = self.tick(105)["history"][0]
        self.assertEqual((exit_["role"],exit_["feeRate"]), ("taker",.001))
        self.assertEqual(self.order("buy", kind="limit", price=106)["history"][0]["role"], "taker")
        self.order("sell", 1, "limit", price=110)
        self.assertEqual(self.tick(112)["history"][0]["fee"], 0)

    def test_late_conditional_fee_refund_and_wait(self):
        self.cfg.update(perpMaker=.004, latencyMs=500)
        a = self.order(kind="stopLimit", triggerPrice=105, price=108)
        self.assertEqual(a["reserved"],502)
        self.assertAlmostEqual(self.tick(107,ms=300)["cash"],9498)
        # A pre-arrival quote cannot authorize the delayed order.
        engine.process(self.s, self.q, self.t+500)
        self.assertFalse(self.s["history"])
        b = self.tick(107)
        self.assertEqual(b["cash"],9499.5)
        self.assertEqual(b["history"][0]["role"],"taker")
        self.assertEqual(b["reserved"],0)
        self.assertTrue(self.trade("close", id=b["positions"][0]["id"])["orders"][0]["reduceId"])
        self.assertFalse(self.tick(108)["positions"])

    def test_conditions_both_directions_and_gap_through_limit(self):
        self.order("buy",kind="stop", triggerPrice=90)
        self.order(kind="stopLimit", triggerPrice=105, price=106)
        b = self.tick(110)
        self.assertEqual(sum(o["triggered"] for o in b["orders"]),1)
        self.assertFalse(b["history"])
        h, = self.tick(104)["history"]
        self.assertEqual((h["role"], h["price"]), ("maker",104))
        self.assertEqual(self.tick(90)["history"][0]["side"],"buy")

    def test_delayed_replay_does_not_use_prearrival_wick(self):
        self.cfg["latencyMs"] = 200
        self.order(kind="limit", price=96)
        a = self.step(100,102,92,101)
        self.assertFalse(a["history"])
        self.assertEqual(a["orders"][0]["feeRate"], .001)
        self.assertAlmostEqual(self.step(101,102,93,99)["history"][0]["price"],96)

    def test_partial_queue_shared_budget_restart_and_cancellation(self):
        self.cfg.update(partial=True, participation=.2, queuePct=.3, perpMaker=0)
        a = self.order(kind="limit", price=90)
        self.assertEqual(a["orders"][0]["queueAhead"],3)
        self.assertEqual(self.tick(90)["orders"][0]["queueAhead"],1)
        copy_before = copy.deepcopy(self.s)
        engine.process(self.s,self.q,self.t)
        self.assertEqual(copy_before,self.s)
        b = self.tick(90)
        self.assertAlmostEqual(b["positions"][0]["qty"],1)
        self.assertAlmostEqual(b["reserved"],410)
        self.assertAlmostEqual(b["orders"][0]["filledPct"],18)
        self.s = json.loads(json.dumps(self.s))
        b = self.tick(80)
        self.assertAlmostEqual(b["positions"][0]["qty"],3)
        self.assertAlmostEqual(b["positions"][0]["entry"],250/3)
        self.assertAlmostEqual(b["margin"], 250)
        b = self.trade("cancel",id=b["orders"][0]["id"])
        self.assertEqual(b["reserved"],0)
        self.assertEqual(b["cash"],9750)
        b = self.trade("close",id=b["positions"][0]["id"])
        self.assertTrue(b["orders"])
        self.assertAlmostEqual(self.tick(81)["positions"][0]["qty"],1)
        self.assertFalse(self.tick(82)["positions"])
        report = journal.review(self.s)
        self.assertFalse(report["unmatched"])
        self.assertEqual(len(report["groups"]),1)

    def test_shared_volume_pending_spot_sale_and_held_quantity(self):
        self.order("buy", amount=1000)
        self.cfg.update(partial=True, participation=.2)
        a = self.order("sell", amount=6)
        self.assertAlmostEqual(a["positions"][0]["available"],4)
        b = self.order("sell", amount=4)
        self.assertAlmostEqual(b["positions"][0]["available"],0)
        self.assertEqual(len(b["history"]),2)
        b = self.tick(120)
        self.assertAlmostEqual(b["positions"][0]["qty"],6)
        self.assertAlmostEqual(b["positions"][0]["available"],0)
        self.trade("cancel",id=b["orders"][0]["id"])
        b = self.tick(120)
        self.assertEqual(b["positions"][0]["qty"],4)
        self.assertFalse(b["orders"])

    def test_replay_volume_exhausted_only_once_per_bar(self):
        self.cfg.update(partial=True, participation=.2)
        self.order(kind="limit", price=98)
        a = self.step(99,109,90,95)
        self.assertAlmostEqual(a["positions"][0]["qty"],2)
        self.assertAlmostEqual(a["reserved"],(500-196)*1.001)
        self.assertEqual(len(a["history"]),1)
        engine.process(self.s,self.q,self.t)
        self.assertEqual(len(self.s["history"]),1)
        b = self.step(95,99,90,95)
        self.assertAlmostEqual(b["positions"][0]["qty"],4)
        self.assertAlmostEqual(b["orders"][0]["qty"]*98,b["orders"][0]["amount"])

    def test_dynamic_impact_liquidity_and_limit_cap(self):
        self.cfg.update(dynamic=True)
        self.tick(100,units=1)
        a = self.order(amount=400)
        self.assertAlmostEqual(a["history"][0]["slippage"],.004)
        self.assertAlmostEqual(a["history"][0]["price"],100.4)
        self.tick(100, units=4)
        b = self.order("short",amount=400)
        self.assertAlmostEqual(b["history"][0]["price"],99.8)
        self.assertEqual(self.order("buy",1000,"limit",price=100.01)["history"][0]["price"],100.01)
        self.assertEqual(execution.depth(dict(volume=288),100),1)
        self.assertEqual(execution.depth({},100),100)
        self.assertEqual(execution.slip(.001,True,1e8,10),.021)

    def test_trailing_high_watermark_does_not_loosen_and_survives_drag(self):
        a = self.order(trailing=.05, tp=130, sl=93, slLimit=92, tp1=120, tp1Pct=30)
        pid = a["positions"][0]["id"]
        self.assertEqual(self.tick(110)["positions"][0]["trailStop"],104.5)
        self.tick(107)
        p = self.trade("protect", id=pid, tp=135, sl=96)["positions"][0]
        self.assertEqual((p["trailStop"],p["slLimit"],p["tp1"]), (104.5,92,120))
        end = self.tick(104.5)
        self.assertEqual(end["history"][0]["reason"], "移动止损")
        self.assertFalse(end["positions"])
        self.order("short",trailing=.1)
        self.tick(90)
        self.assertEqual(self.tick(100)["history"][0]["reason"],"移动止损")

    def test_split_take_profit_gaps_close_two_lots_only_once(self):
        self.order(tp=120,tp1=110,tp1Pct=40)
        b = self.step(125,130,95,99)
        second, first, opened = b["history"]
        self.assertEqual(first["reason"],"分批止盈")
        self.assertAlmostEqual(first["qty"],opened["qty"]*.4)
        self.assertEqual(second["reason"],"止盈平仓")
        self.assertAlmostEqual(second["qty"],opened["qty"]*.6)
        self.assertFalse(journal.review(self.s)["unmatched"])
        self.assertFalse(b["positions"])

    def test_stop_limit_gap_waits_and_recovers(self):
        self.cfg.update(perpMaker=.0001)
        self.order(sl=95,slLimit=94)
        b = self.step(90,92,88,91)
        self.assertTrue(b["positions"][0]["slTriggered"])
        updated = self.trade("protect", id=b["positions"][0]["id"], tp=102, sl="95")
        self.assertTrue(updated["positions"][0]["slTriggered"])
        b = self.step(91,96,90,93)
        self.assertFalse(b["positions"])
        self.assertEqual(b["history"][0]["reason"],"止损限价")
        self.assertEqual(b["history"][0]["role"],"maker")
        self.assertGreaterEqual(b["history"][0]["price"],94)
        self.assertEqual(b["history"][0]["feeRate"],.0001)
        self.order("short",sl=98,slLimit=99)
        self.assertTrue(self.tick(102)["positions"][0]["slTriggered"])
        self.assertFalse(self.tick(99)["positions"])

    def test_trigger_wick_then_price_limit_reversal_and_ambiguity(self):
        self.order(kind="stopLimit",triggerPrice=105,price=99)
        b = self.step(100,110,95,100)
        # Only a post-trigger dip can fill. Never use a low before activation.
        if b["positions"]:
            self.assertEqual(b["history"][0]["role"],"maker")
            self.assertTrue(b["history"][0]["ambiguous"])
        else:
            self.assertTrue(b["orders"][0]["triggered"])
            self.assertFalse(b["history"])

    def test_cross_can_draw_free_cash_but_never_frozen_or_isolated_funds(self):
        self.order("buy", amount=1000, kind="limit", price=1)
        self.order("short", amount=1000)
        view = self.order(amount=4000,leverage=10,marginMode="cross")
        lot = view["positions"][1]
        threshold = (lot["entry"] - (lot["margin"]+view["cash"])/lot["qty"])/.994
        self.assertAlmostEqual(lot["liq"],threshold)
        self.assertEqual(len(self.tick(89)["positions"]),2)
        result = self.tick(50)
        self.assertEqual(len(result["positions"]),1)
        self.assertEqual(result["positions"][0]["side"],"short")
        self.assertEqual(result["margin"],1000)
        self.assertAlmostEqual(result["reserved"],1001)
        self.assertEqual(result["cash"],0)
        self.assertEqual(result["history"][0]["reason"],"强制平仓")

    def test_cross_replay_liquidation_and_shared_hedge(self):
        self.order(amount=4000,leverage=10,marginMode="cross")
        self.order("short", amount=3000,leverage=10,marginMode="cross")
        self.assertEqual(len(self.tick(75)["positions"]),2)
        self.assertFalse(self.step(75,82,.5,71)["positions"])
        self.assertEqual(len([h for h in self.s["history"] if h["reason"]=="强制平仓"]),2)

    def test_risk_locked_keeps_protection_but_freezes_open_orders(self):
        self.order(kind="limit",price=92)
        self.order(sl=95)
        self.s["riskLocked"] = True
        with self.assertRaises(ValueError):
            self.order()
        b = self.step(100,103,89,90)
        self.assertEqual(len(b["orders"]),1)
        self.assertFalse(b["positions"])
        self.assertEqual(b["history"][0]["reason"],"止损平仓")
        self.assertEqual(self.trade("cancel",id=b["orders"][0]["id"])["reserved"],0)

    def test_no_liquidity_is_not_free_volume(self):
        self.cfg.update(partial=True, participation=.1)
        self.tick(100,0)
        b = self.order(kind="market")
        self.assertEqual(len(b["orders"]),1)
        self.assertFalse(b["positions"])
        self.assertFalse(self.tick(99,0)["positions"])
        self.assertEqual(self.tick(98,10)["positions"][0]["qty"],1)

    def test_partial_entry_stops_growing_when_reduction_requested(self):
        self.cfg.update(partial=True, participation=.1)
        b = self.order(marginMode="cross")
        self.assertEqual(b["positions"][0]["qty"],1)
        self.cfg["latencyMs"] = 2_000
        reduction = self.trade("close", id=b["positions"][0]["id"])
        self.assertEqual(reduction["reserved"],0)
        self.assertEqual(reduction["orders"][0]["marginMode"],"cross")
        self.assertEqual(len(reduction["orders"]),1)
        self.assertEqual(self.tick(98)["positions"][0]["qty"],1)
        self.s["riskLocked"] = True
        self.assertFalse(self.tick(99)["positions"])

    def test_cross_funding_can_use_free_cash_without_creating_new_capital(self):
        self.order(amount=1000, marginMode="cross", leverage=5)
        b = self.step(100,100,100,100,rate=.3)
        self.assertEqual(b["funding"],-1500)
        self.assertEqual(b["margin"],0)
        self.assertEqual(b["cash"],8495)
        self.assertEqual(b["equity"],8495)
        self.assertAlmostEqual(self.trade("close", id=b["positions"][0]["id"])["cash"],8490)

    def test_explicit_replay_clock_and_minutes(self):
        self.cfg.update(latencyMs=500)
        self.order(sl=90)
        start = self.t+1
        bars = [[start,100,102,70,99,10]]
        bars.extend([[start + 60_000*i,99,101,98,100,10] for i in range(1,5)])
        self.t += 300_000
        engine.advance(self.s,{"perp:BTC":[start,100,102,70,100,50]}, self.t,
                       details={"perp:BTC":bars})
        self.q = self.quotes(100)
        b = self.check()
        self.assertEqual(len(b["history"]),1)
        self.assertEqual(b["history"][0]["ts"],start+59_999)
        self.assertAlmostEqual(b["positions"][0]["entry"],99*1.00005)

    def test_reject_invalid_advanced_prices_before_reserving_cash(self):
        for kw in (dict(kind="stop"),dict(kind="stopLimit",triggerPrice=85),
                   dict(kind="stop",triggerPrice=100), dict(marginMode="other"),
                   dict(sl=95,slLimit=96),dict(slLimit=97),dict(trailing=1.1),
                   dict(tp1=110),dict(tp1=110,tp1Pct=20,tp=109)):
            with self.assertRaises(ValueError):
                self.order(**kw)
            self.assertEqual(self.s["cash"],10000)


if __name__ == "__main__":
    unittest.main()
