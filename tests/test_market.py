"""Deterministic public feed tests. No sockets, running workers, or accounts."""
import unittest
from unittest.mock import patch

import market


NOW = 1_704_067_200_000  # 2024-01-01 00:00:00 UTC, milliseconds
BTC = dict(symbol="BTC/USD", timestamp="2024-01-01T00:00:00Z", last=102,
           bid=101, ask=103, high=110, low=95, volume=34, change=2, change_pct=2)
REST_BTC = {"result": {"XXBTZUSD": dict(c=["103"], b=["102"], a=["104"],
                                        h=["108", "110"], l=["98", "95"], v=["7", "38"])}}
PERP = dict(symbol="PF_XBTUSD", last=102, bid=101, ask=103, markPrice=101.75,
            high24h=110, low24h=95, vol24h=35, change24h=2,
            relativeFundingRate=-0.00025, fundingRate=-0.025)


class MarketTests(unittest.TestCase):
    def setUp(self):
        self.now = self.enterContext(patch.object(market, "_now", return_value=NOW))
        self.timer = self.enterContext(patch.object(market, "time"))
        self.timer.monotonic.return_value = 0
        self.rest = self.enterContext(patch.object(market, "_rest"))
        self.stream = self.enterContext(patch.object(market, "_spot_stream"))
        with patch.object(market.ssl, "create_default_context"):
            self.feed = market.Market()

    def stream_quotes(self, *rows):
        self.stream.return_value = [{"channel": "ticker", "data": list(rows)}]
        self.feed._spot_ws()

    def test_quote_clock_skew_and_expiry(self):
        self.assertEqual(market._fresh(NOW - 15_000), NOW - 15_000)
        self.assertEqual(market._fresh(NOW + 800), NOW)
        for ts in (NOW - 15_001, NOW + 10_001):
            with self.subTest(ts=ts), self.assertRaises(ValueError):
                market._fresh(ts)

    def test_rejects_invalid_ticks_but_keeps_good_rows(self):
        for bad in (dict(last="NaN"), dict(ask=float("inf")), dict(bid=True),
                    dict(bid=104), dict(ask=0), dict(low=111), dict(volume=-1)):
            with self.subTest(bad=bad):
                self.stream_quotes(dict(BTC, **bad), dict(BTC, symbol="ETH/USD"))
                self.assertEqual(set(self.feed.quotes()), {"spot:ETH"})

    def test_other_currencies_and_incomplete_ticks_are_not_usd_quotes(self):
        self.stream_quotes({}, dict(BTC, symbol="BTC/EUR"), dict(BTC, symbol="BTC"),
                           dict(BTC, symbol="SOL/USD"))
        self.assertEqual(set(self.feed.quotes()), {"spot:SOL"})

    def test_rest_replaces_idle_ws_and_preserves_rolling_change(self):
        self.stream_quotes(BTC)
        self.rest.return_value = REST_BTC, NOW + 5_000
        self.feed._spot_rest()
        self.assertEqual(self.feed.quotes()["spot:BTC"]["transport"], "WS")
        self.now.return_value = NOW + 5_000
        self.feed._spot_rest()
        q = self.feed.quotes()["spot:BTC"]
        self.assertEqual((q["transport"], q["last"], q["ts"]), ("REST", 103, NOW + 5_000))
        self.assertAlmostEqual(q["change"], 3)
        self.assertEqual((q["high"], q["low"], q["volume"]), (110, 95, 38))
        # A delayed WebSocket message must not roll the price or clock back.
        self.stream_quotes(BTC)
        self.assertEqual(self.feed.quotes()["spot:BTC"], q)

    def test_expired_rest_response_cannot_refresh_previous_quote(self):
        self.stream_quotes(BTC)
        self.now.return_value = NOW + 20_000
        self.rest.return_value = REST_BTC, NOW + 1_000
        self.feed._spot_rest()
        q = self.feed.quotes()["spot:BTC"]
        self.assertEqual((q["ts"], q["last"]), (NOW, 102))

    def test_maintenance_clears_spot_and_blocks_rest_fallback(self):
        self.stream_quotes(BTC)
        self.stream.return_value = [{"channel": "status", "data": [{"system": "maintenance"}]}]
        self.feed._spot_ws()
        self.rest.return_value = REST_BTC, NOW
        self.feed._spot_rest()
        self.assertNotIn("spot:BTC", self.feed.quotes())

    def test_perp_uses_linear_symbols_mark_and_relative_hourly_rate(self):
        codes = ("PF_XBTUSD", "PF_ETHUSD", "PF_SOLUSD", "PF_DOGEUSD", "PI_XBTUSD")
        self.rest.return_value = {"tickers": [dict(PERP, symbol=s) for s in codes]}, NOW
        self.feed._perps()
        qs = self.feed.quotes()
        self.assertEqual(set(qs), {"perp:BTC", "perp:ETH", "perp:SOL", "perp:DOGE"})
        q = qs["perp:BTC"]
        self.assertEqual((q["last"], q["mark"], q["funding"]), (102, 101.75, -0.00025))
        self.rest.return_value = {"tickers": [dict(PERP, suspended=True),
                                                dict(PERP, symbol="PF_SOLUSD", postOnly=True)]}, NOW
        self.feed._perps()
        self.assertNotIn("perp:BTC", self.feed.quotes())
        self.assertNotIn("perp:SOL", self.feed.quotes())

    def test_books_are_best_first_and_cached_copies_are_isolated(self):
        levels = {"bids": [["98", "4"], ["99", "2"]], "asks": [[102, 1], [101, 3]]}
        self.rest.side_effect = [({"result": {"XDGUSD": levels}}, NOW),
                                 ({"orderBook": levels}, NOW)]
        for kind in ("spot", "perp"):
            first = self.feed.book(kind, "DOGE")
            self.assertEqual(first["bids"], [[99, 2], [98, 4]])
            self.assertEqual(first["asks"], [[101, 3], [102, 1]])
            first["bids"][0][1] = -1
            self.assertEqual(self.feed.book(kind, "DOGE")["bids"][0], [99, 2])
        self.assertEqual(self.rest.call_count, 2)

    def test_failed_book_refresh_never_reuses_stale_depth(self):
        good = {"orderBook": {"bids": [[99, 1]], "asks": [[101, 1]]}}
        crossed = {"orderBook": {"bids": [[102, 1]], "asks": [[101, 1]]}}
        self.rest.side_effect = [(good, NOW), (crossed, NOW), (good, NOW - 16_000),
                                 ConnectionResetError()]
        self.assertEqual(self.feed.book("perp", "ETH")["ts"], NOW)
        for second in (3, 6, 9):
            self.timer.monotonic.return_value = second
            self.assertEqual(self.feed.book("perp", "ETH"), {"ts": 0, "bids": [], "asks": []})

    def test_spot_bars_convert_seconds_deduplicate_and_reject_bad_ranges(self):
        def bar(offset, close):
            return [NOW // 1000 + offset, "100", "110", "99", close, "103", "21.5", 80]

        rows = [bar(0, "104"), bar(-300, "103"), bar(0, "105"), bar(-600, "120"),
                [], bar(-1200, "NA"), bar(300, "107")]
        self.rest.return_value = {"result": {"XXBTZUSD": rows}}, NOW
        self.assertEqual(self.feed.candles("spot", "BTC", "5m"), [
            [NOW - 300_000, 100, 110, 99, 103, 21.5],
            [NOW, 100, 110, 99, 105, 21.5],
        ])

    def test_perp_bars_keep_milliseconds_and_zero_volume(self):
        row = dict(time=NOW, open="10", high="10", low="10", close="10", volume="0")
        self.rest.return_value = {"candles": [{"time": NOW}, row]}, NOW
        self.assertEqual(self.feed.candles("perp", "BTC", "1h"), [[NOW, 10, 10, 10, 10, 0]])
        self.assertIn("PF_XBTUSD/1h", self.rest.call_args.args[0])

    def test_unknown_instruments_and_intervals_never_fetch(self):
        with self.assertRaises(ValueError):
            self.feed.candles("spot", "ETH", "3d")
        with self.assertRaises(ValueError):
            self.feed.book("spot", "UNKNOWN")
        self.rest.assert_not_called()


if __name__ == "__main__":
    unittest.main()
