"""Tide: single-user localhost UI. Only market.py accesses remote public data."""
import argparse
import copy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
from pathlib import Path
import secrets
import sqlite3
import threading
import time
import traceback
from urllib.parse import parse_qs, urlsplit
from urllib.request import urlopen
import webbrowser

import profiles
import coach
import lab
import radar
import challenge
import risk
import compare
import engine
import journal
import training
from training import START, STEP, INTERVALS, Replay

ROOT = Path(__file__).resolve().parent

MODES = ("live", "replay")
STATIC = {"/": ("index.html", "text/html; charset=utf-8"),
          "/app.css": ("app.css", "text/css; charset=utf-8"),
          "/analysis.css": ("analysis.css", "text/css; charset=utf-8"),
          "/practice.css": ("practice.css", "text/css; charset=utf-8"),
          "/journal.css": ("journal.css", "text/css; charset=utf-8"),
          "/compare.css": ("compare.css", "text/css; charset=utf-8"),
          **{"/"+name+".css":(name+".css", "text/css; charset=utf-8")
             for name in ("prochart","challenge","terminal","orders","studio","coach","lab","radar","themes")},
          "/app.js": ("app.js", "text/javascript; charset=utf-8"),
          "/chart.js": ("chart.js", "text/javascript; charset=utf-8"),
          "/tide.svg": ("tide.svg", "image/svg+xml")}


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def clock():
    return time.time_ns() // 1_000_000


def validate_settings(data):
    # API rates are fractions. The form displays percentage points.
    if not isinstance(data, dict) or data.keys() != engine.DEFAULT_SETTINGS.keys():
        raise ValueError("请提供完整的模拟交易设置")
    result = {}
    for key, label in (("capital", "模拟本金"), ("spotFee", "现货手续费"),
                       ("perpFee", "永续手续费"), ("slippage", "模拟滑点")):
        value = data[key]
        capital = key == "capital"
        low, high, digits = (1, 100_000_000, 2) if capital else (0, .05, 6)
        if (type(value) not in (int, float) or not low <= value <= high
                or round(value, digits) != value):
            bounds = "1 至 100,000,000 美元，最多两位小数" if capital else "0% 至 5%，最多四位小数"
            raise ValueError(f"{label}须为{bounds}")
        result[key] = float(value)
    return result


def configure(account, data, quotes, now):
    """Apply net capital changes to free cash, never to trading P&L."""
    settings = validate_settings(data)
    previous = account["settings"]["capital"]
    delta = round(settings["capital"] - previous, 2)
    if delta:
        cash = account["cash"] + delta
        if cash < -max(1e-9, 4 * math.ulp(account["cash"])):
            raise ValueError("可用余额不足，无法减少这么多本金。请先撤单、平仓或调高本金。")
        before = engine.view(account, quotes, now)["equity"]
        account["cash"] = max(0.0, cash)
        if account["history"]:
            # Keep each event, including repeated edits in one replay bar.
            account.setdefault("capitalChanges", []).append(
                dict(ts=now, before=before, delta=delta, previous=previous))
            sample = [now, before + delta]
            curve = account["curve"]
            if curve and curve[-1][0] == now:
                curve[-1] = sample
            else:
                curve.append(sample)
        else:
            # Before the first fill there is no performance to carry forward.
            account["curve"] = [[now, settings["capital"]]]
    account["settings"] = settings


class Desk:
    def __init__(self, path, feed):
        self.lock = threading.RLock()
        self.feed = feed
        path.mkdir(exist_ok=True, parents=True)
        self.db = sqlite3.connect(path / "tide.sqlite3", check_same_thread=False, timeout=1)
        # Each process caches a complete wallet. Two servers on different ports
        # must never overwrite each other's snapshots of the same account.
        try:
            self.db.execute("PRAGMA locking_mode = EXCLUSIVE")
            self.db.execute("BEGIN EXCLUSIVE")
            self.db.commit()
        except sqlite3.OperationalError as exc:
            self.db.close()
            if getattr(exc, "sqlite_errorcode", None) in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                raise RuntimeError("账户正在使用。请返回已有窗口，或通过 --data-dir 指定另一目录。") from exc
            raise
        self.db.execute("CREATE TABLE IF NOT EXISTS accounts (mode TEXT PRIMARY KEY,payload TEXT NOT NULL)")
        self.db.execute("PRAGMA trusted_schema=OFF")
        self.library = training.Library(self.db)
        with self.db:
            lab.init(self.db)
            self.db.execute("PRAGMA user_version=200")
        self.replay = self.library.builtin
        self.tickets = {}
        self.wallets = {}
        self.error = False
        for mode in MODES:
            row = self.db.execute("SELECT payload FROM accounts WHERE mode=?", (mode,)).fetchone()
            wallet = json.loads(row[0]) if row else self.fresh()
            needs_save = not row or (mode == "replay" and "session" not in wallet)
            engine.ensure_settings(wallet["account"])
            if mode == "live":
                wallet["account"]["model"] = "live"
            elif "session" in wallet:
                self.replay = self.library.load(wallet["session"]["dataset"])
            else:
                # Keep an existing 1.1 replay on the historical close-only model.
                wallet["session"] = training.session(self.replay, wallet["account"]["settings"], legacy=bool(row))
                wallet["account"]["model"] = "close-v1" if row else "ohlc-v2"
            self.wallets[mode] = wallet
            if needs_save:
                self.save(mode, wallet)

    def fresh(self, settings=None):
        return dict(account=engine.new_account(settings), index=START, generation=secrets.token_hex(8))

    def save(self, mode, wallet, archive=None):
        # Publish the result only after SQLite commits the transaction.
        with self.db:
            if mode=='live' or (wallet.get('session') and self.wallets.get(mode,{}).get('session')):
                lab.record(self,mode,self.wallets.get(mode),wallet)
            if archive:
                self.library.archive(archive, wallet)
            self.db.execute("INSERT OR REPLACE INTO accounts VALUES (?,?)", (mode, encode(wallet)))
        self.wallets[mode] = wallet

    def prices(self, mode, wallet):
        if mode == "replay":
            n = wallet["index"]
            run = wallet["session"]
            return self.replay.quotes(n,run["key"],run["start"]-run["lead"]), self.replay.now(n)
        return self.feed.quotes() if self.feed else {}, clock()

    def tick(self):
        with self.lock:
            current = self.wallets["live"]
            a = current["account"]
            q, t = self.prices("live", current)
            if not a["positions"] and not a["orders"] and a["curve"] and t-a["curve"][-1][0] < 60000:
                return
            wallet = copy.deepcopy(current)
            state = wallet["account"]
            risk.enforce(wallet,t)
            engine.process(state, q, t)
            coach.observe(state,a)
            if (state["seq"] != a["seq"] or len(a["curve"]) != len(state["curve"])
                    or state.get("executionRev") != a.get("executionRev")):
                self.save("live", wallet)
            else:
                self.wallets["live"] = wallet

    def run(self):
        while True:
            try:
                self.tick()
                self.error = False
            except Exception:
                if not self.error:
                    traceback.print_exc()
                self.error = True
            time.sleep(.45)

    def snapshot(self, mode):
        with self.lock:
            wallet = self.wallets[mode]
            q, t = self.prices(mode, wallet)
            v = engine.view(wallet["account"], q, t)
            v["capitalChanges"] = wallet["account"].get("capitalChanges", [])
            v["risk"] = risk.status(wallet,t)
            v["execution"] = {**risk.EXECUTION, **wallet["account"].get("execution",{})}
            result = dict(account=v, quotes=q, now=t, mode=mode, generation=wallet["generation"],
                          offline=self.feed is None, storageError=self.error, time=clock(),
                          cursor=wallet["index"], start=START, end=self.replay.end,
                          blind=False, closed=False, model=wallet["account"]["model"])
            if mode == "replay":
                run = wallet["session"]
                shift = training.time_offset(wallet)
                result.update(account=training.mask(v,shift), quotes=training.mask(q,shift),
                              now=t+shift, anchor=run["startTime"]+shift,
                              session=training.brief(wallet), challenge=run.get("challenge"), blind=training.is_blind(wallet),
                              closed=run["finished"], detailed=bool(self.replay.details),
                              hasFunding=bool(self.replay.funding),
                              cursor=run["lead"]+wallet["index"]-run["start"],
                              start=run["lead"], end=run["lead"]+run["end"]-run["start"])
            if hasattr(self,"profile"):
                result["profile"]=self.profile
            return result

    def switch_session(self, req):
        """Caller holds the desk lock. Save the outgoing and incoming accounts together."""
        old = self.wallets["replay"]
        action = req["action"]
        if action == "challenge":
            sample, run = challenge.create(self.library,old,req)
        elif action == "new":
            sample, run = self.library.create(old,req,validate_settings(req.get("settings")))
        else:
            source = self.library.retrieve(req.get("id"), old)
            run = source["session"]
            sample = self.library.load(run["dataset"])
        if action == "resume":
            if run["id"] == old["session"]["id"]:
                return self.snapshot("replay")
            new = source
            new["generation"] = secrets.token_hex(8)
        else:
            if action == "retry":
                if training.is_blind(source):
                    raise ValueError("请先结束这场盲测，再重练同一区间")
                if not run["key"]:
                    raise ValueError("多品种账户请通过新建练习指定交易对")
                original = run
                run = training.session(sample,run["initial"],key=run["key"],start=run["start"],
                                       steps=run["end"]-run["start"],blind=run["blind"])
            for field, fallback in (("execution",risk.EXECUTION),("risk",risk.DEFAULTS)):
                if action == "retry":
                    preset = original.get("preset",{}).get(field,fallback)
                elif action == "challenge" and field == "execution":
                    preset = fallback
                else:
                    preset = old["account"].get(field,fallback)
                run.setdefault("preset",{})[field] = preset.copy()
            new = self.fresh(run["initial"])
            new["account"].update(copy.deepcopy(run["preset"]))
            new.update(session=run,index=run["start"])
            new["account"]["model"] = "ohlc-v2"
            engine.process(new["account"],sample.quotes(new["index"],run["key"],run["start"]-run["lead"]),
                           run["startTime"])
        self.save("replay",new,archive=old)
        self.replay = sample
        return dict(self.snapshot("replay"),message="已恢复场次" if action == "resume" else "已开始独立练习")

    def action(self, mode, req):
        with self.lock:
            wallet = copy.deepcopy(self.wallets[mode])
            if req.get("generation") != wallet["generation"]:
                raise ValueError("账户已更新，请刷新后重试")
            action = req.get("action")
            run = wallet.get("session")
            if run and action in ("new","resume","retry","challenge"):
                return self.switch_session(req)
            if run and run["finished"]:
                raise ValueError("本场练习已结束，可重练或新建练习")
            if run and action == "finish":
                if not run["key"] or req.get("confirm") != run["id"]:
                    raise ValueError("请选择要结束的练习")
                run["finished"] = True
                wallet["generation"] = secrets.token_hex(8)
                msg = "练习已结束，区间已揭晓"
            elif action in ("settings","risk"):
                q, now = self.prices(mode, wallet)
                account = wallet["account"]
                if action == "settings":
                    if run and run.get("challenge"):
                        raise ValueError("挑战期间本金与成交成本已锁定，可单独调整风控")
                    configure(account, req.get("settings"), q, now)
                    if "execution" in req:
                        account["execution"] = risk.execution(req["execution"])
                if action == "risk" or "risk" in req:
                    account["risk"] = risk.config(req.get("risk"))
                risk.enforce(wallet,now)
                wallet["generation"] = secrets.token_hex(8)
                msg = ("回放" if mode == "replay" else "实时模拟") + "账户设置已保存"
            elif action == "reset":
                if req.get("confirm") != mode:
                    raise ValueError("请确认重置账户")
                if run and run["key"]:
                    raise ValueError("请用重练开启独立场次")
                previous = wallet["account"]
                wallet = self.fresh(previous["settings"])
                for field in ("execution","risk"):
                    if field in previous:
                        wallet["account"][field] = previous[field]
                wallet["account"]["model"] = "live" if not run else "ohlc-v2"
                if run:
                    wallet["session"] = training.session(self.replay, wallet["account"]["settings"])
                q, now = self.prices(mode, wallet)
                engine.process(wallet["account"], q, now)
                msg = f'账户已重置为 {wallet["account"]["cash"]:,.2f} USD'
            elif action == "step" and mode == "replay":
                if req.get("cursor") is not None and req["cursor"] != wallet["index"]-run["start"]+run["lead"]:
                    raise ValueError("回放进度已更新，请刷新页面")
                if wallet["index"] >= run["end"]:
                    raise ValueError("回放已结束，可重置回放账户重新开始")
                wallet["index"] += 1
                risk.enforce(wallet,self.replay.now(wallet["index"])-STEP+1)
                if run["legacy"]:
                    q, now = self.prices(mode, wallet)
                    engine.process(wallet["account"], q, now)
                else:
                    self.replay.advance(wallet["account"],wallet["index"],run["key"])
                msg = ""
                if run["key"] and wallet["index"] == run["end"]:
                    run["finished"] = True
                    wallet["generation"] = secrets.token_hex(8)
                    msg = "练习已完成，区间已揭晓"
            else:
                q, now = self.prices(mode, wallet)
                risk.enforce(wallet,now,req)
                msg = engine.trade(wallet["account"], q, now, req)
            if run and run.get("challenge"):
                q, now = self.prices(mode, wallet)
                challenge.update(wallet,engine.view(wallet["account"],q,now)["equity"])
            coach.observe(wallet['account'],self.wallets[mode]['account'],req)
            self.save(mode, wallet)
            return dict(self.snapshot(mode), message=msg)

    def series(self, kind, mode, market, symbol, interval, session_id=None, blind=None):
        if market not in ("spot", "perp") or symbol not in engine.SYMBOLS or interval not in INTERVALS:
            raise ValueError("品种或周期无效")
        if mode == "replay":
            with self.lock:
                wallet = self.wallets[mode]
                run = wallet["session"]
                key = market+":"+symbol
                if (session_id and session_id != run["id"]) or (
                        blind and blind != str(int(training.is_blind(wallet)))):
                    raise ValueError("场次已更新，请刷新后重试")
                if kind != "candles":
                    return {}
                if run["key"] and run["key"] != key:
                    return []
                floor = max(run["start"]-run["lead"],wallet["index"]-1200*INTERVALS[interval]//5)
                return self.replay.bars(wallet["index"],key,interval,floor,training.time_offset(wallet))
        if not self.feed:
            return [] if kind == "candles" else {}
        if kind == "candles":
            return self.feed.candles(market, symbol, interval)
        return self.feed.book(market, symbol)

    def library_view(self):
        with self.lock:
            data = self.library.catalog(self.wallets["replay"])
            data["challenges"] = challenge.catalog(data["sessions"])
            return data

    def add_sample(self, req):
        market, symbol = req.get("market"), req.get("symbol")
        key = training.pair(market, symbol)
        source = req.get("source")
        if source == "csv":
            sample = training.read_csv(req.get("text"), key, req.get("minutes",5))
            label = req.get("name", "本地导入")
            if (not isinstance(label,str) or not 1 <= len(label.strip()) <= 48
                    or not label.isprintable() or any(c in label for c in "/\\")):
                raise ValueError("样本名称请用 1 至 48 个字符，不含文件路径")
            label = label.strip()
        elif source == "kraken":
            if not self.feed:
                raise ValueError("当前为离线模式，请用 CSV 导入")
            # Reuse the market feed, dropping the unfinished candle.
            days = req.get("days",0)
            if days:
                if market!="perp":
                    raise ValueError("长周期下载仅支持永续，现货请用 CSV 导入或获取近期数据")
                rows = self.feed.history(symbol,days)
            else:
                rows = [r for r in self.feed.candles(market,symbol,"5m") if r[0]+STEP <= clock()]
            if len(rows) < 30:
                raise ValueError("未获取到足够的已结束 K 线，请稍后重试或导入 CSV")
            raw = "timestamp,open,high,low,close,volume\n" + "\n".join(",".join(map(str,r)) for r in rows)
            sample = training.read_csv(raw,key,5)
            label = "Kraken " + symbol + (f" · {days} 天" if days else "") + time.strftime(" · %Y-%m-%d %H:%M")
        else:
            raise ValueError("数据来源无效")
        with self.lock, self.db:
            return self.library.store(sample,label,source)

    def review(self, mode, generation=None):
        with self.lock:
            wallet = self.wallets[mode]
            if generation and generation != wallet["generation"]:
                raise ValueError("账户已更新，请刷新复盘")
            result = journal.review(wallet["account"])
            return training.mask(result, training.time_offset(wallet) if mode=="replay" else 0)

    def review_bars(self, mode, market, symbol, ts, generation=None):
        key = training.pair(market,symbol)
        try:
            ts = int(ts)
        except (ValueError,TypeError):
            raise ValueError("请选择有效的成交时间") from None
        with self.lock:
            wallet = self.wallets[mode]
            if generation and generation != wallet["generation"]:
                raise ValueError("账户已更新，请刷新复盘")
            shift = training.time_offset(wallet) if mode == "replay" else 0
            ts -= shift
            if not any(h["ts"] == ts and h["market"]==market and h["symbol"]==symbol
                       for h in wallet["account"]["history"]):
                raise ValueError("找不到该笔成交，请刷新复盘")
            if mode == "replay":
                last = min(wallet["index"],(ts-self.replay.rows[0][0])//STEP)
                run = wallet["session"]
                floor = max(run["start"]-run["lead"],last-59)
                return self.replay.bars(last,key,"5m",floor,shift)
        if not self.feed:
            return []
        rows = [r for r in self.feed.candles(market,symbol,"5m") if r[0]+STEP<=ts]
        return rows[-60:] if rows and ts-rows[-1][0] < 2*STEP else []

    def check_comparison(self, dataset, key):
        if training.is_blind(self.wallets["replay"]):
            raise ValueError("盲测期间不展示策略结果，请先结束本次盲测")
        # Switching to another account should not reveal a paused blind exercise.
        for (summary,) in self.db.execute("SELECT info FROM practices"):
            s = json.loads(summary)
            if s["blind"] and not s["finished"] and s["dataset"] == dataset and s["key"] == key:
                raise ValueError("这个样本和品种还有未完成的盲测，请从「我的场次」结束盲测或选用其他品种")

    def comparison(self, req):
        key = training.pair(req.get("market"),req.get("symbol"))
        settings = validate_settings(req.get("settings", engine.DEFAULT_SETTINGS))
        validation = req.get("phase") == "validation"
        # A validation run must use the very same configuration as its practice run.
        signature = json.dumps({k:v for k,v in req.items() if k not in ("phase","ticket")},
                               sort_keys=True, allow_nan=False)
        with self.lock:
            self.check_comparison(req.get("dataset"),key)
            if validation and (not isinstance(req.get("ticket"),str)
                               or self.tickets.get(req["ticket"]) != signature):
                raise ValueError("参数已变化或练习已过期，请先重新计算练习段")
            sample = self.library.load(req.get("dataset"))
            if key not in sample.data:
                raise ValueError("样本不包含此交易对")
        result = compare.run(req,sample.data[key],sample.funding,sample.details,settings)
        with self.lock:
            self.check_comparison(req.get("dataset"),key)
            if not validation:
                if len(self.tickets) >= 32:
                    self.tickets.pop(next(iter(self.tickets)))
                result["ticket"] = secrets.token_hex(12)
                self.tickets[result["ticket"]] = signature
        return result


class LocalHandler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, data, status=200, mime="application/json; charset=utf-8"):
        raw = data if isinstance(data, bytes) else encode(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        self.end_headers()
        self.wfile.write(raw)

    def dispatch(self, write=False):
        host = self.server.addr
        if self.headers.get("Host") != host or self.headers.get("Origin", "http://"+host) != "http://"+host:
            return self.reply({"error": "仅允许本地访问"}, 403)
        url = urlsplit(self.path)
        if (not write and url.path == "/" and getattr(self.server,'pool',None) is None and self.server.desk.feed is None
                and url.query != "mode=replay"):
            self.send_response(302)
            self.send_header("Location", "/?mode=replay")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if not write and url.path in STATIC:
            name, mime = STATIC[url.path]
            return self.reply((ROOT / "app" / name).read_bytes(), mime=mime)
        if url.path == "/api/tide" and not write:
            return self.reply(dict(name="Tide", version=2, release=profiles.RELEASE))
        if self.headers.get("X-Tide") != "paper":
            return self.reply({"error": "请从交易终端访问"}, 403)
        if not write and url.path=='/api/desktop-ready' and hasattr(self.server,'verified'):
            self.server.verified.set()
            return self.reply(dict(ok=True))
        args = parse_qs(url.query)
        def arg(key, default=""):
            return args.get(key, [default])[0]
        mode = arg("mode", "live")
        if mode not in MODES:
            raise ValueError("账户类型无效")
        pool=getattr(self.server,'pool',None)
        if pool is None:
            return self.endpoint(self.server.desk,mode,url,arg,write)
        profile=self.headers.get('X-Profile','')
        if write and url.path=='/api/profiles':
            size=int(self.headers.get('Content-Length',0))
            if not 0<size<=32768 or self.headers.get_content_type()!='application/json':
                raise ValueError('请求格式错误')
            body=json.loads(self.rfile.read(size))
            if not isinstance(body,dict):
                raise ValueError('请选择操作')
            return self.reply(pool.manage(mode,body,profile))
        if not write and url.path=='/api/export':
            return self.reply(pool.export(),mime='application/zip')
        if write and url.path=='/api/restore':
            size=int(self.headers.get('Content-Length',0))
            if not 0<size<=profiles.MAX_BYTES:
                raise ValueError('请选择不超过 256 MB 的 Tide 备份')
            if self.headers.get('X-Confirm')!='RESTORE' or self.headers.get_content_type()!='application/zip':
                # A TCP close with unread upload data can discard the HTTP error on Windows.
                # Consume bounded chunks only, without parsing or opening the unconfirmed backup.
                while size:
                    chunk=self.rfile.read(min(size,65536))
                    if not chunk:
                        break
                    size-=len(chunk)
                raise ValueError('请选择 Tide ZIP 备份并确认恢复')
            body=self.rfile.read(size)
            if len(body)!=size:
                raise ValueError('备份上传不完整')
            pool.restore(body)
            return self.reply(dict(id=pool.active))
        if write and url.path=='/api/update':
            if not pool.feed:
                raise ValueError('纯离线启动不会联网检查更新')
            return self.reply(profiles.check_update())
        with pool.use(profile) as desk:
            return self.endpoint(desk,mode,url,arg,write)

    def endpoint(self,desk,mode,url,arg,write):
        if write and url.path in ("/api/action","/api/import","/api/compare","/api/lab","/api/radar","/api/coach"):
            size = int(self.headers.get("Content-Length", 0))
            maximum = 24_000_000 if url.path == "/api/import" else (65536 if url.path in ("/api/lab","/api/radar","/api/coach") else 8192)
            if not 0 < size <= maximum or self.headers.get_content_type() != "application/json":
                raise ValueError("请求格式无效")
            req = json.loads(self.rfile.read(size))
            if not isinstance(req, dict):
                raise ValueError("请求格式无效")
            if url.path=="/api/coach":
                with desk.lock:
                    return self.reply(coach.handle(desk,mode,req))
            if url.path=="/api/lab":
                return self.reply(lab.handle(desk,mode,req))
            if url.path=="/api/radar":
                return self.reply(radar.handle(desk,mode,req))
            if url.path == "/api/import":
                return self.reply(desk.add_sample(req))
            if url.path == "/api/compare":
                return self.reply(desk.comparison(req))
            return self.reply(desk.action(mode, req))
        if not write and url.path == "/api/library":
            return self.reply(desk.library_view())
        if not write and url.path == "/api/review":
            return self.reply(desk.review(mode,arg("generation")))
        if not write and url.path == "/api/review-bars":
            return self.reply(desk.review_bars(mode,arg("market"),arg("symbol"),arg("ts"),arg("generation")))
        if not write and url.path == "/api/state":
            return self.reply(desk.snapshot(mode))
        if not write and url.path in ("/api/candles", "/api/book"):
            return self.reply(desk.series(url.path[5:], mode, arg("market"), arg("symbol"), arg("interval","5m"),
                                          arg("session"), arg("blind")))
        self.reply({"error": "请求不存在"}, 404)

    def handle_request(self, write):
        try:
            self.dispatch(write)
        except (BrokenPipeError, ConnectionError, TimeoutError):
            pass
        except (ValueError, RecursionError) as e:
            self.reply({"error": str(e)}, 400)
        except Exception:
            traceback.print_exc()
            self.reply({"error": "本地服务出现异常，请查看启动窗口"}, 500)

    def do_GET(self):
        self.handle_request(False)

    def do_POST(self):
        self.handle_request(True)


def build_server(path,port=18642,offline=False):
    class LocalServer(ThreadingHTTPServer):
        allow_reuse_address=False
        daemon_threads=False
        def get_request(self):
            sock,addr=super().get_request()
            sock.settimeout(25)
            return sock,addr

    httpd=LocalServer(("127.0.0.1",port),LocalHandler)
    httpd.addr="127.0.0.1:"+str(httpd.server_port)
    feed=None
    try:
        if not offline:
            from market import Market
            feed=Market()
        pool=httpd.pool=profiles.Profiles(path,feed,Desk)
        if feed:
            feed.start()
        threading.Thread(target=pool.run,daemon=True).start()
        return httpd
    except Exception:
        httpd.server_close()
        raise


def main():
    p = argparse.ArgumentParser(description="Tide local paper trading")
    p.add_argument("--port", type=int, default=18642)
    p.add_argument("--data-dir", type=Path, default=ROOT / "data")
    p.add_argument("--offline", action="store_true")
    p.add_argument("--no-browser", action="store_true")
    args = p.parse_args()
    try:
        server=build_server(args.data_dir,args.port,args.offline)
    except OSError:
        url=f"http://127.0.0.1:{args.port}/"
        if not args.no_browser:
            with urlopen(url+"api/tide", timeout=2) as response:
                info=json.load(response)
                if info.get("name")=="Tide" and info.get("version")==2:
                    webbrowser.open(url)
                    return
        raise
    url="http://"+server.addr+"/"+("?mode=replay" if args.offline else "")
    print("TIDE 2.0  |  Local paper trading  |  "+url, flush=True)
    print("Keep this window open. Press Ctrl+C to stop.", flush=True)
    if not args.no_browser:
        threading.Timer(.3,webbrowser.open,args=(url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        server.pool.close()


if __name__ == "__main__":
    main()
