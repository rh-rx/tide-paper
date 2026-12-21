"""Tide's local-only paper ledger. No network, storage, or real order routing.

The caller owns transaction boundaries. Pass a private copy of the account
to trade() and commit it only if the operation succeeds. All times are UTC
epoch milliseconds. Monetary values and linear contract margins are USD.
"""
import math


SYMBOLS = ("BTC", "ETH", "SOL", "DOGE")
SPOT_FEE = 0.001
PERP_FEE = 0.0005
MAINTENANCE = 0.005
SLIPPAGE = 0.0001
STALE_MS = 15_000
HOUR = 3_600_000


def new_account():
    return dict(cash=10_000.0, fees=0.0, realized=0.0, funding=0.0,
                positions=[], orders=[], history=[], curve=[], seq=0)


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
    return dict(bid=bid, ask=ask, mark=mark, ts=ts, funding=funding)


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


def _liquidation(p):
    # Solve margin + unrealized = current notional * (maintenance + close fee).
    sign = _direction(p)
    return max(0.0, (p["entry"] - sign * p["margin"] / p["qty"])
               / (1 - sign * (MAINTENANCE + PERP_FEE)))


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


def _price(quote, buy, limit=None):
    """A touched limit fills at or better than its limit. One bp impact."""
    book = quote["ask" if buy else "bid"]
    price = book * (1 + SLIPPAGE if buy else 1 - SLIPPAGE)
    if limit is None:
        return price
    if buy:
        return min(limit, price) if book <= limit else None
    return max(limit, price) if book >= limit else None


def _record(state, item, now, reason, qty, price, fee, net):
    state["fees"] += fee
    state["realized"] += net
    state["history"].append(dict(
        id=_id(state), ts=now, market=item["market"], symbol=item["symbol"],
        side=item["side"], reason=reason, price=price, qty=qty, fee=fee, pnl=net))


def _sell(state, symbol, qty, price, now):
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
    fee = qty * price * SPOT_FEE
    state["cash"] += qty * price - fee
    _record(state, dict(p, side="sell"), now, "卖出", qty, price, fee,
            qty * (price - p["entry"]) - fee)
    p["qty"] = held if sell_all else p["qty"] - qty
    if p["qty"] <= 0:
        state["positions"].remove(p)


def _fill(state, o, price, quote, now):
    """The order's USD budget (or coin quantity on sale) is already held."""
    side = o["side"]
    if side == "sell":
        _sell(state, o["symbol"], o["qty"], price, now)
        return
    notional = o["amount"] * o["leverage"]
    qty = notional / price
    fee = notional * (SPOT_FEE if side == "buy" else PERP_FEE)
    p = _spot(state, o["symbol"]) if side == "buy" else None
    if p:
        p["entry"] = (p["qty"] * p["entry"] + notional) / (p["qty"] + qty)
        p["qty"] += qty
        p["mark"] = quote["mark"]
    else:
        state["positions"].append(dict(
            id=o["id"], market=o["market"], symbol=o["symbol"], side=side,
            qty=qty, entry=price, mark=quote["mark"], leverage=o["leverage"],
            margin=0.0 if side == "buy" else o["amount"], tp=o["tp"], sl=o["sl"],
            ts=now, observed=now))
    reason = {"buy": "买入", "long": "开多", "short": "开空"}[side]
    _record(state, o, now, reason, qty, price, fee, -fee)


def _order(state, quotes, now, req):
    market, symbol, side = req.get("market"), req.get("symbol"), req.get("side")
    kind = req.get("type")
    if symbol not in SYMBOLS or market not in ("spot", "perp"):
        raise ValueError("不支持该交易品种")
    if side not in (("buy", "sell") if market == "spot" else ("long", "short")):
        raise ValueError("交易方向无效")
    if kind not in ("market", "limit"):
        raise ValueError("请选择市价或限价")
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
    limit = _number(req.get("price"), "限价") if kind == "limit" else None
    price = _price(quote, side in ("buy", "long"), limit)
    reference = price if price is not None else limit
    tp, sl = _brackets(req, side, reference)
    reserved = 0.0
    if sell:
        available = _available(state, symbol)
        if amount > available * (1 + 1e-12):
            raise ValueError("可卖数量不足，请检查现货持仓及挂单")
        amount = min(available, amount)
    else:
        factor = 1 + (SPOT_FEE if market == "spot" else PERP_FEE * leverage)
        if amount * factor > state["cash"] * (1 + 1e-12):
            raise ValueError("可用余额不足，请预留手续费")
        amount = min(amount, state["cash"] / factor)
        reserved = min(state["cash"], amount * factor)
        state["cash"] -= reserved
    order = dict(id=_id(state), market=market, symbol=symbol, side=side, ts=now,
                 leverage=leverage, price=limit, tp=tp, sl=sl, reserved=reserved,
                 amount=amount, qty=amount if sell else amount * leverage / reference)
    if price is None:
        state["orders"].append(order)
        return "限价委托已提交"
    _fill(state, order, price, quote, now)
    return "模拟订单已成交"


def _close(state, p, quote, now, percent, reason=None):
    fraction = percent / 100
    qty = p["qty"] * fraction
    price = _price(quote, p["side"] == "short")
    if p["market"] == "spot":
        if qty > _available(state, p["symbol"]) * (1 + 1e-12):
            raise ValueError("部分现货已挂单，请先撤销对应卖单")
        _sell(state, p["symbol"], qty, price, now)
        return
    margin = p["margin"] * fraction
    fee = qty * price * PERP_FEE
    # Isolated margin bounds loss even on a price gap through liquidation.
    net = max(-margin, _direction(p) * (price - p["entry"]) * qty - fee)
    state["cash"] += margin + net
    reason = reason or ("平多" if p["side"] == "long" else "平空")
    _record(state, p, now, reason, qty, price, fee, net)
    if percent == 100:
        state["positions"].remove(p)
    else:
        p["margin"] -= margin
        p["qty"] -= qty


def _funding(state, p, quote, now):
    # One estimate per observed UTC hour transition. Never back-charge missed
    # hours using the latest quote after sleep or a market data interruption.
    then = p["observed"]
    ts = quote["ts"]
    p["observed"] = max(then, ts)
    if ts // HOUR <= then // HOUR or ts - then > STALE_MS or not quote["funding"]:
        return
    delta = max(-p["margin"], -_direction(p) * p["qty"] * p["mark"] * quote["funding"])
    p["margin"] += delta
    state["funding"] += delta
    _record(state, p, now, "资金费", p["qty"], p["mark"], 0.0, delta)


def _mark_positions(state, quotes, now):
    for p in list(state["positions"]):
        quote = _quote(quotes, p, now)
        if not quote:
            continue
        mark = p["mark"] = quote["mark"]
        if p["market"] == "spot":
            continue
        _funding(state, p, quote, now)
        sign = _direction(p)
        if sign * (mark - _liquidation(p)) <= 0:
            _close(state, p, quote, now, 100, "强制平仓")
        elif p["sl"] and sign * (mark - p["sl"]) <= 0:
            _close(state, p, quote, now, 100, "止损平仓")
        elif p["tp"] and sign * (mark - p["tp"]) >= 0:
            _close(state, p, quote, now, 100, "止盈平仓")


def _summary(state, quotes, now):
    items = []
    reserved = math.fsum(o["reserved"] for o in state["orders"])
    margin = market_value = unrealized = 0.0
    for p in state["positions"]:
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
            market_value += p["margin"] + pnl
        unrealized += pnl
        items.append(dict(p, mark=mark, value=value, pnl=pnl,
                          available=_available(state, p["symbol"]) if spot else p["qty"],
                          liq=None if spot else _liquidation(p),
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


def process(state, quotes, now_ms):
    """Advance open orders and protective triggers only on fresh public data."""
    size = len(state["history"])
    for o in list(state["orders"]):
        quote = _quote(quotes, o, now_ms)
        if not quote:
            continue
        price = _price(quote, o["side"] in ("buy", "long"), o["price"])
        if price is not None:
            state["orders"].remove(o)
            _fill(state, o, price, quote, now_ms)
    _mark_positions(state, quotes, now_ms)
    _sample(state, quotes, now_ms, size != len(state["history"]))


def trade(state, quotes, now_ms, req):
    """Mutate a private transaction copy, returning a Chinese result message."""
    if not isinstance(req, dict):
        raise ValueError("无效的交易请求")
    process(state, quotes, now_ms)
    action = req.get("action")
    if action == "order":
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
            _close(state, p, quote, now_ms, percent)
            message = "模拟平仓已成交"
        else:
            if p["market"] != "perp":
                raise ValueError("仅永续合约支持止盈止损")
            p["tp"], p["sl"] = _brackets(req, p["side"], quote["mark"])
            message = "止盈止损已更新"
    else:
        raise ValueError("未知交易操作")
    _sample(state, quotes, now_ms, True)
    return message


def view(state, quotes, now_ms):
    """Return a JSON-serializable presentation of the current account."""
    result = _summary(state, quotes, now_ms)
    result.update(orders=state["orders"][::-1], history=state["history"][::-1],
                  curve=state["curve"])
    return result
