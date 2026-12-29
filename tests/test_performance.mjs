import {test} from 'node:test'
import assert from 'node:assert/strict'
import {performance} from '../src/performance.mjs'

function near(a,b) {
  assert.ok(Math.abs(a-b)<1e-8, a+' vs '+b)
}

test('non-default starting capital and current unrealized loss', ()=>{
  const r=performance({curve:[[0,5000],[1,5500]],equity:4950},5000)
  near(r.gain,-1)
  near(r.drawdown,10)
})

test('adding and withdrawing funds does not create gains or drawdown', ()=>{
  const r=performance({curve:[[1,10000],[2,20000],[3,500]],equity:500,capitalChanges:[
    {ts:2,previous:10000,before:10000,delta:10000},
    {ts:3,previous:20000,before:20000,delta:-19500}
  ]},500)
  assert.deepEqual(r.normalized,[[1,100],[2,100],[3,100]])
  near(r.gain,0)
  near(r.drawdown,0)
})

test('chain gains after repeated changes on a paused replay candle', ()=>{
  const r=performance({curve:[[1,10000],[2,9000]],equity:9000,capitalChanges:[
    {ts:2,previous:10000,before:11000,delta:9000},
    {ts:2,previous:19000,before:18000,delta:-9000}
  ]},10000)
  near(r.normalized[1][1],99)
  near(r.gain,-1)
  near(r.drawdown,10)
})

test('thinning samples does not drop intervening capital adjustments', ()=>{
  const r=performance({curve:[[0,10000],[3,23100]],equity:23100,capitalChanges:[
    {ts:2,previous:10000,before:11000,delta:10000}
  ]},20000)
  near(r.gain,21)
  near(r.drawdown,0)
})
