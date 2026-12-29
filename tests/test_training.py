"""Local sample, practice and blind replay tests. Each desk uses a new temporary DB."""
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import engine
from server import Desk
import training


T0 = 1_800_000_000_000  # UTC hour boundary
STEP = 300_000
KEY = "perp:BTC"
HEADER = "timestamp,open,high,low,close,volume,funding"
SETTINGS = dict(engine.DEFAULT_SETTINGS, capital=4321.50, perpFee=.002, slippage=.0002)
LONG = dict(action="order", symbol="BTC", market="perp", side="long", type="market", amount=100)


def sample_rows(count=30, minutes=5):
    return [[T0+i*minutes*60_000, 100, 101, 99, 100, 2, ""] for i in range(count)]


def csv_text(rows, header=HEADER):
    return header + "\n" + "\n".join(",".join(map(str, row)) for row in rows)


class SampleTests(unittest.TestCase):
    def test_minute_aggregation_preserves_detail_and_funding(self):
        rows = sample_rows(150, 1)
        rows[0][-1], rows[60][-1] = .001, -.002
        rows[1][2], rows[3][3], rows[4][4] = 110, 90, 100.5
        sample = training.read_csv(csv_text(rows), KEY, 1)
        self.assertEqual(sample.rows[0], [T0, 100, 110, 90, 100.5, 10])
        self.assertEqual(sample.details[T0], [row[:-1] for row in rows[:5]])
        self.assertEqual(sample.funding, {T0:.001, T0+3_600_000:-.002})
        self.assertEqual(sample.now(sample.end), T0+30*STEP-1)

    def test_equivalent_dates_and_headers_share_a_version(self):
        rows = sample_rows()
        sample = training.read_csv(csv_text(rows), KEY, 5)
        rows[0][0] //= 1000
        rows[1][0] = datetime.fromtimestamp(rows[1][0]/1000, timezone.utc).isoformat()
        header = "\ufeff开盘时间,开盘,最高,最低,收盘,成交量,资金费率"
        again = training.read_csv(csv_text(rows, header), KEY, 5)
        self.assertEqual(again.version, sample.version)
        self.assertFalse(again.details)
        rows[-1][5] += 1
        self.assertNotEqual(training.read_csv(csv_text(rows, header), KEY, 5).version, sample.version)

    def test_bad_rows_identify_line_and_problem(self):
        for column, value, issue in [
            (0, T0, "重复"), (0, T0-STEP, "倒序"), (0, T0+3*STEP, "缺失 1 根"),
            (0, T0+1, "未对齐"), (0, "bad date", "时间无效"), (1, "nan", "价格"),
            (2, 99, "价格"), (3, 0, "价格"), (4, 103, "价格"), (5, -1, "成交量"),
            (5, "inf", "成交量"), (6, .001, "整点")
        ]:
            rows = sample_rows()
            rows[2][column] = value
            with self.subTest(column=column, value=value), self.assertRaisesRegex(ValueError, f"第 4 行.*{issue}"):
                training.read_csv(csv_text(rows), KEY, 5)

    def test_invalid_header_period_coverage_and_funding(self):
        rows = sample_rows()
        for text, market, minutes, issue in [
            (csv_text(rows, HEADER.replace("volume", "close")), KEY, 5, "唯一列"),
            (csv_text(rows[:-1]), KEY, 5, "至少需要"),
            (csv_text(sample_rows(151, 1)), KEY, 1, "缺少分钟"),
            (csv_text(rows), KEY, True, "周期"),
            (csv_text(rows), KEY, 15, "周期"),
            (csv_text(rows).replace(",2,", ",2,.01", 1), "spot:BTC", 5, "永续"),
            (csv_text(rows).replace(",2,", ",2,-1.5", 1), KEY, 5, "资金费率")
        ]:
            with self.subTest(issue=issue), self.assertRaisesRegex(ValueError, issue):
                training.read_csv(text, market, minutes)


class PracticeTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name)
        self.desk = Desk(self.path, None)
        self.addCleanup(lambda: self.desk.db.close())

    def restart(self):
        self.desk.db.close()
        self.desk = Desk(self.path, None)

    def submit(self, **req):
        generation = self.desk.snapshot("replay")["generation"]
        return self.desk.action("replay", dict(req, generation=generation))

    def add(self, rows=None, **options):
        req = dict(source="csv", market="perp", symbol="BTC", name="模拟训练",
                   minutes=5, text=csv_text(rows if rows is not None else sample_rows()))
        return self.desk.add_sample(dict(req, **options))

    def begin(self, sample, **options):
        req = dict(action="new", dataset=sample["id"], market="perp", symbol="BTC",
                   blind=True, settings=SETTINGS, steps=3)
        return self.submit(**dict(req, **options))

    def test_minute_import_restart_hourly_fee_then_first_protection(self):
        rows = sample_rows(150, 1)
        rows[60][-1] = .01
        rows[61][2], rows[63][3] = 110, 90
        sample = self.add(rows, minutes=1)
        self.assertTrue(sample["detailed"])
        self.assertEqual((sample["count"], sample["funding"]), (30, 1))
        start = self.begin(sample, steps=2, blind=False, start=10)
        self.assertEqual(start["session"]["endTime"]-start["now"], 2*STEP)
        self.submit(**LONG, sl=95, tp=105)
        self.assertEqual(len(self.submit(action="step")["account"]["history"]), 1)
        self.restart()
        end = self.submit(action="step")
        self.assertTrue(end["closed"])
        exit_fill, fee, entry = end["account"]["history"]
        self.assertEqual([fee["reason"], exit_fill["reason"]], ["资金费", "止盈平仓"])
        self.assertAlmostEqual(fee["pnl"], -entry["qty"])
        self.assertEqual(fee["ts"], rows[60][0])
        self.assertEqual(exit_fill["ts"], rows[62][0]-1)
        self.assertFalse(exit_fill["ambiguous"])
        bars = self.desk.review_bars("replay", "perp", "BTC", exit_fill["ts"])
        self.assertEqual(bars[-1], [rows[60][0], 100, 110, 90, 100, 10])

    def test_blind_history_excludes_both_earlier_and_future_data(self):
        rows = sample_rows()
        # Force a non-default draw (start=26). Neither end of the series
        # outside the 11 visible candles can affect the blind ticker or chart.
        for i in [15, 27]:
            rows[i][2], rows[i][5] = 123456, 123456
        with patch("training.secrets.choice", side_effect=lambda choices: choices[-1]):
            start = self.begin(self.add(rows), start=10)
        self.assertTrue(start["blind"])
        self.assertEqual((start["start"], start["cursor"], start["end"]), (10, 10, 13))
        self.assertEqual(start["now"], training.EPOCH)
        self.assertEqual(list(start["quotes"]), [KEY])
        quote = start["quotes"][KEY]
        self.assertEqual((quote["ts"], quote["high"], quote["volume"]), (training.EPOCH, 101, 22))
        self.assertEqual(self.desk.series("candles", "replay", "spot", "BTC", "5m"), [])
        for interval in ("5m", "15m", "1h", "4h", "1d"):
            bars = self.desk.series("candles", "replay", "perp", "BTC", interval)
            self.assertEqual(max(b[2] for b in bars), 101)
            self.assertEqual(sum(b[5] for b in bars), 22)
            self.assertLessEqual(bars[-1][0], training.EPOCH)
        advanced = self.submit(action="step", cursor=10)
        self.assertEqual(advanced["quotes"][KEY]["high"], 123456)
        self.assertEqual(advanced["now"], training.EPOCH+STEP)
        with self.assertRaisesRegex(ValueError, "进度"):
            self.submit(action="step", cursor=10)

    def test_blind_nested_clocks_review_and_reveal(self):
        start = self.begin(self.add())
        sid = start["session"]["id"]
        actual = self.desk.wallets["replay"]["session"]["startTime"]
        for brief in (start["session"], self.desk.library_view()["sessions"][0]):
            self.assertFalse({"start", "end", "startTime", "endTime"} & brief.keys())
        for phase in ("practice", "validation"):
            with self.assertRaisesRegex(ValueError, "盲测"):
                self.desk.comparison(dict(market="perp", symbol="BTC", dataset=start["session"]["dataset"],
                                          phase=phase))
        opened = self.submit(**LONG, plan=dict(reason="回踩", exit="触及止损"), sl=95)
        pos = opened["account"]["positions"][0]
        self.assertEqual(pos["ts"], training.EPOCH)
        self.submit(action="protect", id=pos["id"], sl=94)
        self.submit(action="settings", settings=dict(SETTINGS, capital=5000))
        self.submit(**dict(LONG, type="limit", price=80))
        advanced = self.submit(action="step")
        self.assertEqual(advanced["account"]["positions"][0]["observed"], training.EPOCH+STEP)
        account = self.submit(action="close", id=pos["id"])["account"]
        for event in [account["orders"][0], account["orders"][0]["plan"], account["protections"][0],
                      account["history"][-1], account["history"][-1]["plan"], account["capitalChanges"][0]]:
            self.assertEqual(event["ts"], training.EPOCH)
        self.assertEqual([r[0] for r in account["curve"]], [training.EPOCH, training.EPOCH+STEP])
        group = self.desk.review("replay")["groups"][0]
        self.assertEqual((group["start"], group["end"]), (training.EPOCH, training.EPOCH+STEP))
        bars = self.desk.review_bars("replay", "perp", "BTC", group["start"])
        self.assertEqual(bars[-1][0]+STEP-1, training.EPOCH)
        for guessed in (actual, training.EPOCH+2*STEP, "invalid"):
            with self.assertRaises(ValueError):
                self.desk.review_bars("replay", "perp", "BTC", guessed)
        with self.assertRaises(ValueError):
            self.submit(action="finish", confirm="stale")
        revealed = self.submit(action="finish", confirm=sid)
        self.assertTrue(revealed["closed"])
        self.assertFalse(revealed["blind"])
        self.assertEqual(revealed["session"]["startTime"], actual)
        self.assertEqual(revealed["account"]["history"][-1]["plan"]["ts"], actual)
        self.assertEqual(self.desk.review("replay")["groups"][0]["end"], actual+STEP)
        self.assertEqual(self.desk.review_bars("replay", "perp", "BTC", actual)[-1][0], actual-STEP+1)

    def test_switch_resume_finish_and_retry_after_restart(self):
        original = self.desk.snapshot("replay")
        a = self.begin(self.add(), steps=2)
        sid = a["session"]["id"]
        opened = self.submit(**LONG)
        self.submit(action="settings", settings=dict(SETTINGS, capital=6000, perpFee=.01))
        paused = self.submit(action="step")
        b = self.begin(self.add(symbol="ETH"), symbol="ETH", blind=False, start=11)
        self.assertEqual(list(b["quotes"]), ["perp:ETH"])
        self.assertFalse(b["account"]["history"])
        self.assertNotIn("startTime", self.desk.library_view()["sessions"][1])
        self.restart()
        self.assertEqual(self.desk.snapshot("replay")["session"], b["session"])
        resumed = self.submit(action="resume", id=sid)
        self.assertEqual(resumed["account"], paused["account"])
        self.assertEqual(resumed["quotes"], paused["quotes"])
        self.assertNotEqual(resumed["generation"], paused["generation"])
        with self.assertRaises(ValueError):
            self.desk.action("replay", dict(action="step", generation=paused["generation"]))
        self.restart()
        self.assertEqual(self.desk.snapshot("replay")["now"], paused["now"])
        finished = self.submit(action="step")
        self.assertFalse(finished["blind"])
        self.assertTrue(finished["closed"])
        self.assertEqual(finished["now"], finished["session"]["endTime"])
        self.restart()
        for action in (LONG, dict(action="step"), dict(action="settings", settings=SETTINGS)):
            with self.assertRaisesRegex(ValueError, "已结束"):
                self.submit(**action)
        retry = self.submit(action="retry", id=sid)
        self.assertNotEqual(retry["session"]["id"], sid)
        self.assertEqual(retry["account"], a["account"])
        self.assertEqual(self.submit(**LONG)["account"], opened["account"])
        self.assertEqual(self.desk.wallets["replay"]["session"]["startTime"], finished["session"]["startTime"])
        self.restart()
        self.assertEqual(self.submit(action="resume", id=sid)["account"], finished["account"])
        back = self.submit(action="resume", id=original["session"]["id"])
        self.assertEqual(back["quotes"], original["quotes"])
        self.assertEqual(back["account"], original["account"])

    def test_unfinished_blind_run_cannot_be_copied_to_reveal_dates(self):
        sid = self.begin(self.add())["session"]["id"]
        paused = self.submit(**LONG)
        for archived in (False, True):
            if archived:
                self.begin(self.add(symbol="ETH"), symbol="ETH", blind=False, start=10)
                self.restart()
            with self.subTest(archived=archived):
                before = self.desk.library_view()
                with self.assertRaises(ValueError):
                    self.submit(action="retry", id=sid)
                self.assertEqual(self.desk.library_view(), before)
                brief = next(s for s in before["sessions"] if s["id"] == sid)
                self.assertFalse({"startTime", "endTime"} & brief.keys())
        self.assertEqual(self.submit(action="resume", id=sid)["account"], paused["account"])
        finished = self.submit(action="finish", confirm=sid)
        retry = self.submit(action="retry", id=sid)
        self.assertTrue(retry["blind"])
        self.assertNotEqual(retry["session"]["id"], sid)
        self.assertEqual(self.desk.wallets["replay"]["session"]["startTime"], finished["session"]["startTime"])

    def test_paused_blind_run_blocks_comparison_of_its_own_sample_and_pair(self):
        sample = self.desk.library_view()["datasets"][0]
        req = dict(dataset=sample["id"], market="perp", symbol="BTC", signal="periodic",
                   amount=100, period=12, rules=[dict(take=0, stop=0, hold=n) for n in (1, 2)])
        ticket = self.desk.comparison(req)["ticket"]
        sid = self.begin(sample)["session"]["id"]
        self.begin(sample, symbol="ETH", blind=False)
        for trial in (req, dict(req, phase="validation", ticket=ticket)):
            with self.assertRaisesRegex(ValueError, "盲测"):
                self.desk.comparison(trial)
        self.assertIn("practice", self.desk.comparison(dict(req, symbol="ETH")))
        self.assertIn("practice", self.desk.comparison(dict(req, dataset=self.add()["id"])))
        self.submit(action="resume", id=sid)
        self.submit(action="finish", confirm=sid)
        self.assertIn("practice", self.desk.comparison(req))

    def test_old_generation_cannot_read_another_sessions_review_at_same_blind_time(self):
        self.begin(self.add())
        first = self.submit(**LONG)
        ts = first["account"]["history"][0]["ts"]
        # The second opening has the same symbol, fill ID and synthetic time.
        rows = sample_rows()
        for row in rows:
            row[1:5] = [200, 201, 199, 200]
        self.begin(self.add(rows))
        second = self.submit(**LONG)
        self.assertEqual(second["account"]["history"][0]["ts"], ts)
        with self.assertRaises(ValueError):
            self.desk.review("replay", generation=first["generation"])
        with self.assertRaises(ValueError):
            self.desk.review_bars("replay", "perp", "BTC", ts, generation=first["generation"])
        report = self.desk.review("replay", generation=second["generation"])
        bars = self.desk.review_bars("replay", "perp", "BTC", ts, generation=second["generation"])
        self.assertAlmostEqual(report["groups"][0]["entry"], second["account"]["history"][0]["price"])
        self.assertEqual(bars[-1][4], 200)

    def test_candle_requests_must_match_session_and_blind_clock(self):
        sample = self.add()
        old = self.begin(sample)["session"]["id"]
        active = self.begin(sample)["session"]["id"]
        args = ("candles", "replay", "perp", "BTC", "5m")
        for sid, blind in ((old, "1"), (active, "0")):
            with self.subTest(session=sid, blind=blind), self.assertRaises(ValueError):
                self.desk.series(*args, session_id=sid, blind=blind)
        bars = self.desk.series(*args, session_id=active, blind="1")
        self.assertEqual(bars[-1][0]+STEP-1, training.EPOCH)
        revealed = self.submit(action="finish", confirm=active)
        with self.assertRaises(ValueError):
            self.desk.series(*args, session_id=active, blind="1")
        bars = self.desk.series(*args, session_id=active, blind="0")
        self.assertEqual(bars[-1][0]+STEP-1, revealed["now"])

    def test_random_windows_do_not_repeat_even_after_restart(self):
        sample = self.add()
        # 30 bars, 10 warm-up bars, then 17 steps permits exactly 3 draws.
        windows = set()
        for _ in range(3):
            self.begin(sample, steps=17)
            run = self.desk.wallets["replay"]["session"]
            windows.add((run["start"], run["end"]))
        self.assertEqual(windows, {(10, 27), (11, 28), (12, 29)})
        self.restart()
        before = self.desk.library_view()
        with self.assertRaisesRegex(ValueError, "重练"):
            self.begin(sample, steps=17)
        self.assertEqual(self.desk.library_view(), before)

    def test_bad_import_or_session_preserves_wallet_and_catalog(self):
        sample = self.add()
        before = self.desk.library_view()
        wallets = deepcopy(self.desk.wallets)
        self.assertEqual(self.add(name="同一版本"), sample)
        for options in (dict(name="dir/file"), dict(source="kraken"), dict(minutes=3), dict(text="")):
            with self.subTest(import_options=options), self.assertRaises(ValueError):
                self.add(**options)
        for options in (dict(steps=True), dict(steps=0), dict(steps=20), dict(market="spot"),
                        dict(dataset="missing"), dict(blind=1), dict(blind=False, start=27),
                        dict(settings=dict(SETTINGS, capital=-1))):
            with self.subTest(session_options=options), self.assertRaises(ValueError):
                self.begin(sample, **options)
        self.assertEqual(self.desk.wallets, wallets)
        self.assertEqual(self.desk.library_view(), before)

    def test_pre_session_wallet_keeps_close_only_until_reset(self):
        legacy = deepcopy(self.desk.wallets["replay"])
        del legacy["session"], legacy["account"]["model"]
        self.desk.save("replay", legacy)
        self.restart()
        self.assertEqual(self.desk.snapshot("replay")["model"], "close-v1")
        self.submit(**LONG, sl=46100)
        old = self.submit(action="step")
        self.assertEqual(len(old["account"]["positions"]), 1)
        self.restart()
        self.assertEqual(self.desk.snapshot("replay")["session"], old["session"])
        fresh = self.submit(action="reset", confirm="replay")
        self.assertEqual(fresh["model"], "ohlc-v2")
        self.submit(**LONG, sl=46100)
        new = self.submit(action="step")
        self.assertEqual(new["now"], old["now"])
        self.assertFalse(new["account"]["positions"])
        self.assertEqual(new["account"]["history"][0]["reason"], "止损平仓")


if __name__ == "__main__":
    unittest.main()
