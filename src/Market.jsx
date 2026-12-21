import React,{useEffect,useLayoutEffect,useState,useRef} from 'react'
import {CandlestickChart,ChartNoAxesCombined,RotateCcw,Maximize,Minimize,History,ArrowUpRight,ArrowDownRight} from 'lucide-react'
import {markets, symbols, digits, num, price, pct, tone, compact, stamp, api, Coin, IconButton} from './common'

function Spark({rows,color,s}){
 const v=rows.slice(-96).map(r=>r[4])
 if(v.length<3)return null
 const low=Math.min(...v),high=Math.max(...v)
 const path=v.map((n,i)=>(i?'L':'M')+(i*102/(v.length-1)).toFixed(1)+' '+(30-27*(n-low)/(high-low||1)).toFixed(1)).join(' ')
 return <svg className="spark" viewBox="0 0 102 34" preserveAspectRatio="none">
  <defs><linearGradient x1="0" y1="0" x2="0" y2="1" id={'spark'+s}><stop offset="0%" stopColor={color} stopOpacity=".27"/><stop offset="100%" stopColor={color} stopOpacity="0"/></linearGradient></defs>
  <path d={path+' L102 34H0Z'} fill={'url(#spark'+s+')'}/><path d={path} fill="none" stroke={color} strokeWidth="1.45" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
 </svg>
}
export function Tickers({market,mode,symbol,setSymbol,snap}){
 const [history,setHistory]=useState({})
 useEffect(()=>{
   let stop=false
   const timers={}
   async function refresh(s,delay=5000){
     let r=[]
     try{
       r=await api('candles?interval=15m&mode='+mode+'&market='+market+'&symbol='+s)
       if(!stop&&r.length)setHistory(d=>({...d,[s]:r}))
     }catch{}
     if(!stop&&mode==='live')
       timers[s]=setTimeout(()=>refresh(s,r.length?5000:Math.min(delay*2,60000)),r.length?120000:delay)
   }
   symbols.forEach((s,i)=>timers[s]=setTimeout(()=>refresh(s),mode==='live'?i*550:0))
   return ()=>{stop=true;Object.values(timers).forEach(clearTimeout)}
 },[mode,market,mode==='replay'?Math.floor(snap.cursor/3):0])
 return <section className="tickerbar panel" aria-label="选择币种">{symbols.map(s=>{
   const q=snap.quotes[market+':'+s]||{}, selected=s===symbol
   const change=q.change
   return <button key={s} aria-pressed={selected} onClick={()=>setSymbol(s)} className={selected?'chosen':''}>
    <div className="coinmain"><Coin s={s} size={32}/><div><b>{s}<small> / USD</small></b>
      <span>{{BTC:'Bitcoin',ETH:'Ethereum',SOL:'Solana',DOGE:'Dogecoin'}[s]}</span></div></div>
    <Spark rows={history[s]||[]} color={change<0?'#f05c72':'#20c997'} s={s}/>
    <div className="tickerprice"><b>{price(q.last,s)}</b><span className={tone(change)}>{pct(change)}</span></div>
   </button>
 })}</section>
}

export function ChartPanel({symbol:s,mode,market,snap,q,interval,setInterval:choose,rows,ready,stale,expand,setExpand}){
 const holder=useRef(),chart=useRef()
 const [showMA,toggleMA]=useState(true)
 const [hover,setHover]=useState({})
 const key=[mode,market,s,interval].join(':')
 useLayoutEffect(()=>{
   const c=chart.current=new window.TideChart(holder.current,(row,ma7,ma25)=>setHover({row,ma7,ma25}))
   return()=>c.destroy()
 },[])
 useLayoutEffect(()=>{setHover({});chart.current.setData([],interval,digits(s),key)},[key])
 useEffect(()=>{chart.current.setData(rows,interval,digits(s),key)},[key,rows])
 useEffect(()=>{if(rows.length&&mode==='live'&&q.last&&q.ts&&!stale)chart.current.tick(q.last,q.ts)},[key,q.ts,stale,rows])
 useEffect(()=>{chart.current.setMA(showMA)},[showMA])
 const lines=snap.account.positions.filter(x=>x.symbol===s&&x.market===market).slice(-3).flatMap(p=>
   [{price:p.entry,label:p.side==='buy'?'成本':p.side==='long'?'多仓':'空仓',color:'#6fa9fa'},
    ...(p.tp?[{price:p.tp,label:'止盈',color:'#20c997'}]:[]),...(p.sl?[{price:p.sl,label:'止损',color:'#f05c72'}]:[])])
 const levels=JSON.stringify(lines)
 useEffect(()=>{chart.current.setLevels(lines)},[levels])
 useEffect(()=>{if(!expand)return;const f=e=>{if(e.key==='Escape')setExpand(false)};window.addEventListener('keydown',f);return()=>window.removeEventListener('keydown',f)},[expand])
 const {row:r,ma7,ma25}=hover
 const stats=market==='spot'?[['24h 最高',price(q.high,s)],['24h 最低',price(q.low,s)],['24h 成交量',compact(q.volume)+' '+s]]:
   [['标记价格',price(q.mark,s)],['资金费率 / 时',mode==='replay'||!q.last?'—':num(q.funding*100,5)+'%'],['24h 成交量',compact(q.volume)+' '+s]]
 return <section className={'chartpanel panel'+(expand?' expanded':'')}>
  <div className="summary">
   <div className="titleline"><h2>{s}/USD</h2><i className="tag">{markets[market]}</i></div>
   <div className="headline"><b className={tone(q.change)}>{price(q.last,s)}</b><span className={'ret '+tone(q.change)}>{pct(q.change)}</span></div>
   <div className="stats">{stats.map(([name,val])=><div key={name}><span>{name}</span><b>{val}</b></div>)}</div>
  </div>
  <div className="charttools">
   <CandlestickChart size={17}/>
   <div className="intervals">{(mode==='live'?['1m','5m','15m','1h','4h','1d']:['5m','15m','1h','4h']).map(i=>
    <button key={i} className={i===interval?'selected':''} onClick={()=>choose(i)}>{{'1m':'1分','5m':'5分','15m':'15分','1h':'1时','4h':'4时','1d':'日线'}[i]}</button>)}</div>
   <button className={'mabtn '+(showMA?'active':'')} title="均线 MA7 与 MA25" onClick={()=>toggleMA(x=>!x)}><ChartNoAxesCombined size={16}/> MA</button>
   <div className="endtools">
   <IconButton title="图表复位" onClick={()=>chart.current.reset()}><RotateCcw size={15}/></IconButton>
   <IconButton title={expand?'退出大图':'放大图表'} onClick={()=>setExpand(!expand)}>{expand?<Minimize size={16}/>:<Maximize size={16}/>}</IconButton>
   </div>
  </div>
  <div className="legend">{r&&<><div className={tone(r[4]-r[1])}>{['开','高','低','收'].map((a,i)=><span key={a}><em>{a}</em>{price(r[i+1],s)}</span>)}<span><em>量</em>{compact(r[5])}</span></div>
    {showMA&&<div className="ma-legend"><span style={{color:'#e3b65c'}}>MA7　{price(ma7,s)}</span><span style={{color:'#a88af8'}}>MA25　{price(ma25,s)}</span></div>}</>}</div>
  <div className="chartbody"><div className="canvas" ref={holder}/>{!rows.length&&<div className="absnote">{ready?'暂无 K 线数据，正在重试':'正在获取 K 线…'}</div>}</div>
 </section>
}

function CloseSeries({rows,s}){
 return <div className="orderbook panel past">
 <div className="ptitle"><h3>历史行情</h3><History size={16}/></div>
 <div className="bookrow bookheaders"><span>时间</span><span>收盘价</span><span>成交量</span></div>
 <div className="pastrows">{rows.slice(-15).reverse().map(([t,o,h,l,c,v])=><div className="bookrow" key={t} title={stamp(t,false)}><span>{stamp(t,false).slice(-5)}</span><span className={tone(c-o)}>{price(c,s)}</span><span>{compact(v)}</span></div>)}</div>
 <div className="pastnote">回放按 5 分钟收盘价推进<br/>历史数据不含盘口</div>
 </div>
}
export function Book({symbol:s,book,q,mode,rows,pick,now}){
 const [size,setSize]=useState('both')
 if(mode==='replay')return <CloseSeries rows={rows} s={s}/>
 const b=now-book?.ts<=15000?book:{}
 const n=size==='both'?8:16
 const asks=(b.asks||[]).slice(0,n),bids=(b.bids||[]).slice(0,n)
 const total=arr=>arr.reduce((a,row)=>a+row[1],0)
 const a=total(asks),v=total(bids)
 const ratio=(v+a)>0?Math.round(100*v/(a+v)):50
 const block=(A,ask)=>{
   let sum=0, dollars=0
   const list=A.map(([p,d])=>[p,d,sum+=d,dollars+=p*d])
   if(ask)list.reverse()
   return <div className={'booklevels '+(ask?'ask':'bid')}>{list.map(([p,d,acc,usd])=>
    <button key={p} className="bookrow" title="点击填入限价" onClick={()=>pick(p)}>
     <i style={{width:Math.max(1,98*acc/sum)+'%'}}/>
     <span className={ask?'down':'up'}>{price(p,s)}</span>
     <span>{num(d,s==='BTC'?5:s==='ETH'?4:2,0)}</span>
     <span>{compact(usd)}</span>
    </button>)}</div>
 }
 return <section className="orderbook panel">
  <div className="ptitle"><h3>订单簿</h3><div className="bookctrl">{['both','bids','asks'].map((type,i)=><button className={type===size?'picked':''} key={type} title={['双向盘口','仅买盘','仅卖盘'][i]} onClick={()=>setSize(type)}><i className={i===1?'gb':'rb'}/><i className={i===2?'rb':'gb'}/></button>)}</div></div>
  <div className="bookrow bookheaders"><span>价格(USD)</span><span>数量({s})</span><span>累计(USD)</span></div>
  {a&&v?<>{size!=='bids'&&block(asks,true)}
  <div className="midquote"><b className={tone(q.change)}>{price(q.last,s)}{q.change<0?<ArrowDownRight size={16}/>:<ArrowUpRight size={16}/>}</b><span>价差 {price(asks[0][0]-bids[0][0],s)}</span></div>
  {size!=='asks'&&block(bids,false)}
  <div className="depthratio"><b className="up">{ratio}%</b><div><i style={{width:ratio+'%'}}/></div><b className="down">{100-ratio}%</b></div></>:<div className="empty">等待盘口数据</div>}
 </section>
}
