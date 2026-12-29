import React,{useState,useEffect} from 'react'
import {Trophy,ArrowRight,ChevronRight,ChevronLeft,ShieldCheck,ArrowUpRight,Wallet,BarChart3,CalendarDays,Activity,Plus,Eye,EyeOff} from 'lucide-react'
import {markets,symbols,money,num,signed,price,pct,tone,api,Coin,compact,fresh} from './common'
import {displayTime,FillDialog} from './Journal'
import {performance} from './performance.mjs'

function Waves(){
 return <svg className="hd-waves" viewBox="0 0 640 200" preserveAspectRatio="none" aria-hidden="true">
  <defs><linearGradient id="mist"><stop stopColor="#55d8bd" stopOpacity="0"/><stop offset=".58" stopColor="#3baab0"/><stop offset="1" stopColor="#66f4c5"/></linearGradient></defs>
  {Array.from({length:30},(_,n)=><path key={n} fill="none" stroke="url(#mist)" strokeOpacity={.14+n*.009} strokeWidth=".85"
     d={'M 0 180 C 170 '+(200-n*3)+' 230 '+(30+n*8)+' 380 '+(110+n*2.6)+' S 520 '+(-54+n*6.2)+' 680 '+(20+n*6)}/>)}
 </svg>
}

function Award({p,open}){
 return <article className="panel hd-rank">
  <div className="hd-cap"><h3><Trophy size={16}/>训练等级</h3><button onClick={open}>挑战中心 <ChevronRight size={14}/></button></div>
  {p?<><div className="hd-level">
   <div className="hd-medal" aria-hidden="true"><div><Trophy size={24} strokeWidth={1.7}/></div></div>
   <div><b>{p.title}</b><span>Lv. {p.level}　·　{p.xp} XP</span></div>
   <div className="hd-badges"><b>{p.badges?.length||0}</b><span>枚徽章</span></div>
  </div>
  <div className="hd-meter"><i style={{width:p.progress+'%'}}/></div>
  <div className="hd-progress"><span>{p.passed} 次通关　·　最高 {p.best} {document.documentElement.lang==='en'?'pts':'分'}</span><span>{p.next?'升级还需 '+(p.next-p.xp)+' XP':'满级'}</span></div></>:<p>正在读取训练记录…</p>}
  <button className="hd-challenge" onClick={open}>选择挑战 <ArrowRight size={15}/></button>
 </article>
}

const utcKey=ts=>new Date(ts).toISOString().slice(0,10)
export function calendar(history,anchor){
 const daily={}
 for(const h of history){
   const key=anchor==null?utcKey(h.ts):Math.floor((h.ts-anchor)/86400000)+1
   const day=daily[key]??={count:0,net:0,fees:0}
   day.count++;day.net+=h.pnl;day.fees+=h.fee
 }
 return daily
}

function Calendar({snap}){
 const [offset,shift]=useState(0),[focus,choose]=useState(null)
 const relative=snap.blind
 const daily=calendar(snap.account.history,relative?snap.anchor:null)
 const today=relative?1+Math.floor((snap.now-snap.anchor)/86400000):utcKey(snap.now)
 const now=new Date(snap.now)
 const first=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+offset,1))
 const month=utcKey(first).slice(0,7)
 const count=relative?today:new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate()
 const pad=relative?0:(first.getUTCDay()+6)%7
 const key=n=>relative?n:month+'-'+String(n).padStart(2,'0')
 const selected=focus??today,day=daily[selected]
 const move=n=>{shift(offset+n);choose(null)}
 return <section className="panel hd-calendar">
   <div className="hd-cap"><h3><CalendarDays size={16}/>收益日历</h3>
    {relative?<small>按练习日</small>:<span className="hd-month"><button aria-label="上个月" onClick={()=>move(-1)}><ChevronLeft size={15}/></button>
      <button onClick={()=>{shift(0);choose(null)}}>{month}</button><button aria-label="下个月" disabled={offset>=0} onClick={()=>move(1)}><ChevronRight size={15}/></button></span>}
   </div>
   <div className="hd-days">
    {!relative&&(document.documentElement.lang==='en'?['M','Tu','W','Th','F','Sa','Su']:[...'一二三四五六日']).map(d=><span key={d}>{d}</span>)}
    {Array.from({length:pad},(_,i)=><i key={'p'+i}/>)}
    {Array.from({length:count},(_,i)=>{const id=key(i+1),value=daily[id]
     return <button key={id} title={value?money(value.net):'没有成交'} aria-label={(relative?'第 '+id+' 日':id)+' '+(value?money(value.net):'无成交')}
       disabled={id>today} onClick={()=>choose(id)} aria-pressed={selected===id} className={value?'hd-traded '+tone(value.net):''}>{i+1}</button>})}
   </div>
   <div className="hd-daily"><span>{relative?'第 '+selected+' 日':selected+' UTC'}　{day?.count||0} 条流水</span>
    <b className={tone(day?.net)}>{day?money(day.net):'—'}</b></div>
   <small>按流水净变动汇总，含手续费和资金费。</small>
 </section>
}

function Mini({rows,change}){
 if(!rows?.length)return <span className="hd-spark"/>
 const values=rows.slice(-48).map(v=>v[4])
 const lo=Math.min(...values),hi=Math.max(...values)
 const path=values.map((v,i)=>(i?'L':'M')+(i*112/Math.max(1,values.length-1)).toFixed(1)+' '+(28-(v-lo)/(hi-lo||1)*25).toFixed(1)).join(' ')
 return <svg viewBox="0 0 112 32" className={'hd-spark '+tone(change)} aria-hidden="true">
   <path d={path+' L112 32 H0 Z'} fill="currentColor" opacity=".07"/>
   <path d={path} fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round"/>
 </svg>
}

function Watch({snap,trade}){
 const fixed=snap.session?.key
 const [market,choose]=useState(fixed?.split(':')[0]||'spot')
 const [series,set]=useState({})
 const coins=fixed?[fixed.split(':')[1]]:symbols
 useEffect(()=>{
   let stop=false,timer
   set({})
   async function fetchAll(){
     await Promise.all(coins.map(async s=>{
       try{
         const data=await api('candles?mode='+snap.mode+'&market='+market+'&symbol='+s+'&interval=15m'+(snap.session?'&session='+snap.session.id+'&blind='+(snap.blind?1:0):''))
         if(!stop)set(prev=>({...prev,[s]:data}))
       }catch{}
     }))
     if(!stop&&snap.mode==='live')timer=setTimeout(fetchAll,90000)
   }
   fetchAll()
   return()=>{stop=true;clearTimeout(timer)}
 },[market,snap.mode,snap.cursor,snap.blind])
 return <section className="hd-markets panel">
  <div className="hd-cap"><h3><Activity size={17}/>行情速览</h3><div className="hd-options">
    {Object.entries(markets).map(([id,t])=><button key={id} disabled={!!fixed&&!fixed.startsWith(id)} aria-pressed={market===id} onClick={()=>choose(id)}>{t}</button>)}</div></div>
  <div className="hd-quote hd-cols"><span>交易对</span><span>最新价 USD</span><span>涨跌幅</span><span>成交量</span><span>近期走势</span><i/></div>
  {coins.map(s=>{const q=snap.quotes[market+':'+s]||{}
   return <button className="hd-quote" key={s} onClick={()=>trade({market,symbol:s})}>
    <strong><Coin s={s} size={26}/>{s}<em>/USD</em></strong><b>{fresh(q,snap.now)?price(q.last,s):'等待报价'}</b>
    <span className={tone(q.change)}>{pct(q.change)}</span><span>{compact(q.volume)}</span>
    <Mini rows={series[s]} change={q.change}/><ChevronRight size={14}/></button>})}
  {fixed&&<p className="hd-empty">当前为独立练习，仅显示所选品种。</p>}
 </section>
}

export default function Home({snap,navigate,trade,show}){
 const a=snap.account,guard=a.risk, [data,set]=useState(null),[problem,fail]=useState(''),[fill,inspect]=useState(null)
 const [hidden,hide]=useState(false)
 const {gain,drawdown}=performance(a,a.settings.capital)
 const net=a.equity-a.settings.capital
 useEffect(()=>{
   let stop=false
   Promise.all([api('library'),api('review?mode='+snap.mode+'&generation='+snap.generation)]).then(([lib,review])=>{
    if(stop)return
    const closed=review.groups.filter(x=>x.end!=null)
    const win=closed.filter(x=>x.net>0).length
    set({profile:lib.challenges?.profile,count:closed.length,rate:closed.length?num(100*win/closed.length,1)+'%':'—'})
    fail('')
   }).catch(e=>{if(!stop)fail(e.message)})
   return()=>{stop=true}
 },[snap.mode,snap.generation,a.history[0]?.id])
 const reveal=value=>hidden?'••••••':value
 const metrics=[['可用余额',money(a.cash)],['已实现净收益',money(a.realized),tone(a.realized)],['持仓浮盈亏',money(a.unrealized),tone(a.unrealized)],['最大回撤',num(drawdown)+'%'],['平仓胜率',data?.rate||'—']]
 return <div className="home19">
   {problem&&<div className="warningbar">{problem}</div>}
   <div className="hd-grid">
    <section className="hd-equity panel">
     <Waves/>
     <div className="hd-account"><Wallet size={15}/>{snap.mode==='live'?'实时模拟':snap.blind?'盲测训练':'历史回放'} 总权益 · USD
      <button aria-label={hidden?'显示金额':'隐藏概览金额'} onClick={()=>hide(!hidden)}>{hidden?<EyeOff size={15}/>:<Eye size={15}/>}</button></div>
     <div className="hd-amount"><b>{reveal(money(a.equity))}</b><span className={tone(gain)}>{reveal(pct(gain))}</span></div>
     <div className="hd-profit">累计净收益 <b className={tone(net)}>{reveal(money(net))}</b><i/>本金 {reveal(money(a.settings.capital))}</div>
     <div className="hd-actions"><button onClick={()=>navigate(snap.session?.key?.split(':')[0]||'spot')}>{snap.closed?'查看本场':'进入交易'}<ArrowUpRight size={15}/></button>
       <button onClick={()=>navigate('practice')}><Plus size={15}/>新建练习</button></div>
     <div className="hd-metrics">{metrics.map(([label,value,color])=><div key={label}><span>{label}</span><b className={color||''}>{reveal(value)}</b></div>)}</div>
    </section>
    <Award p={data?.profile} open={()=>navigate('challenge')}/>
    <Watch snap={snap} trade={trade}/>
    <Calendar snap={snap}/>
    <section className="hd-recent panel"><div className="hd-cap"><h3><BarChart3 size={16}/>最近成交</h3><button onClick={()=>navigate('journal')}>交易复盘 <ChevronRight size={14}/></button></div>
     {a.history.slice(0,4).map(h=><button key={h.id} className="hd-recentrow" onClick={()=>inspect(h)}><strong>{h.symbol} · {markets[h.market]}</strong><span>{h.reason}</span>
       <span>{displayTime(snap,h.ts)}</span><b className={tone(h.pnl)}>{signed(h.pnl,3)} USD</b><ChevronRight size={13}/></button>)}
     {!a.history.length&&<div className="hd-empty">完成第一笔模拟交易后，可在这里查看成交依据。</div>}
    </section>
    <section className="panel hd-risk"><div className="hd-cap"><h3><ShieldCheck size={16}/>风险管理</h3>
     {!snap.closed&&<button onClick={()=>show('risk')}>设置 <ChevronRight size={14}/></button>}</div>
     {guard&&<><div><span>当日已实现净变动</span><b className={tone(guard.dayPnl)}>{money(guard.dayPnl)}</b></div>
      <div><span>单日亏损限额</span><b>{guard.config.dailyLimit?money(guard.config.dailyLimit):'未启用'}</b></div>
      <div><span>连续亏损</span><b>{guard.streak} 笔</b></div>
      <div><span>新增仓位</span><b className={guard.locked?'warning':'up'}>{snap.closed?'场次结束':guard.locked?'暂停 '+guard.minutesLeft+' 分钟':'允许'}</b></div></>}
    </section>
   </div>
   {fill&&<FillDialog fill={fill} snap={snap} onClose={()=>inspect(null)}/>}
 </div>
}
