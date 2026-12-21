"""Tide: single-user localhost UI. Only market.py accesses remote public data."""
import argparse
import copy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
import sqlite3
import threading
import time
import traceback
from urllib.parse import parse_qs, urlsplit
from urllib.request import urlopen
import webbrowser

import engine

ROOT = Path(__file__).resolve().parent
INTERVALS = {"1m": 1, "5m": 5, "15m": 15, "1h": 60, "4h": 240, "1d": 1440}
MODES = ("live", "replay")
START = 300
STATIC = {"/": ("index.html", "text/html; charset=utf-8"),
          "/app.css": ("app.css", "text/css; charset=utf-8"),
          "/analysis.css": ("analysis.css", "text/css; charset=utf-8"),
          "/app.js": ("app.js", "text/javascript; charset=utf-8"),
          "/chart.js": ("chart.js", "text/javascript; charset=utf-8"),
          "/tide.svg": ("tide.svg", "image/svg+xml")}


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def clock():
    return time.time_ns() // 1_000_000


class Replay:
    """Fixed historical bars, no future bars exposed to the client."""
    def __init__(self):
        self.data = json.loads((ROOT / "replay.json").read_text(encoding="utf-8"))
        self.end = min(map(len, self.data.values())) - 1

    def now(self, index):
        return self.data["spot:BTC"][index][0] + 299_999

    def quotes(self, index):
        result = {}
        for key, data in self.data.items():
            day = data[index - 287:index + 1]
            value = day[-1][4]
            result[key] = dict(ts=self.now(index), last=value, mark=value,
                               bid=value * 0.99995, ask=value * 1.00005, funding=0,
                               change=100 * (value / day[0][1] - 1),
                               volume=sum(r[5] for r in day),
                               low=min(r[3] for r in day), high=max(r[2] for r in day),
                               source="Kraken", transport="replay")
        return result

    def bars(self, index, key, interval):
        span = INTERVALS[interval] * 60000
        if span < 300000:
            raise ValueError("回放数据最小周期为 5 分钟")
        result = []
        for t, o, h, l, c, v in self.data[key][:index + 1]:
            bucket = t // span * span
            if not result or result[-1][0] != bucket:
                result.append([bucket, o, h, l, c, v])
            else:
                a = result[-1]
                a[2], a[3], a[4], a[5] = max(a[2], h), min(a[3], l), c, a[5] + v
        return result


class Desk:
    def __init__(self, path, feed):
        self.lock = threading.RLock()
        self.feed = feed
        self.replay = Replay()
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
        self.wallets = {}
        self.error = False
        for mode in MODES:
            row = self.db.execute("SELECT payload FROM accounts WHERE mode=?", (mode,)).fetchone()
            if row:
                self.wallets[mode] = json.loads(row[0])
            else:
                self.save(mode, self.fresh())

    def fresh(self):
        return dict(account=engine.new_account(), index=START, generation=secrets.token_hex(8))

    def save(self, mode, wallet):
        # Publish the result only after SQLite commits the transaction.
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO accounts VALUES (?,?)", (mode, encode(wallet)))
        self.wallets[mode] = wallet

    def prices(self, mode, wallet):
        if mode == "replay":
            n = wallet["index"]
            return self.replay.quotes(n), self.replay.now(n)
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
            engine.process(state, q, t)
            if state["seq"] != a["seq"] or len(a["curve"]) != len(state["curve"]):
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
            return dict(account=v, quotes=q, now=t, mode=mode, generation=wallet["generation"],
                        cursor=wallet["index"], start=START, end=self.replay.end,
                        offline=self.feed is None, storageError=self.error, time=clock())

    def action(self, mode, req):
        with self.lock:
            wallet = copy.deepcopy(self.wallets[mode])
            if req.get("generation") != wallet["generation"]:
                raise ValueError("账户已更新，请刷新后重试")
            action = req.get("action")
            if action == "reset":
                if req.get("confirm") != mode:
                    raise ValueError("请确认重置账户")
                wallet = self.fresh()
                q, now = self.prices(mode, wallet)
                engine.process(wallet["account"], q, now)
                msg = "账户已重置为 10,000.00 USD"
            elif action == "step" and mode == "replay":
                if wallet["index"] >= self.replay.end:
                    raise ValueError("回放已结束，可重置回放账户重新开始")
                wallet["index"] += 1
                q, now = self.prices(mode, wallet)
                engine.process(wallet["account"], q, now)
                msg = ""
            else:
                q, now = self.prices(mode, wallet)
                msg = engine.trade(wallet["account"], q, now, req)
            self.save(mode, wallet)
            return dict(self.snapshot(mode), message=msg)

    def series(self, kind, mode, market, symbol, interval):
        if market not in ("spot", "perp") or symbol not in engine.SYMBOLS or interval not in INTERVALS:
            raise ValueError("品种或周期无效")
        if mode == "replay":
            n = self.wallets[mode]["index"]
            return self.replay.bars(n, market+":"+symbol, interval) if kind == "candles" else {}
        if not self.feed:
            return [] if kind == "candles" else {}
        if kind == "candles":
            return self.feed.candles(market, symbol, interval)
        return self.feed.book(market, symbol)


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
        if (not write and url.path == "/" and self.server.desk.feed is None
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
            return self.reply(dict(name="Tide", version=1))
        if self.headers.get("X-Tide") != "paper":
            return self.reply({"error": "请从交易终端访问"}, 403)
        args = parse_qs(url.query)
        def arg(key, default=""):
            return args.get(key, [default])[0]
        mode = arg("mode", "live")
        if mode not in MODES:
            raise ValueError("账户类型无效")
        desk = self.server.desk
        if write and url.path == "/api/action":
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size <= 4096 or self.headers.get_content_type() != "application/json":
                raise ValueError("请求格式无效")
            req = json.loads(self.rfile.read(size))
            if not isinstance(req, dict):
                raise ValueError("请求格式无效")
            return self.reply(desk.action(mode, req))
        if not write and url.path == "/api/state":
            return self.reply(desk.snapshot(mode))
        if not write and url.path in ("/api/candles", "/api/book"):
            return self.reply(desk.series(url.path[5:], mode, arg("market"), arg("symbol"), arg("interval","5m")))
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


def main():
    p = argparse.ArgumentParser(description="Tide local paper trading")
    p.add_argument("--port", type=int, default=18641)
    p.add_argument("--data-dir", type=Path, default=ROOT / "data")
    p.add_argument("--offline", action="store_true")
    p.add_argument("--no-browser", action="store_true")
    args = p.parse_args()
    addr = f"127.0.0.1:{args.port}"
    url = "http://"+addr+"/"
    # Bind before opening the database to prevent two sessions writing one ledger.
    ThreadingHTTPServer.allow_reuse_address = False
    try:
        server = ThreadingHTTPServer(("127.0.0.1", args.port), LocalHandler)
    except OSError:
        if not args.no_browser:
            with urlopen(url+"api/tide", timeout=2) as r:
                if json.load(r).get("name") == "Tide":
                    webbrowser.open(url)
                    return
        raise
    feed = None
    if not args.offline:
        from market import Market
        feed = Market()
    server.addr = addr
    server.desk = Desk(args.data_dir, feed)
    if feed:
        feed.start()
        threading.Thread(target=server.desk.run, daemon=True).start()
    print("TIDE  |  Local paper trading  |  "+url, flush=True)
    print("Keep this window open. Press Ctrl+C to stop.", flush=True)
    if not args.no_browser:
        threading.Timer(.3, webbrowser.open, args=(url+("?mode=replay" if args.offline else ""),)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
