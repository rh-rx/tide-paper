import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {sma,ema,boll,macd,rsi,kdj,studies,tradePoints,reached,protectionRequest} from '../src/Indicators.mjs'

const start=1_704_067_200_000
const row=(v,i)=>[start+i*300000,v-1,v+1,v-2,v,5]
const values=Array.from({length:90},(_,i)=>100+i)
const rows=values.map(row)

test('MA and EMA use complete seed windows',()=>{
 assert.deepEqual(sma([1,2,3,10],3),[null,null,2,5])
 assert.deepEqual(ema([1,2,3,10],3),[null,null,2,6])
 assert.deepEqual(ema([null,8,6,4],2),[null,null,7,5])
})
test('Bollinger uses population deviation around a rolling mean',()=>{
 const bands=boll([1,2,3,4],3)
 assert.deepEqual(bands.mid,[null,null,2,3])
 assert.equal(bands.top[2],2+2*Math.sqrt(2/3))
 assert.equal(bands.bottom[3],3-2*Math.sqrt(2/3))
})
test('MACD has a 26-bar slow mean and a 9-bar signal warm-up',()=>{
 const {dif,dea,hist}=macd(values)
 assert.equal(dif[24],null)
 assert.equal(dif[25],7)
 assert.equal(dea[32],null)
 assert.equal(dea[33],7)
 assert.equal(hist[33],0)
})
test('Wilder RSI handles rising, falling and unchanged series',()=>{
 assert.equal(rsi(values)[13],null)
 assert.equal(rsi(values)[14],100)
 assert.equal(rsi(values.slice().reverse())[14],0)
 assert.equal(rsi(Array(24).fill(.000003))[14],50)
 assert.equal(rsi([10,12,10,12],2)[3],75)
})
test('KDJ initializes K and D at 50 and uses candle highs and lows',()=>{
 const {k,d,j}=kdj(rows)
 const expected=(100+100*10/11)/3
 assert.equal(k[7],null)
 assert.equal(k[8],expected)
 assert.equal(d[8],(100+expected)/3)
 assert.equal(j[8],3*expected-2*d[8])
})
test('no study may peek at later prices',()=>{
 for(const lower of ['VOL','KDJ','MACD','RSI']){
  const layout={ma:true,ema:true,boll:true,lower}
  const first=studies(rows.slice(0,42),layout)
  const all=studies(rows,layout)
  const series=result=>[...result.overlays,...(result.below?.lines||[])].map(v=>v.values.slice(0,42))
  assert.deepEqual(series(first),series(all))
  assert.deepEqual(first.below?.hist,all.below?.hist?.slice(0,42))
 }
})
test('trade markers show actual side of execution, excluding funding and other markets',()=>{
 const history=['开空','分批止盈','资金费','移动止损','开多','强制平仓'].map((reason,i)=>({
  market:'perp',symbol:'BTC',reason,price:101,side:i>=4?'long':'short'
 }))
 history.push({...history[0],market:'spot'},{...history[0],symbol:'ETH'})
 assert.deepEqual(tradePoints(history,'perp','BTC').map(v=>v.buy),[false,true,true,true,false])
})
test('alerts ignore the already visible candle, trigger once and use intra-step wicks only in replay',()=>{
 const a={price:110,up:true,created:100},q={last:104,ts:101,barHigh:110,barLow:98}
 assert.equal(reached(a,{...q,ts:100},true),false)
 assert.equal(reached(a,q,true),true)
 assert.equal(reached(a,q,false),false)
 assert.equal(reached({...a,triggered:true},q,true),false)
 assert.equal(reached({...a,up:false,price:99},q,true),true)
 assert.equal(reached(a,{...q,last:115},false),true)
})
test('line edits preserve additional risk conditions and never mutate a position',()=>{
 const p={id:'9',tp:140,sl:102,slLimit:96,trailing:.01,tp1:120,tp1Pct:25}
 assert.deepEqual(protectionRequest(p,'sl',101),{action:'protect',...p,sl:101})
 assert.equal(p.sl,102)
})

// Render the chart against a deterministic drawing surface, without local accounts.
function canvas(){
 const code=readFileSync(new URL('../app/chart.js',import.meta.url),'utf8')
 const noop=()=>{}
 const ctx=new Proxy({measureText:txt=>({width:txt.length*6})},{get:(o,k)=>o[k]??noop})
 const surface={style:{},setAttribute:noop,addEventListener:noop,getContext:()=>ctx,clientWidth:610,clientHeight:370}
 const globals={window:{addEventListener:noop},Intl,AbortController,requestAnimationFrame:()=>1,
   document:{createElement:()=>surface},ResizeObserver:class {observe(){}}}
 runInNewContext(code,globals)
 return new globals.window.TideChart({appendChild:noop})
}
test('canvas can render each study, paint markers, position strokes and keep axis data finite',()=>{
 for(const lower of ['VOL','MACD','KDJ','RSI']){
  const c=canvas()
  c.setStudy(studies,{ma:true,boll:true,ema:true,lower})
  c.setData(rows,'5m',2,'BTC')
  c.setArtwork('',[{kind:'line',from:{t:rows[65][0],v:158},to:{t:rows[85][0],v:185}}],[{buy:true,ts:rows[83][0]+299999}])
  c.cursor={x:90,y:c.bottom-20}
  c.draw()
  assert.equal(c.grouped.get(83).length,1)
  assert.ok(c.high>c.low)
  let shape
  c.onAnnotate=item=>shape=item
  c.tool='box'
  c.startGesture({x:c.x(45),y:c.y(145)})
  c.endGesture({x:c.x(72),y:c.y(172)})
  assert.equal(shape.from.t,rows[45][0])
  assert.equal(shape.to.v,172)
 }
})
test('dragged stop line previews a price but never changes account state directly',()=>{
 const c=canvas()
 const level={id:'8',price:166,label:'止损',field:'sl'}
 c.setData(rows,'5m',2,'BTC')
 c.setLevels([level])
 let result
 c.onAdjust=(item,price)=>{result=[item.id,price]}
 c.draw()
 c.startGesture({x:220,y:c.y(166)})
 assert.equal(result,undefined)
 c.endGesture({x:220,y:c.y(173)})
 assert.deepEqual(result,['8',173])
 assert.equal(level.price,166)
})
