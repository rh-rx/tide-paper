import {setLanguage} from './locale'
import {Eye,EyeOff,AlarmClock,BrainCircuit,FlaskConical,HeartPulse,Medal,Monitor,ScanLine,Star,Palette,SlidersHorizontal,Database,PanelsTopLeft,UsersRound,ChevronDown,PanelLeftClose} from 'lucide-react'
import {Lab} from './Lab'
import {Coach} from './Coach'
import {Radar,RadarMonitor} from './Radar'
import {Quick,DeskTools,Accounts,Grip,Welcome,usePreferences} from './Studio'
import React,{useState,useEffect,useRef} from 'react'
import {createRoot} from 'react-dom/client'
import {Menu,LayoutDashboard,CandlestickChart,Layers3,Trophy,GitCompareArrows,BookOpenText,ChartNoAxesCombined,CircleHelp,RotateCcw,Play,Pause,StepForward,Radio,History,WifiOff,ShieldCheck,CheckCircle2,CircleAlert,Wallet,Settings} from 'lucide-react'
import {api,fresh,stamp,money,Modal,IconButton,DEFAULT_SETTINGS,formatRate} from './common'
import Home from './Home'
import Challenge,{ChallengeBar} from './Challenge'
import {Tickers,ChartPanel,Book,AlertMonitor,savedInterval} from './Market'
import {Trade,Ledger} from './Trade'
import Analysis from './Analysis'
import SettingsDialog from './Settings'
import Practice,{ComparePage,visibleRange} from './Practice'

function Guide({onClose,settings}){
 return <Modal title="模拟交易规则" onClose={onClose}>
 <div className="guide">
 <h4>01　两个独立账户</h4><p>实时模拟与历史回放分别保存设置。当前本金 {money(settings.capital)}，现货和永续共用可用余额。在右上角「设置」调整本金时，差额只计入可用余额，保留持仓和交易记录。</p>
 <h4>02　成交与委托</h4><p>买入参考最低卖价，卖出参考最高买价，基础滑点 {formatRate(settings.slippage)}。可选委托延迟、动态滑点、模拟排队和部分成交。条件市价或条件限价在触发后入场。限价成交不会劣于委托价，但可能无法成交。</p>
 <h4>03　保证金与费用</h4><p>吃单现货费率为 {formatRate(settings.spotFee)}，永续每次收取名义价值的 {formatRate(settings.perpFee)}。挂单和已有合约持仓沿用原费率与滑点。挂单费率在设置中单独配置。逐仓独立计算，全仓共享可用资金并可能影响其他全仓仓位。强平估算采用 0.5% 维持保证金率并预留平仓费。连续在线跨整点时，按当时的小时费率估算资金费。</p>
 <h4>04　行情与回放</h4><p>实时数据来自 Kraken。报价超过 15 秒会暂停该品种成交。关闭本地服务或断网期间不执行条件单，恢复后按新报价继续，不追溯期间的波动。切换到回放时，运行中的实时账户仍会处理委托。</p>
 <p>新版回放每步推进 5 分钟，先检查开盘跳空，再按高低价判断触发。有分钟明细时逐分钟处理。触发顺序不确定时比较两种路径，选取期末权益较低的结果。点「成交记录」查看另一结果。成交价近似标记价，模拟总价差为 0.01%，没有历史资金费率时不计资金费。旧场次保留收盘价模式。</p>
 <h4>05　复盘和策略对比</h4><p>在「历史回放」新建独立练习，或从「历史数据」导入 CSV。盲测会隐藏日期。下单前可填交易计划，进入「资产分析 → 交易复盘」核对执行情况。「策略对比」会单独计算两种退出规则，不改变模拟账户。</p>
 <h4>06　训练挑战与风控</h4><p>从侧栏选择训练挑战。挑战按自己的规则计分，结束前需平仓和撤单。风控可设单日亏损和连亏冷静期，触发时暂停新增仓位。按预算反算仅作估计，跳空和延迟可能增加亏损。</p>
 <h4>07　专业图表</h4><p>在图表上切换指标，添加画线与提醒，或拖动已有止盈止损线后确认改价。提醒仅在打开本页且账户对应品种有报价时有效。</p>
 </div>
 <button className="primary" onClick={onClose}>知道了</button></Modal>
}

const navigation=[
 ['home','首页概览',LayoutDashboard],
 ['radar','市场雷达',ScanLine,'交易中心'],['favorites','自选行情',Star],['screens','多屏看盘',PanelsTopLeft],
 ['spot','现货交易',CandlestickChart],['perp','永续合约',Layers3],
 ['replay','历史回放',History,'训练中心'],['time','交易时光机',AlarmClock],['challenge','训练挑战',Trophy],['achievements','成就中心',Medal],
 ['strategy','策略编辑器',FlaskConical,'策略实验室'],['compare','策略对比',GitCompareArrows],
 ['assets','资产分析',ChartNoAxesCombined,'分析中心'],['stats','专业统计',SlidersHorizontal],['journal','交易日志',BookOpenText],['mind','行为分析',HeartPulse],['coach','交易教练',BrainCircuit],
 ['accounts','账户管理',UsersRound,'系统管理'],['dataCenter','数据管理',Database],['appearance','外观与快捷键',Palette]
]
function Header({p,save,screen,navigate,mode,changeMode,snap,show,busy}){
 const [drawer,menu]=useState(false)
 useEffect(()=>{
   if(!drawer)return
   const close=e=>{if(e.key==='Escape')menu(false)}
   window.addEventListener('keydown',close)
   return()=>window.removeEventListener('keydown',close)
 },[drawer])
 const open=id=>{menu(false);navigate(id)}
 useEffect(()=>{document.querySelector('.td-menu [aria-current]')?.scrollIntoView({block:'nearest'})},[screen,drawer])
 const select=id=>{menu(false);show(id)}
 return <>
 {drawer&&<button className="td-back" onClick={()=>menu(false)} aria-label="关闭导航"/>}
 <aside className={'td-side'+(drawer?' shown':'')}>
   <button className="brand" onClick={()=>open('home')} aria-label="Tide 首页"><img src="/tide.svg" alt=""/><b>Tide</b><i>2.0</i></button>
   <div className="td-menu">
    {navigation.map(([id,title,Icon,group],i)=><React.Fragment key={id}>
     {group&&<div className="td-group"><span>{group}</span></div>}
     <button className={screen===id?'selected':''} aria-current={screen===id?'page':undefined} title={title} aria-label={title}
       disabled={busy||(!!snap?.session?.key&&['spot','perp'].includes(id)&&!snap.session.key.startsWith(id))}
       onClick={()=>open(id)}><Icon size={17}/><span>{title}</span>
       {id==='challenge'&&snap?.challenge&&!snap.closed&&<i className="dot"/>}</button>
    </React.Fragment>)}
   </div>
   <div className="td-menu td-side-end">
    <button title="交易设置" disabled={busy||!snap||snap.closed} onClick={()=>select('settings')}><Settings size={17}/><span>交易设置</span></button>
    <button title="使用帮助" onClick={()=>select('help')}><CircleHelp size={17}/><span>使用帮助</span></button>
    <div className="td-local" title="仅本机模拟"><ShieldCheck size={17}/><span>本机模拟 · USD</span></div>
   </div>
 </aside>
 <header className="top"><div className="nav">
   <button aria-label="展开导航" className="td-hamb" onClick={()=>menu(true)}><Menu size={21}/></button>
   <h2>{navigation.find(n=>n[0]===screen)?.[1]}</h2>
   {snap?.blind&&<span className="td-badge">盲测中</span>}
   <div className="modes">
    <button disabled={busy||!snap||snap.offline} title={snap?.offline?'普通模式启动后可连接行情':'使用 Kraken 公开行情'} className={mode==='live'?'live':''} onClick={()=>changeMode('live')}><Radio size={15}/>{snap?.offline?'离线模式':'实时模拟'}</button>
    <button disabled={busy} className={mode==='replay'?'pastmode':''} onClick={()=>changeMode('replay')}><History size={14}/>历史回放</button>
   </div>
   <button className="st-profile" onClick={()=>open('accounts')} title="账户管理"><UsersRound size={15}/><span>{snap?.profile?.name||'主交易账户'}</span><ChevronDown size={12}/></button>
   <button className="wallet" onClick={()=>navigate('assets')} title="查看资产分析"><Wallet size={16}/><span>总权益</span><b>{money(snap?.account.equity)}</b></button>
   <div className="toptools">
    <IconButton title={p.hidden?"显示账户":"隐私模式"} onClick={()=>{if(!p.hidden)navigate(screen);save({hidden:!p.hidden})}}>{p.hidden?<EyeOff size={17}/>:<Eye size={17}/>}</IconButton>
    <IconButton title="外观与快捷键" onClick={()=>open('appearance')}><Palette size={17}/></IconButton>
    <IconButton title="设置" disabled={busy||!snap||snap.closed} onClick={()=>show('settings')}><Settings size={17}/></IconButton>
    {!snap?.blind&&<IconButton title={snap?.session?.key?'重练本场':'重置账户'} disabled={busy||!snap} onClick={()=>show(snap?.session?.key?'retry':'reset')}><RotateCcw size={16}/></IconButton>}
   </div>
 </div></header></>
}

function Terminal(){
 const [p,save]=usePreferences()
 setLanguage(p.language)
 const [welcome,guide]=useState(()=>!localStorage.getItem('tide.welcome.2'))
 const dismiss=()=>{localStorage.setItem('tide.welcome.2','seen');guide(false)}
 const [view,navigate]=useState('home'),[mode,setMode]=useState(location.search==='?mode=replay'?'replay':'live'),[asset,setSymbol]=useState('BTC')
 const [lastMarket,rememberMarket]=useState('spot')
 const [interval,choose]=useState(()=>savedInterval(mode)),[expand,setExpand]=useState(false),[tab,setTab]=useState('positions')
 const [snap,update]=useState(null),[broken,error]=useState(false),[toast,notify]=useState(null),[busy,lock]=useState(false)
 const [modal,show]=useState(''),[bars,setBars]=useState(null),[depth,setDepth]=useState(null),[selection,select]=useState(null)
 const [playing,play]=useState(false),[delay,setDelay]=useState(1500),[waited,wait]=useState(false)
 const newest=useRef({})
 const mutating=useRef(false),epoch=useRef(0),notice=useRef()
 const current=snap?.mode===mode?{...snap,private:p.hidden}:null
 useEffect(()=>{
   if(current?.profile&&location.hash==='#desktop-selftest'&&document.querySelector('.hd-equity')){
     api('desktop-ready').catch(()=>{})
   }
 },[current?.profile?.id])
 const session=current?.session, one=session?.key
 const [fixedMarket,fixedSymbol]=one?.split(':')||[]
 const screen=view==='journal'?'assets':(view==='spot'||view==='perp')&&fixedMarket?fixedMarket:view
 const symbol=fixedSymbol||asset
 const trading=screen==='spot'||screen==='perp'
 const replay=mode==='replay', market=fixedMarket||(trading?screen:lastMarket)
 useEffect(()=>{if(trading)rememberMarket(market)},[trading,market])
 const cacheKey=[mode,session?.id,current?.blind,market].join(':')
 const key=cacheKey+':'+symbol
 const lookup='mode='+mode+'&market='+market+'&symbol='+symbol
 const req=lookup+'&interval='+interval+(session?'&session='+session.id+'&blind='+(current.blind?1:0):'')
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
    const at=Date.now()
    clearTimeout(notice.current)
    notify(prev=>prev&&at-prev.at<200&&prev.text!==text?
      {text:prev.text+'\n'+text,fail:fail||prev.fail,at}:{text,fail,at})
    notice.current=setTimeout(()=>notify(null),3700)
 }
 function switchMode(next){
    if(next===mode||mutating.current)return
    if(next==='live'&&view==='challenge')navigate('home')
    window.history.replaceState(null,'',next==='replay'?'?mode=replay':location.pathname)
    epoch.current++;play(false);setTab('positions');setMode(next);select(null);setBars(null);setDepth(null);wait(false);notify(null)
    choose(savedInterval(next))
 }
 function dialog(n){if(p.hidden){message('请先关闭隐私模式');return}play(false);show(n)}
 useEffect(()=>{
   let stop=false,timer
   async function loop(){
    const stamp=epoch.current
    if(!mutating.current)try{
      const state=await api('state?mode='+mode)
      if(!stop&&epoch.current===stamp){
        if(state.offline&&mode==='live')switchMode('replay')
        else {
          const previous=newest.current[mode]
          if(previous&&previous.generation!==state.generation){
            play(false);show('');setExpand(false);setTab('positions')
          }
          update(state)
        }
        error(false)
      }
    }catch(e){if(!stop&&e.message.includes('该账户已归档'))location.reload();else if(!stop)error(true)}
    if(!stop)timer=setTimeout(loop,mode==='live'?900:2000)
   }
   loop()
   return()=>{stop=true;clearTimeout(timer)}
 },[mode])
 useEffect(()=>{wait(false);const t=setTimeout(()=>wait(true),5500);return()=>clearTimeout(t)},[key])
 useEffect(()=>{
   if(!trading||(replay&&!cursor))return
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
   if(!trading||replay)return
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
 async function submit(payload,onFail){
   if(mutating.current||!current)return false
   mutating.current=true;epoch.current++;lock(true)
   try{
     const next=await api('action?mode='+mode,{...payload,generation:current.generation,...(payload.action==='step'?{cursor}:{})})
     update(next);error(false)
     if(next.message?.includes('未提交')){
       message(next.message,true);play(false);return false
     }
     if(next.message)message(next.message)
     if(payload.action==='order'){
       setTab(next.account.orders.length>current.account.orders.length?'orders':'positions')
     }else if(['new','challenge','resume','retry','finish'].includes(payload.action)){
       play(false);show('');setTab('positions');select(null);setBars(null);setExpand(false)
       const [m,s]=next.session.key?.split(':')||['spot',symbol]
       setSymbol(s);navigate(next.closed?'assets':m);choose('5m')
     }else if(payload.action==='reset'){
       setTab('positions');play(false);show('');select(null)
     }
     return true
   }catch(e){
     if(onFail)onFail(e.message)
     else message(e.name==='TypeError'||e.name==='TimeoutError'?(payload.action==='settings'?'未收到回执，请重新检查设置':'未收到回执，请先核对成交记录'):e.message,true)
     play(false);return false
   }finally{lock(false);mutating.current=false}
 }
 useEffect(()=>{
  if(!replay||end||broken||current?.closed){play(false);return}
  if(!playing||busy)return
  const t=setTimeout(()=>submit({action:'step'}),delay)
  return()=>clearTimeout(t)
 },[playing,end,replay,cursor,busy,delay,broken,current?.closed])
 const a=current?.account,q=current?.quotes[market+':'+symbol]||{}
 const settings=a?.settings??DEFAULT_SETTINGS
 const stale=broken||!fresh(q,current?.now)
 const rows=bars?.id===req?bars.rows:[]
 const pick=p=>select({p,key})
 const jump=p=>{play(false);setSymbol(p.symbol);navigate(p.market)}
 function reset(){dialog(one?'retry':'reset')}
 function openView(id){
    play(false);setExpand(false)
    if(['challenge','replay','practice'].includes(id)){
      if(!replay)switchMode('replay')
      if(id==='practice'){show('new');return}
      if(id==='replay'){navigate(fixedMarket||lastMarket);return}
    }
    navigate(id)
 }
 function returnReplay(){navigate('spot');switchMode('replay')}
 const request=React.useCallback((url,body)=>api(url.slice(5)+(url.includes('?')?'&':'?')+'mode='+mode,body),[mode])
 const send=React.useCallback((s,fail=false)=>message(s,fail),[])
 function openTrade(m,s){
    if(fixedMarket&&(fixedMarket!==m||fixedSymbol!==s))return message('独立练习期间只可交易本场品种',true)
    setSymbol(s);openView(m)
 }
 useEffect(()=>{
   function shortcut(e){
    if(!e.altKey||e.ctrlKey||e.metaKey||e.repeat||e.target.closest('input, select, textarea, [contenteditable=true]')||document.querySelector('[role=dialog]'))return
    const item=Object.keys(p.shortcuts).find(k=>p.shortcuts[k]===e.key.toUpperCase())
    if(!item||busy)return
    e.preventDefault()
    if(item==='privacy'){play(false);save({hidden:!p.hidden})}
    else openView(item)
   }
   window.addEventListener('keydown',shortcut)
   return()=>window.removeEventListener('keydown',shortcut)
 },[p,busy,mode,view])
 const shared={page:screen,snap:current,mode,request,notify:send,openTrade,p,save,open:openView}
 const closed=!!current?.closed
 const isPractice=['new','runs','data'].includes(modal)
 return <>
  <Header {...{p,save,screen:view==='journal'?'journal':screen,navigate:openView,mode,changeMode:switchMode,snap:current,show:dialog,busy}}/>
  {current&&<AlertMonitor snap={current} message={message}/>} 
  {current&&<RadarMonitor {...shared}/>}
  <main className={'page-'+screen}>
   {p.hidden&&<div className="st-shield"><ShieldCheck size={16}/>隐私模式已开启 · 账户内容已隐藏<button onClick={()=>save({hidden:false})}>显示账户</button></div>}
   {broken&&<div className="warningbar"><WifiOff size={16}/>本地服务已断开，请重新打开启动程序。页面将自动重连。</div>}
   {current?.storageError&&<div className="warningbar">本地记账异常，请检查启动窗口和磁盘空间。</div>}
   {!current?<div className="loading">正在读取本地账户…</div>:<>
    {!a.risk&&<div className="warningbar">本机后台仍在运行旧版，请关闭旧服务，再从桌面启动 Tide 2.0。</div>}
    {replay&&!session&&<div className="warningbar">当前连接的是旧版服务。请关闭原启动窗口，再从桌面打开 Tide。</div>}
    {a.risk?.locked&&trading&&!closed&&<div className="warningbar"><ShieldCheck size={16}/>{a.risk.message}　暂停开仓约 {a.risk.minutesLeft} 分钟，可减仓或撤单。</div>}
    {replay&&session&&(trading||['assets','radar','favorites','screens'].includes(screen))&&<>
     <div className="replaybar">
      <span><History size={16}/>{closed?'已结束':current.blind?'盲测':one?'独立练习':'回放账户'}</span>
      <b>{current.blind?'第 '+(cursor-current.start)+' 步':new Date(current.now+1).toLocaleString('sv-SE').slice(0,16)}</b>
      <div className="progress"><i style={{width:100*(cursor-current.start)/(current.end-current.start)+'%'}}/></div>
      <span>{cursor-current.start} / {current.end-current.start}</span>
      {closed||end?<button disabled={busy} onClick={reset}>{one?'重练本场':'重新开始'}</button>:<>
      <select aria-label="回放速度" value={delay} onChange={e=>setDelay(+e.target.value)}><option value="3000">0.5×</option><option value="1500">1×</option><option value="750">2×</option><option value="375">4×</option><option value="150">10×</option></select>
      <button onClick={()=>play(!playing)}>{playing?<Pause size={14}/>:<Play size={14}/>}{playing?'暂停':'播放'}</button>
      <button disabled={busy||playing} onClick={()=>submit({action:'step'})}><StepForward size={14}/>下一根 · 5分</button>
      {one&&<button disabled={busy} onClick={()=>dialog('finish')}>结束练习</button>}</>}
      <div className="pr-tools">
       <button onClick={()=>dialog('runs')} disabled={busy}>我的场次</button>
       <button onClick={()=>dialog('data')} disabled={busy}>历史数据</button>
       <button className="pr-primary" onClick={()=>dialog('new')} disabled={busy}>新建练习</button>
      </div>
     </div>
     {current.challenge&&<ChallengeBar snap={current} navigate={openView}/>}
     {closed&&<section className="pr-result panel"><b>本场结果 · {symbol}/USD</b><span>{visibleRange(session)}{!end?'（提前结束）':''}</span>
       <span>权益 {money(a.equity)}　净收益 {money(a.equity-settings.capital)}</span>
       <span>{a.positions.length?'未平仓按末步估值，':''}已保留记录</span>
       {screen!=='assets'&&<button onClick={()=>openView('journal')}>查看复盘 →</button>}</section>}
     {session.legacy&&<div className="warningbar">旧版场次仅按收盘价判断触发。新建练习可使用区间高低价与跳空规则。</div>}
    </>}
    {screen==='home'?<><Quick open={openView}/><Home key={mode+current.generation} snap={current} navigate={openView} show={dialog} trade={jump}/></>:
     ['accounts','dataCenter','appearance'].includes(screen)?<Accounts key={mode} {...shared}/>:
     ['radar','favorites','screens'].includes(screen)?<Radar key={mode+screen} {...shared}/>:
     ['coach','stats','mind','achievements'].includes(screen)?<Coach key={mode+screen+session?.id} {...shared}/>:
     ['strategy','time'].includes(screen)?<Lab key={screen+mode+current.generation} {...shared}/>:
     screen==='challenge'?session?<Challenge snap={current} submit={submit} busy={busy} navigate={openView} message={message}/>:<div className="loading">正在连接回放训练…</div>:
     screen==='compare'?<ComparePage snap={current} symbol={symbol} market={market} open={returnReplay}/>:screen==='assets'?<Analysis key={mode+session?.id} initialReview={view==='journal'} selectView={openView} account={a} snap={current} mode={mode} onReset={reset}/>:<>
    {!replay&&stale&&waited&&!broken&&<div className="warningbar"><WifiOff size={16}/>当前报价不可用，已暂停该品种成交。正在重连 Kraken。<button onClick={()=>switchMode('replay')}>进入独立回放账户 →</button></div>}
    <Tickers key={cacheKey} {...{market,mode,symbol,setSymbol,snap:current}}/>
    <DeskTools {...{p,save,open:openView}}/>
    <div className={'desk'+(!p.book?' nobook':'')+(!p.ticket?' noticket':'')} style={{'--ticket':p.width+'px','--book':p.bookWidth+'px'}}>
     <ChartPanel key={cacheKey} {...{symbol,market,mode,q,rows,snap:current,interval,setInterval:choose,stale,expand,setExpand,submit,busy:busy||closed,message,setSymbol,pause:()=>play(false),ready:bars?.id===req}}/>
     {p.book&&<Grip type="bookWidth" {...{p,save}}/>}
     <Book key={key} {...{symbol,market,mode,q,rows,book:depth?.id===key?depth:null,pick,now:current.now,snap:current}}/>
     {p.ticket&&<Grip type="width" {...{p,save}}/>}
     <Trade key={key+current.generation} {...{market,symbol,q,stale,account:a,submit,busy:busy||closed,snap:current,blind:current.blind,pause:()=>play(false),showRisk:()=>dialog('risk'),selection:selection?.key===key?selection:null,showHelp:()=>dialog('help')}}/>
    </div></>}
    {(trading||screen==='assets')&&<Ledger key={mode+current.generation} {...{snap:current,tab,setTab,submit,busy:busy||closed,jump}}/>}
    <footer className="status">
     <div><i className={'dot '+(replay?'yellow':stale?'red':'')}/>{replay?(session?.legacy?'旧版 · 收盘价':'历史回放 · 区间触发'):stale?'行情重连中':'Kraken · 行情在线'}<span>{!replay&&q.ts?'更新于 '+stamp(q.ts).slice(-8):''}</span></div>
     <div><ShieldCheck size={14}/> 本机模拟<span>·</span>本金 {money(settings.capital)}<span>·</span> USD 计价</div>
    </footer>
   </>}
  </main>
  {welcome&&current&&!p.hidden&&<Welcome close={dismiss} start={()=>{dismiss();openView('replay')}}/>}
  {isPractice&&session&&<Practice {...{page:modal,snap:current,submit,busy,initial:market+':'+symbol}} onClose={()=>show('')}/>}
  {modal==='finish'&&one&&<Modal title="提前结束本场练习？" onClose={()=>show('')}>
    <p>确认后将按当前进度保留记录，未平仓位按当前价格估值。结束后可查看练习区间、复盘或单独重练。</p>
    <div className="dialogactions"><button className="secondary" onClick={()=>show('')}>继续练习</button>
      <button className="primary" disabled={busy} onClick={()=>submit({action:'finish',confirm:session.id})}>确认结束</button></div>
  </Modal>}
  {modal==='retry'&&one&&<Modal title="重新练习同一区间？" onClose={()=>show('')}>
    <p>新场次从 {money(session.initial.capital)} 开始，使用本场最初的费率和滑点。当前进度和交易记录保留在「我的场次」。</p>
    <div className="dialogactions"><button className="secondary" onClick={()=>show('')}>取消</button>
      <button className="primary" disabled={busy} onClick={()=>submit({action:'retry',id:session.id})}>确认重练</button></div>
  </Modal>}
  {modal==='help'&&<Guide settings={settings} onClose={()=>show('')}/>}
  {['settings','risk'].includes(modal)&&current&&<SettingsDialog initialTab={modal==='risk'?'risk':'account'} snap={current} submit={submit} busy={busy} onClose={()=>show('')}/>}
  {modal==='reset'&&current&&<Modal title={'重置'+(replay?'回放':'实时模拟')+'账户？'} onClose={()=>show('')}>
    <p>此操作会清空当前账户的持仓、挂单、成交和调资记录、资金曲线，余额恢复为 {money(settings.capital)}。保留已设费率和滑点。{replay?'回放会从头开始，实时模拟账户不变。':'历史回放账户不受影响。'}此操作无法撤销。</p>
    <div className="dialogactions"><button className="secondary" onClick={()=>show('')}>取消</button>
    <button className="primary danger" disabled={busy} onClick={()=>submit({action:'reset',confirm:mode})}>确认重置</button></div>
   </Modal>}
  {toast&&<div role="status" className={'toast '+(toast.fail?'fail':'')}>{toast.fail?<CircleAlert size={18}/>:<CheckCircle2 size={18}/>}{toast.text}</div>}
 </>
}

createRoot(document.getElementById('root')).render(<Terminal/>)
