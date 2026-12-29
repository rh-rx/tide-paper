import test from 'node:test'
import assert from 'node:assert/strict'
import {preview,impact,sizeForRisk} from '../src/risk.mjs'

function order(change={}){
  return {
    q:{ask:100,bid:100,last:100,mark:100,liquidity:100},
    model:{dynamic:false,partial:false,participation:.01},
    base:0,lev:1,buy:true,sell:false,rate:0,exitRate:0,
    limit:0,trigger:0,sl:95,tp:115,tp1:0,fraction:0,
    marginMode:'isolated',cash:5000,equity:10000,...change
  }
}
function close(actual,expected){
  assert.ok(Number.isFinite(actual)&&Math.abs(actual-expected)<=1e-10*Math.max(1,Math.abs(expected)),
    `expected ${expected}, got ${actual}`)
}

test('leveraged longs and shorts have mirrored stop, reward and equity risk',()=>{
  for(const change of [{},{buy:false,sl:105,tp:85}]){
    const p=preview(order({...change,lev:4}),250)
    close(p.entry,100)
    close(p.notional,1000)
    close(p.quantity,10)
    close(p.loss,50)
    close(p.profit,150)
    close(p.risk,.5)
    close(p.ratio,3)
  }
})

test('entry and exit can have different maker and taker fees',()=>{
  const p=preview(order({limit:98,sl:95,tp:110,rate:.0003,exitRate:.001}),980)
  close(p.entry,98)
  close(p.fee,.294)
  close(p.loss,30+.294+.95)
  close(p.profit,120-.294-1.10)
  close(p.ratio,p.profit/p.loss)
})

test('market orders pay both spread and adverse slippage, including at exit',()=>{
  const q={ask:101,bid:99,mark:100,last:100}
  const long=preview(order({q,base:.002}),101*1.002)
  close(long.entry,101*1.002)
  close(long.quantity,1)
  close(long.loss,101*1.002-95*.99*.998)
  const short=preview(order({q,buy:false,base:.002,sl:105,tp:85}),99*.998)
  close(short.entry,99*.998)
  close(short.loss,105*1.01*1.002-99*.998)
  close(short.profit,99*.998-85*1.01*1.002)
})

test('marketable limits use the better fill and never cross the user limit',()=>{
  const q={ask:101,bid:99,mark:100,last:100}
  const long=order({q,base:.01,limit:110})
  const short=order({q,base:.01,limit:90,buy:false,sl:105,tp:85})
  close(preview(long,500).entry,102.01)
  close(preview(short,500).entry,98.01)
  close(preview({...long,limit:101.20},500).entry,101.20)
  close(preview({...short,limit:98.60},500).entry,98.60)
  close(preview({...long,limit:98},500).entry,98)
  close(preview({...short,limit:102},500).entry,102)
})

test('pending market triggers estimate the future spread at the trigger price',()=>{
  const q={ask:101,bid:99,last:100,mark:100}
  close(preview(order({q,trigger:110,base:.002}),500).entry,110*1.01*1.002)
  close(preview(order({q,buy:false,trigger:90,base:.002}),500).entry,90*.99*.998)
  // Pending stop-limits must not be priced as immediately marketable.
  close(preview(order({q,trigger:110,limit:113}),500).entry,113)
  close(preview(order({q,buy:false,trigger:90,limit:87}),500).entry,87)
})

test('split targets reserve the right fraction of fees and leave stop risk unchanged',()=>{
  const input=order({rate:.001,exitRate:.002,tp1:105,fraction:.25})
  const p=preview(input,1000)
  close(p.profit,2.5*5+7.5*15-1-(2.5*105+7.5*115)*.002)
  close(p.loss,50+1+950*.002)
  close(preview({...input,buy:false,tp1:95,tp:85,sl:105},1000).profit,
    2.5*5+7.5*15-1-(2.5*95+7.5*85)*.002)
})

test('spot sales are quantities of coins and cannot request a new position size',()=>{
  const input=order({buy:false,sell:true,rate:.001,sl:110})
  const p=preview(input,2.5)
  close(p.quantity,2.5)
  close(p.notional,250)
  close(p.fee,.25)
  assert.equal(sizeForRisk(input,20,500),0)
})

test('isolated liquidation reflects leverage, maintenance and closing fee',()=>{
  const p=preview(order({lev:5,exitRate:.001}),200)
  close(p.liq,80/(1-.006))
  close(p.distance,100-p.liq)
  const short=preview(order({buy:false,lev:5,exitRate:.001}),200)
  close(short.liq,120/(1+.006))
  close(short.distance,short.liq-100)
  const fullyFunded=preview(order(),200)
  assert.equal(fullyFunded.liq,0)
  assert.equal(fullyFunded.distance,null)
})

test('cross collateral includes available cash after entry costs',()=>{
  const p=preview(order({marginMode:'cross',cash:420,rate:.001,lev:5}),200)
  close(p.liq,(100-(420-1)/10)/(1-.005))
  assert.ok(p.liq<preview(order({lev:5}),200).liq)
})

test('square root impact uses supplied depth, volume fallback, then nominal fallback',()=>{
  const model={dynamic:true,partial:false}
  close(impact({liquidity:100},25,model,.001),.002)
  close(impact({volume:28800},25,model),.001)
  close(impact({mark:100},25,model),.001)
  close(impact({liquidity:0,volume:28800},25,model,.001),.021)
  close(impact({liquidity:1},1e6,model),.02)
  close(impact({liquidity:1},1e6,{dynamic:false},.001),.001)
})

test('partial entry caps volume for impact but protective exit models a full close',()=>{
  const model={partial:true,dynamic:true,participation:.01}
  const p=preview(order({model}),2500)
  close(p.slip,.0002)
  close(p.entry,100.02)
  const qty=2500/100.02
  close(p.quantity,qty)
  const protectiveSlip=.002*Math.sqrt(qty/100)
  close(p.loss,qty*(100.02-95*(1-protectiveSlip)))
  close(p.profit,qty*(115*(1-protectiveSlip)-100.02))
})

test('risk sizing finds the largest affordable cent on both sides with nonlinear costs',()=>{
  for(const buy of [true,false]){
    const input=order({buy,sl:buy?96:104,tp:buy?112:88,lev:3,rate:.001,exitRate:.002,base:.0005,
      model:{dynamic:true,partial:false}})
    const budget=32.45
    const amount=sizeForRisk(input,budget,2000)
    assert.ok(amount>0&&amount<2000)
    close(amount*100,Math.round(amount*100))
    assert.ok(preview(input,amount).loss<=budget)
    assert.ok(preview(input,amount+.01).loss>budget)
  }
})

test('risk sizing respects available balance down to the cent',()=>{
  assert.equal(sizeForRisk(order(),50,5000),1000)
  assert.equal(sizeForRisk(order(),50,123.459),123.45)
  assert.equal(sizeForRisk(order(),50,1.15),1.15)
  assert.equal(sizeForRisk(order(),.0001,10),0)
})

test('invalid or missing stops, zero size and missing equity never fabricate risk ratios',()=>{
  for(const change of [{sl:0},{sl:100},{sl:101},{buy:false,sl:99}]){
    const input=order(change)
    const p=preview(input,100)
    assert.equal(p.loss,null)
    assert.equal(p.risk,null)
    assert.equal(p.ratio,null)
    assert.equal(sizeForRisk(input,20,200),0)
  }
  assert.equal(preview(order(),0).loss,null)
  assert.equal(preview(order({equity:0}),100).risk,null)
  assert.equal(preview(order({tp:0}),100).ratio,null)
  assert.equal(sizeForRisk(order(),0,100),0)
  assert.equal(sizeForRisk(order(),20,0),0)
})
