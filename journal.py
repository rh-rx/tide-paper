"""Local trade plans and round trips. Never infer links between old fills."""
import math
import re


OPEN = {"买入", "开多", "开空"}
FUNDING = "资金费"


def _text(raw, label, limit):
    if (not isinstance(raw, str) or len(raw) > limit
            or any(ord(c) < 32 or 0xD800 <= ord(c) <= 0xDFFF for c in raw)):
        raise ValueError(f"{label}须为单行文字，最多 {limit} 字")
    return raw.strip()


def _positive(raw, label):
    if raw is None or raw == "":
        return None
    if type(raw) not in (int, float) or not 0 < raw <= 1e12:
        raise ValueError(f"{label}须为正数")
    return float(raw)


def prepare(state, req, now):
    """Validate optional fields and freeze order context before cash is held."""
    raw = req.get("plan", {})
    if not isinstance(raw, dict):
        raise ValueError("交易计划格式无效")
    reason = _text(raw.get("reason", ""), "入场理由", 120)
    exit_rule = _text(raw.get("exit", ""), "退出条件", 120)
    tags = _text(raw.get("tags", ""), "标签", 60)
    tags = [t for t in re.split(r"[,，、\s]+", tags) if t]
    if len(tags) > 6 or any(len(t) > 16 for t in tags):
        raise ValueError("最多填 6 个标签，每个不超过 16 字")
    max_loss = _positive(raw.get("maxLoss"), "最大模拟亏损")
    target = _positive(raw.get("target"), "计划退出价")
    market = req["market"]
    prior = [p for p in state["positions"] if p["symbol"] == req["symbol"] and
             p["market"] == market and p["side"] == req["side"]]
    settings = state["settings"]
    return dict(ts=now, reason=reason, exit=exit_rule, maxLoss=max_loss, target=target,
                tags=list(dict.fromkeys(tags)), planned=bool(reason or exit_rule or max_loss or target),
                capital=settings["capital"], cash=state["cash"], amount=float(req["amount"]),
                limit=float(req["price"]) if req["type"] == "limit" else None,
                leverage=int(float(req.get("leverage", 1))) if market == "perp" else 1,
                sl=float(req.get("sl") or 0) or None, tp=float(req.get("tp") or 0) or None,
                heldQty=math.fsum(p["qty"] for p in prior), heldCount=len(prior),
                feeRate=settings[market + "Fee"], slippage=settings["slippage"])


def protection(state, p, now, tp, sl):
    """Record actual edits only, including removal of a protective stop."""
    if tp == p["tp"] and sl == p["sl"]:
        return
    old = p["sl"]
    wider = bool(old and (not sl or (sl < old if p["side"] == "long" else sl > old)))
    state.setdefault("protections", []).append(dict(
        positionId=p["id"], ts=now, oldTP=p["tp"], oldSL=old, tp=tp, sl=sl,
        wider=wider, mark=p["mark"]))


def review(state):
    """Return references to source fills; amounts include each ledger entry once."""
    grouped, missing = {}, []
    live = {p["id"]: p for p in state["positions"]}
    for h in state["history"]:
        pid = h.get("positionId")
        if pid is None:
            missing.append(h["id"])
        else:
            grouped.setdefault(pid, []).append(h)
    edits = {}
    for index, event in enumerate(state.get("protections", [])):
        edits.setdefault(event["positionId"], []).append(index)
    groups = {}
    for pid, rows in grouped.items():
        entries = [h for h in rows if h["reason"] in OPEN]
        exits = [h for h in rows if h["reason"] not in OPEN and h["reason"] != FUNDING]
        position = live.get(pid)
        remaining = position["qty"] if position else 0.0
        bought = math.fsum(h["qty"] for h in entries)
        sold = math.fsum(h["qty"] for h in exits)
        # A migrated position may only have new exit rows. Do not invent a
        # matching entry, especially if multiple perp lots shared a symbol.
        if (not entries or entries[0] is not rows[0]
                or not math.isclose(bought, sold + remaining, rel_tol=1e-10)
                or (not exits and not position)):
            missing.extend(h["id"] for h in rows)
            continue
        first = entries[0]
        plan = first.get("plan") or {}
        tags = list(dict.fromkeys(tag for h in entries for tag in (h.get("plan") or {}).get("tags", [])))
        cost = math.fsum(h["price"] * h["qty"] for h in entries)
        exit_px = math.fsum(h["price"] * h["qty"] for h in exits) / sold if sold else None
        net = math.fsum(h["pnl"] for h in rows)
        changes = edits.get(pid, [])
        budget = plan.get("maxLoss")
        target = plan.get("target")
        groups[pid] = dict(
            id=pid, symbol=first["symbol"], market=first["market"], side=first["side"],
            leverage=first.get("leverage") or plan.get("leverage"),
            start=first["ts"], end=None if position else exits[-1]["ts"],
            entry=cost / bought, exit=exit_px, volume=cost, remaining=remaining,
            fees=math.fsum(h["fee"] for h in rows), net=net,
            funding=math.fsum(h["pnl"] for h in rows if h["reason"] == FUNDING),
            overBudget=bool(not position and budget and -net > budget+1e-9),
            targetDiff=exit_px-target if target and exit_px is not None else None,
            planned=bool(plan.get("planned")), tags=tags, fills=[h["id"] for h in rows],
            entries=[h["id"] for h in entries], edits=changes,
            widened=[n for n in changes if state["protections"][n]["wider"]],
            adds=[], increased=[], ambiguous=any(h.get("ambiguous") for h in rows))
    _exposure_evidence(state["history"], groups)
    return dict(groups=list(reversed(groups.values())), unmatched=missing)


def _exposure_evidence(history, groups):
    # Compare like-for-like fills in ledger order. Timestamps alone cannot
    # distinguish a close and the next order on the same paused replay bar.
    lots, previous, totals = {}, {}, {}
    for h in history:
        pid = h.get("positionId")
        group = groups.get(pid)
        if not group or h["reason"] == FUNDING:
            continue
        key = (group["symbol"], group["market"], group["side"])
        active = lots.setdefault(key, {})
        qty, basis = totals.get(key, (0, 0))
        if h["reason"] in OPEN:
            if qty > 0 and ((h["price"] * qty - basis) * (-1 if group["side"] == "short" else 1) < -1e-9):
                group["adds"].append(dict(fill=h["id"], basis=basis/qty,
                                          source=next(reversed(active.values()))[2]))
            prev = previous.pop(key, None)
            if prev and prev["net"] < 0 and h["price"] * h["qty"] > prev["volume"] + 1e-9:
                group["increased"].append(dict(fill=h["id"], previous=prev["id"],
                                                net=prev["net"], volume=prev["volume"]))
            units, total, _ = active.get(pid, (0, 0, None))
            active[pid] = (units + h["qty"], total + h["price"] * h["qty"], h["id"])
            totals[key] = (qty + h["qty"], basis + h["price"] * h["qty"])
        elif pid in active:
            units, total, source = active[pid]
            if group["end"] is not None and h["id"] == group["fills"][-1]:
                del active[pid]
                previous[key] = group
                totals[key] = (qty - units, basis - total) if active else (0, 0)
            elif units > 0:
                left = h.get("remainingQty", max(0, units - h["qty"]))
                active[pid] = (left, total * left / units, source)
                totals[key] = (qty - units + left, basis - total + total * left / units)
