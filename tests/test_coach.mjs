import {test} from 'node:test'
import assert from 'node:assert/strict'
import {statistics,evidence,periods,score,bins,DAY} from '../src/coachMath.mjs'

function closed(i,net,delta={}){
  return {id:String(i), start:0, end:1000, net, fees:1, funding:0,
    fills:[String(i*10),String(i*10+1)], side:'long', market:'perp',
    entry:100, exit:100+net, target:110, volume:500, completePlan:true,
    budget:10,widened:0,hasStop:true,mfe:1,mae:-2,...delta}
}
test('empty samples and no losing trades do not display artificial ratios',()=>{
  assert.equal(statistics([]).winRate,null)
  assert.equal(statistics([]).expectation,null)
  const pos=statistics([closed(1,5)])
  assert.equal(pos.pf,null)
  assert.equal(pos.ratio,null)
  assert.equal(pos.winRate,100)
  assert.equal(score([closed(1,1)]),null)
})
test('PF, expectancy, cost share, hold time and streaks use each round trip once',()=>{
  const stats=statistics([closed(4,-10),closed(1,20),closed(2,-5),closed(3,0,{mae:null,mfe:null})])
  assert.equal(stats.net,5)
  assert.equal(stats.expectation,1.25)
  assert.equal(stats.pf,20/15)
  assert.equal(stats.ratio,20/7.5)
  assert.equal(stats.samples,3)
  assert.equal(stats.feeRate,.2)
  assert.equal(stats.longest,1)
  assert.equal(stats.hold,1000)
})
test('same-bar opens and closes respect ledger ordering',()=>{
  const data=evidence([closed(3,1,{volume:501,start:1000}),closed(2,-1),closed(1,-1)],{31:{reason:'平多'}})
  assert.equal(data[2].fast,true)
  assert.equal(data[2].larger,true)
  assert.equal(data[2].early,true)
  assert.equal(data[2].streak,2)
  assert.equal(data[0].streak,0)
  const auto=evidence([closed(1,1)],{11:{reason:'止盈'}})
  assert.equal(auto[0].early,false)
})
test('UTC and blind windows use independent clocks',()=>{
  const w=Date.UTC(2025,0,1,9)
  assert.deepEqual(periods(w,0,1,0),[Date.UTC(2025,0,1),Date.UTC(2025,0,2)])
  assert.deepEqual(periods(w,0,7,0),[Date.UTC(2024,11,30),Date.UTC(2025,0,6)])
  assert.deepEqual(periods(w+9*DAY,w,7,1),[w,w+7*DAY])
})
test('each grade component contributes its stated weight and chart bins preserve sources',()=>{
  const trades=Array.from({length:5},(_,i)=>closed(i+1,i,{hasStop:i>0}))
  assert.equal(score(trades).grade,95)
  const result=bins(trades,g=>g.hasStop)
  assert.equal(result[1].entries[0].id,'2')
  assert.equal(result[1].net,10)
})
