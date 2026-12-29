"""Offline checks of the independent radar and its replay clock."""
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import threading

import market
import radar
import training


NOW = 1_704_067_200_000


class RadarTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(market, "_now", return_value=NOW))
        self.rest = self.enterContext(patch.object(market, "_rest"))
        self.adapter = market.KrakenRadar(None)

    def test_watch_universe_is_not_an_order_whitelist(self):
        self.assertEqual(len(set(radar.KEYS)), 48)
        self.assertEqual(set(market.PAIRS), {"BTC","ETH","SOL","DOGE"})
        self.assertEqual(set(market.CONTRACTS), set(market.PAIRS))
        with patch.object(market.ssl, "create_default_context"):
            feed = market.Market()
        with self.assertRaises(ValueError):
            feed.candles("spot","XRP","5m")
        with self.assertRaises(ValueError):
            self.adapter.candles("spot:UNKNOWN")
        self.rest.assert_not_called()

    def test_spot_coin_aliases_and_invalid_quotes(self):
        ticker = dict(c=[10], b=[9], a=[11], h=[10,14], l=[9,7],
                      v=[23,60], p=[8,9], o="7.1")
        self.rest.return_value = {"result":{"XXRPZUSD":ticker,"XLTCZUSD":dict(ticker,a=[4])}},NOW
        rows = self.adapter.tickers("spot")
        self.assertEqual(list(rows),["spot:XRP"])
        self.assertEqual(rows["spot:XRP"]["turnover"],540)
        self.assertIsNone(rows["spot:XRP"]["change"])
        self.assertIsNone(rows["spot:XRP"]["funding"])
        self.assertEqual(self.rest.call_count,1)

    def test_use_perp_relative_rate_and_exclude_suspensions(self):
        ticker = dict(symbol="PF_LINKUSD",bid=9,ask=11,last=10,high24h=14,low24h=7,
                      vol24h=60,change24h=3,markPrice=10,relativeFundingRate=-.0003)
        self.rest.return_value = {"tickers":[ticker,dict(ticker,symbol="PF_ADAUSD",postOnly=True),
                                             dict(ticker,symbol="PF_SOLUSD",suspended=True)]},NOW
        rows = self.adapter.tickers("perp")
        self.assertEqual(list(rows),["perp:LINK"])
        self.assertEqual(rows["perp:LINK"]["funding"],-.0003)
        self.assertEqual(rows["perp:LINK"]["turnover"],600)

    def test_rolling_spot_day_and_volume_ratio(self):
        bars = [[NOW-(288-i)*training.STEP,100,120,100,105,10] for i in range(288)]
        bars[-1][-1] = 40
        quote = dict(last=111,volume=5000,ts=NOW)
        row = radar._metrics("spot:XRP",quote,bars,NOW,False)
        self.assertAlmostEqual(row["change"],11)
        self.assertAlmostEqual(row["move5"],5)
        self.assertEqual(row["ratio"],4)
        self.assertFalse(row["tradable"])
        row = radar._metrics("spot:XRP",quote,bars[:-1],NOW,False)
        self.assertIsNone(row["ratio"])
        self.assertIsNone(row["move5"])
        self.assertIsNone(row["change"])

    def test_incomplete_volume_window_and_stale_quote(self):
        bars = [[NOW-(21-i)*training.STEP,10,10,10,10,0] for i in range(21)]
        q = dict(ts=NOW-15_001,last=10,volume=70,change=99)
        row = radar._metrics("perp:ETH",q,bars,NOW,False)
        self.assertFalse(row["fresh"])
        self.assertIsNone(row["ratio"])
        self.assertIsNone(row["turnover"])
        self.assertIsNone(row["change"])
        bars[-2][-1] = 2
        del bars[-4]
        self.assertIsNone(radar._metrics("perp:ETH",q,bars,NOW,False)["ratio"])

    def test_lazy_board_shares_caches_and_drops_open_candles(self):
        board = radar.RadarBoard(self.adapter,threading.Event())
        self.assertEqual(board.read([],[]),({},{}))
        keys=["spot:LTC","spot:XRP"]
        with patch.object(threading,"Thread") as spawn:
            for _ in range(3):
                board.read(keys,["spot:XRP"])
            self.assertEqual(spawn.call_count,2)
        prior = [NOW-training.STEP,80,90,70,81,400]
        opened = [NOW,81,95,69,83,30]
        with patch.object(self.adapter,"candles",return_value=[prior,opened]) as fetch:
            board._candles()
            fetch.assert_called_once_with("spot:XRP")
        self.assertEqual(board.read(keys,[])[1],{"spot:XRP":[prior]})
        with patch.object(self.adapter,"tickers",return_value={"spot:XRP":{"ts":NOW}}) as tick:
            board._prices()
            board._prices()
            tick.assert_called_once_with("spot")

    def test_blind_chart_obeys_market_floor_cursor_and_timestamp_mask(self):
        sample = training.Replay()
        run = training.session(sample,{},key="perp:BTC",start=335,steps=60,blind=True)
        wallet = dict(session=run,index=336)
        def prices(mode,wallet):
            return sample.quotes(336,run["key"],run["start"]-run["lead"]),sample.now(336)
        desk = SimpleNamespace(replay=sample,prices=prices,wallets={"replay":wallet},lock=threading.RLock())
        data = radar.handle(desk,"replay",{"charts":["spot:ETH","perp:BTC"]})
        self.assertEqual(list(data["charts"]),["perp:BTC"])
        self.assertEqual(len(data["rows"]),1)
        row = data["rows"][0]
        self.assertIsNone(row["funding"])
        self.assertEqual(row["ts"],training.EPOCH+training.STEP)
        self.assertEqual(row["barTime"],row["ts"]+1)
        bars = data["charts"]["perp:BTC"]
        self.assertEqual(bars[-1][0]+training.STEP-1,row["ts"])
        self.assertEqual(bars[-1][4],sample.data["perp:BTC"][336][4])
        self.assertEqual(bars[-1][4],row["series"][-1])
        self.assertEqual(radar.handle(desk,"replay",{"keys":["spot:ETH"]})["rows"],[])
        self.rest.assert_not_called()

    def test_untrusted_inputs_are_bounded(self):
        for req in [{"interval":"1m"},{"keys":[1]},{"charts":["perp:XRP"]*7},
                    {"keys":"spot:BTC"},{"keys":["spot:BTC?raw"]},{"charts":[{}]}]:
            with self.subTest(payload=req), self.assertRaises(ValueError):
                radar.handle(None,"live",req)
        with self.assertRaises(ValueError):
            radar.handle(SimpleNamespace(feed=None),"live",{})
        self.rest.assert_not_called()


if __name__=="__main__":
    unittest.main()
