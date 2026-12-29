"""Trade coaching uses observed marks, fills and user-authored notes only."""
import copy
import json
import time

import challenge
import journal
import training


MOODS = ("", "calm", "fear", "greed", "rush", "worry", "confidence")
MANUAL = {"卖出", "平多", "平空"}
DAY = 86_400_000


def _validate(mood):
    if mood not in MOODS:
        raise ValueError("请选择列表中的心理状态")
    return mood


def _sample(state, pid, price):
    series = state.setdefault("coachRange", {})
    low, high, count = series.get(pid, (price, price, 0))
    series[pid] = [min(low, price), max(high, price), count + 1]


def observe(state, previous, req=None):
    """Run on the candidate wallet, before commit. No writes to a shared DB.

    Track an order's annotation through future, possibly partial fills. The
    ledger may contain automatic matches from the same tick *before* the
    requested manual trade. Never attach that trade's mood to those matches.
    """
    req = req or {}
    action = req.get("action")
    if action == "reset":
        return
    mood = _validate(req.get("mood", "")) if action in ("order", "close") else ""
    old_seq = previous["seq"]
    if mood:
        for order in state["orders"]:
            if int(order["id"]) > old_seq:
                order["mood"] = mood
    if len(state["history"]) > len(previous["history"]):
        delayed = {o["id"]: o["mood"] for o in previous["orders"] if o.get("mood")}
        reductions = {o["reduceId"]: o["mood"] for o in previous["orders"]
                      if o.get("reduceId") and o.get("mood")}
        for fill in state["history"][len(previous["history"]):]:
            if fill["reason"] == journal.FUNDING:
                continue
            pid, order = fill["positionId"], fill.get("orderId")
            _sample(state, pid, fill["price"])
            selected = delayed.get(order)
            if order and int(order) > old_seq and action in ("order", "close"):
                selected = mood
            elif fill["reason"] in MANUAL and not order:
                selected = reductions.get(pid)
                if not selected and action == "close" and pid == str(req.get("id")):
                    selected = mood
            if selected:
                fill["mood"] = selected
                fill["moodAtOrder"] = True
    for lot in state["positions"]:
        _sample(state, lot["id"], lot["mark"])


def _groups(state):
    rows = {h["id"]: h for h in state["history"]}
    report = journal.review(state)
    items = []
    for g in report["groups"]:
        fills = [rows[i] for i in g["fills"]]
        entry = fills[0]
        plan = entry.get("plan") or {}
        marks = state.get("coachRange", {}).get(g["id"])
        # A varying cost basis needs a time-aligned position series. Do not
        # substitute the final average price for earlier exposure.
        mae = mfe = None
        if marks and len(g["entries"]) == 1:
            distances = [(price / entry["price"] - 1) * ( -100 if g["side"] == "short" else 100)
                         for price in marks[:2]]
            mae, mfe = min(0, *distances), max(0, *distances)
        items.append(dict(
            id=g["id"], symbol=g["symbol"], market=g["market"], side=g["side"],
            leverage=g["leverage"] or 1, entry=g["entry"], exit=g["exit"],
            start=g["start"], end=g["end"], net=g["net"], fees=g["fees"],
            funding=g["funding"], volume=g["volume"], fills=g["fills"],
            planned=g["planned"], widened=len(g["widened"]), adds=len(g["adds"]),
            increased=g["increased"], ambiguous=g["ambiguous"], overBudget=g["overBudget"],
            budget=plan.get("maxLoss"), target=plan.get("target"),
            reason=plan.get("reason", ""), rule=plan.get("exit", ""),
            hasStop=bool(entry.get("sl") or plan.get("trailing")),
            liquidated=any(h["reason"] == "强制平仓" for h in fills),
            mood=entry.get("mood", ""), exitMood=fills[-1].get("mood", "") if g["end"] else "",
            completePlan=all(all((rows[i].get("plan") or {}).get(k)
                                 for k in ("reason", "exit", "maxLoss")) for i in g["entries"]),
            mae=mae, mfe=mfe))
    return items, len(report["unmatched"])


def _report(wallet):
    state = wallet["account"]
    groups, missing = _groups(state)
    fills = [dict(id=h["id"], ts=h["ts"], reason=h["reason"], symbol=h["symbol"],
                  market=h["market"], side=h["side"], positionId=h.get("positionId"),
                  price=h["price"], qty=h["qty"], fee=h["fee"], pnl=h["pnl"],
                  mood=h.get("mood", ""), note=h.get("reflection", ""),
                  atOrder=bool(h.get("moodAtOrder")), trigger=h.get("trigger"),
                  funding=h["reason"] == journal.FUNDING, opening=h["reason"] in journal.OPEN,
                  rev=h.get("coachRev", 0)) for h in reversed(state["history"])]
    shift = training.time_offset(wallet) if "session" in wallet else 0
    return training.mask(dict(groups=groups, fills=fills, missing=missing), shift)


def _growth_table(db):
    db.execute("CREATE TABLE IF NOT EXISTS coach_activity "
               "(kind TEXT NOT NULL, day INTEGER NOT NULL, PRIMARY KEY(kind,day))")


def backtested(desk):
    """First successful strategy run. Never grant rewards from client input."""
    with desk.db:
        _growth_table(desk.db)
        desk.db.execute("INSERT OR IGNORE INTO coach_activity VALUES ('test',0)")


def _longest(values):
    longest = current = 0
    for ok in values:
        current = current + 1 if ok else 0
        longest = max(longest, current)
    return longest


def _growth(desk):
    """Collect unique retained exercises plus both active wallets.

    Streaks do not join unrelated exercises. Reloading the page and resuming
    an existing session never award a second completion.
    """
    sessions = desk.library.catalog(desk.wallets["replay"])["sessions"]
    ch = challenge.catalog(sessions)["profile"]
    blinds = sum(1 for s in sessions if s["blind"] and s["finished"]
                 and s["progress"] == s["steps"] and s["fills"])
    with desk.db:
        _growth_table(desk.db)
        did_test = bool(desk.db.execute("SELECT 1 FROM coach_activity WHERE kind='test'").fetchone())
    totals = dict(trades=0, planned=0, budget=0, reviewed=0, streakPlan=0, streakBudget=0)
    days = set()

    def count(account):
        groups, _ = _groups(account)
        order = {h["id"]: i for i, h in enumerate(account["history"])}
        complete = sorted((g for g in groups if g["end"] is not None),
                          key=lambda g: order[g["fills"][-1]])
        plan, budget = [], []
        for g in complete:
            held = g["end"] > g["start"]
            b = held and bool(g["budget"]) and not g["overBudget"] and not g["liquidated"]
            budget.append(b)
            plan.append(b and g["completePlan"] and not g["widened"])
            totals["trades"] += int(held)
        for key, values in (("planned", plan), ("budget", budget)):
            totals[key] += sum(values)
        totals["streakPlan"] = max(totals["streakPlan"], _longest(plan))
        totals["streakBudget"] = max(totals["streakBudget"], _longest(budget))
        for h in account["history"]:
            if h.get("reflection") and h.get("reviewDay") is not None:
                days.add(h["reviewDay"])
                totals["reviewed"] += 1

    for wallet in desk.wallets.values():
        count(wallet["account"])
    for (saved,) in desk.db.execute("SELECT payload FROM practices"):
        count(json.loads(saved)["account"])
    streak = 0
    for d in days:
        if d - 1 in days:
            continue
        run = 1
        while d + run in days:
            run += 1
        streak = max(streak, run)
    totals.update(reviewDays=streak, blind=blinds, backtest=int(did_test),
                  challenges=len(ch["badges"]), challengeXP=ch["xp"])
    sources = dict(plans=3*totals["planned"], budgets=2*totals["budget"],
                   reviews=5*len(days), challenges=ch["xp"],
                   tests=25*int(did_test), blind=15*blinds)
    xp = sum(sources.values())
    return dict(counts=totals, sources=sources, xp=xp,
                level=min(50, xp//100+1), challengeCount=len(challenge.RULES))


def _annotate(desk, mode, wallet, req):
    if not req.get("generation") or req["generation"] != wallet["generation"]:
        raise ValueError("账户已更新，请刷新交易记录")
    mood, note = _validate(req.get("mood", "")), req.get("note", "")
    if not isinstance(note, str) or len(note) > 500 or any(
            not c.isprintable() and c != "\n" for c in note):
        raise ValueError("复盘备注最多 500 字，请勿输入控制字符")
    new = copy.deepcopy(wallet)
    h = next((h for h in new["account"]["history"] if h["id"] == req.get("id")), None)
    if not h or h["reason"] == journal.FUNDING:
        raise ValueError("找不到这笔开仓或平仓记录")
    if req.get("rev", 0) != h.get("coachRev", 0):
        raise ValueError("这条备注已修改，请刷新后重试")
    if h.get("mood") != mood:
        h["moodAtOrder"] = False
    h.update(reflection=note.strip(), mood=mood, coachRev=h.get("coachRev", 0)+1)
    if note.strip():
        h.setdefault("reviewDay", int(time.time()//86400))
    desk.save(mode, new)
    return new


def handle(desk, mode, req):
    with desk.lock:
        wallet = desk.wallets[mode]
        if req.get("generation", wallet["generation"]) != wallet["generation"]:
            raise ValueError("账户已更新，请刷新重试")
        op = req.get("op", "report")
        if op == "growth":
            return _growth(desk)
        if op == "annotate":
            wallet = _annotate(desk, mode, wallet, req)
        elif op != "report":
            raise ValueError("未知复盘操作")
        return _report(wallet)
