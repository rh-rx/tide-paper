"""Blind, local-only challenges. Awards are derived once per saved session."""
from datetime import date
import math
import secrets

import engine
import journal
import training


def _rule(kind, name, badge, steps, count, limit, target=None, capital=10_000):
    metric = f"净收益 ≥ {target:g}%" if target else f"完成 {count} 笔交易"
    if kind == "discipline":
        metric = f"连续 {count} 笔守纪交易"
    return dict(kind=kind, name=name, badge=badge, steps=steps, required=count,
                capital=capital, limit=limit, target=target,
                objective=f"{metric} · 最大回撤 ≤ {limit:g}%")


RULES = {r["kind"]: r for r in [
    _rule("daily", "每日挑战", "今日之星", 36, 1, 3, .25),
    _rule("capital", "万美元挑战", "稳步起航", 144, 1, 5, 1),
    _rule("small", "小资金挑战", "积少成多", 96, 1, 8, 2, 100),
    _rule("survival", "生存挑战", "耐力之星", 144, 8, 10),
    _rule("extreme", "极限行情", "乘风破浪", 48, 2, 5),
    _rule("discipline", "纪律挑战", "言行一致", 240, 20, 8),
    _rule("drawdown", "低回撤挑战", "稳健之星", 144, 1, 1, .5)
]}

LEVELS = ("初次练习", "坚持练习", "稳定执行", "进阶训练", "熟练交易", "训练达人")


def _today():
    # Local calendar date for the daily quota, never the hidden market date.
    return date.today().isoformat()


def _extreme_windows(rows, starts, steps):
    """Rank rolling windows by mean intrabar log range, including opening gaps."""
    total = [0.0]
    for i, r in enumerate(rows):
        prior = rows[i-1][4] if i else r[1]
        total.append(total[-1] + math.log(max(r[2], prior) / min(r[3], prior)))
    def movement(start):
        return total[start + 1 + steps] - total[start + 1]
    ranked = sorted(starts, key=movement, reverse=True)
    cutoff = movement(ranked[math.ceil(len(ranked) / 10)-1])
    return [i for i in ranked if movement(i) > 0 and movement(i) + 1e-10 >= cutoff]


def create(library, active, req):
    """Build the full run on the server; ignore client capital, date and progress."""
    kind = req.get("challenge")
    if not isinstance(kind, str) or kind not in RULES:
        raise ValueError("请选择有效的挑战")
    rule = RULES[kind]
    day = _today() if kind == "daily" else None
    key = training.pair(req.get("market"), req.get("symbol"))
    sample = library.load(req.get("dataset"))
    if key not in sample.data:
        raise ValueError("行情样本不包含这个交易品种")
    steps = rule["steps"]
    if sample.end - sample.lead < steps:
        raise ValueError(f"预热行情之后至少需要 {steps} 步，请选择更长的样本")

    used = []
    for run in library.runs(active):
        if day and run.get("challenge", {}).get("day") == day:
            raise ValueError("今天已抽取过每日挑战，请从挑战记录继续或查看结果")
        if run["key"] == key and run["dataset"] == sample.version:
            used.append((run["start"], run["end"]))
    starts = list(range(sample.lead, sample.end - steps + 1))
    if kind == "extreme":
        starts = _extreme_windows(sample.data[key], starts, steps)
        if not starts:
            raise ValueError("样本中没有可用的波动，请更换样本")
    seen = {a for a, b in used if b - a == steps}
    available = [n for n in starts if n not in seen]
    if not available:
        raise ValueError("本品种可选区间已练完，请更换品种或样本")
    distinct = [n for n in available if all(n+steps <= a or n >= b for a, b in used)]
    start = secrets.choice(distinct or available)
    settings = dict(engine.DEFAULT_SETTINGS, capital=rule["capital"])
    run = training.session(sample, settings, key=key, start=start, steps=steps, blind=True)
    # Only this public summary goes into training.brief(). No start index or
    # market timestamps, even when the user switches to a different session.
    run["challenge"] = dict(rule, day=day, returnPct=0, maxDrawdown=0, progress=0,
                            trades=0, disciplined=0, streak=0, liquidations=0,
                            finished=False, passed=False, eligible=False, early=False,
                            score=0, xp=0, status="进行中", remaining=0,
                            points=dict(profit=0, discipline=0, risk=0))
    return sample, run


def _activity(account):
    """Partial exits count once. An intrabar round trip with no elapsed time
    cannot earn points; improper trades also break a discipline streak."""
    records = {h["id"]: h for h in account["history"]}
    groups = journal.review(account)["groups"]
    closed = [g for g in groups if g["end"] is not None]
    sequence = {ident: i for i, ident in enumerate(records)}
    closed.sort(key=lambda g: sequence[g["fills"][-1]])
    count = disciplined = streak = 0
    for g in closed:
        plans = [records[i].get("plan") or {} for i in g["entries"]]
        held = g["end"] > g["start"]
        clean = (held and not g["widened"] and not g["overBudget"]
                 and all(p.get("reason") and p.get("exit") and p.get("maxLoss") for p in plans)
                 and all(records[i]["reason"] != "强制平仓" for i in g["fills"]))
        count += int(held)
        disciplined += int(clean)
        streak = streak + 1 if clean else 0
    liquidations = sum(h["reason"] == "强制平仓" for h in records.values())
    return dict(trades=count, disciplined=disciplined, streak=streak, liquidations=liquidations)


def update(wallet, equity):
    """Called on every committed action, including early finish and last step.
    Track peak here as the displayed curve merges actions on a paused bar."""
    run = wallet["session"]
    ch = run.get("challenge")
    if not ch or ch["finished"]:
        return
    account = wallet["account"]
    if account["settings"] != run["initial"]:
        raise ValueError("挑战期间不能修改本金、费率或滑点")
    if not math.isfinite(equity):
        raise ValueError("账户权益异常，请检查行情")
    signature = [len(account["history"]), len(account.get("protections", []))]
    if run.get("_activity") != signature:
        ch.update(_activity(account))
        run["_activity"] = signature
    peak = run["_peak"] = max(equity, run.get("_peak", ch["capital"]))
    dd = run["_drawdown"] = max(run.get("_drawdown", 0), 100 * (peak - equity) / peak)
    gain = 100 * (equity - ch["capital"]) / ch["capital"]
    trades = ch["trades"]
    earned = ch["streak"] if ch["kind"] == "discipline" else trades
    ch.update(progress=wallet["index"] - run["start"], returnPct=round(gain, 6),
              maxDrawdown=round(dd, 6), remaining=len(account["positions"]) + len(account["orders"]))
    # 40% return, 30% downside control, 30% plan adherence. Never reward
    # inactivity or an early exit. Trading larger does not increase the cap.
    measured = min(1, trades / ch["required"])
    scale = ch["target"] or 1
    points = dict(profit=round(40 * min(1, max(0, gain / scale)) * measured),
                  risk=round(30 * max(0, 1 - dd/ch["limit"]) * measured),
                  discipline=round(30 * ch["disciplined"] / max(1, trades) * measured))
    if ch["liquidations"]:
        points["risk"] = 0
    ended = run["finished"]
    early = ended and wallet["index"] < run["end"]
    problems = []
    if early:
        problems.append("提前结束")
    if ch["liquidations"]:
        problems.append("发生强平")
    if dd > ch["limit"] + 1e-9:
        problems.append("回撤超限")
    if earned < ch["required"]:
        problems.append("连续守纪笔数不足" if ch["kind"] == "discipline" else "完整交易不足")
    if ch["target"] and gain + 1e-9 < ch["target"]:
        problems.append("净收益未达标")
    if ch["remaining"]:
        problems.append("尚有持仓或委托")
    eligible = ended and not early and bool(trades) and not ch["remaining"]
    passed = ended and not problems
    score = sum(points.values())
    ch.update(finished=ended, early=early, passed=passed, eligible=eligible,
              score=score if not ended or eligible else 0, points=points,
              xp=(score + 25 * int(passed)) if eligible else 0,
              status=("已通关" if passed else ("提前结束" if early else "未通关")) if ended else "进行中",
              problems=problems)


def catalog(sessions):
    """Derive immutable awards from unique local sessions, never from a client score."""
    attempts = {s["id"]: s["challenge"] for s in sessions if s.get("challenge")}
    best = {}
    medals = set()
    xp = completed = passed = 0
    daily = None
    today = _today()
    for ident, ch in attempts.items():
        if ch["day"] == today:
            daily = ident
        if not ch["finished"] or ch["early"]:
            continue
        completed += 1
        if ch["eligible"]:
            best[ch["kind"]] = max(best.get(ch["kind"], 0), ch["score"])
            xp += ch["xp"]
        if ch["passed"]:
            passed += 1
            medals.add(ch["badge"])
    badges = [r["badge"] for r in RULES.values() if r["badge"] in medals]
    index = min(len(LEVELS)-1, xp // 150)
    last = index == len(LEVELS)-1
    profile = dict(level=index+1, title=LEVELS[index], xp=xp, progress=100 if last else xp % 150 * 100 // 150,
                   next=None if last else (index+1)*150, badges=badges, completed=completed,
                   passed=passed, best=max(best.values(), default=0))
    return dict(profile=profile, bestByKind=best, rules=list(RULES.values()), daily=daily, today=today)
