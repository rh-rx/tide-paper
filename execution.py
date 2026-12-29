"""Optional local execution assumptions, independent of network and storage.

All quantities are in base coins. One tick/candle has one participation
budget shared by all orders for that instrument. Liquidity and queue
position are *estimates*, not historical order-book reconstruction.
"""
import math


DEFAULTS = dict(spotMaker=None, perpMaker=None, latencyMs=0, dynamic=False,
                partial=False, participation=.01, queuePct=0.0)


def settings(state):
    return {**DEFAULTS, **state.get("execution", {})}


def change(state):
    """Signal queue or protection changes even without a ledger fill."""
    state["executionRev"] = state.get("executionRev", 0) + 1


def depth(raw, mark):
    for key, divisor in (("liquidity", 1), ("volume", 288)):
        value = raw.get(key)
        if type(value) in (int, float) and 0 <= value <= 1e20 and (key == "liquidity" or value):
            return value / divisor
    return 10_000 / mark


def slip(base, dynamic, qty, liquidity):
    """Square-root price impact capped at two extra percentage points."""
    return base + (min(.02, .002 * math.sqrt(qty / max(liquidity, 1e-12))) if dynamic else 0)


def snapshot(state, market, now):
    cfg = settings(state)
    taker = state["settings"][market + "Fee"]
    maker = cfg[market + "Maker"]
    return dict(takerRate=taker, makerRate=taker if maker is None else maker,
                readyAt=now + cfg["latencyMs"], latencyMs=cfg["latencyMs"],
                dynamic=cfg["dynamic"], partial=cfg["partial"],
                participation=cfg["participation"], queuePct=cfg["queuePct"])


def activation(state, order, quote, clock):
    """Conditional orders become regular market/limit orders once triggered."""
    if state.get("riskLocked") and order["side"] != "sell" and not order.get("reduceId"):
        return False
    if order.get("latencyMs") and min(clock, quote["ts"]) < order["readyAt"]:
        return False
    if order.get("triggerPrice") is not None and not order["triggered"]:
        delta = quote["mark"] - order["triggerPrice"]
        if (delta < 0 and order["triggerAbove"]) or (delta > 0 and not order["triggerAbove"]):
            return False
        order["triggered"] = True
        change(state)
    return True


def rest(state, order, quote):
    if not order.get("resting"):
        order["resting"] = True
        order["feeRate"] = order.get("makerRate", order["feeRate"])
        order["queueAhead"] = quote["liquidity"] * order.get("queuePct", 0) if order.get("partial") else 0
        change(state)


def capacity(state, order, quote):
    """Reduce the simulated queue once per unit of observed volume."""
    if not order.get("partial"):
        return math.inf
    key = order["market"] + ":" + order["symbol"]
    used = state.get("liquidityUsed", {}).get(key)
    consumed = used["qty"] if used and used["ts"] == quote["ts"] else 0
    free = max(0., quote["liquidity"] * order["participation"] - consumed)
    if order.get("queueAhead") and free:
        part = min(free, order["queueAhead"])
        order["queueAhead"] -= part
        consume(state, order, quote, part)
        free -= part
        change(state)
    return free


def consume(state, order, quote, qty):
    if order.get("partial") and qty > 0:
        key = order["market"] + ":" + order["symbol"]
        meter = state.setdefault("liquidityUsed", {})
        old = meter.get(key)
        previous = old["qty"] if old and old["ts"] == quote["ts"] else 0
        meter[key] = dict(ts=quote["ts"], qty=previous + qty)


def slice_order(state, order, fraction):
    """Release only the filled fraction of the cash / coin reservation."""
    part = order.copy()
    if fraction >= 1 - 1e-12:
        state["orders"].remove(order)
        part["filledPct"] = 100.
    else:
        for field in ("amount", "qty", "reserved"):
            part[field] *= fraction
            order[field] -= part[field]
        order["filledPct"] = part["filledPct"] = 100 - (100 - order.get("filledPct", 0)) * (1 - fraction)
    return part


def cross(p):
    return p.get("marginMode") == "cross"


def _slope(p):
    return -p["qty"] if p["side"] == "short" else p["qty"]


def balance(p):
    """Cross margin less already-settled deficits financed by this lot."""
    return p["margin"] - p.get("pledged", 0.)


def buffer(state, maintenance, symbol=None):
    """Shared USD after maintenance/closing fees, and sensitivity to one mark.

    Spot assets, queued cash and isolated margin are ring-fenced. Opposing
    cross positions on the same symbol move with the same mark.
    """
    surplus = state["cash"]
    slope = 0.
    for p in state["positions"]:
        if not cross(p):
            continue
        provision = (maintenance + p["feeRate"]) * p["qty"]
        surplus += balance(p) + _slope(p) * (p["mark"] - p["entry"]) - provision * p["mark"]
        if p["symbol"] == symbol:
            slope += _slope(p) - provision
    return surplus, slope


def settle(state, p, fraction, net):
    """Settle a cross close without spending isolated or frozen funds.

    Own margin and free cash come first. Any deficit draws against positive
    equity of the other cross lots. Deduct the resulting pledge on their
    eventual release; it is not a second trade loss. A gap can exhaust the
    pool, never make cash negative.
    """
    released = balance(p) * fraction
    cash = state["cash"] + released + net
    if cash < 0:
        for other in state["positions"]:
            if p is other or not cross(other):
                continue
            backing = balance(other) + _slope(other) * (other["mark"] - other["entry"])
            payment = min(-cash, max(0, backing))
            if payment > 0:
                other["pledged"] = other.get("pledged", 0.) + payment
                cash += payment
            if cash >= 0:
                break
    state["cash"] = max(0., cash)
    if p.get("pledged"):
        p["pledged"] *= 1 - fraction
    return net - min(0., cash)
