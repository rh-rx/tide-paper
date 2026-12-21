import React,{useState,useEffect,useRef} from 'react'
import {createRoot} from 'react-dom/client'
import {CircleHelp,RotateCcw,Play,Pause,StepForward,Radio,History,WifiOff,ShieldCheck,CheckCircle2,CircleAlert,Wallet} from 'lucide-react'
import {api,fresh,stamp,money,Modal,IconButton} from './common'
import {Tickers,ChartPanel,Book} from './Market'
import {Trade,Ledger} from './Trade'
import Analysis from './Analysis'

function Guide({onClose}){
 return <Modal title="模拟交易规则" onClose={onClose}>
 <div className="guide">
 <h4>01　两个独立账户</h4><p>实时模拟与历史回放各有 10,000 美元。每个账户内的现货和永续合约共用可用余额。只在本机记账，无需交易所密钥。</p>
 <h4>02　成交与委托</h4><p>买入参考最低卖价，卖出参考最高买价，按 0.01% 模拟滑点整笔成交。限价委托冻结相应余额或现货，触价后按限价或更优价成交。未模拟排队和盘口冲击。</p>
 <h4>03　逐仓与费用</h4><p>现货费率为 0.1%，永续合约每次收取名义价值的 0.05%。多空独立，按标记价触发止盈、止损和强平。强平估算采用 0.5% 维持保证金率并预留平仓费。连续在线跨整点时，按当时的小时费率估算资金费。</p>
 <h4>04　行情与回放</h4><p>实时数据来自 Kraken。报价超过 15 秒会暂停该品种成交。关闭本地服务或断网期间不执行条件单，恢复后按新报价继续，不追溯期间的波动。切换到回放时，运行中的实时账户仍会处理委托。</p>
 <p>回放采用 Kraken 历史 5 分钟收盘价，每步推进一根 K 线，模拟买卖总价差 0.01%。不还原区间内价格路径、标记价或资金费。</p>
 </div>
 <button className="primary" onClick={onClose}>知道了</button></Modal>
}

function Header({screen,navigate,mode,changeMode,snap,show,busy}){
 return <header className="top"><div className="nav">
   <div className="brand"><img src="/tide.svg" alt=""/><b>Tide</b><i>模拟盘</i></div>
   <nav>{[['spot','现货交易'],['perp','永续合约'],['assets','资产分析']].map(([id,title])=><button key={id} onClick={()=>navigate(id)} className={screen===id?'current':''}>{title}</button>)}</nav>
   <div className="modes">
    <button disabled={busy||!snap||snap.offline} title={snap?.offline?'退出后不带 --offline 重新启动即可连接行情':'使用 Kraken 公开行情'} className={mode==='live'?'live':''} onClick={()=>changeMode('live')}><Radio size={15}/>{snap?.offline?'离线模式':'实时模拟'}</button>
    <button disabled={busy} className={mode==='replay'?'pastmode':''} onClick={()=>changeMode('replay')}><History size={14}/>历史回放</button>
   </div>
   <button className="wallet" onClick={()=>navigate('assets')} title="查看资产分析"><Wallet size={17}/><span>总权益</span><b>{money(snap?.account.equity)}</b></button>
   <div className="toptools">
   <IconButton title="重置账户" onClick={()=>show('reset')}><RotateCcw size={17}/></IconButton>
   <IconButton title="使用帮助" onClick={()=>show('help')}><CircleHelp size={19}/></IconButton>
   </div>
 </div></header>
}

function Terminal(){
 const [screen,navigate]=useState('spot'),[mode,setMode]=useState(location.search==='?mode=replay'?'replay':'live'),[symbol,setSymbol]=useState('BTC')
 const [interval,choose]=useState('15m'),[expand,setExpand]=useState(false),[tab,setTab]=useState('positions')
 const [snap,update]=useState(null),[broken,error]=useState(false),[toast,notify]=useState(null),[busy,lock]=useState(false)
 const [modal,show]=useState(''),[bars,setBars]=useState(null),[depth,setDepth]=useState(null),[selection,select]=useState(null)
 const [playing,play]=useState(false),[delay,setDelay]=useState(1500),[waited,wait]=useState(false)
 const newest=useRef({})
 const mutating=useRef(false),epoch=useRef(0),notice=useRef()
 const replay=mode==='replay', market=screen==='perp'?'perp':'spot'
 const key=mode+':'+market+':'+symbol
 const lookup='mode='+mode+'&market='+market+'&symbol='+symbol
 const req=lookup+'&interval='+interval
 const current=snap?.mode===mode?snap:null
 const cursor=replay?current?.cursor:0
 const end=current&&current.cursor===current.end
 useEffect(()=>{select(null)},[key,screen])
 useEffect(()=>{
   if(!current)return
   const history=current.account.history, prev=newest.current[mode]
   if(prev?.generation===current.generation&&prev.id!==history[0]?.id&&!current.message&&history[0]){
     const last=history[0]
     message(last.symbol+' · '+last.reason+'，详见成交记录',last.reason==='强制平仓')
   }
   newest.current[mode]={generation:current.generation,id:history[0]?.id}
 },[current])
 function message(text,fail=false){
    clearTimeout(notice.current);notify({text,fail})
    notice.current=setTimeout(()=>notify(null),3100)
 }
 function switchMode(next){
    if(next===mode||mutating.current)return
    epoch.current++;play(false);setTab('positions');setMode(next);select(null);setBars(null);setDepth(null);wait(false);notify(null)
    if(next==='replay'&&['1m','1d'].includes(interval))choose('5m')
 }
 function dialog(n){play(false);show(n)}
 useEffect(()=>{
   let stop=false,timer
   async function loop(){
    const stamp=epoch.current
    if(!mutating.current)try{
      const state=await api('state?mode='+mode)
      if(!stop&&epoch.current===stamp){
        if(state.offline&&mode==='live')switchMode('replay')
        else update(state)
        error(false)
      }
    }catch{if(!stop)error(true)}
    if(!stop)timer=setTimeout(loop,mode==='live'?900:2000)
   }
   loop()
   return()=>{stop=true;clearTimeout(timer)}
 },[mode])
 useEffect(()=>{wait(false);const t=setTimeout(()=>wait(true),5500);return()=>clearTimeout(t)},[key])
 useEffect(()=>{
   if(screen==='assets'||(replay&&!cursor))return
   let stop=false,timer
   async function load(){
    let r=[]
    try{r=await api('candles?'+req)}catch{}
    if(stop)return
    setBars(prev=>r?.length||prev?.id!==req?{id:req,rows:r||[]}:prev)
    if(!replay||!r.length)timer=setTimeout(load,r.length?25000:4500)
   }
   load()
   return()=>{stop=true;clearTimeout(timer)}
 },[req,cursor,screen])
 useEffect(()=>{
   if(screen==='assets'||replay)return
   let stop=false,timer
   async function load(){
    try{const r=await api('book?'+lookup)
      if(!stop&&r?.ts)setDepth({id:key,...r})
    }catch{}
    if(!stop)timer=setTimeout(load,2700)
   }
   load()
   return()=>{stop=true;clearTimeout(timer)}
 },[key,screen])
 async function submit(payload){
   if(mutating.current||!current)return false
   mutating.current=true;epoch.current++;lock(true)
   try{
     const next=await api('action?mode='+mode,{...payload,generation:current.generation})
     update(next);error(false)
     if(next.message)message(next.message)
     if(payload.action==='order'){
       setTab(next.account.orders.length>current.account.orders.length?'orders':'positions')
     }else if(payload.action==='reset'){
       setTab('positions');play(false);show('');select(null)
     }
     return true
   }catch(e){
     message(e.name==='TypeError'||e.name==='TimeoutError'?'未收到回执，请先核对成交记录':e.message,true)
     play(false);return false
   }finally{lock(false);mutating.current=false}
 }
 useEffect(()=>{
  if(!replay||end||broken){play(false);return}
  if(!playing||busy)return
  const t=setTimeout(()=>submit({action:'step'}),delay)
  return()=>clearTimeout(t)
 },[playing,end,replay,cursor,busy,delay,broken])
 const a=current?.account,q=current?.quotes[market+':'+symbol]||{}
 const stale=broken||!fresh(q,current?.now)
 const rows=bars?.id===req?bars.rows:[]
 const pick=p=>select({p,key})
 const jump=p=>{setSymbol(p.symbol);navigate(p.market)}
 function reset(){dialog('reset')}
 return <>
  <Header {...{screen,navigate,mode,changeMode:switchMode,snap:current,show:dialog,busy}}/>
  <main>
   {broken&&<div className="warningbar"><WifiOff size={16}/>本地服务已断开，请重新打开启动程序。页面将自动重连。</div>}
   {current?.storageError&&<div className="warningbar">本地记账异常，请检查启动窗口和磁盘空间。</div>}
   {!current?<div className="loading">正在读取本地账户…</div>:<>
    {replay&&<div className="replaybar">
      <span><History size={16}/>回放账户</span><b>{new Date(current.now+1).toLocaleString('sv-SE').slice(0,16)}</b>
      <div className="progress"><i style={{width:100*(cursor-current.start)/(current.end-current.start)+'%'}}/></div>
      <span>{cursor-current.start} / {current.end-current.start}</span>
      {end?<button onClick={reset}>结束 · 重新开始</button>:<>
      <select aria-label="回放速度" value={delay} onChange={e=>setDelay(+e.target.value)}><option value="3000">0.5×</option><option value="1500">1×</option><option value="750">2×</option><option value="375">4×</option></select>
      <button onClick={()=>play(!playing)}>{playing?<Pause size={14}/>:<Play size={14}/>}{playing?'暂停':'播放'}</button>
      <button disabled={busy||playing} onClick={()=>submit({action:'step'})}><StepForward size={14}/>下一根 · 5分</button></>}
     </div>}
    {screen==='assets'?<Analysis account={a} mode={mode} onReset={reset}/>:<>
    {!replay&&stale&&waited&&!broken&&<div className="warningbar"><WifiOff size={16}/>当前报价不可用，已暂停该品种成交。正在重连 Kraken。<button onClick={()=>switchMode('replay')}>进入独立回放账户 →</button></div>}
    <Tickers key={market+mode} {...{market,mode,symbol,setSymbol,snap:current}}/>
    <div className="desk">
     <ChartPanel {...{symbol,market,mode,q,rows,snap:current,interval,setInterval:choose,stale,expand,setExpand,ready:bars?.id===req}}/>
     <Book key={key} {...{symbol,market,mode,q,rows,book:depth?.id===key?depth:null,pick,now:current.now}}/>
     <Trade key={key+current.generation} {...{market,symbol,q,stale,account:a,submit,busy,selection:selection?.key===key?selection:null,showHelp:()=>dialog('help')}}/>
    </div></>}
    <Ledger key={mode+current.generation} {...{snap:current,tab,setTab,submit,busy,jump}}/>
    <footer className="status">
     <div><i className={'dot '+(replay?'yellow':stale?'red':'')}/>{replay?'Kraken · 历史回放':stale?'行情重连中':'Kraken · 行情在线'}<span>{!replay&&q.ts?'更新于 '+stamp(q.ts).slice(-8):''}</span></div>
     <div><ShieldCheck size={14}/> 本机模拟<span>·</span>初始 $10,000.00<span>·</span> USD 计价</div>
    </footer>
   </>}
  </main>
  {modal==='help'&&<Guide onClose={()=>show('')}/>}
  {modal==='reset'&&current&&<Modal title={'重置'+(replay?'回放':'实时模拟')+'账户？'} onClose={()=>show('')}>
    <p>此操作将清空当前账户的持仓、挂单、成交记录和资金曲线，资金恢复为 10,000 美元。{replay?'回放会从头开始，实时模拟账户不变。':'历史回放账户不受影响。'}此操作无法撤销。</p>
    <div className="dialogactions"><button className="secondary" onClick={()=>show('')}>取消</button>
    <button className="primary danger" disabled={busy} onClick={()=>submit({action:'reset',confirm:mode})}>确认重置</button></div>
   </Modal>}
  {toast&&<div role="status" className={'toast '+(toast.fail?'fail':'')}>{toast.fail?<CircleAlert size={18}/>:<CheckCircle2 size={18}/>}{toast.text}</div>}
 </>
}

createRoot(document.getElementById('root')).render(<Terminal/>)
