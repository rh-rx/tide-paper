"""Tide's local-only paper ledger. No network, storage, or real order routing.

The caller owns transaction boundaries. Pass a private copy of the account
to trade() and commit it only if the operation succeeds. All times are UTC
epoch milliseconds. Monetary values and linear contract margins are USD.
"""
import math

import journal
import execution
import risk


SYMBOLS = ("BTC", "ETH", "SOL", "DOGE")
SPOT_FEE = 0.001
PERP_FEE = 0.0005
MAINTENANCE = 0.005
SLIPPAGE = 0.0001
DEFAULT_SETTINGS = dict(capital=10_000.0, spotFee=SPOT_FEE, perpFee=PERP_FEE,
                        slippage=SLIPPAGE)
STALE_MS = 15_000
HOUR = 3_600_000
HALF_SPREAD = .00005


def new_account(settings=None):
    settings = {**DEFAULT_SETTINGS, **(settings or {})}
    return dict(settings=settings, cash=settings["capital"], fees=0.0, realized=0.0, funding=0.0,
                positions=[], orders=[], history=[], curve=[], seq=0)


def ensure_settings(state):
    """Migrate old ledgers without changing cash, reservations or past trades."""
    settings = state.setdefault("settings", {})
    for key, default in DEFAULT_SETTINGS.items():
        settings.setdefault(key, default)
    for order in state["orders"]:
        order.setdefault("feeRate", settings[order["market"] + "Fee"])
        order.setdefault("slippage", settings["slippage"])
    for p in state["positions"]:
        if p["market"] == "perp":
            p.setdefault("feeRate", settings["perpFee"])
            p.setdefault("slippage", settings["slippage"])


def _id(state):
    state["seq"] += 1
    return str(state["seq"])


def _number(value, name, low=1e-12, high=1e12):
    try:
        if isinstance(value, bool):
            raise ValueError
        value = float(value)
        if not math.isfinite(value) or not low <= value <= high:
            raise ValueError
        return value
    except (ValueError, TypeError, OverflowError):
        raise ValueError(f"{name}无效，请检查输入") from None


def _quote(quotes, item, now):
    """An invalid, stale, or crossed book cannot authorize a fill."""
    raw = quotes.get(item["market"] + ":" + item["symbol"])
    if not isinstance(raw, dict):
        return None
    try:
        ts = int(_number(raw.get("ts"), "", 0, 1e16))
        bid = _number(raw.get("bid"), "")
        ask = _number(raw.get("ask"), "")
        mark = _number(raw.get("mark") or raw.get("last"), "")
        if bid > ask or not -1000 <= now - ts <= STALE_MS:
            return None
    except ValueError:
        return None
    try:
        funding = _number(raw.get("funding"), "", -1, 1)
    except ValueError:
        funding = 0.0
    return dict(bid=bid, ask=ask, mark=mark, ts=ts, funding=funding,
                liquidity=execution.depth(raw, mark))


def _require_quote(quotes, item, now):
    quote = _quote(quotes, item, now)
    if not quote:
        raise ValueError("暂无有效报价，请等待行情恢复后重试")
    return quote


def _position(state, ident):
    item = next((p for p in state["positions"] if p["id"] == str(ident)), None)
    if item is None:
        raise ValueError("该持仓已关闭或不存在")
    return item


def _spot(state, symbol):
    return next((p for p in state["positions"]
                 if p["market"] == "spot" and p["symbol"] == symbol), None)


def _held(state, symbol):
    return math.fsum(o["qty"] for o in state["orders"]
                     if o["side"] == "sell" and o["symbol"] == symbol)


def _available(state, symbol):
    position = _spot(state, symbol)
    return max(0.0, position["qty"] - _held(state, symbol)) if position else 0.0


def _direction(p):
    return -1 if p["side"] == "short" else 1


def _liquidation(p, state=None):
    if state is not None and execution.cross(p):
        surplus, slope = execution.buffer(state, MAINTENANCE, p["symbol"])
        if surplus <= 0:
            return p["mark"]
        return max(0., p["mark"] - surplus / slope) if slope else 0.
    # Solve margin + unrealized = current notional * (maintenance + close fee).
    sign = _direction(p)
    return max(0.0, (p["entry"] - sign * p["margin"] / p["qty"])
               / (1 - sign * (MAINTENANCE + p["feeRate"])))


def _brackets(req, side, reference):
    def optional(key, name):
        value = req.get(key)
        if value is None or value == "":
            return None
        return _number(value, name, 0) or None

    tp, sl = optional("tp", "止盈价"), optional("sl", "止损价")
    if side not in ("long", "short"):
        if tp or sl:
            raise ValueError("当前仅永续合约支持止盈止损")
    elif side == "long":
        if (tp and tp <= reference) or (sl and sl >= reference):
            raise ValueError("多仓止盈须高于参考价，止损须低于参考价")
    elif (tp and tp >= reference) or (sl and sl <= reference):
        raise ValueError("空仓止盈须低于参考价，止损须高于参考价")
    return tp, sl


def _protection(req, side, reference, previous=None):
    """Validate bracket edits atomically. A dragged line only edits its own price."""
    old = previous or {}
    payload = {**old, **req}
    # A stop-limit that has fired yet cannot sell/buy after a gap may be
    # on the other side of the mark. Let the user edit its sibling TP.
    pending = (old.get("slTriggered") and payload.get("sl") not in (None,"")
               and _number(payload["sl"], "止损价", 0) == old.get("sl"))
    tp, sl = _brackets(dict(payload, sl=None) if pending else payload, side, reference)
    if pending:
        sl = old["sl"]

    def optional(key, label, low=1e-12, high=1e12):
        value = payload.get(key)
        if value in (None, ""):
            return None
        return _number(value, label, low, high)

    limit = optional("slLimit", "止损委托限价") if sl or "slLimit" in req else None
    trail = optional("trailing", "移动止损幅度", .000001, .999999)
    first = optional("tp1", "首档止盈价")
    pct = optional("tp1Pct", "首档平仓比例", 1, 99) if first else None
    sign = -1 if side == "short" else 1
    if side not in ("long", "short") and (limit or trail or first):
        raise ValueError("高级保护委托仅支持永续合约")
    if limit and (not sl or sign * (limit-sl) > 0):
        raise ValueError("请设置止损价，多仓委托限价不得高于止损价，空仓不得低于止损价")
    if first and (not pct or sign * (first-reference) <= 0 or (tp and sign * (tp-first) <= 0)):
        raise ValueError("请填写首档平仓比例，首档止盈价须在参考价与最终止盈价之间")
    keep_stop = trail and trail == old.get("trailing")
    return dict(tp=tp, sl=sl, slLimit=limit, trailing=trail, tp1=first, tp1Pct=pct,
                trailStop=old.get("trailStop") if keep_stop else None,
                slTriggered=bool(limit and pending))


def _price(quote, buy, slippage, limit=None):
    """Bound adverse slippage by the order's limit price."""
    book = quote["ask" if buy else "bid"]
    price = book * (1 + slippage if buy else 1 - slippage)
    if limit is None:
        return price
    if buy:
        return min(limit, price) if book <= limit else None
    return max(limit, price) if book >= limit else None


def _record(state, item, now, reason, qty, price, fee, net, *, trigger=None,
            position=None, remaining=None, **metadata):
    p = item if position is None else position
    funding = reason == "资金费"
    state["fees"] += fee
    state["realized"] += net
    state["history"].append(dict(
        id=_id(state), ts=now, market=item["market"], symbol=item["symbol"],
        side=item["side"], reason=reason, price=price, qty=qty, fee=fee, pnl=net,
        positionId=p["id"], leverage=p["leverage"], entry=p["entry"],
        tp=p["tp"], sl=p["sl"], remainingQty=p["qty"] if remaining is None else remaining,
        feeRate=0.0 if funding else item["feeRate"], slippage=0.0 if funding else item["slippage"],
        model=state.get("model", "live"), trigger=trigger or reason, ambiguous=False,
        marginMode=p.get("marginMode"), role=None if funding else item.get("role", "taker"),
        baseSlippage=item.get("baseSlippage", item.get("slippage", 0.)),
        **metadata))
    risk.after_fill(state, now)


def _sell(state, symbol, qty, price, now, fee_rate, slippage, *,
          reason="卖出", trigger=None, order_id=None, order=None):
    p = _spot(state, symbol)
    if not p:
        raise ValueError("现货持仓不足")
    # Subtracting a large sale from a large position can lose precision in a
    # tiny remaining reservation. Preserve the reserved quantity explicitly.
    held = _held(state, symbol)
    available = max(0.0, p["qty"] - held)
    sell_all = qty >= available or math.isclose(qty, available, rel_tol=1e-14,
                                               abs_tol=4 * math.ulp(p["qty"]))
    if sell_all:
        qty = available
    fee = qty * price * fee_rate
    state["cash"] += qty * price - fee
    p["qty"] = held if sell_all else p["qty"] - qty
    if p["qty"] <= 0:
        _cancel_related(state, p["id"], True)
        state["positions"].remove(p)
    _record(state, dict(p, side="sell", feeRate=fee_rate, slippage=slippage,
                        role=(order or {}).get("role", "taker"),
                        baseSlippage=(order or {}).get("baseSlippage", slippage)),
            now, reason, qty, price, fee, qty * (price - p["entry"]) - fee,
            trigger=trigger or "手动卖出", orderId=order_id)


def _fill(state, o, price, quote, now, trigger=None):
    """The order's USD budget (or coin quantity on sale) is already held."""
    side = o["side"]
    trigger = trigger or ("限价成交" if o["price"] is not None else "市价成交")
    if side == "sell":
        _sell(state, o["symbol"], o["qty"], price, now, o["feeRate"], o["slippage"],
              trigger=trigger, order_id=o["id"], order=o)
        return
    notional = o["amount"] * o["leverage"]
    qty = notional / price
    fee = notional * o["feeRate"]
    p = (_spot(state, o["symbol"]) if side == "buy" else
         next((lot for lot in state["positions"] if lot["id"] == o["id"]), None))
    if p:
        p["entry"] = (p["qty"] * p["entry"] + notional) / (p["qty"] + qty)
        p["qty"] += qty
        if side != "buy":
            p["margin"] += o["amount"]
        p["mark"] = quote["mark"]
    else:
        p = dict(
            id=o["id"], market=o["market"], symbol=o["symbol"], side=side,
            qty=qty, entry=price, mark=quote["mark"], leverage=o["leverage"],
            margin=0.0 if side == "buy" else o["amount"], tp=o["tp"], sl=o["sl"],
            ts=now, observed=now)
        if o["market"] == "perp":
            # Keep the original liquidation threshold and exit costs on open lots.
            p.update(feeRate=o.get("takerRate", o["feeRate"]), slippage=o.get("baseSlippage",o["slippage"]),
                     makerRate=o.get("makerRate", o["feeRate"]), dynamic=o.get("dynamic",False),
                     marginMode=o.get("marginMode","isolated"))
            for key in ("trailing","trailStop","slLimit","slTriggered","tp1","tp1Pct"):
                p[key] = o.get(key)
        state["positions"].append(p)
    reason = {"buy": "买入", "long": "开多", "short": "开空"}[side]
    _record(state, o, now, reason, qty, price, fee, -fee, position=p,
            plan=o.get("plan"), orderId=o["id"], trigger=trigger)


def _order(state, quotes, now, req):
    market, symbol, side = req.get("market"), req.get("symbol"), req.get("side")
    kind = req.get("type")
    if symbol not in SYMBOLS or market not in ("spot", "perp"):
        raise ValueError("不支持该交易品种")
    if side not in (("buy", "sell") if market == "spot" else ("long", "short")):
        raise ValueError("交易方向无效")
    if kind not in ("market", "limit", "stop", "stopLimit"):
        raise ValueError("请选择有效的委托类型")
    if state.get("riskLocked") and side != "sell":
        raise ValueError("当前风险限制已触发，仅允许减仓或撤单")
    quote = _require_quote(quotes, req, now)
    leverage = 1
    if market == "perp":
        leverage = _number(req.get("leverage", 1), "杠杆倍数", 1, 100)
        if not leverage.is_integer():
            raise ValueError("杠杆倍数须为 1 至 100 的整数")
        leverage = int(leverage)
    sell = side == "sell"
    amount = _number(req.get("amount"), "卖出数量" if sell else "金额（最低 0.01 美元）",
                     1e-12 if sell else 0.01)
    mode = req.get("marginMode", "isolated")
    if mode not in ("isolated", "cross") or (mode == "cross" and market != "perp"):
        raise ValueError("请选择有效的保证金模式")
    limit = _number(req.get("price"), "限价") if kind in ("limit", "stopLimit") else None
    stop = _number(req.get("triggerPrice"), "触发价") if kind in ("stop","stopLimit") else None
    if stop == quote["mark"]:
        raise ValueError("触发价不能等于当前标记价")
    costs = execution.snapshot(state, market, now)
    slippage = state["settings"]["slippage"]
    buy = side in ("buy", "long")
    book = quote["ask" if buy else "bid"]
    estimate = amount if sell else amount * leverage / book
    if costs["partial"]:
        estimate = min(estimate, quote["liquidity"] * costs["participation"])
    estimate_slip = execution.slip(slippage, costs["dynamic"], estimate, quote["liquidity"])
    price = _price(quote, buy, estimate_slip, limit)
    reference = (limit or stop) if stop else (price or limit)
    protection = _protection(req, side, reference)
    # Reserve the higher fee when either role is possible on future arrival.
    fee_rate = costs["takerRate"]
    if limit is not None:
        if stop or costs["latencyMs"] or (price and costs["partial"]):
            fee_rate = max(fee_rate, costs["makerRate"])
        elif price is None:
            fee_rate = costs["makerRate"]
    plan = journal.prepare(state, req, now)
    plan.update(limit=limit, feeRate=fee_rate, marginMode=mode, triggerPrice=stop,
                type=kind, trailing=protection["trailing"], tp1=protection["tp1"],
                tp1Pct=protection["tp1Pct"], slLimit=protection["slLimit"])
    reserved = 0.0
    if sell:
        available = _available(state, symbol)
        if amount > available * (1 + 1e-12):
            raise ValueError("可卖数量不足，请检查现货持仓及挂单")
        amount = min(available, amount)
    else:
        factor = 1 + fee_rate * leverage
        if amount * factor > state["cash"] * (1 + 1e-12):
            raise ValueError("可用余额不足，请预留手续费")
        amount = min(amount, state["cash"] / factor)
        reserved = min(state["cash"], amount * factor)
        state["cash"] -= reserved
    order = dict(id=_id(state), market=market, symbol=symbol, side=side, ts=now,
                 feeRate=fee_rate, slippage=slippage, plan=plan, type=kind, filledPct=0.,
                 leverage=leverage, price=limit, reserved=reserved, marginMode=mode,
                 triggerPrice=stop, triggerAbove=bool(stop and stop > quote["mark"]),
                 triggered=not stop, amount=amount, qty=amount if sell else amount * leverage / reference,
                 **costs, **protection)
    state["orders"].append(order)
    _attempt(state, order, quote, now)
    if order not in state["orders"]:
        return "模拟订单已成交"
    if order["filledPct"]:
        return "已部分成交，剩余数量继续等待"
    if stop:
        return "条件委托已提交"
    if costs["latencyMs"]:
        return "委托已进入模拟延迟队列"
    return "限价委托已提交" if limit else "市价委托等待流动性"


def _attempt(state, order, quote, now, label="", clock=None):
    """Try a single arrival. Consume this quote's remaining shared liquidity."""
    if not execution.activation(state, order, quote, now if clock is None else clock):
        return
    reduce = order.get("reduceId")
    buy = order["side"] == "short" if reduce else order["side"] in ("buy", "long")
    limit = order["price"]
    book = quote["ask" if buy else "bid"]
    if limit and ((buy and book > limit) or (not buy and book < limit)):
        # Avoid one-ULP drift after inverting the simulated half-spread.
        if not label or quote["mark"] != _limit_mark(order):
            execution.rest(state, order, quote)
            return
        book = limit
    room = execution.capacity(state, order, quote)
    if room <= 0:
        if limit:
            execution.rest(state, order, quote)
        return
    units = order["side"] == "sell" or reduce
    wanted = order["qty"] if units else order["amount"] * order["leverage"] / book
    slip = execution.slip(order["slippage"], order.get("dynamic"), min(room,wanted), quote["liquidity"])
    price = _price(quote, buy, slip, limit) or limit
    if label and limit and quote["mark"] == _limit_mark(order):
        price = limit
    needed = order["qty"] if units else order["amount"] * order["leverage"] / price
    portion = min(1., room / needed)
    if portion < 1e-14:
        return
    execution.consume(state, order, quote, min(room, needed))
    part = execution.slice_order(state, order, portion)
    maker = bool(part.get("resting")) or "type" not in part
    role = "maker" if maker else "taker"
    part.update(role=role, baseSlippage=order["slippage"], slippage=slip,
                feeRate=order.get(role+"Rate", order["feeRate"]))
    if limit and order in state["orders"]:
        execution.rest(state, order, quote)
    hints = []
    if label:
        hints.append(label)
    if order.get("latencyMs"):
        hints.append(f"延迟 {order['latencyMs']} ms")
    if order.get("triggerPrice"):
        hints.append(f"条件价 {order['triggerPrice']:.10g}")
    hints.append(f"限价 {limit:.10g} 触及" if limit else "市价成交")
    if part.get("partial") and order in state["orders"]:
        hints.append(f"已成交 {part['filledPct']:.2f}%")
    if order.get("dynamic"):
        hints.append(f"模拟滑点 {slip*100:.4f}%")
    if limit or order.get("partial"):
        hints.append(role.title())
    trigger = " · ".join(hints)
    if reduce:
        p = _position(state, reduce)
        pct = min(100., part["qty"] / p["qty"] * 100)
        _close(state, p, quote, now, 100. if pct > 100-1e-10 else pct,
               trigger=trigger, fill=part, price=price)
        return
    if order["side"] != "sell":
        charge = part["amount"] * (1 + part["leverage"] * part["feeRate"])
        state["cash"] += max(0., part["reserved"] - charge)
    _fill(state, part, price, quote, now, trigger=trigger)


def _cancel_related(state, pid, cancel_reduction):
    for o in list(state["orders"]):
        if o["id"] == pid or (cancel_reduction and o.get("reduceId") == pid):
            state["cash"] += o["reserved"]
            state["orders"].remove(o)


def _close(state, p, quote, now, percent, reason=None, trigger=None, *,
           fill=None, price=None, limit=None, maker=False):
    fraction = percent / 100
    qty = p["qty"] * fraction
    if p["market"] == "spot":
        if qty > _available(state, p["symbol"]) * (1 + 1e-12):
            raise ValueError("部分现货已挂单，请先撤销对应卖单")
        settings = state["settings"]
        slip = execution.slip(settings["slippage"], execution.settings(state)["dynamic"],
                              qty, quote["liquidity"])
        price = _price(quote, False, slip)
        _sell(state, p["symbol"], qty, price, now, settings["spotFee"], slip,
              reason=reason or "卖出", trigger=trigger)
        return
    _cancel_related(state, p["id"], fill is None or percent == 100)
    base = p["slippage"]
    slip = fill["slippage"] if fill else execution.slip(base, p.get("dynamic"), qty, quote["liquidity"])
    if price is None:
        price = _price(quote, p["side"] == "short", slip, limit) or limit
    margin = p["margin"] * fraction
    rate = p.get("makerRate",p["feeRate"]) if maker else p["feeRate"]
    fee = qty * price * rate
    net = _direction(p) * (price - p["entry"]) * qty - fee
    if execution.cross(p):
        net = execution.settle(state, p, fraction, net)
    else:
        net = max(-margin, net)
        state["cash"] += margin + net
    reason = reason or ("平多" if p["side"] == "long" else "平空")
    item = dict(p, role="maker" if maker else "taker", feeRate=rate, slippage=slip, baseSlippage=base)
    if percent == 100:
        state["positions"].remove(p)
    else:
        p["margin"] -= margin
        p["qty"] -= qty
    # Publish the new remaining size before a complete-trade streak check.
    _record(state, item, now, reason, qty, price, fee, net, trigger=trigger,
            remaining=0.0 if percent == 100 else p["qty"])


def _manual_close(state, p, quote, now, percent):
    cfg = execution.snapshot(state, p["market"], now)
    if any(o.get("reduceId") == p["id"] for o in state["orders"]):
        raise ValueError("此仓位已有减仓委托，请先撤单")
    if not cfg["latencyMs"] and not cfg["partial"]:
        _close(state, p, quote, now, percent)
        return "模拟平仓已成交"
    qty = p["qty"] * percent / 100
    if p["market"] == "spot":
        req = dict(action="order", market="spot", symbol=p["symbol"], type="market",
                   side="sell", amount=qty)
        return _order(state, {_instrument(p): quote}, now, req)
    # A closing request for a partly opened lot should not keep increasing
    # its size while the reduction is in transit.
    _cancel_related(state, p["id"], False)
    cfg.update(takerRate=p["feeRate"], dynamic=p.get("dynamic", False))
    order = dict(id=_id(state), reduceId=p["id"], ts=now, type="market",
                 market="perp", symbol=p["symbol"], side=p["side"], qty=qty,
                 leverage=p["leverage"], amount=p["margin"] * percent/100,
                 marginMode=p.get("marginMode", "isolated"),
                 slippage=p["slippage"], feeRate=p["feeRate"], price=None,
                 tp=None, sl=None, filledPct=0., reserved=0., **cfg)
    state["orders"].append(order)
    _attempt(state, order, quote, now)
    return "减仓委托待成交" if order in state["orders"] else "模拟平仓已成交"


def _funding(state, p, quote, now):
    # One estimate per observed UTC hour transition. Never back-charge missed
    # hours using the latest quote after sleep or a market data interruption.
    then = p["observed"]
    ts = quote["ts"]
    p["observed"] = max(then, ts)
    if ts // HOUR <= then // HOUR or ts - then > STALE_MS or not quote["funding"]:
        return
    _settle_funding(state, p, quote["funding"], now, "实时整点估算")


def _settle_funding(state, p, rate, now, trigger):
    delta = -_direction(p) * p["qty"] * p["mark"] * rate
    if execution.cross(p) and delta < -p["margin"]:
        # Exhaust this lot's margin, then fund any excess from the cross pool.
        delta = execution.settle(state, p, 0., delta + p["margin"]) - p["margin"]
        p["margin"] = 0.
    else:
        delta = max(-p["margin"], delta)
        p["margin"] += delta
    state["funding"] += delta
    _record(state, p, now, "资金费", p["qty"], p["mark"], 0.0, delta,
            trigger=trigger, fundingRate=rate)


def _stop_mark(p):
    # A long must sell at bid, a short repurchases at ask.
    return p["slLimit"] / (1 - _direction(p) * HALF_SPREAD)


def _trigger(state, p, quote, now, label="", liquidate=False):
    sign, mark = _direction(p), p["mark"]

    def close(reason, level, percent=100, **kw):
        source = label
        if label.endswith("开盘") and p["ts"] < now and mark != level:
            source += "跳空"
        detail = f"{source} · {reason} · 触发价 {mark:.10g}" if source else reason
        _close(state, p, quote, now, percent, reason, detail, **kw)

    if p["market"] == "perp":
        if liquidate:
            close("强制平仓", None)
            return
        if not execution.cross(p) and sign * (mark - _liquidation(p)) <= 0:
            close("强制平仓", _liquidation(p))
            return
    if p.get("trailing"):
        trail = mark * (1 - sign * p["trailing"])
        if not p.get("trailStop") or sign * (trail - p["trailStop"]) > 0:
            p["trailStop"] = trail
            execution.change(state)
        if sign * (mark - p["trailStop"]) <= 0:
            close("移动止损", p["trailStop"])
            return
    prior = p.get("slTriggered", False)
    if prior or (p["sl"] and sign * (mark - p["sl"]) <= 0):
        if not p.get("slLimit"):
            close("止损平仓", p["sl"])
            return
        if not prior:
            p["slTriggered"] = True
            execution.change(state)
        book = quote["bid" if sign == 1 else "ask"]
        if sign * (book-p["slLimit"]) >= 0 or (label and mark == _stop_mark(p)):
            close("止损限价", p["sl"], limit=p["slLimit"], maker=prior)
            return
    if p.get("tp1") and sign * (mark - p["tp1"]) >= 0:
        close("分批止盈", p["tp1"], p["tp1Pct"])
        p.update(tp1=None, tp1Pct=None)
    if p["tp"] and sign * (mark - p["tp"]) >= 0:
        close("止盈平仓", p["tp"])


def _protect_positions(state, marked, now, label=""):
    # Never liquidate an instrument on a stale quote. When all marks are
    # live, close the breached cross pool together, freeing gains first.
    cross = any(execution.cross(p) for p, q in marked)
    if cross and execution.buffer(state, MAINTENANCE)[0] <= 1e-9:
        marked.sort(key=lambda pair: -_direction(pair[0]) *
                    (pair[0]["mark"]-pair[0]["entry"]) * pair[0]["qty"])
        for p, quote in marked:
            _trigger(state, p, quote, now, label, liquidate=execution.cross(p))
    else:
        for p, quote in marked:
            _trigger(state, p, quote, now, label)


def _mark_positions(state, quotes, now):
    marked = []
    for p in state["positions"]:
        quote = _quote(quotes, p, now)
        if quote:
            p["mark"] = quote["mark"]
            if p["market"] == "perp":
                _funding(state, p, quote, now)
                marked.append((p, quote))
    _protect_positions(state, marked, now)


def _summary(state, quotes, now):
    items = []
    valuation = state
    if quotes and any(execution.cross(p) for p in state["positions"]):
        valuation = dict(state, positions=[dict(p, mark=(_quote(quotes,p,now) or p)["mark"])
                                           for p in state["positions"]])
    reserved = math.fsum(o["reserved"] for o in state["orders"])
    margin = market_value = unrealized = 0.0
    for p in valuation["positions"]:
        spot = p["market"] == "spot"
        quote = _quote(quotes, p, now)
        mark = quote["mark"] if quote else p["mark"]
        pnl = _direction(p) * (mark - p["entry"]) * p["qty"]
        value = mark * p["qty"]
        basis = p["entry"] * p["qty"] if spot else p["margin"]
        if spot:
            market_value += value
        else:
            margin += p["margin"]
            market_value += execution.balance(p) + pnl
        unrealized += pnl
        items.append(dict(p, mark=mark, value=value, pnl=pnl,
                          available=_available(state, p["symbol"]) if spot else p["qty"],
                          liq=None if spot else _liquidation(p, valuation),
                          roe=100 * pnl / basis if basis else 0.0))
    return dict(cash=state["cash"], equity=state["cash"] + reserved + market_value,
                realized=state["realized"], unrealized=unrealized, fees=state["fees"],
                funding=state["funding"], margin=margin, reserved=reserved,
                positions=items)


def _sample(state, quotes, now, force=False):
    curve = state["curve"]
    if force or not curve or now - curve[-1][0] >= 60_000:
        equity = _summary(state, quotes, now)["equity"]
        if not curve or now > curve[-1][0]:
            curve.append([now, equity])
        elif now == curve[-1][0]:
            curve[-1][1] = equity
        # Thin older samples as the account ages; keep all transaction records.
        if len(curve) > 5000:
            curve[:3000] = curve[:3000:2]


def _instrument(item):
    return item["market"] + ":" + item["symbol"]


def _limit_mark(order):
    # Solve simulated ask/bid == limit for the midpoint at first contact.
    buy = order["side"] in ("buy", "long")
    return order["price"] / (1 + HALF_SPREAD if buy else 1 - HALF_SPREAD)


def _levels(state, active):
    for order in state["orders"]:
        if order["id"] in active:
            if order.get("triggerPrice") and not order["triggered"]:
                yield order["triggerPrice"]
            elif order["price"]:
                yield _limit_mark(order)
    for p in state["positions"]:
        if p["id"] in active:
            if p.get("slTriggered"):
                yield _stop_mark(p)
            elif p["sl"]:
                yield p["sl"]
            for key in ("tp", "tp1", "trailStop"):
                if p.get(key):
                    yield p[key]
            if p["market"] == "perp":
                yield _liquidation(p, state)


def _visit(state, active, mark, now, label, volume, clock):
    """Settle at one crossing, with the liquidity budget shared across the bar."""
    quote = dict(mark=mark, bid=mark * (1-HALF_SPREAD), ask=mark * (1+HALF_SPREAD),
                 ts=now, liquidity=volume)
    for o in list(state["orders"]):
        if o["id"] in active and o in state["orders"]:
            _attempt(state, o, quote, now, label, clock)
    marked = []
    for p in state["positions"]:
        if p["id"] in active:
            p["mark"] = mark
            if p["market"] == "perp":
                p["observed"] = now
            marked.append((p, quote))
    _protect_positions(state, marked, now, label)


def _walk(state, active, prices, now, span, opened_at, volume):
    # Orders, cross pledges, trailing prices and volume meters are mutable.
    # Each branch owns them; old fills, plans and charts are immutable here.
    work = dict(state, history=[], orders=[o.copy() for o in state["orders"]],
                positions=[p.copy() for p in state["positions"]])
    # Each branch needs the same immutable prefix for its own daily P&L
    # and round trips. Only its new fills are compared and committed.
    prefix = 0
    if risk.enabled(state):
        prefix = len(state["history"])
        work["history"] = state["history"].copy()
    if "liquidityUsed" in work:
        work["liquidityUsed"] = state["liquidityUsed"].copy()
    mark = prices[0]
    _visit(work, active, mark, now, span + "开盘", volume, opened_at)
    for end in prices[1:]:
        while mark != end:
            # Rebuild crossings after every event, including conditional
            # activation, stop-limit waits and trailing reversals.
            if mark < end:
                mark = min((x for x in _levels(work, active) if mark < x < end), default=end)
            else:
                mark = max((x for x in _levels(work, active) if end < x < mark), default=end)
            _visit(work, active, mark, now, span + "区间", volume, opened_at)
    # A bar does not reveal the time of its extremes. Round delayed
    # arrivals inside it up to the close, without replaying earlier wicks.
    if any(o["id"] in active and opened_at < o.get("readyAt", 0) <= now for o in work["orders"]):
        _visit(work, active, mark, now, span + "收盘", volume, now)
    if prefix:
        work["history"] = work["history"][prefix:]
    return work


def _by_position(rows):
    grouped = {}
    for row in rows:
        grouped.setdefault(row["positionId"], []).append(row)
    return grouped


def _signatures(rows):
    return [(h.get("orderId"), h["reason"], h["price"], h["qty"], h["pnl"]) for h in rows]


def _flag_paths(chosen, other, path, other_path, difference):
    # Attribute uncertainty only to affected positions, not every unrelated
    # order in a candle. An entry can be open on one route and closed on the other.
    a, b = _by_position(chosen["history"]), _by_position(other["history"])
    for pid, rows in a.items():
        alt = b.get(pid, [])
        if _signatures(rows) == _signatures(alt):
            continue
        p = next((x for x in other["positions"] if x["id"] == pid), None)
        if p is not None:
            reason, price = "仍持仓", p["mark"]
            pnl = _direction(p) * (price-p["entry"]) * p["qty"]
        elif alt:
            reason, price, pnl = (alt[-1][k] for k in ("reason", "price", "pnl"))
        else:
            # Reversing two spot fills may merge lots under a different ID.
            reason, price, pnl = "合并现货持仓", None, None
        last = rows[-1]
        last.update(ambiguous=True, path=path, trigger=last["trigger"] + " · 顺序不确定",
                    alternative=dict(path=other_path, reason=reason, price=price, pnl=pnl,
                                     equityDelta=difference))


def _match_candle(state, active, bar, now, span):
    ts, opened, high, low, close, volume = bar
    first = _walk(state, active, (opened, high, low, close), now, span, ts, volume)
    path_sensitive = (first["history"] or state["orders"] or
                      any(p.get("trailing") or p.get("slLimit") for p in state["positions"]))
    if path_sensitive and high != low:
        second = _walk(state, active, (opened, low, high, close), now, span, ts, volume)
        if _signatures(first["history"]) != _signatures(second["history"]):
            # Use one coherent path for the instrument, even if the trader
            # holds both long and short positions. Do not cherry-pick per lot.
            diff = _summary(second, {}, now)["equity"] - _summary(first, {}, now)["equity"]
            paths = ("先高后低", "先低后高")
            if diff < 0:
                first, second = second, first
                paths = paths[::-1]
            _flag_paths(first, second, *paths, abs(diff))
    state["history"].extend(first.pop("history"))
    state.update(first)


def _check_bar(row, timestamp):
    # Reject invalid input before walking. A non-finite endpoint must never
    # enter the price-crossing loop or be used to settle funding.
    if not isinstance(row, (list, tuple)) or len(row) != 6 or row[0] != timestamp:
        raise ValueError("行情与回放区间不一致")
    _, opened, high, low, close, volume = row
    if type(volume) not in (int, float) or not 0 <= volume <= 1e20:
        raise ValueError("行情成交量无效")
    if not (0 < low <= opened <= high <= 1e12 and low <= close <= high):
        raise ValueError("行情价格无效")


def advance(state, bars, now_ms, funding=None, details=None):
    """Advance exactly one completed 5m replay candle, never a display aggregate.

    Keys are market:symbol. Optional historical funding is a signed fraction
    charged at the opening boundary, not an estimate carried to later bars.
    Optional detail rows are the five 1m OHLCV bars in chronological order.
    Timestamps follow the internal replay clock. The server masks these on
    the way to the client for blind sessions.
    """
    if now_ms <= state.get("advancedTo", -1):
        return
    start = now_ms - 299_999
    funding, details = funding or {}, details or {}
    active = {}
    for item in state["positions"] + state["orders"]:
        key = _instrument(item)
        if item["ts"] <= start and key in bars:
            active.setdefault(key, set()).add(item["id"])
    steps = []
    for key in active:
        bar = bars[key]
        _check_bar(bar, start)
        sub = details.get(key)
        if sub:
            if len(sub) != 5:
                raise ValueError("分钟行情与 5 分钟区间不一致")
            for i, row in enumerate(sub):
                _check_bar(row, start + i*60_000)
                steps.append((start + (i+1)*60_000 - 1, key, row, "1 分钟"))
            if (sub[0][1],max(r[2] for r in sub),min(r[3] for r in sub),sub[-1][4]) != tuple(bar[1:5]):
                raise ValueError("分钟行情高低开收价与 5 分钟区间不一致")
        else:
            steps.append((now_ms, key, bar, "5 分钟"))
    rates = {k: _number(v, "历史资金费率", -1, 1) for k,v in funding.items()
             if k in active and v is not None}
    state["model"] = "ohlc-v2"
    for p in state["positions"]:
        key = _instrument(p)
        if p["market"] == "perp" and p["ts"] < start and rates.get(key):
            p["mark"] = bars[key][1]
            _settle_funding(state, p, rates[key], start, "历史资金费结算")
    # Resolve instruments in deterministic symbol order. Each new path
    # sees the current cross collateral and latest available marks before
    # attaching the alternative's total equity at that same timestamp.
    pos = len(state["history"])
    steps.sort()
    for i, (time, key, bar, span) in enumerate(steps):
        _match_candle(state, active[key], bar, time, span)
        if i + 1 == len(steps) or time != steps[i+1][0]:
            for h in state["history"][pos:]:
                if h["ambiguous"]:
                    alt = h["alternative"]
                    alt["equity"] = _summary(state, {}, time)["equity"] + alt["equityDelta"]
            pos = len(state["history"])
    state["advancedTo"] = now_ms
    _sample(state, {}, now_ms, True)


def process(state, quotes, now_ms):
    """Advance open orders and protective triggers only on fresh public data."""
    size = len(state["history"])
    for o in list(state["orders"]):
        quote = _quote(quotes, o, now_ms)
        if quote and o in state["orders"]:
            _attempt(state, o, quote, now_ms)
    _mark_positions(state, quotes, now_ms)
    _sample(state, quotes, now_ms, size != len(state["history"]))


def trade(state, quotes, now_ms, req):
    """Mutate a private transaction copy, returning a Chinese result message."""
    if not isinstance(req, dict):
        raise ValueError("无效的交易请求")
    already_locked = state.get("riskLocked", False)
    process(state, quotes, now_ms)
    action = req.get("action")
    if action == "order":
        if not already_locked and state.get("riskLocked") and req.get("side") != "sell":
            # Keep automatic closures from the newest tick. An exception
            # would roll back that private transaction together with the entry.
            return "最新成交已触发风控，本次新增仓位委托未提交"
        message = _order(state, quotes, now_ms, req)
        _mark_positions(state, quotes, now_ms)
    elif action == "cancel":
        order = next((o for o in state["orders"] if o["id"] == str(req.get("id"))), None)
        if not order:
            raise ValueError("该委托已成交或已撤销")
        state["orders"].remove(order)
        state["cash"] += order["reserved"]
        message = "委托已撤销"
    elif action in ("close", "protect"):
        p = _position(state, req.get("id"))
        quote = _require_quote(quotes, p, now_ms)
        if action == "close":
            percent = _number(req.get("percent", 100), "平仓比例", 1, 100)
            message = _manual_close(state, p, quote, now_ms, percent)
        else:
            if p["market"] != "perp":
                raise ValueError("仅永续合约支持止盈止损")
            protect = _protection(req, p["side"], quote["mark"], p)
            journal.protection(state, p, now_ms, protect["tp"], protect["sl"])
            p.update(protect)
            _mark_positions(state, quotes, now_ms)
            message = "止盈止损已更新"
    else:
        raise ValueError("未知交易操作")
    _sample(state, quotes, now_ms, True)
    return message


def view(state, quotes, now_ms):
    """Return a JSON-serializable presentation of the current account."""
    result = _summary(state, quotes, now_ms)
    result.update(settings=state["settings"].copy(), execution=execution.settings(state),
                  orders=state["orders"][::-1], history=state["history"][::-1],
                  curve=state["curve"], protections=state.get("protections", []))
    return result
