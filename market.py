"""Kraken public USD market data only. No account, private key or order API.

Quotes carry a millisecond market-data timestamp, never the time the UI
requested them. A failed refresh does not extend the life of an old quote.
"""
import base64
from copy import deepcopy
from datetime import datetime
from email.utils import parsedate_to_datetime
import hashlib
from http.client import HTTPException, parse_headers
import json
import logging
import math
import os
import socket
import ssl
import threading
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen


SPOT = "https://api.kraken.com/0/public/"
FUTURES = "https://futures.kraken.com/derivatives/api/v3/"
CHARTS = "https://futures.kraken.com/api/charts/v1/trade/"
PAIRS = {"BTC": "XBTUSD", "ETH": "ETHUSD", "SOL": "SOLUSD", "DOGE": "XDGUSD"}
KEYS = {"BTC": "XXBTZUSD", "ETH": "XETHZUSD", "SOL": "SOLUSD", "DOGE": "XDGUSD"}
CONTRACTS = {"BTC": "PF_XBTUSD", "ETH": "PF_ETHUSD", "SOL": "PF_SOLUSD", "DOGE": "PF_DOGEUSD"}
MINUTES = {"1m": 1, "5m": 5, "15m": 15, "1h": 60, "4h": 240, "1d": 1440}
BAD_DATA = (KeyError, TypeError, ValueError, IndexError, OverflowError, AttributeError)
UNAVAILABLE = BAD_DATA + (OSError, HTTPException, EOFError)
log = logging.getLogger(__name__)


def _now():
    return time.time_ns() // 1_000_000


def _num(x):
    v = float(x)
    if not math.isfinite(v) or isinstance(x, bool):
        raise ValueError("Invalid number")
    return v


def _price(x):
    v = _num(x)
    if v <= 0:
        raise ValueError("Unusable price or size")
    return v


def _timestamp(date):
    return int(datetime.fromisoformat(date).timestamp() * 1000)


def _fresh(ts):
    now = _now()
    if not now - 15_000 <= ts <= now + 10_000:
        raise ValueError("Stale data or incorrect local clock")
    return min(ts, now)


def _rest(url, context):
    req = Request(url, headers={"User-Agent": "Tide/2.0 (personal paper simulator)",
                                "Accept": "application/json", "Cache-Control": "no-cache"})
    start = time.monotonic()
    for attempt in range(2):
        try:
            with urlopen(req, timeout=5, context=context) as resp:
                date = resp.headers.get("Date")
                ts = int(parsedate_to_datetime(date).timestamp() * 1000) if date else _now()
                data = json.loads(resp.read(2_000_000))
                break
        except HTTPError:
            raise
        except (OSError, HTTPException):
            if attempt or time.monotonic() - start > 3:
                raise
            time.sleep(0.35)
    if data.get("error") or data.get("result") == "error":
        raise ValueError("Exchange data unavailable")
    if data.get("serverTime"):
        ts = _timestamp(data["serverTime"])
    return data, ts


def _quote(transport, ts, bid, ask, last, high, low, volume, change, mark=None, funding=0.0):
    bid, ask, last = map(_price, (bid, ask, last))
    high, low, volume = _price(high), _price(low), _num(volume)
    if ask < bid or high < low or volume < 0:
        raise ValueError("Invalid ticker")
    return dict(bid=bid, ask=ask, last=last, mark=last if mark is None else _price(mark),
                ts=_fresh(ts), funding=_num(funding), high=high, low=low, volume=volume,
                change=_num(change) if change is not None else None,
                source="Kraken", transport=transport)


# Small RFC 6455 client for a single public text stream, without dependencies.
def _send(conn, opcode, payload):
    size = len(payload)
    length = bytes([128 + size]) if size < 126 else b"\xfe" + size.to_bytes(2)
    mask = os.urandom(4)
    body = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    conn.sendall(bytes([128 + opcode]) + length + mask + body)


def _frames(conn, stream):
    def read(n):
        b = stream.read(n)
        if len(b) != n:
            raise EOFError
        return b

    partial = bytearray()
    while True:
        flags, n = read(2)
        op = flags & 15
        if flags & 112 or n & 128 or op not in (0, 1, 8, 9, 10):
            raise ValueError("Unexpected WebSocket frame")
        if n >= 126:
            n = int.from_bytes(read(2 if n == 126 else 8))
        if n + len(partial) > 256_000 or (op >= 8 and n > 125):
            raise ValueError("Oversized WebSocket message")
        data = read(n)
        if op == 8:
            return
        if op == 9:
            _send(conn, 10, data)
        elif op <= 1:
            partial.extend(data)
            if flags & 128:
                yield json.loads(partial)
                partial.clear()


def _spot_stream(context):
    host = "ws.kraken.com"
    with socket.create_connection((host, 443), timeout=6) as sock, \
            context.wrap_socket(sock, server_hostname=host) as conn, conn.makefile("rb") as stream:
        key = base64.b64encode(os.urandom(16))
        conn.sendall(b"GET /v2 HTTP/1.1\r\nHost: ws.kraken.com\r\nUpgrade: websocket\r\n"
                     b"Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\n"
                     b"Sec-WebSocket-Key: " + key + b"\r\n\r\n")
        if stream.readline(4096).split()[1] != b"101":
            raise ValueError("WebSocket upgrade refused")
        headers = parse_headers(stream)
        # RFC 6455 section 4.2.2 requires this exact server response.
        digest = hashlib.sha1(key + b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest()
        if headers.get("Sec-WebSocket-Accept") != base64.b64encode(digest).decode():
            raise ValueError("Invalid upgrade response")
        params = dict(channel="ticker", symbol=[s + "/USD" for s in PAIRS], event_trigger="bbo")
        _send(conn, 1, json.dumps(dict(method="subscribe", params=params)).encode())
        yield from _frames(conn, stream)


class Market:
    def __init__(self):
        self._ssl = ssl.create_default_context()
        self._lock = threading.Lock()
        self._data = {}
        self._cache = {}
        self._cache_locks = {}
        self._baselines = {}
        self._stop = threading.Event()
        self._started = False
        self._spot_online = True
        self._radar = None

    def radar(self, keys, focus):
        """A separate, lazy watch-only cache. Never add radar data to quotes()."""
        from radar import RadarBoard
        with self._lock:
            if self._radar is None:
                self._radar = RadarBoard(KrakenRadar(self._ssl), self._stop)
            board = self._radar
            online = self._spot_online
        quotes, candles = board.read(keys, focus)
        if not online:
            quotes = {k: q for k, q in quotes.items() if not k.startswith("spot:")}
        return quotes, candles

    def start(self):
        with self._lock:
            if self._started:
                return
            self._started = True
        for fn in (self._spot_ws, self._spot_rest, self._perps, self._baselines_rest):
            threading.Thread(target=self._run, args=(fn,), daemon=True, name=fn.__name__).start()

    def stop(self):
        self._stop.set()

    def _run(self, task):
        retry = 2
        while not self._stop.is_set():
            try:
                delay = task()
                retry = 2
            except UNAVAILABLE as exc:
                log.debug("%s disconnected: %s", task.__name__, exc)
                delay, retry = retry, min(30, retry * 2)
            self._stop.wait(delay)

    def quotes(self):
        with self._lock:
            return {k: q.copy() for k, q in self._data.items()}

    def _store(self, name, q, baseline=None):
        with self._lock:
            prev = self._data.get(name)
            if name.startswith("spot:") and not self._spot_online:
                return
            if prev and prev["ts"] > q["ts"]:
                return
            if baseline:
                self._baselines[name.split(":")[1]] = (q["ts"], baseline)
            self._data[name] = q

    def _spot_ws(self):
        for msg in _spot_stream(self._ssl):
            if self._stop.is_set():
                break
            if msg.get("channel") == "status":
                with self._lock:
                    self._spot_online = msg["data"][0]["system"] == "online"
                    if not self._spot_online:
                        for s in PAIRS:
                            self._data.pop("spot:" + s, None)
            if msg.get("channel") != "ticker":
                continue
            for item in msg["data"]:
                try:
                    symbol, currency = item["symbol"].split("/")
                    if symbol not in PAIRS or currency != "USD":
                        continue
                    q = _quote("WS", _timestamp(item["timestamp"]), item["bid"], item["ask"],
                               item["last"], item["high"], item["low"], item["volume"],
                               item["change_pct"])
                    baseline = _price(q["last"] - _num(item["change"]))
                    self._store("spot:" + symbol, q, baseline)
                except BAD_DATA:
                    continue
        return 3

    def _spot_rest(self):
        # An idle market may go several seconds without any BBO changes.
        quotes = self.quotes()
        stale = []
        for symbol in PAIRS:
            q = quotes.get("spot:" + symbol, {})
            if q.get("transport") != "WS" or _now() - q["ts"] > 4500:
                stale.append(symbol)
        if not stale:
            return 1
        data, ts = _rest(SPOT + "Ticker?pair=" + ",".join(PAIRS.values()), self._ssl)
        for symbol in stale:
            try:
                t = data["result"][KEYS[symbol]]
                last = _price(t["c"][0])
                with self._lock:
                    ref_ts, baseline = self._baselines.get(symbol, (0, None))
                change = (last / baseline - 1) * 100 if baseline and ts - ref_ts < 600_000 else None
                q = _quote("REST", ts, t["b"][0], t["a"][0], last,
                           t["h"][1], t["l"][1], t["v"][1], change)
                self._store("spot:" + symbol, q)
            except BAD_DATA:
                continue
        return 1.5

    def _baselines_rest(self):
        # REST "o" is midnight UTC, not a rolling day. Approximate the latter
        # from a five-minute bar only for symbols needing the fallback.
        for symbol in PAIRS:
            with self._lock:
                q = self._data.get("spot:" + symbol, {})
                updated = self._baselines.get(symbol, (0, None))[0]
            if q.get("transport") == "REST" and _now() - updated > 300_000:
                target = _now() - 86_400_000
                rows = self.candles("spot", symbol, "5m")
                bars = [row for row in rows if target - 300_000 <= row[0] <= target]
                if bars:
                    with self._lock:
                        self._baselines[symbol] = (_now(), bars[-1][1])
                if self._stop.wait(1):
                    break
        return 3

    def _perps(self):
        url = FUTURES + "tickers?symbol=" + ",".join(CONTRACTS.values())
        data, ts = _rest(url, self._ssl)
        tickers = {row["symbol"].upper(): row for row in data["tickers"]}
        for symbol, contract in CONTRACTS.items():
            try:
                t = tickers[contract]
                if t.get("suspended") or t.get("postOnly"):
                    with self._lock:
                        self._data.pop("perp:" + symbol, None)
                    continue
                # Linear PF contracts: relativeFundingRate is a fraction per hour.
                q = _quote("REST", ts, t["bid"], t["ask"], t["last"], t["high24h"],
                           t["low24h"], t["vol24h"], t["change24h"], t["markPrice"],
                           t["relativeFundingRate"])
                self._store("perp:" + symbol, q)
            except BAD_DATA:
                continue
        return 1.25

    def _cached(self, key, ttl, load, empty):
        # Single flight per key. Do not hold the quote lock during I/O.
        with self._lock:
            lock = self._cache_locks.setdefault(key, threading.Lock())
        with lock:
            expires, data = self._cache.get(key, (0, empty))
            if expires <= time.monotonic():
                try:
                    data = load()
                except UNAVAILABLE as exc:
                    log.debug("Market data %r: %s", key, exc)
                    data, ttl = empty, 2
                self._cache[key] = (time.monotonic() + ttl, data)
            return deepcopy(data)

    def candles(self, market, symbol, interval):
        """Ascending [open time ms, open, high, low, close, base volume]."""
        if market not in ("spot", "perp") or symbol not in PAIRS or interval not in MINUTES:
            raise ValueError("不支持的行情或周期")
        return self._cached((market, symbol, interval), 15,
                            lambda: _read_bars(self._ssl, market, symbol, interval), [])

    def history(self, symbol, days, end=None):
        """Fetch only finished UTC candles in contiguous, bounded pages."""
        if symbol not in CONTRACTS or type(days) is not int or days not in (7, 30, 90):
            raise ValueError("请选择 7、30 或 90 天永续行情")
        step = 300
        end = end or _now() // 300_000 * step
        start = end - days * 86400
        out = []
        for lo in range(start, end, 960*step):
            hi = min(end, lo+960*step)
            url = (f"{CHARTS}{CONTRACTS[symbol]}/5m?from={lo}&to={hi}"
                   f"&count={(hi-lo)//step}")
            try:
                data, _ = _rest(url, self._ssl)
                batch = {int(c["time"]):c for c in data["candles"]}
                for t in range(lo, hi, step):
                    candle = batch.get(t*1000)
                    if not candle:
                        dt = time.strftime("%Y-%m-%d %H:%M", time.gmtime(t))
                        raise LookupError(f"缺少 {dt} UTC 的行情，请缩短区间或用 CSV 导入")
                    out.append([t*1000, *(_price(candle[k]) for k in ("open","high","low","close")),
                                _num(candle["volume"])])
            except UNAVAILABLE as exc:
                raise ValueError("暂时无法获取完整的永续行情，请稍后再试或导入 CSV") from exc
            except LookupError as exc:
                raise ValueError(str(exc)) from None
        return out

    def book(self, market, symbol):
        """Up to 20 price/quantity pairs on each side, best first."""
        if market not in ("spot", "perp") or symbol not in PAIRS:
            raise ValueError("不支持的行情")

        def load():
            if market == "spot":
                data, ts = _rest(f"{SPOT}Depth?pair={PAIRS[symbol]}&count=20", self._ssl)
                levels = data["result"][KEYS[symbol]]
            else:
                data, ts = _rest(f"{FUTURES}orderbook?symbol={CONTRACTS[symbol]}", self._ssl)
                levels = data["orderBook"]
            book = {"ts": _fresh(ts)}
            for side in ("bids", "asks"):
                rows = ([_price(r[0]), _price(r[1])] for r in levels[side])
                book[side] = sorted(rows, reverse=side == "bids")[:20]
            if book["asks"][0][0] < book["bids"][0][0]:
                raise ValueError("Crossed order book")
            return book

        return self._cached((market, symbol), 1.5, load, {"bids": [], "asks": [], "ts": 0})


# The radar subscribes to 48 USD instruments. The simulator order whitelist,
# PAIRS and CONTRACTS, deliberately stays at four assets.
RADAR_SYMBOLS = tuple(PAIRS) + (
    "XRP", "ADA", "LTC", "LINK", "AVAX", "DOT", "BCH", "TRX", "XLM", "ATOM",
    "NEAR", "UNI", "AAVE", "ETC", "FIL", "SUI", "OP", "ARB", "ICP", "INJ",
)
RADAR_PAIRS = {s: PAIRS.get(s, s+"USD") for s in RADAR_SYMBOLS}
RADAR_SPOT_KEYS = {
    **RADAR_PAIRS, **KEYS, "ETC": "XETCZUSD", "LTC": "XLTCZUSD",
    "XLM": "XXLMZUSD", "XRP": "XXRPZUSD",
}
RADAR_CONTRACTS = {s: CONTRACTS.get(s, "PF_"+s+"USD") for s in RADAR_SYMBOLS}


def _read_bars(context, market, symbol, interval):
    if market == "spot":
        url = f"{SPOT}OHLC?pair={RADAR_PAIRS[symbol]}&interval={MINUTES[interval]}"
        data, _ = _rest(url, context)
        raw = data["result"][RADAR_SPOT_KEYS[symbol]]
    else:
        url = f"{CHARTS}{RADAR_CONTRACTS[symbol]}/{interval}?count=720"
        data, _ = _rest(url, context)
        raw = data["candles"]
    by_time = {}
    for r in raw:
        try:
            if market == "spot":
                ts, v = int(r[0]) * 1000, _num(r[6])
                o, h, l, c = map(_price, r[1:5])
            else:
                ts, v = int(r["time"]), _num(r["volume"])
                o, h, l, c = (_price(r[k]) for k in ("open", "high", "low", "close"))
        except BAD_DATA:
            continue
        if 0 < ts <= _now() + 10_000 and h >= max(o, c) and l <= min(o, c) and v >= 0:
            by_time[ts] = [ts, o, h, l, c, v]
    return [by_time[ts] for ts in sorted(by_time)[-720:]]


class KrakenRadar:
    """Read-only adapter for USD ticker batches and short-interval studies."""
    def __init__(self, context):
        self.context = context

    def tickers(self, kind):
        if kind == "spot":
            url = SPOT + "Ticker?pair=" + ",".join(RADAR_PAIRS.values())
            data, ts = _rest(url, self.context)
            source = data["result"]
        elif kind == "perp":
            url = FUTURES + "tickers?symbol=" + ",".join(RADAR_CONTRACTS.values())
            data, ts = _rest(url, self.context)
            source = {t["symbol"].upper(): t for t in data["tickers"]
                      if isinstance(t, dict) and isinstance(t.get("symbol"), str)}
        else:
            raise ValueError("不支持的市场")
        _fresh(ts)
        result = {}
        for symbol in RADAR_SYMBOLS:
            try:
                if kind == "spot":
                    row = source[RADAR_SPOT_KEYS[symbol]]
                    # REST open is midnight UTC. Radar computes rolling change
                    # from available bars; it never labels midnight as 24h.
                    q = _quote("REST", ts, row["b"][0], row["a"][0], row["c"][0],
                               row["h"][1], row["l"][1], row["v"][1], None)
                    q["turnover"] = _num(float(row["p"][1])*q["volume"]) if row.get("p") else None
                    q["funding"] = None
                else:
                    row = source[RADAR_CONTRACTS[symbol]]
                    if row.get("suspended") or row.get("postOnly"):
                        continue
                    rate = row.get("relativeFundingRate")
                    q = _quote("REST", ts, row["bid"], row["ask"], row["last"],
                               row["high24h"], row["low24h"], row["vol24h"],
                               row["change24h"], row["markPrice"])
                    q["funding"] = _num(rate) if rate is not None else None
                    q["turnover"] = _num(row["volumeQuote"]) if row.get("volumeQuote") is not None else None
                if q["turnover"] is None or q["turnover"] < 0:
                    q["turnover"] = _num(q["volume"]*q["last"])
                result[kind+":"+symbol] = q
            except BAD_DATA:
                continue
        return result

    def candles(self, key):
        kind, symbol = key.split(":")
        if kind not in ("spot", "perp") or symbol not in RADAR_SYMBOLS:
            raise ValueError("不支持的雷达行情")
        return _read_bars(self.context, kind, symbol, "5m")
