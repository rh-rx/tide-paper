"""Offline regressions for the 5m replay engine and minute-level overrides."""
import json
from pathlib import Path
import unittest

import engine


STEP = 300_000
PERP = "perp:BTC"
SPOT = "spot:BTC"


def quote(now, price):
    return dict(ts=now, mark=price, ask=price * 1.00005, bid=price * .99995)


def bid(price):
    return price * .99995 * .9999


def ask(price):
    return price * 1.00005 * 1.0001


class CandleMatching(unittest.TestCase):
    def setUp(self):
        self.now = 1_800_000_000_000 - 1
        self.state = engine.new_account()
        self.state["model"] = "ohlc-v2"
        self.px = 100

    def order(self, side="long", amount=500, limit=None, **params):
        key = SPOT if side in ("buy", "sell") else PERP
        req = dict(action="order", symbol="BTC", market=key.split(":")[0],
                   side=side, amount=amount, type="market" if limit is None else "limit",
                   price=limit, **params)
        engine.trade(self.state, {key: quote(self.now, self.px)}, self.now, req)

    def step(self, o, h, l, c, *, key=PERP, detail=None, rate=None):
        bar = [self.now + 1, o, h, l, c, 10]
        details = {key: [[bar[0] + 60_000*i, *row, 2] for i, row in enumerate(detail)]} if detail else {}
        self.now += STEP
        self.px = c
        engine.advance(self.state, {key: bar}, self.now, {key: rate}, details)
        view = engine.view(self.state, {}, self.now)
        self.assertAlmostEqual(view["equity"], 10_000 + view["realized"] + view["unrealized"])
        self.assertAlmostEqual(view["fees"], sum(h["fee"] for h in view["history"]))
        self.assertAlmostEqual(view["equity"], view["curve"][-1][1])
        return view

    def test_real_bitcoin_candle_recovers_after_stop(self):
        bars = json.loads((Path(__file__).parents[1]/"replay.json").read_text("utf-8"))[PERP]
        self.px = bars[300][4]
        first = bars[301]
        self.now = first[0] - 1
        self.order(sl=46100)
        original = json.loads(json.dumps(self.state))
        result = self.step(*first[1:5])
        event, opening = result["history"]
        self.assertEqual(event["reason"], "止损平仓")
        self.assertAlmostEqual(event["price"], bid(46100))
        self.assertEqual(event["remainingQty"], 0)
        self.assertEqual(event["positionId"], opening["positionId"])
        self.assertFalse(event["ambiguous"])
        self.assertFalse(result["positions"])
        # Old replay sessions are intentionally still close-only.
        original["model"] = "close-v1"
        engine.process(original, {PERP: quote(self.now, first[4])}, self.now)
        self.assertEqual(len(original["positions"]), 1)
        # Neither another click nor a fresh position can consume the same wick twice.
        self.order(sl=46100)
        before = json.loads(json.dumps(self.state))
        engine.advance(self.state, {PERP: first}, self.now)
        self.assertEqual(self.state, before)

    def test_bitcoin_double_touch_and_alternative(self):
        self.px = 46227
        self.order(sl=46100, tp=46300)
        a = self.step(46227, 46335, 46021, 46129)
        fill = a["history"][0]
        self.assertTrue(fill["ambiguous"])
        self.assertIn("顺序不确定", fill["trigger"])
        self.assertEqual((fill["path"], fill["reason"]), ("先低后高", "止损平仓"))
        alt = fill["alternative"]
        self.assertEqual(alt["reason"], "止盈平仓")
        self.assertAlmostEqual(alt["price"], bid(46300))
        self.assertGreater(alt["equity"], a["equity"])
        self.assertAlmostEqual(alt["equity"] - a["equity"], alt["pnl"] - fill["pnl"])

    def test_one_coherent_path_for_offsetting_lots(self):
        self.order(amount=1000, sl=95, tp=105)
        self.order("short", amount=100, sl=105, tp=95)
        a = self.step(100, 110, 90, 100)
        exits = a["history"][:2]
        self.assertEqual({h["path"] for h in exits}, {"先低后高"})
        self.assertEqual({h["reason"] for h in exits}, {"止损平仓", "止盈平仓"})
        self.assertTrue(all(h["ambiguous"] for h in exits))
        self.assertTrue(all(h["alternative"]["equity"] > a["equity"] for h in exits))
        self.assertEqual(len(a["history"]), 4)

    def test_stop_before_liquidation_and_gap_through_both(self):
        self.order(leverage=10, sl=95)
        a = self.step(100, 102, 70, 99)
        self.assertEqual(a["history"][0]["reason"], "止损平仓")
        self.assertAlmostEqual(a["history"][0]["price"], bid(95))
        self.order(leverage=10, sl=95)
        b = self.step(70, 105, 69, 100)
        self.assertEqual(b["history"][0]["reason"], "强制平仓")
        self.assertAlmostEqual(b["history"][0]["price"], bid(70))
        self.assertIn("开盘", b["history"][0]["trigger"])
        self.assertEqual(b["history"][0]["pnl"], -500)

    def test_short_gap_and_liquidation_crossing(self):
        self.order("short", sl=105, tp=80)
        a = self.step(108, 110, 70, 100)
        self.assertFalse(a["history"][0]["ambiguous"])
        self.assertAlmostEqual(a["history"][0]["price"], ask(108))
        self.order("short", leverage=10)
        liq = engine.view(self.state, {}, self.now)["positions"][0]["liq"]
        b = self.step(100, 115, 99, 100)
        self.assertEqual(b["history"][0]["reason"], "强制平仓")
        self.assertAlmostEqual(b["history"][0]["price"], ask(liq))

    def test_simulated_bid_ask_and_limit_cap(self):
        self.order("buy", limit=95)
        self.assertEqual(len(self.step(100, 101, 95, 99, key=SPOT)["orders"]), 1)
        a = self.step(99, 101, 94, 98, key=SPOT)
        self.assertEqual(a["history"][0]["price"], 95)
        self.order("sell", amount=1, limit=110)
        self.assertEqual(len(self.step(99, 110, 94, 98, key=SPOT)["orders"]), 1)
        b = self.step(120, 128, 89, 105, key=SPOT)
        self.assertAlmostEqual(b["history"][0]["price"], bid(120))
        self.assertEqual(b["history"][0]["positionId"], a["positions"][0]["id"])

    def test_new_limit_protection_only_runs_after_entry(self):
        self.order(limit=97, sl=90, tp=105)
        a = self.step(100, 110, 95, 98)
        # The high may have happened before the buy. Lower final equity wins.
        self.assertEqual(len(a["positions"]), 1)
        opening, = a["history"]
        self.assertTrue(opening["ambiguous"])
        self.assertEqual(opening["alternative"]["reason"], "止盈平仓")
        self.assertEqual(opening["path"], "先高后低")
        self.assertEqual(opening["price"], 97)
        self.assertFalse(self.step(98, 106, 97, 99)["positions"])

    def test_new_limit_can_stop_within_one_leg(self):
        self.order("short", limit=101, sl=105)
        self.state["settings"].update(perpFee=0, slippage=0)
        a = self.step(100, 110, 97, 99)
        exit_, entry = a["history"]
        self.assertEqual(exit_["reason"], "止损平仓")
        self.assertAlmostEqual(exit_["price"], ask(105))
        self.assertEqual(entry["price"], 101)
        for row in (exit_, entry):
            self.assertEqual(row["feeRate"], .0005)
            self.assertEqual(row["slippage"], .0001)
            self.assertEqual(row["model"], "ohlc-v2")
            self.assertFalse(row["ambiguous"])

    def test_minute_bars_disambiguate_earlier_take_profit(self):
        self.order(sl=95, tp=105)
        rows = [(100, 102, 99, 101), (101, 108, 101, 107), (107, 108, 90, 90),
                (90, 100, 90, 99), (99, 100, 98, 99)]
        a = self.step(100, 108, 90, 99, detail=rows)
        event = a["history"][0]
        self.assertEqual(event["reason"], "止盈平仓")
        self.assertIn("1 分钟", event["trigger"])
        self.assertEqual(event["ts"], self.now - 180000)
        self.assertFalse(event["ambiguous"])

    def test_invalid_or_future_candle_cannot_settle_funding_or_change_wallet(self):
        self.order(sl=95, tp=105)
        before = json.loads(json.dumps(self.state))
        end = self.now + STEP
        for bar in ([self.now+1, 100, 110, 90, float("nan"), 100],
                    [self.now+1, 100, 90, 89, 90, 100],
                    [end+1, 100, 110, 90, 100, 100]):
            with self.assertRaises(ValueError):
                engine.advance(self.state, {PERP:bar}, end, {PERP:.001})
            self.assertEqual(self.state, before)

    def test_open_entry_can_hit_stop_but_does_not_pay_backdated_funding(self):
        self.now += 1
        self.order(sl=95)
        self.now -= 1
        result = self.step(100, 101, 91, 97, rate=.001)
        self.assertEqual([r["reason"] for r in result["history"]], ["止损平仓", "开多"])
        self.assertEqual(result["funding"], 0)

    def test_two_symbols_independent_and_json_restart_is_identical(self):
        self.order(sl=95, tp=105)
        eth = "perp:ETH"
        engine.trade(self.state, {eth: quote(self.now, 100)}, self.now, dict(
            action="order", market="perp", symbol="ETH", type="market", side="short",
            sl=105, tp=95, amount=100))
        bars = {k:[self.now+1, 100, 110, 90, 99, 10] for k in (eth, PERP)}
        copy = json.loads(json.dumps(self.state))
        engine.advance(self.state, bars, self.now + STEP)
        engine.advance(copy, dict(reversed(bars.items())), self.now + STEP)
        self.assertEqual(copy, self.state)
        events = self.state["history"][-2:]
        self.assertEqual({h["reason"] for h in events}, {"止损平仓"})
        self.assertEqual({h["path"] for h in events}, {"先低后高", "先高后低"})
        for event in events:
            alt = event["alternative"]
            self.assertAlmostEqual(alt["equity"], self.state["cash"] + alt["pnl"] - event["pnl"])

    def test_funding_settled_only_for_existing_lots_once(self):
        self.order(amount=1000)
        self.order("short", amount=100, limit=101)
        a = self.step(105, 108, 100, 101, rate=.001)
        events = [h for h in a["history"] if h["reason"] == "资金费"]
        self.assertEqual(len(events), 1)
        event = events[0]
        self.assertEqual(event["ts"], self.now-STEP+1)
        self.assertAlmostEqual(event["pnl"], -1000/ask(100)*105*.001)
        self.assertEqual(event["fee"], 0)
        before = json.loads(json.dumps(self.state))
        engine.advance(self.state, {PERP:[event["ts"],105,108,100,101,0]}, self.now, {PERP:.001})
        self.assertEqual(self.state, before)
        self.assertEqual(self.step(101, 105, 99, 102)["funding"], event["pnl"])

    def test_strategy_spot_brackets_and_no_cross_market_fills(self):
        self.order("buy")
        self.state["positions"][0].update(tp=110, sl=90)
        self.order("long", sl=95)
        self.step(100, 115, 98, 105, key=SPOT)
        self.assertEqual(self.state["history"][-1]["reason"], "止盈平仓")
        self.assertEqual(self.state["history"][-1]["market"], "spot")
        self.assertEqual(self.state["positions"][0]["market"], "perp")
        self.assertEqual(self.state["positions"][0]["mark"], 100)


if __name__ == "__main__":
    unittest.main()
