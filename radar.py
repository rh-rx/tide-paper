"""Watch-only market breadth, replay-safe charts and anomaly measurements."""
import logging
import threading
import time

import market
import training

STEP = training.STEP
KEYS = tuple(m+":"+s for m in ("spot", "perp") for s in market.RADAR_SYMBOLS)
INTERVALS = ("5m", "15m", "1h", "4h")
log = logging.getLogger(__name__)


class RadarBoard:
    """One lazy pair of workers per feed shared by all windows and accounts.

    The HTTP handler only reads cached results. Instrument interest expires
    automatically after a window closes. Public network I/O never owns a
    desk, trading quote, or radar cache lock.
    """
    def __init__(self, adapter, stop):
        self.adapter = adapter
        self.stop = stop
        self.lock = threading.Lock()
        self.started = False
        self.until = {}
        self.focus = {}
        self.tickers = {}
        self.bars = {}
        self.next_bars = {}
        self.next_ticks = {}

    def read(self, keys, focus):
        now = time.monotonic()
        with self.lock:
            self.until.update({k: now+18 for k in keys})
            self.focus.update({k: now+9 for k in focus})
            if not self.started and keys:
                self.started = True
                for task in (self._prices, self._candles):
                    threading.Thread(target=self._loop, args=(task,), daemon=True,
                                     name="radar"+task.__name__).start()
            return ({k: self.tickers[k] for k in keys if k in self.tickers},
                    {k: self.bars[k] for k in keys if k in self.bars})

    def _loop(self, task):
        while not self.stop.is_set():
            try:
                delay = task()
            except market.UNAVAILABLE as exc:
                log.debug("Radar unavailable: %s", exc)
                delay = 2
            self.stop.wait(delay)

    def _prices(self):
        now = time.monotonic()
        with self.lock:
            active = {k.split(":")[0] for k,t in self.until.items() if t>now}
            due = sorted((self.next_ticks.get(m,0),m) for m in active)
            if not due or due[0][0]>now:
                return .7
            kind = due[0][1]
            self.next_ticks[kind] = now+9
        incoming = self.adapter.tickers(kind)
        with self.lock:
            for key in KEYS:
                if not key.startswith(kind+":"):
                    continue
                if key not in incoming:
                    self.tickers.pop(key, None)
                elif self.tickers.get(key,{}).get("ts",0) <= incoming[key]["ts"]:
                    self.tickers[key] = incoming[key]
        return .45

    def _candles(self):
        now = time.monotonic()
        with self.lock:
            due = [k for k,t in self.until.items() if t>now and self.next_bars.get(k,0)<=now]
            if not due:
                return .7
            key = min(due, key=lambda k:(self.focus.get(k,0)<=now, self.next_bars.get(k,0)))
            self.next_bars[key] = now+36
        rows = self.adapter.candles(key)
        # A candle may change until the end of the interval. Refresh just
        # after the next close, prioritising the visible multi-chart panels.
        stamp = market._now()
        edge = stamp//STEP*STEP
        finished = [row for row in rows if row[0]+STEP<=stamp]
        with self.lock:
            if finished:
                self.bars[key] = finished
                if finished[-1][0] == edge-STEP:
                    self.next_bars[key] = time.monotonic()+(edge+STEP-stamp)/1000+1
        return 1.15


def _metrics(key, q, bars, now, replay):
    """Only completed bars ending at the current cursor qualify for signals."""
    kind, symbol = key.split(":")
    current = q is not None and 0 <= now-q["ts"] <= 15_000
    last = q.get("last") if q else None
    edge = (now+int(replay))//STEP*STEP
    asof = bars[-1][0]+STEP if bars else None
    recent = asof == edge
    change = q.get("change") if current else None
    if current and change is None and recent:
        target = q["ts"]-86_400_000
        ref = next((b[1] for b in bars if b[0]<=target<b[0]+STEP), None)
        if ref:
            change = (last/ref-1)*100

    def ready(n):
        return recent and len(bars)>=n and bars[-n][0] == edge-n*STEP

    def move(n):
        return (bars[-1][4]/bars[-n][1]-1)*100 if ready(n) else None

    ratio = None
    if ready(21):
        prev = sum(r[5] for r in bars[-21:-1])/20
        if prev>0:
            ratio = bars[-1][5]/prev
    turnover = funding = volume = None
    if current:
        volume = q["volume"]
        turnover = q.get("turnover")
        if turnover is None:
            turnover = last*volume
        if kind == "perp":
            funding = q.get("historicalFunding" if replay else "funding")
    return dict(key=key, symbol=symbol, market=kind, tradable=symbol in market.PAIRS,
                price=last, fresh=current, ts=q["ts"] if q else None, funding=funding,
                change=change, turnover=turnover, volume=volume, ratio=ratio,
                move5=move(1), move15=move(3), move60=move(12), barTime=asof,
                series=[b[4] for b in bars[-36:]], ready=recent,
                window=q.get("window",288) if q else None)


def _verify(req, field, size):
    vals = req.get(field, [])
    if (not isinstance(vals,list) or len(vals)>size
            or any(not isinstance(k,str) or k not in KEYS for k in vals)):
        raise ValueError("请使用雷达提供的交易对")
    return list(dict.fromkeys(vals))


def handle(desk, mode, req):
    if mode not in ("live","replay") or not isinstance(req,dict):
        raise ValueError("雷达请求无效")
    interval = req.get("interval","5m")
    if interval not in INTERVALS:
        raise ValueError("雷达图表仅支持 5 分钟至 4 小时周期")
    focus = _verify(req,"charts",6)
    selected = _verify(req,"keys",len(KEYS)) or KEYS
    replay = mode == "replay"
    shift = 0
    if replay:
        with desk.lock:
            wallet = desk.wallets["replay"]
            run = wallet["session"]
            if req.get("session") not in (None,run["id"]):
                raise ValueError("回放场次已更新")
            quotes, now = desk.prices(mode, wallet)
            keys = [k for k in selected if k in quotes]
            idx = wallet["index"]
            floor = max(run["start"]-run["lead"], idx-719)
            bars = {k: desk.replay.data[k][floor:idx+1] for k in keys}
            shift = training.time_offset(wallet)
    else:
        keys = list(selected)
        feed = desk.feed
        if not feed:
            raise ValueError("离线启动仅支持回放行情")
        quotes, bars = feed.radar(keys, focus) if hasattr(feed,"radar") else ({},{})
        # Use the freshest trading feed timestamp for the four core pairs.
        for k, q in feed.quotes().items():
            if k in keys and q["ts"] >= quotes.get(k,{}).get("ts",0):
                quotes[k] = {**q, "turnover": quotes.get(k,{}).get("turnover")}
        now = market._now()
    data = []
    charts = {}
    for k in keys:
        rows = bars.get(k,[])
        row = _metrics(k,quotes.get(k),rows,now,replay)
        if shift:
            for field in ("ts","barTime"):
                if row[field] is not None:
                    row[field] += shift
        data.append(row)
        if k in focus:
            charts[k] = training.aggregate(rows,interval,shift)[-160:]
    return dict(rows=data,charts=charts,now=now+shift,interval=interval,mode=mode)
