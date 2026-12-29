"""Paired, single-instrument experiments on independent scratch accounts.

Both rules enter at identical opens. Signals see completed bars only, and a
candidate is skipped for both if either leg has capital tied up. Validation
starts cold, with neither trades nor indicator history from practice.
"""
import math
from itertools import zip_longest

import engine


STEP = 300_000


def _number(value, label, minimum, maximum, integer=False):
    if (type(value) not in (float, int) or not minimum <= value <= maximum
            or (integer and int(value) != value)):
        unit = "的整数" if integer else ""
        raise ValueError(f"{label}须为 {minimum} 至 {maximum}{unit}")
    return int(value) if integer else float(value)


def _rules(values):
    if not isinstance(values, list) or len(values) != 2:
        raise ValueError("请选择两组退出规则")
    for item in values:
        if not isinstance(item, dict):
            raise ValueError("退出规则格式无效")
        take = _number(item.get("take"), "止盈百分比", 0, 99)
        stop = _number(item.get("stop"), "止损百分比", 0, 99)
        hold = _number(item.get("hold"), "持有根数", 0, 30000, True)
        if not (take or stop or hold):
            raise ValueError("每组至少启用一个退出条件")
        yield take / 100, stop / 100, hold


def _signal(rows, i, method, period, sign):
    """Decide at the close preceding i. Never inspect bar i or later."""
    if method == "periodic":
        return (i - 1) % period == 0
    if i <= period:
        return False
    prior = rows[i - period - 1:i - 1]
    last = rows[i - 1][4]
    if method == "breakout":
        if sign == 1:
            return last > max(row[2] for row in prior)
        return last < min(row[3] for row in prior)
    old_sum = math.fsum(row[4] for row in prior)
    new_sum = old_sum - prior[0][4] + last
    return (sign * (prior[-1][4] - old_sum / period) <= 0
            and sign * (last - new_sum / period) > 0)


def _quote(key, ts, px):
    return {key: dict(ts=ts, last=px, mark=px, bid=px * .99995, ask=px * 1.00005)}


def _enter(state, rule, order, key, row):
    ts, px = row[:2]
    take, stop, _ = rule
    sign = -1 if order["side"] == "short" else 1
    entry = px * (1 + sign * .00005) * (1 + sign * state["settings"]["slippage"])
    levels = dict(tp=entry * (1 + sign * take) if take else None,
                  sl=entry * (1 - sign * stop) if stop else None)
    # Spot protection is local to this experiment, not a venue order.
    spot = order["market"] == "spot"
    request = order if spot else dict(order, **levels)
    engine.trade(state, _quote(key, ts, px), ts, request)
    if spot:
        state["positions"][0].update(levels)


def _advance(state, key, row, hold, age, funding, details):
    if not state["positions"]:
        return
    ts, _, _, _, close = row[:5]
    end = ts + STEP - 1
    engine.advance(state, {key: row}, end,
                   {key: funding[ts]} if ts in funding and age > 1 else None,
                   {key: details[ts]} if ts in details else None)
    if hold and age >= hold and state["positions"]:
        position = state["positions"][0]
        engine.trade(state, _quote(key, end, close), end, dict(action="close", id=position["id"]))
        state["history"][-1].update(reason="到期退出", trigger=f"持有满 {hold} 根，按收盘报价退出")


def _equity(state, mark):
    # No reservations, one position at most. Avoid copying the entire trade
    # history via engine.view for every single candle in a long experiment.
    total = state["settings"]["capital"] + state["realized"]
    if state["positions"]:
        p = state["positions"][0]
        sign = -1 if p["side"] == "short" else 1
        total += sign * (mark - p["entry"]) * p["qty"]
    return total


def _report(state, curve, mark):
    peak = curve[0]
    drawdown = 0.
    for value in curve:
        peak = max(peak, value)
        drawdown = max(drawdown, 100 * (peak - value) / peak)
    history = []
    fills = 0
    for event in state["history"]:
        fields = ("ts", "reason", "price", "qty", "fee", "pnl", "ambiguous",
                  "trigger", "alternative", "feeRate", "slippage", "model")
        history.append({k: event[k] for k in fields if k in event})
        fills += event["reason"] != "资金费"
    net = curve[-1] - curve[0]
    return dict(equity=curve[-1], net=net, returnPct=100 * net / curve[0],
                drawdown=drawdown, fees=state["fees"], funding=state["funding"],
                fills=fills, rounds=fills // 2, uncertain=sum(bool(h.get("ambiguous")) for h in history),
                open=bool(state["positions"]), unrealized=net - state["realized"],
                mark=mark, history=history, curve=curve)


def _first_difference(a, b):
    fields = ("ts", "reason", "price", "qty", "fee", "pnl", "ambiguous")
    for index, (left, right) in enumerate(zip_longest(a, b)):
        if not left or not right or any(left.get(f) != right.get(f) for f in fields):
            return index
    return None


def run(req, rows, funding, details, settings):
    """Evaluate the requested slice only. No persistent wallet is involved."""
    phase = req.get("phase", "practice")
    market, symbol = req.get("market"), req.get("symbol")
    signal, direction = req.get("signal"), req.get("direction", "long")
    if phase not in ("practice", "validation"):
        raise ValueError("请选择练习段或验证段")
    if market not in ("spot", "perp") or symbol not in engine.SYMBOLS:
        raise ValueError("交易品种无效")
    if signal not in ("periodic", "cross", "breakout"):
        raise ValueError("入场信号无效")
    if direction not in ("long", "short") or (direction == "short" and market == "spot"):
        raise ValueError("方向无效，现货仅支持买入")
    if not 30 <= len(rows) <= 30_000:
        raise ValueError("对照样本应包含 30 至 30,000 根五分钟 K 线")
    split = _number(req.get("split", 70), "练习段占比", 50, 90, True)
    boundary = len(rows) * split // 100
    rows = rows[:boundary] if phase == "practice" else rows[boundary:]
    period = _number(req.get("period"), "入场周期", 2, 288, True)
    amount = _number(req.get("amount"), "入场名义金额", .01, 1e10)
    leverage = _number(req.get("leverage", 1), "杠杆", 1, 100 if market == "perp" else 1, True)
    cost = amount * (1 / leverage + settings[market + "Fee"])
    if amount / leverage < .01 or cost > settings["capital"] * (1 + 1e-12):
        raise ValueError("请预留手续费并确保每笔投入至少 0.01 美元保证金或现货本金")
    rules = list(_rules(req.get("rules")))
    key = market + ":" + symbol
    funding = (funding or {}) if market == "perp" else {}
    details = details or {}
    order = dict(action="order", market=market, symbol=symbol, type="market",
                 side="buy" if market == "spot" else direction, leverage=leverage,
                 amount=amount / leverage)
    states = [engine.new_account(settings) for _ in rules]
    for state in states:
        state["model"] = "ohlc-v2"
    curves = [[settings["capital"]] for _ in rules]
    candidates = entries = busy = insufficient = 0
    entered = 0
    for i, row in enumerate(rows):
        if i > 0 and _signal(rows, i, signal, period, 1 if direction == "long" else -1):
            candidates += 1
            if any(s["positions"] for s in states):
                busy += 1
            elif any(cost > s["cash"] * (1 + 1e-12) for s in states):
                insufficient += 1
            else:
                for state, rule in zip(states, rules):
                    _enter(state, rule, order, key, row)
                entered = i
                entries += 1
        for state, rule, curve in zip(states, rules, curves):
            _advance(state, key, row, rule[2], i - entered + 1, funding, details)
            curve.append(_equity(state, row[4]))
    legs = [_report(state, curve, rows[-1][4]) for state, curve in zip(states, curves)]
    return {phase: dict(
        start=rows[0][0], end=rows[-1][0]+STEP-1, count=len(rows), candidates=candidates,
        entries=entries, busy=busy, insufficient=insufficient, legs=legs,
        fundingEvents=sum(row[0] in funding for row in rows),
        detailBars=sum(row[0] in details for row in rows),
        firstDifference=_first_difference(legs[0]["history"], legs[1]["history"]))}
