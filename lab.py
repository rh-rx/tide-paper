"""Local strategy experiments and copy-on-write decision replay.

Only record() participates in the main wallet transaction. Branches reference
the immutable ledger prefix by length, plus the small mutable positions/orders
snapshot. A branch has no path back to the live execution API.
"""
import copy
import json
import math
import secrets
import time

import compare
import engine
import risk
import training


def _pack(data):
    return json.dumps(data, allow_nan=False, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def init(db):
    db.execute("CREATE TABLE IF NOT EXISTS lab_rules(id TEXT PRIMARY KEY, payload TEXT NOT NULL, created INTEGER)")
    db.execute("""CREATE TABLE IF NOT EXISTS lab_events(
        book TEXT, seq TEXT, frame INTEGER, PRIMARY KEY(book,seq))""")
    db.execute("""CREATE TABLE IF NOT EXISTS lab_frames(
        id INTEGER PRIMARY KEY, book TEXT, payload TEXT NOT NULL)""")
    db.execute("CREATE INDEX IF NOT EXISTS lab_frames_by_book ON lab_frames(book,id)")
    db.execute("""CREATE TABLE IF NOT EXISTS lab_tape(
        id INTEGER PRIMARY KEY, book TEXT, ts INTEGER, idx INTEGER, value REAL, quotes TEXT)""")
    db.execute("CREATE INDEX IF NOT EXISTS lab_tape_by_book ON lab_tape(book,id)")
    db.execute("""CREATE TABLE IF NOT EXISTS lab_branches(
        id TEXT PRIMARY KEY, book TEXT, seq TEXT, payload TEXT NOT NULL, created INTEGER)""")
    db.execute("CREATE INDEX IF NOT EXISTS lab_branches_by_book ON lab_branches(book,seq)")


def _name(text):
    if not isinstance(text, str) or not text.strip() or not text.isprintable() or len(text.strip()) > 40:
        raise ValueError("名称请填 1 至 40 个可见字符")
    return text.strip()


def _id(item):
    if not isinstance(item, str) or not 1 <= len(item) <= 48:
        raise ValueError("记录标识无效，请刷新")
    return item


def _num(d, key, label, lo, hi, integer=False):
    return compare._number(d.get(key), label, lo, hi, integer)


# The small rule grammar is deliberately declarative. All expressions are
# preselected indicators, never arbitrary user code or input expressions.
def _conditions(conditions, required=False):
    if not isinstance(conditions, list) or not int(required) <= len(conditions) <= 6:
        raise ValueError("至少设置一个入场条件，每组最多六条")
    terms = []
    for item in conditions:
        if not isinstance(item, dict):
            raise ValueError("条件格式有误")
        kind, op = item.get("kind"), item.get("op")
        if kind not in ("ema","sma","priceEma","priceSma","volume","rsi","macd"):
            raise ValueError("指标无效")
        if op not in ("up","down","gt","lt"):
            raise ValueError("比较方式无效")
        period = _num(item,"period","指标周期",2,500,True) if kind!="macd" else 12
        if kind in ("ema","sma"):
            value = _num(item,"value","慢线周期",period+1,1000,True)
        elif kind=="volume":
            value = _num(item,"value","成交量倍数",0,1000)
        elif kind=="rsi":
            value = _num(item,"value","RSI 水平",0,100)
        else:
            value = 0
        terms.append(dict(kind=kind,op=op,period=period,value=value))
    return terms


def strategy(item):
    if not isinstance(item,dict):
        raise ValueError("请先选择或编辑策略")
    cfg = dict(name=_name(item.get("name")), entry=_conditions(item.get("entry"),True),
               exit=_conditions(item.get("exit")), direction=item.get("direction"))
    if cfg["direction"] not in ("long","short"):
        raise ValueError("方向无效")
    for key in ("entryMode","exitMode"):
        cfg[key] = item.get(key)
        if cfg[key] not in ("all","any"):
            raise ValueError("信号组合无效")
    cfg.update(leverage=_num(item,"leverage","杠杆",1,100,True),
               fraction=_num(item,"fraction","投入可用余额比例",.01,100),
               hold=_num(item,"hold","最长持有",0,30000,True),
               take=_num(item,"take","止盈",0,99), stop=_num(item,"stop","止损",0,99))
    if not any(cfg[k] for k in ("hold","take","stop","exit")):
        raise ValueError("请启用至少一个退出条件")
    return cfg


def _averages(values, n, exp):
    out, mean, total, count = [], 0., 0., 0
    for i, x in enumerate(values):
        if x is None:
            out.append(None)
            continue
        count += 1
        if exp:
            mean += (x-mean)/(count if count <= n else (n+1)/2)
        else:
            total += x
            if count > n:
                total -= values[i-n]
            mean = total/n
        out.append(mean if count >= n else None)
    return out


def _rsi(values, n):
    out, up, down = [None], 0., 0.
    for i in range(1,len(values)):
        diff = values[i]-values[i-1]
        up += (max(diff,0)-up)/min(i,n)
        down += (max(-diff,0)-down)/min(i,n)
        out.append((100*up/(up+down) if up+down else 50.) if i>=n else None)
    return out


def _signals(terms, mode, rows):
    """Evaluate every close including its own data, consumed at the NEXT open."""
    size = len(rows)
    if not terms:
        return [False]*size
    prices = [r[4] for r in rows]
    results = []
    for term in terms:
        kind, op, n, v = (term[k] for k in ("kind","op","period","value"))
        if kind in ("ema","sma"):
            left = _averages(prices,n,kind=="ema")
            right = _averages(prices,v,kind=="ema")
        elif kind in ("priceEma","priceSma"):
            left = prices
            right = _averages(prices,n,kind=="priceEma")
        elif kind=="volume":
            left = [r[5] for r in rows]
            previous = _averages(left,n,False)
            right = [None]+[x*v if x is not None else None for x in previous[:-1]]
        elif kind=="rsi":
            left,right = _rsi(prices,n), [v]*size
        else:
            fast,slow = _averages(prices,12,True),_averages(prices,26,True)
            left = [a-b if b is not None else None for a,b in zip(fast,slow)]
            right = _averages(left,9,True)
        old = None
        flags = []
        for a,b in zip(left,right):
            d = a-b if a is not None and b is not None else None
            match = False
            if d is not None:
                if op=="gt":
                    match = d>0
                elif op=="lt":
                    match = d<0
                elif old is not None:
                    match = old<=0<d if op=="up" else old>=0>d
            flags.append(match)
            old = d
        results.append(flags)
    combine = any if mode=="any" else all
    return [combine(row) for row in zip(*results)]


def _enrich(report, cfg):
    completed, running = [], 0.
    for h in report["history"]:
        running += h["pnl"]
        if h["reason"] not in ("资金费","买入","开多","开空"):
            completed.append(running)
            running = 0.
    report.update(name=cfg["name"], strategy=cfg,
                  win=100*sum(p>0 for p in completed)/len(completed) if completed else None,
                  expectancy=math.fsum(completed)/len(completed) if completed else None)
    return report


def backtest(cfg, key, sample, rows, settings):
    """A single isolated lot. Same engine spread, fees, funding and trigger paths."""
    market,symbol = key.split(":")
    spot = market=="spot"
    if spot and (cfg["direction"]!="long" or cfg["leverage"]!=1):
        raise ValueError("现货仅可买入，杠杆须为 1 倍。请检查当前与对照策略。")
    enters = _signals(cfg["entry"],cfg["entryMode"],rows)
    exits = _signals(cfg["exit"],cfg["exitMode"],rows)
    state = engine.new_account(settings)
    state["model"] = "ohlc-v2"
    curve = [settings["capital"]]
    take,stop,hold = cfg["take"]/100,cfg["stop"]/100,cfg["hold"]
    funding = sample.funding if not spot else {}
    leverage = cfg["leverage"]
    rate = settings[market+"Fee"]
    trade = dict(action="order",market=market,symbol=symbol,type="market",
                 side="buy" if spot else cfg["direction"],leverage=leverage)
    start = skipped = 0
    for i,row in enumerate(rows):
        just_closed = False
        if i and exits[i-1] and state["positions"]:
            ts,opened = row[:2]
            pos = state["positions"][0]
            # A gap may hit a protective exit first at the opening quote.
            q = compare._quote(key,ts,opened)
            if funding.get(ts) and pos["ts"]<ts:
                pos["mark"] = opened
                engine._settle_funding(state,pos,funding[ts],ts,"历史资金费结算")
            pos["mark"] = opened
            engine._protect_positions(state,[(pos,dict(q[key],liquidity=row[5]))],ts,"5 分钟开盘")
            if state["positions"]:
                engine.trade(state,q,ts,dict(action="close",id=pos["id"]))
                state["history"][-1].update(reason="信号退出", trigger="上根收盘满足退出条件，按下根开盘退出")
            just_closed = True
        if i and not just_closed and enters[i-1] and not state["positions"]:
            # Fraction includes its entry fee. A 100% allocation remains valid.
            amount = state["cash"] * cfg["fraction"]/100/(1 + rate*leverage)
            if amount < .01:
                skipped += 1
            else:
                compare._enter(state,(take,stop,hold),dict(trade,amount=amount),key,row)
                start = i
        compare._advance(state,key,row,hold,i-start+1,funding,sample.details)
        curve.append(compare._equity(state,row[4]))
    report = compare._report(state,curve,rows[-1][4])
    report.update(skipped=skipped, signals=sum(enters[:-1]))
    return _enrich(report,cfg)


def _experiment(desk, req):
    dataset = _id(req.get("dataset"))
    key = training.pair(req.get("market"),req.get("symbol"))
    phase = req.get("phase")
    if phase not in ("practice","validation"):
        raise ValueError("请选择练习或验证")
    split = _num(req,"split","练习占比",50,90,True)
    settings = dict(engine.DEFAULT_SETTINGS, capital=_num(req,"capital","虚拟本金",1,100_000_000),
                    slippage=round(_num(req,"slip","滑点百分比",0,5)/100,6))
    settings[req["market"]+"Fee"] = round(_num(req,"fee","手续费百分比",0,5)/100,6)
    configs = [strategy(req.get("strategy"))]
    with desk.lock:
        desk.check_comparison(dataset,key)
        if req.get("compare"):
            row = desk.db.execute("SELECT payload FROM lab_rules WHERE id=?",(_id(req["compare"]),)).fetchone()
            if not row:
                raise ValueError("未找到对照策略")
            configs.append(json.loads(row[0]))
        sample = desk.library.load(dataset)
        if key not in sample.data:
            raise ValueError("行情样本没有这个品种")
        signature = _pack([configs,dataset,key,split,settings])
        tickets = desk.__dict__.setdefault("lab_tickets",{})
        if phase=="validation" and tickets.get(_id(req.get("ticket")))!=signature:
            raise ValueError("参数已改变或练习记录已过期，请先重新运行练习段")
    rows = sample.data[key]
    boundary = len(rows)*split//100
    rows = rows[:boundary] if phase=="practice" else rows[boundary:]
    if len(rows)<2:
        raise ValueError("样本过短")
    legs = [backtest(c,key,sample,rows,settings) for c in configs]
    result = dict(phase=phase, start=rows[0][0], end=rows[-1][0]+training.STEP-1,
                  count=len(rows), legs=legs, settings=settings, pair=key)
    with desk.lock:
        desk.check_comparison(dataset,key)
        if phase=="practice":
            if len(tickets)>=32:
                tickets.pop(next(iter(tickets)))
            result["ticket"] = secrets.token_hex(12)
            tickets[result["ticket"]] = signature
        import coach
        coach.backtested(desk)
    return result


def _copy_frame(before):
    # Prefixes of these append-only lists are recovered by length. A curve
    # cannot be used as storage as the engine thins old points over time.
    state = before["account"]
    excluded = ("history","protections","curve","capitalChanges","coachRange")
    return dict(state={k:v for k,v in state.items() if k not in excluded},
                size=len(state["history"]), notes=len(state.get("protections",[])),
                idx=before["index"],adjustments=len(state.get("capitalChanges",[])))


def _quotes(desk, mode, wallet):
    q,ts = desk.prices(mode,wallet)
    if mode=="replay":
        return q,ts
    keys = ("mark","bid","ask","last","ts","funding","liquidity","volume")
    return {k:{f:qv[f] for f in keys if f in qv and type(qv[f]) in (int,float)
               and math.isfinite(qv[f])} for k,qv in q.items() if isinstance(qv,dict)},ts


def record(desk, mode, before, after):
    """Called from Desk.save inside its transaction. No nested commit here."""
    replay = mode=="replay"
    if replay:
        book = after["session"]["id"]
        if not before or book!=before["session"]["id"]:
            if before and not before["session"]["key"] and not after["session"]["key"]:
                _forget_book(desk.db,before["session"]["id"])
            return
    else:
        if "labBook" not in after:
            after["labBook"] = secrets.token_hex(8)
        book = after["labBook"]
        if before and before.get("labBook")!=book and not after["account"]["history"]:
            # A reset should also dispose of the old private market tape.
            _forget_book(desk.db,before.get("labBook"))
    if not before or before is after:
        return
    state, old = after["account"], before["account"]
    if not state["history"]:
        return
    changes = state["history"][len(old["history"]):]
    fills = [h for h in changes if h["reason"]!="资金费"]
    # Replay bars are already local. For the tape, record only valuation
    # marks at each saved observation, never a duplicate quote history.
    if replay:
        ts = desk.replay.now(after["index"])
        q = {}
        equity = state["curve"][-1][1] if state["curve"] else state["settings"]["capital"]
    else:
        q,ts = _quotes(desk,mode,after)
        equity = engine._summary(state,q,ts)["equity"]
    tape = desk.db.execute("INSERT INTO lab_tape(book,ts,idx,value,quotes) VALUES(?,?,?,?,?)",
                           (book,ts,after["index"],equity,None if replay else _pack(q)))
    if not fills:
        return
    prev = _copy_frame(before)
    if replay:
        q,ts = _quotes(desk,mode,before)
    prev.update(ts=ts, tape=tape.lastrowid, value=engine._summary(old,q,ts)["equity"])
    cursor = desk.db.execute("INSERT INTO lab_frames(book,payload) VALUES(?,?)",(book,_pack(prev)))
    desk.db.executemany("INSERT INTO lab_events(book,seq,frame) VALUES(?,?,?)",
                        [(book,h["id"],cursor.lastrowid) for h in fills])


def _forget_book(db,book):
    for table in ("lab_events","lab_frames","lab_tape","lab_branches"):
        db.execute(f"DELETE FROM {table} WHERE book=?",(book,))


DEMO = "demo"
DEMO_KEY = "perp:BTC"


def _demo(sample):
    """A first-run tutorial generated by the same fill and trigger code."""
    start = training.START
    session = training.session(sample,engine.DEFAULT_SETTINGS,key=DEMO_KEY,start=start,steps=96)
    session.update(id=DEMO,finished=True)
    account = engine.new_account()
    account["model"] = "ohlc-v2"
    wallet = dict(account=account,session=session,index=start)
    frame = _copy_frame(copy.deepcopy(wallet))
    frame.update(ts=sample.now(start),tape=0,value=account["cash"])
    ref = sample.data[DEMO_KEY][start][4]
    engine.trade(account,sample.quotes(start,DEMO_KEY),sample.now(start),
                 dict(action="order",market="perp",symbol="BTC",type="market",
                      side="long",leverage=5,amount=500,tp=ref*1.02,sl=ref*.995))
    for i in range(start+1,session["end"]+1):
        sample.advance(account,i,DEMO_KEY)
    wallet["index"] = session["end"]
    return wallet,frame


def _events(wallet):
    keys = ("id","ts","reason","symbol","market","side","price","qty","leverage","pnl","tp","sl")
    return [{k:h[k] for k in keys if k in h}
            for h in reversed(wallet["account"]["history"]) if h["reason"]!="资金费"]


def _source(desk,mode,book):
    if training.is_blind(desk.wallets["replay"]):
        raise ValueError("请先结束当前盲测，再使用交易时光机")
    if book==DEMO:
        sample = desk.library.builtin
        desk.check_comparison(sample.version,DEMO_KEY)
        source,_ = _demo(sample)
        return source,sample
    if mode=="live":
        source = desk.wallets["live"]
        if source.get("labBook")!=_id(book):
            raise ValueError("账户已更新，请重新选择成交")
        return source,None
    source = desk.library.retrieve(_id(book),desk.wallets["replay"])
    if training.is_blind(source):
        raise ValueError("请先完成这场盲测")
    run = source["session"]
    sample = desk.library.load(run["dataset"])
    for key in [run["key"]] if run["key"] else sample.data:
        desk.check_comparison(sample.version,key)
    return source,sample


def _load(desk, mode, book, seq):
    source,sample = _source(desk,mode,book)
    state = source["account"]
    target = next((h for h in state["history"] if h["id"]==seq and h["reason"]!="资金费"),None)
    if not target:
        raise ValueError("未找到所选成交")
    if book==DEMO:
        _,frame = _demo(sample)
        if seq!=state["history"][0]["id"]:
            raise ValueError("示例仅提供开仓前的快照")
        tape = [(ts,frame["idx"]+i,value,None) for i,(ts,value) in enumerate(state["curve"])]
    else:
        query = """SELECT f.payload FROM lab_events e JOIN lab_frames f ON f.id=e.frame AND f.book=e.book
                   WHERE e.book=? AND e.seq=?"""
        row = desk.db.execute(query,(book,seq)).fetchone()
        if not row:
            raise ValueError("这笔记录没有成交前快照，无法可靠还原。请从新交易或演示场次开始。")
        frame = json.loads(row[0])
        tape = desk.db.execute("""SELECT ts, idx, value, quotes FROM lab_tape
                               WHERE book=? AND id>=? ORDER BY id LIMIT 30001""",
                               (book,frame["tape"])).fetchall()
    if not tape:
        raise ValueError("缺少行情采样，无法还原")
    if sample:
        run = source["session"]
        start = frame["idx"]
        limit = min(run["end"],start+30000)
        # Include the valuation at the decision, then one point per completed candle.
        marks = {idx:value for ts,idx,value,_ in tape if start<=idx<=limit}
        times = [sample.now(i) for i in range(start,limit+1)]
        q = sample.quotes(start,run["key"],run["start"]-run["lead"])
        actual = []
        for i in range(start,min(source["index"],limit)+1):
            if i not in marks and i!=start:
                break
            actual.append(marks.get(i,frame["value"]))
        frames = None
        truncated = limit<run["end"]
    else:
        run = None
        truncated = len(tape)>30000
        frames = [(ts,json.loads(raw or "{}")) for ts,_,_,raw in tape[:30000]]
        times = [ts for ts,_ in frames]
        actual = [float(x[2]) for x in tape[:30000]]
        q = frames[0][1]
    # Adjust deposits/withdrawals out of the recorded baseline for comparisons.
    changes = state.get("capitalChanges",[])[frame.get("adjustments",0):]
    if changes:
        offset = cursor = 0
        for i in range(len(actual)):
            while cursor<len(changes) and changes[cursor]["ts"]<=times[i]:
                offset += changes[cursor]["delta"]
                cursor += 1
            actual[i] -= offset
    before = frame["state"]
    before["history"] = state["history"][:frame["size"]]
    before["protections"] = state.get("protections",[])[:frame["notes"]]
    before["curve"] = []
    before["capitalChanges"] = []
    wallet = dict(account=before,index=frame["idx"],**({"session":run} if run else {}))
    saved = list(_saved(desk.db,"lab_branches",book,seq))
    key = engine._instrument(target)
    quote = engine._quote(q,target,times[0])
    context = dict(source=source, initial=wallet, sample=sample, frames=frames, q=q, key=key,
                   target=target, seq=seq, book=book, times=times, actual=actual,
                   value=frame["value"], saved=saved, mark=quote["mark"] if quote else None,
                   truncated=truncated, adjustments=len(changes))
    return context


def _context(ctx):
    h = ctx["target"]
    state = ctx["initial"]["account"]
    p = next((p for p in state["positions"] if p["id"]==h["positionId"]),None)
    pending = any(o["id"]==h.get("orderId") for o in state["orders"])
    return dict(mark=ctx["mark"],start=ctx["times"][0],value=ctx["value"],cash=state["cash"],
                position=bool(p), pending=pending, saved=ctx["saved"], total=len(ctx["times"])-1,
                observed=len(ctx["actual"])-1, live=not bool(ctx["sample"]),truncated=ctx["truncated"],
                adjustments=ctx["adjustments"], other=len(state["positions"])+len(state["orders"]),
                first=h["reason"] in ("买入","开多","开空"),
                amount=h["price"]*h["qty"]/h["leverage"], side=(p or h)["side"],
                tp=(p or h).get("tp"), sl=(p or h).get("sl"), leverage=h["leverage"])


def _branch_config(req,ctx):
    if not isinstance(req,dict):
        raise ValueError("分支参数无效")
    action = req.get("choice")
    if action not in ("skip","order","close","protect","hold"):
        raise ValueError("请先选择替代决策")
    h = ctx["target"]
    perp = h["market"]=="perp"
    cfg = dict(name=_name(req.get("name")),choice=action)
    if action in ("protect","close") and not _context(ctx)["position"]:
        raise ValueError("同笔撮合前该仓位尚未建立，请选择开仓成交进行调整")
    if action in ("order","protect") and perp:
        for field,label in (("tp","止盈价"),("sl","止损价")):
            cfg[field] = _num(req,field,label,0,1e12) or None if req.get(field) else None
    if action=="order":
        side = req.get("side")
        if side not in (("long","short") if perp else ("buy",)):
            raise ValueError("请选择有效方向")
        cfg.update(side=side,amount=_num(req,"amount","投入",.01,1e12),
                   leverage=_num(req,"leverage","杠杆",1,100 if perp else 1,True))
    if action=="close":
        cfg["percent"] = _num(req,"percent","平仓比例",1,100)
    if action=="protect" and not perp:
        raise ValueError("现货请改用平仓或继续持有")
    cfg["exitAt"] = _num(req,"exitAt","定时平仓步数",0,len(ctx["times"])-1,True)
    return cfg


def _apply_choice(ctx,cfg,wallet):
    h = ctx["target"]
    account = wallet["account"]
    choice = cfg["choice"]
    q,ts = ctx["q"],ctx["times"][0]
    pid = h["positionId"]
    if choice!="hold":
        # Remove the order *before* processing this observed quote. Normal
        # trade(cancel) would match the original pending order first.
        for order in list(account["orders"]):
            if order["id"]==h.get("orderId") or order.get("reduceId")==pid:
                account["orders"].remove(order)
                account["cash"] += order["reserved"]
    if choice=="hold" or choice=="skip":
        return pid
    if choice=="order":
        req = dict(action="order",type="market",market=h["market"],symbol=h["symbol"],
                   side=cfg["side"],leverage=cfg["leverage"],amount=cfg["amount"],
                   sl=cfg.get("sl"),tp=cfg.get("tp"),marginMode=h.get("marginMode") or "isolated")
    elif choice=="protect":
        req = dict(action="protect",id=pid,sl=cfg["sl"],tp=cfg["tp"],
                   tp1=None,slLimit=None,trailing=None)
    else:
        req = dict(action="close",id=pid,percent=cfg["percent"])
    risk.enforce(wallet,ts,req)
    count = len(account["history"])
    engine.trade(account,q,ts,req)
    if choice=="order":
        new = next((x for x in reversed(account["history"][count:]) if x["reason"] in ("买入","开空","开多")),None)
        if new:
            return new["positionId"]
        queued = next((o for o in reversed(account["orders"]) if o["ts"]==ts and engine._instrument(o)==ctx["key"]),None)
        if not queued:
            raise ValueError("当前分支触发风控，无法开仓")
        return queued["id"]
    return pid


def _report(name,curve,events,pending=None):
    peak = curve[0]
    drawdown = 0.
    for v in curve:
        peak = max(peak,v)
        if peak>0:
            drawdown = max(drawdown,(peak-v)*100/peak)
    return dict(name=name,curve=curve,equity=curve[-1],net=curve[-1]-curve[0],drawdown=drawdown,
                fees=math.fsum(x["fee"] for x in events),
                funding=math.fsum(x["pnl"] for x in events if x["reason"]=="资金费"),
                uncertain=sum(bool(x.get("ambiguous")) for x in events),
                pending=pending,history=events)


def _simulate(ctx,cfg,steps):
    # All mutable execution fields are branch-local. Earlier ledger entries
    # are immutable and never passed to the web client.
    initial = ctx["initial"]
    wallet = copy.deepcopy(initial)
    state = wallet["account"]
    prefix = len(state["history"])
    pid = _apply_choice(ctx,cfg,wallet)
    sample = ctx["sample"]
    curve = [ctx["value"],engine._summary(state,ctx["q"],ctx["times"][0])["equity"]]
    warning = ""
    for j in range(1,steps+1):
        ts = ctx["times"][j]
        if sample:
            idx = initial["index"]+j
            run = wallet["session"]
            risk.enforce(wallet,ts-training.STEP+1)
            if run.get("legacy"):
                engine.process(state,sample.quotes(idx,run["key"]),ts)
            else:
                sample.advance(state,idx,run["key"])
            q = {}
        else:
            q = ctx["frames"][j][1]
            risk.enforce(wallet,ts)
            engine.process(state,q,ts)
        if cfg["exitAt"]==j:
            if sample:
                q = sample.quotes(idx,run["key"])
            p = next((p for p in state["positions"] if p["id"]==pid),None)
            if not p and ctx["target"]["market"]=="spot":
                p = engine._spot(state,ctx["target"]["symbol"])
            if p:
                try:
                    engine.trade(state,q,ts,dict(action="close",id=p["id"]))
                except ValueError as e:
                    warning = f"第 {j} 步定时退出未执行。{e}"
            else:
                warning = f"第 {j} 步对应仓位已关闭或尚未成交"
        curve.append(engine._summary(state,q,ts)["equity"])
    result = _report(cfg["name"],curve,state["history"][prefix:],len(state["orders"]))
    result.update(warning=warning,open=bool(state["positions"]))
    return result


def _fork(ctx,req):
    total = len(ctx["times"])-1
    steps = _num(req,"steps","回放长度",0,total,True)
    cfg = _branch_config(req.get("config"),ctx)
    base = ctx["source"]["account"]
    prefix = len(ctx["initial"]["account"]["history"])
    actual = ctx["actual"][:steps+1]
    events = [h for h in base["history"][prefix:] if h["ts"]<=ctx["times"][len(actual)-1]]
    original = _report("原始记录",[ctx["value"]]+actual,events)
    legs = [original,_simulate(ctx,cfg,steps)]
    ids = req.get("compare",[])
    if not isinstance(ids,list) or len(ids)>3:
        raise ValueError("最多同时叠加三个已保存分支")
    for ident in ids:
        saved = next((x for x in ctx["saved"] if x["id"]==_id(ident)),None)
        if not saved:
            raise ValueError("未找到所选分支")
        legs.append(_simulate(ctx,saved["config"],steps))
    return dict(legs=legs, times=[ctx["times"][0]]+ctx["times"][:steps+1], observed=len(actual)-1,
                config=cfg, count=steps)


def _saved(db,table="lab_rules",book=None,seq=None):
    if table=="lab_rules":
        saved = db.execute("SELECT id,payload,created FROM lab_rules ORDER BY rowid DESC")
    else:
        saved = db.execute("""SELECT id,payload,created FROM lab_branches
                           WHERE book=? AND seq=? ORDER BY rowid DESC""",(book,seq))
    for ident,raw,ts in saved:
        yield dict(id=ident,config=json.loads(raw),created=ts)


def _write(db,cfg,book=None,seq=None):
    ident = secrets.token_hex(8)
    ts = time.time_ns()//1_000_000
    with db:
        if book is None:
            db.execute("INSERT INTO lab_rules VALUES(?,?,?)",(ident,_pack(cfg),ts))
        else:
            db.execute("INSERT INTO lab_branches VALUES(?,?,?,?,?)",(ident,book,seq,_pack(cfg),ts))
    return dict(id=ident,config=cfg,created=ts)


def _books(desk,mode):
    if mode=="live":
        active = desk.wallets[mode]
        return [dict(id=active.get("labBook"),fills=len(active["account"]["history"]),live=True)]
    return [s for s in desk.library.catalog(desk.wallets["replay"])["sessions"]
            if not s["blind"] or s["finished"]]


def handle(desk,mode,req):
    """Authenticated localhost endpoint, scoped to the selected desk."""
    if not isinstance(req,dict) or mode not in ("live","replay"):
        raise ValueError("实验请求无效")
    action = req.get("action")
    if action=="run":
        return _experiment(desk,req)
    with desk.lock:
        if action=="catalog":
            return dict(datasets=desk.library.catalog(desk.wallets["replay"])["datasets"],
                        rules=list(_saved(desk.db)),books=_books(desk,mode))
        if action=="save":
            return _write(desk.db,strategy(req.get("strategy")))
        book = _id(req.get("book"))
        if action=="events":
            wallet,_ = _source(desk,mode,book)
            events = _events(wallet)
            return dict(events=events[-1:] if book==DEMO else events)
        seq = _id(req.get("seq"))
        ctx = _load(desk,mode,book,seq)
        if action=="context":
            return _context(ctx)
        if action!="fork":
            raise ValueError("未识别的实验请求")
    result = _fork(ctx,req)
    with desk.lock:
        _source(desk,mode,book)
        if req.get("save") is True:
            result["saved"] = _write(desk.db,result["config"],book,seq)
    return result
