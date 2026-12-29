"""Versioned local candle library, reproducible practice windows and blind clocks."""
import csv
from datetime import datetime, timezone
from functools import lru_cache
import hashlib
import io
import json
import math
from pathlib import Path
import secrets
import time

from engine import SYMBOLS

STEP = 300_000
START = 300
INTERVALS = {"1m": 1, "5m": 5, "15m": 15, "1h": 60, "4h": 240, "1d": 1440}
LIMIT = 30_000
EPOCH = 946_684_799_999  # Synthetic bar close presented to clients during blind practice.


def pack(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def pair(market, symbol):
    if market not in ("spot", "perp") or symbol not in SYMBOLS:
        raise ValueError("请选用支持的市场和币种")
    return market + ":" + symbol


def _timestamp(value):
    value = value.strip()
    if value.isascii() and value.isdigit() and len(value) in (10, 13):
        t = int(value) * (1000 if len(value) == 10 else 1)
    else:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if dt.microsecond:
            raise ValueError
        t = int((dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).timestamp()) * 1000
    if not 1_230_768_000_000 <= t < 4_102_444_800_000:
        raise ValueError
    return t


def read_csv(text, key, minutes):
    """Never sort, impute missing candles or silently accept malformed data."""
    if type(minutes) is not int or minutes not in (1, 5):
        raise ValueError("周期只支持 1 分钟或 5 分钟")
    if not isinstance(text, str) or len(text) > 20_000_000:
        raise ValueError("请使用 20 MB 以内的 UTF-8 CSV 文件")
    reader = csv.reader(io.StringIO(text.lstrip("\ufeff")), strict=True)
    names = {"time":"timestamp", "ts":"timestamp", "datetime":"timestamp", "open_time":"timestamp",
             "时间":"timestamp", "时间戳":"timestamp", "开盘时间":"timestamp", "开盘":"open",
             "最高":"high", "最低":"low", "收盘":"close", "成交量":"volume", "资金费率":"funding"}
    columns = ["timestamp", "open", "high", "low", "close", "volume"]
    raw, funding, seen = [], {}, set()
    try:
        header = [s.strip().lower() for s in next(reader, [])]
        header = [names.get(s, s) for s in header]
        if not set(columns).issubset(header) or len(set(header)) != len(header):
            raise ValueError("第 1 行需包含唯一列 timestamp,open,high,low,close,volume，可附 funding")
        for values in reader:
            n = reader.line_num
            if not values:
                continue
            if len(values) != len(header):
                raise ValueError(f"第 {n} 行列数与表头不同")
            if len(raw) >= LIMIT * (5 // minutes):
                raise ValueError(f"每份数据最多 {LIMIT:,} 根 5 分钟 K 线")
            row = dict(zip(header, values))
            try:
                t = _timestamp(row["timestamp"])
            except (OverflowError, ValueError, OSError):
                raise ValueError(f"第 {n} 行开盘时间无效，请用秒、毫秒或 ISO 时间") from None
            if t in seen:
                raise ValueError(f"第 {n} 行时间戳重复")
            if t % (minutes*60_000) or (not raw and t % STEP):
                raise ValueError(f"第 {n} 行时间未对齐，首行须从整 5 分钟开始")
            if raw:
                distance = (t - raw[-1][0]) // (minutes*60_000)
                if distance < 1:
                    raise ValueError(f"第 {n} 行时间倒序")
                if distance > 1:
                    raise ValueError(f"第 {n} 行之前缺失 {distance-1} 根 K 线，请补齐后导入")
            try:
                o, h, l, c, v = (float(row[k]) for k in columns[1:])
                if not (0 < l <= o <= h <= 1e12 and l <= c <= h and 0 <= v <= 1e18 and l >= 1e-10):
                    raise ValueError
            except (ValueError, OverflowError):
                raise ValueError(f"第 {n} 行价格或成交量无效，最高和最低价须覆盖开收盘价") from None
            if row.get("funding", "").strip():
                try:
                    rate = float(row["funding"])
                    if not key.startswith("perp:") or t % 3_600_000 or not -1 <= rate <= 1:
                        raise ValueError
                except (ValueError, OverflowError):
                    raise ValueError(f"第 {n} 行资金费率仅限永续 UTC 整点，填 -1 至 1 的小数") from None
                funding[t] = rate
            seen.add(t)
            raw.append([t, o, h, l, c, v])
    except csv.Error as exc:
        raise ValueError(f"第 {reader.line_num} 行 CSV 格式错误") from exc
    details = {}
    if minutes == 1:
        if len(raw) % 5:
            raise ValueError(f"第 {reader.line_num} 行所在的 5 分钟区间缺少分钟数据")
        details = {raw[i][0]:raw[i:i+5] for i in range(0, len(raw), 5)}
        raw = [[t, part[0][1], max(r[2] for r in part), min(r[3] for r in part),
                part[-1][4], math.fsum(r[5] for r in part)] for t, part in details.items()]
    if len(raw) < 30:
        raise ValueError("至少需要 30 根完整的 5 分钟 K 线")
    return Replay({key:raw}, funding, details)


def aggregate(rows, interval, shift=0):
    span = INTERVALS[interval] * 60_000
    if span < STEP:
        raise ValueError("回放图表最小周期为 5 分钟")
    result = []
    for t, o, h, l, c, v in rows:
        bucket = (t + shift) // span * span
        if not result or result[-1][0] != bucket:
            result.append([bucket, o, h, l, c, v])
        else:
            a = result[-1]
            a[2], a[3], a[4], a[5] = max(a[2], h), min(a[3], l), c, a[5] + v
    return result


class Replay:
    """Rows are immutable, contiguous, aligned and have one or more market keys."""
    def __init__(self, data=None, funding=None, details=None):
        if data is None:
            data = json.loads(Path(__file__).with_name("replay.json").read_text(encoding="utf-8"))
        self.data = data
        self.funding = {int(k):v for k,v in (funding or {}).items()}
        self.details = {int(k):v for k,v in (details or {}).items()}
        self.rows = next(iter(self.data.values()))
        self.end = len(self.rows)-1
        self.lead = min(START, len(self.rows)//3) if len(self.rows)<600 else START
        self.version = hashlib.sha256(self.encoded().encode()).hexdigest()[:16]

    def encoded(self):
        return pack([self.data, self.funding, self.details])

    def info(self, name, source):
        return dict(id=self.version, name=name, keys=list(self.data), version=self.version,
                    count=self.end+1, interval=5, lead=self.lead, source=source,
                    funding=len(self.funding), detailed=bool(self.details))

    def now(self, index):
        return self.rows[index][0] + STEP - 1

    def quotes(self, index, key=None, floor=0):
        result = {}
        for k, data in self.data.items():
            if key and k != key:
                continue
            day = data[max(floor,index-287):index+1]
            value = day[-1][4]
            event = self.funding.get(day[-1][0])
            result[k] = dict(ts=self.now(index), last=value, mark=value,
                             bid=value*.99995, ask=value*1.00005, funding=0,
                             historicalFunding=event, window=len(day), barHigh=day[-1][2],
                             barLow=day[-1][3], liquidity=day[-1][5],
                             change=100*(value/day[0][1]-1),
                             volume=sum(r[5] for r in day), low=min(r[3] for r in day),
                             high=max(r[2] for r in day), transport="replay", source="历史回放")
        return result

    def bars(self, index, key, interval, floor=0, shift=0):
        if key not in self.data:
            return []
        return aggregate(self.data[key][floor:index+1], interval, shift)

    def advance(self, account, index, key):
        import engine
        bars = {k:self.data[k][index] for k in ([key] if key else self.data)}
        ts = self.rows[index][0]
        fees = {key:self.funding[ts]} if ts in self.funding else {}
        details = {key:self.details[ts]} if ts in self.details else {}
        engine.advance(account, bars, self.now(index), fees, details)


def session(sample, settings, *, key=None, start=START, steps=None, blind=False, legacy=False):
    return dict(id=secrets.token_hex(8), dataset=sample.version, key=key, start=start,
                end=sample.end if steps is None else start+steps, lead=sample.lead,
                startTime=sample.now(start), endTime=sample.now(sample.end if steps is None else start+steps),
                blind=blind, finished=False, legacy=legacy, initial=settings.copy(),
                created=time.time_ns()//1_000_000)


def is_blind(wallet):
    run = wallet["session"]
    return run["blind"] and not run["finished"]


def time_offset(wallet):
    return EPOCH - wallet["session"]["startTime"] if is_blind(wallet) else 0


def mask(payload, shift):
    """Redact absolute market timestamps on the wire, including nested trade plans."""
    if not shift:
        return payload
    if isinstance(payload, list):
        return [mask(item, shift) for item in payload]
    if isinstance(payload, dict):
        result = {}
        for k, v in payload.items():
            if k in ("ts","start","end","observed","timestamp","readyAt","lastLiquidityTs","triggeredAt","lastFillTs") and isinstance(v,(int,float)):
                result[k] = v + shift
            elif k == "curve":
                result[k] = [[t+shift, equity] for t,equity in v]
            else:
                result[k] = mask(v,shift)
        return result
    return payload


def brief(wallet):
    s = wallet["session"]
    info = {k:s[k] for k in ("id","dataset","key","blind","legacy","finished","created","initial")}
    info.update(progress=wallet["index"]-s["start"], steps=s["end"]-s["start"],
                fills=len(wallet["account"]["history"]))
    if s.get("challenge"):
        info["challenge"] = s["challenge"]
    if not is_blind(wallet):
        info.update(startTime=s["startTime"], endTime=s["endTime"])
    return info


@lru_cache(maxsize=1)
def long_sample():
    return Replay(json.loads(Path(__file__).with_name("history.json").read_text(encoding="utf8")))


class Library:
    """Archive a wallet only when it is switched out; active state lives in accounts."""
    def __init__(self, db):
        self.db = db
        self.builtin = Replay()
        with db:
            db.execute("CREATE TABLE IF NOT EXISTS samples (id TEXT PRIMARY KEY, info TEXT, payload TEXT)")
            db.execute("CREATE TABLE IF NOT EXISTS practices (id TEXT PRIMARY KEY, info TEXT, payload TEXT)")
            self.store(self.builtin, "Kraken 内置行情", "builtin")
            extended = long_sample()
            if not self.db.execute("SELECT 1 FROM samples WHERE id=?", (extended.version,)).fetchone():
                self.store(extended, "Kraken 永续 · 30 天", "builtin")

    def store(self, sample, name, source):
        meta = sample.info(name, source)
        self.db.execute("INSERT OR IGNORE INTO samples VALUES (?,?,?)",
                        (sample.version, pack(meta), sample.encoded()))
        return json.loads(self.db.execute("SELECT info FROM samples WHERE id=?", (sample.version,)).fetchone()[0])

    def load(self, ident):
        if not isinstance(ident, str):
            raise ValueError("请选择有效的历史样本")
        if ident == long_sample().version:
            return long_sample()
        if ident == self.builtin.version:
            return self.builtin
        row = self.db.execute("SELECT payload FROM samples WHERE id=?", (ident,)).fetchone()
        if not row:
            raise ValueError("找不到指定的历史样本")
        return Replay(*json.loads(row[0]))

    def catalog(self, active):
        samples = [json.loads(r[0]) for r in self.db.execute("SELECT info FROM samples ORDER BY rowid")]
        archived = [json.loads(r[0]) for r in self.db.execute("SELECT info FROM practices ORDER BY rowid DESC")]
        return dict(datasets=samples, sessions=[brief(active)]+archived, blind=is_blind(active))

    def retrieve(self, ident, active):
        if not isinstance(ident, str):
            raise ValueError("场次无效")
        if ident == active["session"]["id"]:
            return active
        row = self.db.execute("SELECT payload FROM practices WHERE id=?", (ident,)).fetchone()
        if not row:
            raise ValueError("找不到指定的练习")
        return json.loads(row[0])

    def archive(self, old, new):
        self.db.execute("INSERT OR REPLACE INTO practices VALUES (?,?,?)",
                        (old["session"]["id"], pack(brief(old)), pack(old)))
        self.db.execute("DELETE FROM practices WHERE id=?", (new["session"]["id"],))

    def create(self, active, req, settings):
        sample = self.load(req.get("dataset"))
        key = pair(req.get("market"),req.get("symbol"))
        if key not in sample.data:
            raise ValueError("样本不包含此交易对")
        steps = req.get("steps")
        if type(steps) is not int or not 1 <= steps <= sample.end-sample.lead:
            raise ValueError(f"练习长度应为 1 至 {sample.end-sample.lead} 步")
        blind = req.get("blind", True)
        if not isinstance(blind, bool):
            raise ValueError("盲测设置无效")
        used = [(s["start"],s["end"]) for s in self.runs(active)
                if s["dataset"]==sample.version and s["key"]==key]
        lower, upper = sample.lead, sample.end-steps
        if not blind and req.get("start") is not None:
            start = req["start"]
            if type(start) is not int or not lower <= start <= upper:
                raise ValueError(f"起始索引须为 {lower} 至 {upper}")
        else:
            used_set = set(used)
            candidates = [n for n in range(lower,upper+1) if (n,n+steps) not in used_set]
            if not candidates:
                raise ValueError("这些区间均已练习过，请调整时长、更换样本或选择重练")
            # Prefer disjoint windows, then allow overlaps but never an identical random draw.
            unique = [i for i in candidates if all(i+steps<=a or i>=b for a,b in used)]
            start = secrets.choice(unique or candidates)
        return sample,session(sample,settings,key=key,start=start,steps=steps,blind=blind)

    def runs(self, active):
        yield active["session"]
        for (payload,) in self.db.execute("SELECT payload FROM practices"):
            yield json.loads(payload)["session"]
