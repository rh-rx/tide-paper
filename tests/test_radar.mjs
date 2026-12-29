import test from 'node:test'
import assert from 'node:assert/strict'
import {hits, finishRules, sortRows, resolvePicks} from '../src/radar.mjs'

const row={key:'perp:BTC',fresh:true,price:120,move5:-1.15,ratio:3,ts:99000,funding:-.00015}
const rule=(kind,target)=>({key:row.key,kind,target})
test('radar checks absolute moves, ratio, percent funding and price direction',()=>{
  assert(hits(rule('above',120),row))
  assert(!hits(rule('below',119),row))
  assert(hits(rule('move5',1),row))
  assert(hits(rule('funding',.01),row))
  assert(!hits(rule('funding',.02),row))
  assert(hits(rule('ratio',3),row))
})
test('rules skip stale, unavailable and wrong markets and stop after one hit',()=>{
  const r=rule('above',100)
  assert(!hits(r,{...row,fresh:false}))
  assert(!hits(r,{...row,key:'spot:BTC'}))
  assert(!hits(rule('ratio',2),{...row,ratio:null}))
  const saved=finishRules([r],[row])
  assert.equal(saved[0].observed,120)
  assert.equal(saved[0].at,99000)
  assert.equal(finishRules(saved,[row])[0],saved[0])
  assert.equal(r.done,undefined)
})
test('radar boards keep unavailable data and stale quotes below ranked rows',()=>{
  const rows=[null,14,-32,0].map(change=>({change,fresh:true})).concat({change:55,fresh:false})
  assert.deepEqual(sortRows(rows,'change',false).map(r=>r.change),[14,0,-32,null,55])
  assert.deepEqual(sortRows(rows,'change',true).map(r=>r.change),[-32,0,14,null,55])
})
test('saved multi-screen selections adapt to a one-pair sample without duplicate charts',()=>{
  assert.deepEqual(resolvePicks(['BTC','ETH'],['ETH'],6),['ETH'])
  assert.deepEqual(resolvePicks(['X','ETH','ETH'],['A','B','ETH'],4),['A','ETH','B'])
  assert.deepEqual(resolvePicks([],[],1),[])
})
