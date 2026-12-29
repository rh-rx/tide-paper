"""Account-local entry limits. No network or wall-clock reads; use the wallet clock."""
import math

import journal

DAY = 86_400_000
DEFAULTS = dict(budgetPct=1.0, dailyLimit=0.0, lossStreak=0, cooldown=30, warnLeverage=10)
EXECUTION = dict(spotMaker=None, perpMaker=None, latencyMs=0, dynamic=False, partial=False,
                 participation=.01, queuePct=0.0)


def _bounded(data, limits, defaults):
    if not isinstance(data, dict) or data.keys()-defaults.keys():
        raise ValueError("模拟设置包含未知选项")
    result = {**defaults, **data}
    for field, limits_for_field in limits.items():
        low, high, digits, label = limits_for_field
        v = result[field]
        if v is None and defaults[field] is None:
            continue
        if (type(v) not in (int, float) or not low <= v <= high or round(v,digits) != v):
            raise ValueError(f"{label}超出设置范围或小数位过多")
        result[field] = float(v) if digits else int(v)
    return result


def config(data):
    return _bounded(data, {
        "budgetPct": (.01, 100, 2, "单笔预算比例"),
        "dailyLimit": (0, 100_000_000, 2, "每日亏损限额"),
        "lossStreak": (0, 50, 0, "连续亏损笔数"),
        "cooldown": (1, 1440, 0, "冷静期"),
        "warnLeverage": (1, 100, 0, "杠杆提醒倍数")
    }, DEFAULTS)


def execution(data):
    result = _bounded(data, {
        "spotMaker": (0, .05, 6, "现货挂单费率"),
        "perpMaker": (0, .05, 6, "永续挂单费率"),
        "latencyMs": (0, 60_000, 0, "委托延迟"),
        "participation": (.0001, 1, 6, "流动性参与比例"),
        "queuePct": (0, 1, 6, "排队比例")
    }, EXECUTION)
    if any(type(result[k]) is not bool for k in ("partial","dynamic")):
        raise ValueError("请检查成交模型开关")
    return result


def _origin(wallet):
    # Blind practice days start at step zero, including after an early finish.
    session = wallet.get("session", {})
    return session["startTime"] if session.get("blind") else 0


def enabled(state):
    cfg = state.get("risk", {})
    return bool(cfg.get("lossStreak") or cfg.get("dailyLimit"))


def status(wallet, now):
    return _assess(wallet["account"], now, _origin(wallet))


def _assess(state, now, origin):
    cfg = {**DEFAULTS, **state.get("risk", {})}
    start = now - (now-origin) % DAY
    total = trough = 0.0
    for h in state["history"]:
        if start <= h["ts"] <= now:
            total += h["pnl"]
            trough = min(trough, total)
    streak = cooldown_ends = 0
    if state["history"]:
        # IDs are strings and several trades can close on one observed tick.
        # Actual ledger order also handles partial exits and closures out of
        # opening order. A later profitable exit cannot end a timer early.
        sequence = {h["id"]:i for i,h in enumerate(state["history"])}
        closed = sorted((g for g in journal.review(state)["groups"]
                         if g["end"] is not None and g["end"] <= now),
                        key=lambda g:sequence[g["fills"][-1]])
        for group in closed:
            streak = streak+1 if group["net"] < -1e-9 else 0
            if cfg["lossStreak"] and streak >= cfg["lossStreak"]:
                cooldown_ends = group["end"] + cfg["cooldown"]*60_000
    daily = cfg["dailyLimit"] > 0 and -trough+1e-9 >= cfg["dailyLimit"]
    remaining = max(0, cooldown_ends-now)
    wait = max(remaining, start + DAY - now if daily else 0)
    reasons = []
    if daily:
        reasons.append("已达当日亏损限额")
    if remaining:
        reasons.append(f"连亏 {streak} 笔，处于冷静期" if streak else "处于连亏冷静期")
    return dict(config=cfg, dayPnl=total, dailyLocked=daily, streak=streak, locked=bool(wait),
                message=" · ".join(reasons), minutesLeft=math.ceil(wait/60_000),
                coolMinutes=math.ceil(remaining/60_000))


def after_fill(state, now):
    """Activate entry guards between fills of one tick or simulated price path."""
    if enabled(state):
        state["riskLocked"] = _assess(state, now, state.get("riskOrigin", 0))["locked"]


def enforce(wallet, now, req=None):
    state = wallet["account"]
    guard = None
    if enabled(state):
        # Private wallet field. Never put the underlying date on the wire.
        state["riskOrigin"] = _origin(wallet)
        guard = status(wallet, now)
    else:
        state.pop("riskOrigin", None)
    state["riskLocked"] = bool(guard and guard["locked"])
    if (state["riskLocked"] and req and req.get("action") == "order"
            and (req.get("market"),req.get("side")) != ("spot","sell")):
        raise ValueError(guard["message"]+"，仅可减仓、卖出现货或撤单")
