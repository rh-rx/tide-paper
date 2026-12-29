"""Long historical library and public download checks without networking."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import market
import server
import training


class HistoryTests(TestCase):
    def test_offline_month_is_contiguous(self):
        sample = training.long_sample()
        self.assertEqual(sorted(sample.data), ["perp:BTC","perp:ETH"])
        for rows in sample.data.values():
            self.assertEqual(len(rows), 8640)
            self.assertEqual(rows[0][0], 1759276800000)
            for i, (t,o,h,l,c,v) in enumerate(rows):
                self.assertEqual(t, rows[0][0]+i*training.STEP)
                self.assertTrue(0<l<=min(o,c)<=max(o,c)<=h and v>=0)

    def test_paged_requests_and_missing_intervals(self):
        feed = market.Market()
        def request(url,_):
            params = parse_qs(urlsplit(url).query)
            lo,hi,count = [int(params[k][0]) for k in ("from","to","count")]
            self.assertLessEqual(count,960)
            self.assertEqual(hi-lo,300*count)
            return {"candles":[dict(time=t*1000,open=110,high=111,low=100,close=103,volume=45)
                               for t in range(lo,hi,300)]},0
        end=1761868800
        with patch.object(market,"_rest",side_effect=request) as mock:
            rows=feed.history("BTC",90,end)
            self.assertEqual(len(rows),25920)
            self.assertEqual(rows[-1][0],end*1000-training.STEP)
            self.assertEqual(mock.call_count,27)
        with patch.object(market,"_rest",return_value=({"candles":[]},0)):
            with self.assertRaisesRegex(ValueError,"缺少"):
                feed.history("BTC",7,end)
        with self.assertRaises(ValueError):
            feed.history("BTC",1,end)

    def test_month_available_to_new_user_and_restart(self):
        with TemporaryDirectory() as temp:
            desk=server.Desk(Path(temp),None)
            try:
                month=next(x for x in desk.library_view()["datasets"] if x["count"]==8640)
                replay=desk.snapshot("replay")
                started=desk.action("replay",dict(action="new",market="perp",symbol="ETH",
                      steps=2000,blind=True,generation=replay["generation"],dataset=month["id"],
                      settings=replay["account"]["settings"]))
                self.assertTrue(started["blind"])
                self.assertNotIn("startTime",started["session"])
                self.assertEqual(list(started["quotes"]),["perp:ETH"])
            finally:
                desk.db.close()
            again=server.Desk(Path(temp),None)
            try:
                self.assertEqual(again.snapshot("replay")["session"],started["session"])
                self.assertEqual(len(again.series("candles","replay","perp","ETH","5m")),301)
            finally:
                again.db.close()
