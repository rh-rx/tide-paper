"""Offline experiments. Each test owns a temporary, independent workspace."""
import copy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import engine
import lab
import server
import training


DEFAULT = dict(name="双均线",entryMode="all",exitMode="any",entry=[
    dict(kind="ema",period=7,value=25,op="up"),
    dict(kind="rsi",period=14,value=70,op="lt"),
    dict(kind="volume",period=20,value=1,op="gt")],
    exit=[dict(kind="ema",period=7,value=25,op="down")],
    direction="long",leverage=2,fraction=10,hold=24,stop=1.5,take=3)
ORDER = dict(action="order",market="perp",symbol="BTC",type="market",
             side="long",leverage=3,amount=500,tp=46300,sl=46100)
ALTER = dict(choice="order",name="分支 A",amount=500,leverage=1,side="long",
             tp=46500,sl=46000,exitAt=0)


class LabTests(unittest.TestCase):
    def setUp(self):
        tmp=TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.desk=server.Desk(self.root,None)
        self.addCleanup(lambda:self.desk.db.close())
        self.mode="replay"
        self.book=self.desk.wallets["replay"]["session"]["id"]
        self.request=dict(market="perp",symbol="BTC",phase="practice",split=70,
                          dataset=self.desk.replay.version,strategy=DEFAULT,
                          capital=10000,fee=.05,slip=.01)

    def call(self,action,**params):
        data=lab.handle(self.desk,self.mode,dict(action=action,**params))
        return json.loads(json.dumps(data,allow_nan=False))

    def submit(self,**params):
        generation=self.desk.wallets[self.mode]["generation"]
        return self.desk.action(self.mode,dict(generation=generation,**params))

    def branch(self,**overrides):
        return self.call("fork",**dict(dict(book=self.book,seq="2",config=ALTER,steps=12),**overrides))

    def test_saved_version_persists_and_run_does_not_mutate_real_ledgers(self):
        before=copy.deepcopy(self.desk.wallets)
        saved=self.call("save",strategy=DEFAULT)
        self.desk.db.close()
        self.desk=server.Desk(self.root,None)
        self.assertEqual(self.call("catalog")["rules"],[saved])
        result=self.call("run",**self.request,compare=saved["id"])
        self.assertEqual(result["legs"][0],result["legs"][1])
        self.assertGreater(result["legs"][0]["fills"],0)
        self.assertEqual(before,self.desk.wallets)
        self.assertAlmostEqual(result["legs"][0]["curve"][-1]-10000,result["legs"][0]["net"])

    def test_validation_rejects_any_changed_input_and_splits_at_boundary(self):
        a=self.call("run",**self.request)
        request=dict(self.request,ticket=a['ticket'],phase='validation')
        b=self.call("run",**request)
        self.assertEqual(a["end"]+1,b["start"])
        self.assertEqual(a["count"]+b["count"],len(self.desk.replay.rows))
        self.assertEqual(b["legs"][0]["curve"][0],10000)
        for change in (dict(fee=.04),dict(strategy=dict(DEFAULT,stop=2)),dict(ticket='expired')):
            with self.assertRaises(ValueError): self.call("run",**dict(request,**change))

    def test_conditions_reject_code_invalid_period_unsafe_leverage_and_nan(self):
        for k in (dict(entry=[]),dict(entry=[dict(kind="exec",op="gt")]),
                  dict(entry=[dict(kind="ema",op="up",period=25,value=4)]),
                  dict(leverage=101),dict(fraction=float("nan")),dict(exit=[],stop=0,take=0,hold=0)):
            with self.assertRaises(ValueError):self.call("save",strategy=dict(DEFAULT,**k))
        with self.assertRaises(ValueError):self.call("run",**dict(self.request,market="spot"))

    def test_indicator_causality_and_warmup(self):
        prices=[1,1,1,2,4,3,1,6]*6
        rows=[[i*300000,p,p,p,p,i] for i,p in enumerate(prices)]
        for kind in ["ema","sma","rsi","priceEma","priceSma","macd","volume"]:
            cond=[dict(kind=kind,op="up",period=2,value=4)]
            a=lab._signals(cond,"all",rows)
            b=lab._signals(cond,"all",rows[:38])
            self.assertEqual(a[:38],b)
            self.assertFalse(a[0])
        self.assertEqual(lab._rsi([1.,2.,3.,3.],2),[None,None,100.,100.])

    def test_next_open_entry_and_signal_exit_use_engine_costs(self):
        key="perp:BTC"
        rows=[[i*300000,p,p,p,p,1] for i,p in enumerate([1,2,3,10,5,4,8,7])]
        sample=training.Replay({key:rows})
        cfg=dict(DEFAULT,entry=[dict(kind="priceEma",op="gt",period=2,value=0)],
                 exit=[dict(kind="priceEma",op="lt",period=2,value=0)],stop=0,take=0,
                 hold=0,leverage=1)
        report=lab.backtest(cfg,key,sample,rows,engine.DEFAULT_SETTINGS)
        buy,sell=report['history'][:2]
        self.assertEqual(buy['ts'],rows[2][0])
        self.assertAlmostEqual(buy['price'],3*1.00005*1.0001)
        self.assertEqual(sell['ts'],rows[5][0])
        self.assertEqual(sell['reason'],"信号退出")
        self.assertGreater(report['fees'],0)

    def test_spot_and_full_cash_orders(self):
        rules=dict(DEFAULT,leverage=1,fraction=100)
        ans=self.call('run',**dict(self.request,market='spot',strategy=rules))
        self.assertGreater(ans['legs'][0]['fills'],0)

    def test_first_run_demo_and_parallel_saved_branches(self):
        before=copy.deepcopy(self.desk.wallets)
        seq=self.call("events",book="demo")["events"][0]["id"]
        meta=self.call("context",book='demo',seq=seq)
        self.assertEqual((meta["total"],meta["observed"]),(96,96))
        r=self.branch(book="demo",seq=seq,save=True)
        c=self.branch(book="demo",seq=seq,config=dict(name="无操作",choice="skip",exitAt=0),
                      compare=[r["saved"]["id"]])
        self.assertEqual(c['legs'][2],r['legs'][1])
        self.assertAlmostEqual(c['legs'][1]['net'],0)
        self.assertEqual(len(c["legs"][0]["curve"]),14)
        self.assertEqual(self.desk.wallets,before)

    def test_matching_replay_reproduces_full_ledger_values_and_costs(self):
        self.submit(**ORDER)
        self.submit(action="step")
        self.submit(action="step")
        before=copy.deepcopy(self.desk.wallets)
        ans=self.branch(config=dict(ALTER,leverage=3,tp=46300,sl=46100),steps=2)
        self.assertEqual(len(ans['legs'][0]['curve']),4)
        for key in ("curve","net","drawdown","fees","equity","uncertain"):
            self.assertEqual(ans['legs'][0][key],ans['legs'][1][key],key)
        self.assertTrue(ans['legs'][0]['uncertain'])
        self.assertEqual(self.desk.wallets,before)

    def test_branch_horizon_does_not_project_an_original_trade(self):
        self.submit(**ORDER)
        r=self.branch()
        self.assertEqual(r['observed'],0)
        self.assertEqual(len(r['legs'][0]['curve']),2)
        self.assertEqual(len(r['legs'][1]['curve']),14)
        self.assertEqual(self.desk.wallets['replay']['index'],training.START)

    def test_pending_substitution_releases_reserved_budget(self):
        self.submit(**dict(ORDER,type='limit',price=46100,sl=None,tp=None))
        self.submit(action='step')
        meta=self.call("context",book=self.book,seq='2')
        self.assertTrue(meta['pending'])
        trial=self.branch(config=dict(name='撤单',choice='skip',exitAt=0))
        self.assertEqual(trial['legs'][1]['equity'],10000)
        self.assertEqual(trial['legs'][1]['pending'],0)
        self.assertEqual(trial['legs'][1]['history'],[])

    def test_decision_on_manual_close_can_reduce_or_replace_protection(self):
        self.submit(**dict(ORDER,tp=None,sl=None))
        self.submit(action="close",id="1")
        seq=self.call("events",book=self.book)["events"][0]["id"]
        trial=self.branch(seq=seq,steps=0,config=dict(name="部分减仓",choice="close",percent=50,exitAt=0))
        self.assertTrue(trial['legs'][1]['open'])
        self.assertAlmostEqual(trial['legs'][0]['fees'],2*trial['legs'][1]['fees'])
        alt=self.branch(seq=seq,config=dict(ALTER,choice='protect',sl=46100),steps=1)
        self.assertEqual(alt['legs'][1]['history'][-1]['reason'],'止损平仓')

    def test_restart_snapshots_are_compact_and_deposits_excluded(self):
        self.submit(**ORDER)
        self.submit(action="settings",settings=dict(engine.DEFAULT_SETTINGS,capital=15000))
        self.submit(action="step")
        self.desk.db.close()
        self.desk=server.Desk(self.root,None)
        frame=json.loads(self.desk.db.execute("SELECT payload FROM lab_frames ORDER BY id DESC").fetchone()[0])
        for name in ("history","curve","protections","capitalChanges","coachRange"):
            self.assertNotIn(name,frame["state"])
        ans=self.branch(steps=1)
        self.assertAlmostEqual(ans['legs'][0]['net'],self.desk.wallets['replay']['account']['realized'])
        with self.assertRaises(ValueError): self.branch(seq="notFound")
        self.submit(action='reset',confirm='replay')
        self.assertEqual(self.desk.db.execute("SELECT count(*) FROM lab_frames").fetchone()[0],0)

    def test_archived_practices_and_blind_barriers(self):
        self.submit(**ORDER)
        self.submit(action="new",dataset=self.desk.replay.version,market="perp",symbol="BTC",
                    settings=engine.DEFAULT_SETTINGS,steps=12,blind=True)
        blind=self.desk.wallets['replay']['session']['id']
        with self.assertRaises(ValueError): self.call("run",**self.request)
        with self.assertRaises(ValueError): self.call("events",book='demo')
        with self.assertRaises(ValueError): self.branch()
        self.submit(action="resume",id=self.book)
        with self.assertRaises(ValueError): self.branch()
        self.submit(action="resume",id=blind)
        self.submit(action="finish",confirm=blind)
        self.assertEqual(self.branch()["count"],12)

    def test_live_frames_use_observations_no_network_and_clean_on_reset(self):
        class Feed:
            price=100
            def quotes(self):
                p=self.price
                return {"spot:BTC":dict(mark=p,bid=p,ask=p,last=p,ts=server.clock())}
        self.mode='live'
        feed=self.desk.feed=Feed()
        self.submit(action='order',type='market',market='spot',symbol='BTC',side='buy',amount=100)
        feed.price=104
        self.submit(action='close',id='1')
        book=self.desk.wallets['live']['labBook']
        meta=self.call('context',book=book,seq='2')
        self.assertTrue(meta['live'])
        self.desk.feed=None
        trial=self.branch(book=book,config=dict(ALTER,side='buy',amount=100,exitAt=1),steps=1)
        self.assertAlmostEqual(trial['legs'][0]['net'],trial['legs'][1]['net'])
        self.submit(action='reset',confirm='live')
        self.assertEqual(self.desk.db.execute("SELECT count(*) FROM lab_tape").fetchone()[0],0)
        with self.assertRaises(ValueError): self.branch(book=book)


if __name__=="__main__":
    unittest.main()
