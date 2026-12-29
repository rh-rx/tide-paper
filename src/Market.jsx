import {accountID} from './common'
import React,{useEffect,useLayoutEffect,useState,useRef,useMemo} from 'react'
import {CandlestickChart,ChartNoAxesCombined,RotateCcw,Maximize,Minimize,History,ArrowUpRight,ArrowDownRight,Volume2,X,Grid2X2,ChevronDown,Minus,Square,Bell,Undo2,MoveUpRight} from 'lucide-react'
import {markets, symbols, digits, num, price, pct, tone, compact, stamp, api, Coin, IconButton, fresh, Field, Modal} from './common'
import {studies,tradePoints,reached,protectionRequest} from './Indicators.mjs'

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
   if(snap.session?.key)return
   let stop=false
   const timers={}
   async function refresh(s,delay=5000){
     let r=[]
     try{
       r=await api('candles?interval=15m&mode='+mode+'&market='+market+'&symbol='+s+(snap.session?'&session='+snap.session.id:''))
       if(!stop&&r.length)setHistory(d=>({...d,[s]:r}))
     }catch{}
     if(!stop&&mode==='live')
       timers[s]=setTimeout(()=>refresh(s,r.length?5000:Math.min(delay*2,60000)),r.length?120000:delay)
   }
   symbols.forEach((s,i)=>timers[s]=setTimeout(()=>refresh(s),mode==='live'?i*550:0))
   return ()=>{stop=true;Object.values(timers).forEach(clearTimeout)}
 },[mode,market,mode==='replay'?Math.floor(snap.cursor/3):0])
 if(snap.session?.key)return <section className="pr-instrument panel">
   <b><Coin s={symbol} size={25}/>{symbol}/USD · {markets[market]}</b>
   <span>场次 {snap.session.id.slice(0,6)}　·　{snap.detailed?'1 分钟明细':'5 分钟高低价'}</span>
   {market==='perp'&&<span>用成交价近似标记价　·　{snap.hasFunding?'仅结算样本内的资金费':'资金费未计入'}</span>}
   <span>可从「我的场次」切回多品种回放</span>
 </section>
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

const chartKey=()=> 'tide.chart.2.'+(accountID||'default')+'.'
const fallback=new Map()
function read(key,otherwise){
 if(fallback.has(key))return fallback.get(key)
 try{return JSON.parse(localStorage.getItem(chartKey()+key))??otherwise}catch{return otherwise}
}
function write(key,value){
 try{localStorage.setItem(chartKey()+key,JSON.stringify(value));fallback.delete(key);return true}
 catch{fallback.set(key,value);return false}
}
const periods=mode=>mode==='live'?['1m','5m','15m','1h','4h','1d']:['5m','15m','1h','4h']
const periodName={'1m':'1分','5m':'5分','15m':'15分','1h':'1时','4h':'4时','1d':'日线'}
const scope=snap=>snap.mode+'.'+(snap.session?.id||'main')
const layoutDefault={ma:true,ema:false,boll:false,lower:'VOL',grid:false,trades:true}
const lowerChoices=['VOL','MACD','RSI','KDJ']
function readLayout(mode){
 const layout=read('layout.'+mode,{})
 const settings={...layoutDefault}
 for(const id of Object.keys(settings))if(typeof layout[id]==='boolean'&&id!=='lower')settings[id]=layout[id]
 if(lowerChoices.includes(layout.lower))settings.lower=layout.lower
 return settings
}
export function savedInterval(mode){
 const period=read('period.'+mode,null)
 return periods(mode).includes(period)?period:'15m'
}

// Audio is armed only by an explicit click and never changes system settings.
let sound
function armTone(){
 try{
  if(!sound||sound.state==='closed')sound=new window.AudioContext()
  if(sound.state==='suspended')return sound.resume().then(()=>sound,()=>null)
  return Promise.resolve(sound)
 }catch{return Promise.resolve(null)}
}
function ping(){
 if(!sound||sound.state!=='running')return false
 const tone=sound.createOscillator(),gain=sound.createGain(),now=sound.currentTime
 tone.frequency.value=825
 gain.gain.setValueAtTime(.0001,now)
 gain.gain.exponentialRampToValueAtTime(.1,now+.012)
 gain.gain.exponentialRampToValueAtTime(.0001,now+.39)
 tone.connect(gain);gain.connect(sound.destination)
 tone.start(now);tone.stop(now+.4)
 return true
}
const alertKey=snap=>'alerts.'+scope(snap)
function alertsFor(snap){
 const rows=read(alertKey(snap),[])
 return Array.isArray(rows)?rows.filter(a=>a&&Number.isFinite(a.price)&&a.price>0&&symbols.includes(a.s)):[]
}
function saveAlerts(snap,alerts){
 const saved=write(alertKey(snap),alerts)
 window.dispatchEvent(new Event('tide-alerts'))
 return saved
}
function useAlerts(snap){
 const [,redraw]=useState(0)
 useEffect(()=>{
  const refresh=()=>redraw(t=>t+1)
  window.addEventListener('tide-alerts',refresh)
  window.addEventListener('storage',refresh)
  return()=>{window.removeEventListener('tide-alerts',refresh);window.removeEventListener('storage',refresh)}
 },[])
 return alertsFor(snap)
}
export function AlertMonitor({snap,message}){
 useEffect(()=>{
  const list=alertsFor(snap)
  if(!list.some(a=>!a.triggered))return
  const fired=[]
  for(const a of list){
   const q=snap.quotes[a.market+':'+a.s]
   if(!fresh(q,snap.now)||!reached(a,q,snap.mode==='replay'))continue
   a.triggered=true; fired.push(a)
  }
  if(!fired.length)return
  saveAlerts(snap,list)
  const muted=fired.some(a=>a.audio)&&!ping()
  const notice=fired.slice(0,2).map(a=>a.s+' '+markets[a.market]+(a.up?' 上穿 ':' 下穿 ')+price(a.price,a.s)).join('，')
  message(notice+(fired.length>2?' 等 '+fired.length+' 条提醒':'')+(muted?' · 提示音未启用':''))
 },[snap])
 return null
}

function Alerts({snap,s,market,onClose,stale,message}){
 const [target,edit]=useState(''), [audio,enable]=useState(false), [note,setNote]=useState('')
 const q=snap.quotes[market+':'+s]
 const alerts=useAlerts(snap)
 const valid=Number.isFinite(+target)&&+target>0&&+target!==q?.last
 async function test(){
  const ctx=await armTone()
  setNote(ctx&&ping()?'提示音已试听':'浏览器未允许播放声音，仍会在页面提示')
 }
 function save(items){
  if(!saveAlerts(snap,items))setNote('浏览器存储不可用，提醒只在当前标签页生效。')
 }
 function add(e){
  e.preventDefault()
  if(!valid||stale||snap.closed||!(q?.last>0))return
  const pending=alerts.filter(a=>!a.triggered)
  if(pending.length>=24){setNote('最多保留 24 条待触发提醒。请先删除一条。');return}
  if(pending.some(a=>a.s===s&&a.market===market&&a.price===+target)){
   setNote('此价格已有待触发的提醒。');return
  }
  if(audio)armTone()
  const item={s,market,price:+target,up:+target>q.last,created:q.ts,audio,id:Date.now()}
  edit('');setNote('');save([item,...pending,...alerts.filter(a=>a.triggered).slice(0,12)])
  message('已设置 '+s+' '+price(item.price,s)+' 到价提醒')
 }
 return <Modal title="价格提醒" onClose={onClose}>
  <div className="pc-dialog">
   <div className="pc-row"><b>{s}/USD · {markets[market]}</b><b>{stale?'行情暂不可用':price(q?.last,s)}</b></div>
   {!snap.closed&&<form onSubmit={add}>
    <Field label="提醒价格" unit="USD" value={target} onChange={edit}/>
    <div className="pc-row">
     <label><input type="checkbox" checked={audio} onChange={e=>{enable(e.target.checked);if(e.target.checked)armTone()}}/>声音提醒</label>
     <button type="button" className="pc-accent" onClick={test}><Volume2 size={14}/>试听</button>
    </div>
    <button className="primary" disabled={stale||!valid||!q?.last}>{!valid?'添加到价提醒':+target>q.last?'添加上涨提醒':'添加下跌提醒'}</button>
   </form>}
   {note&&<p role="status">{note}</p>}
   <p>{snap.closed?'本场已结束。':'在本页打开且当前账户活动时，达到目标价只提醒一次。'}
    {snap.mode==='live'?'按最新收到的报价判断。':'按推进后的每根 5 分钟高低价判断。'}刷新后需重新试听以允许声音。</p>
   {!!alerts.length&&<div className="pc-alerts">{alerts.map(a=><div key={a.id} className="pc-row">
    <b>{a.s} · {markets[a.market]} {a.up?'↑':'↓'} {price(a.price,a.s)}</b>
    <span>{a.audio&&<Volume2 size={13}/>}{a.triggered?'已触发':snap.closed?'已结束':'等待中'}
     <IconButton title={'删除提醒 '+a.s+' '+a.price} onClick={()=>save(alerts.filter(v=>v.id!==a.id))}><X size={14}/></IconButton>
    </span></div>)}</div>}
  </div>
 </Modal>
}

function StudyMenu({layout,change,onClose,saved}){
 return <Modal title="指标与图表布局" onClose={onClose}>
  <div className="pc-dialog">
   <h4>主图叠加</h4>
   {[['ma','MA　移动平均线','7 / 25'],['ema','EMA　指数移动平均线','9 / 21'],['boll','BOLL　布林带','20 / 2σ'],['trades','买卖点标记','B 买入 / S 卖出']].map(([id,name,detail])=>
    <label key={id} className="pc-row"><input type="checkbox" checked={layout[id]} onChange={()=>change({[id]:!layout[id]})}/>{name}<span>{detail}</span></label>)}
   <h4>副图</h4>
   <div className="pc-types">{lowerChoices.map(id=><button key={id} aria-pressed={layout.lower===id} onClick={()=>change({lower:id})}>{id}</button>)}</div>
   <p>{{VOL:'VOL 显示当前周期的成交量。',MACD:'MACD 采用 12、26、9 周期。柱高为 DIF 与 DEA 差值的两倍。',KDJ:'KDJ 采用 9、3、3 周期，初始 K 和 D 均为 50。',RSI:'RSI 使用 14 周期 Wilder 平滑，参考线为 30、70。'}[layout.lower]}数据不足时不绘制指标。</p>
   <p>{saved?'周期、指标和分屏布局自动保存在此浏览器。':'浏览器存储不可用，当前页面内有效。'}画线只保存在当前品种和账户，切换周期仍可见。</p>
   <div className="dialogactions"><button className="secondary" onClick={()=>change(layoutDefault)}>恢复默认布局</button>
    <button className="primary" onClick={onClose}>完成</button></div>
  </div>
 </Modal>
}

function Adjust({snap,drag,onClose,submit,busy,stale}){
 const {field,id,generation,price:old}=drag
 const p=snap.account.positions.find(v=>v.id===id)
 const [value,edit]=useState(String(drag.to)),[error,fail]=useState('')
 const title=field==='tp1'?'首档止盈价':field==='tp'?'止盈价':'止损价'
 const changed=!p||p[field]!==old||generation!==snap.generation
 const invalid=changed?'仓位或设置已更新，请重新选择保护线。':
  snap.closed||stale?'当前不能调整，请检查回放状态或行情。':
  +value<=0||!Number.isFinite(+value)?'请输入有效的价格。':
  (p.side==='long')===(field!=='sl')?+value<=p.mark?'新价格应高于标记价。':'':+value>=p.mark?'新价格应低于标记价。':''
 async function save(e){
  e.preventDefault()
  if(!invalid&&!busy&&await submit(protectionRequest(p,field,+value),fail))onClose()
 }
 return <Modal title={'调整'+title} onClose={onClose}>
  <form className="pc-dialog" onSubmit={save}>
   <b>{drag.symbol}/USD · {drag.side==='long'?'多仓':'空仓'} #{id}</b>
   <div className="pc-row">原{title}<b>{price(old,drag.symbol)}</b></div>
   <div className="pc-row">当前标记价<b>{price(p?.mark,drag.symbol)}</b></div>
   <Field label={'新'+title} unit="USD" value={value} onChange={v=>{edit(v);fail('')}}/>
   <p>确认后修改该仓位的{title}，保留其余保护条件。{p?.slLimit?'当前止损限价为 '+price(p.slLimit,p.symbol)+'。':''}</p>
   {(invalid||error)&&<p role="alert" className="down">{invalid||error}</p>}
   <div className="dialogactions"><button className="secondary" type="button" onClick={onClose}>取消</button>
    <button className="primary" disabled={!!invalid||busy||+value===old}>确认调整</button></div>
  </form>
 </Modal>
}

function shapeTime(shape,offset){
 const move=p=>({v:p.v,t:p.t+offset})
 return {kind:shape.kind,from:move(shape.from),to:move(shape.to)}
}
function readShapes(key,offset){
 const shapes=read(key,[])
 const valid=p=>p&&Number.isFinite(p.t)&&Number.isFinite(p.v)&&p.v>0
 return Array.isArray(shapes)?shapes.filter(s=>s&&['flat','line','box'].includes(s.kind)&&valid(s.from)&&valid(s.to)).map(s=>shapeTime(s,offset)):[]
}

function MiniChart({snap,market,s,interval,active,rows,select,layout}){
 const holder=useRef(),chart=useRef()
 const [other,setOther]=useState([])
 const q=snap.quotes[market+':'+s]||{}
 const mode=snap.mode
 const visible=active?rows:other
 const key=[mode,market,s,interval].join(':')
 useLayoutEffect(()=>{
  const c=chart.current=new window.TideChart(holder.current)
  c.mini=true
  return()=>c.destroy()
 },[])
 useEffect(()=>{
  if(active)return
  let stopped=false,timer
  async function reload(){
   try{
    const params=new URLSearchParams({mode,market,symbol:s,interval})
    if(snap.session)params.set('session',snap.session.id)
    const next=await api('candles?'+params)
    if(!stopped)setOther(next)
    if(mode!=='live'&&next.length)return
   }catch{}
   if(!stopped)timer=setTimeout(reload,mode==='live'?30000:4000)
  }
  reload()
  return()=>{stopped=true;clearTimeout(timer)}
 },[key,snap.cursor,active,snap.session?.id])
 useEffect(()=>{chart.current.setStudy(studies,layout)},[layout])
 useEffect(()=>{chart.current.setData(visible,interval,digits(s),key)},[key,visible])
 useEffect(()=>{
  if(mode==='live'&&fresh(q,snap.now))chart.current.tick(q.last,q.ts)
 },[q.ts,visible])
 return <div className={'pc-mini'+(active?' pc-active':'')}>
  <button className="pc-row" onClick={select} title={'打开 '+s+' 单图'}>
   <b><Coin s={s} size={17}/>{s}</b><span className={tone(q.change)}>{price(q.last,s)}</span>
  </button>
  <div className="pc-mini-chart"><div className="canvas" ref={holder}/>
   {!visible.length&&<div className="absnote">读取行情…</div>}</div>
 </div>
}

const drawings=[['line','趋势线',MoveUpRight],['flat','水平线',Minus],['box','矩形区域',Square]]
function Values({items,s,secondary=false}){
 return items?.map(({name,color,value})=><span key={name} style={{color}}>
  {name} {secondary?(value==null?'—':Number(value.toPrecision(5))):price(value,s)}
 </span>)
}
function ChartView({symbol:s,mode,market,snap,q,interval,rows,ready,stale,tool,draw,layout,shapes,saveShapes,pause,openAdjust,change}){
 const holder=useRef(),chart=useRef()
 const [hover,setHover]=useState({})
 const key=[mode,market,s,interval].join(':')
 useLayoutEffect(()=>{
  const c=chart.current=new window.TideChart(holder.current,(row,_,__,detail)=>setHover({row,...detail}))
  c.blindAnchor=snap.blind?snap.anchor:null
  return()=>c.destroy()
 },[])
 useLayoutEffect(()=>{setHover({});chart.current.setData([],interval,digits(s),key)},[key])
 useEffect(()=>{chart.current.setStudy(studies,layout)},[layout])
 useEffect(()=>{chart.current.setData(rows,interval,digits(s),key)},[key,rows])
 useEffect(()=>{if(rows.length&&mode==='live'&&q.last&&q.ts&&!stale)chart.current.tick(q.last,q.ts)},[key,q.ts,stale,rows])
 const trades=useMemo(()=>layout.trades?tradePoints(snap.account.history,market,s):[],[layout.trades,s,market,snap.account.history[0]?.id,snap.generation])
 useLayoutEffect(()=>{
  const c=chart.current
  c.onCancel=()=>draw('')
  c.onAnnotate=item=>{saveShapes([...shapes,item]);draw('')}
  c.onAdjust=(level,to)=>openAdjust({...level,to,generation:snap.generation})
  c.onPickLevel=pause
 })
 useEffect(()=>{chart.current.setArtwork(tool,shapes,trades)},[tool,shapes,trades])
 const positions=snap.account.positions.filter(x=>x.symbol===s&&x.market===market)
 const lines=positions.flatMap(p=>{
  const extra=positions.length>1?' #'+p.id:''
  const level=(field,label,color)=>({id:p.id,symbol:s,side:p.side,price:p[field],color,label:label+extra,
    field:['tp','tp1','sl'].includes(field)&&!snap.closed&&!stale?field:null})
  return [level('tp','止盈','#20c997'),level('sl','止损','#f05c72'),level('tp1','首档止盈','#4bd5a4'),
    level('trailStop','移动止损','#f0a862'),level('slLimit','止损限价','#ff90a1'),
    level('entry',p.side==='buy'?'成本':p.side==='long'?'多仓':'空仓','#6fa9fa')].filter(l=>l.price)
 })
 const levels=JSON.stringify(lines)
 useEffect(()=>{chart.current.setLevels(lines)},[levels])
 const {row:r,overlays,lower,trades:at}=hover
 return <>
  <div className="pc-legend">
   {r&&<div className={tone(r[4]-r[1])}>{['开','高','低','收'].map((a,i)=><span key={a}><em>{a}</em>{price(r[i+1],s)}</span>)}<span><em>量</em>{compact(r[5])}</span></div>}
   {overlays?.length>0&&<div><Values items={overlays} s={s}/></div>}
   {!!at?.length&&<div className="pc-trades">{at.map((h,n)=><span className={h.buy?'up':'down'} key={n}>{h.reason} {price(h.price,s)}</span>)}</div>}
  </div>
  <div className="chartbody">
   <div className="canvas" ref={holder}/>{!rows.length&&<div className="absnote">{ready?'暂无 K 线数据，正在重试':'正在获取 K 线…'}</div>}
   {tool&&<button type="button" className="pc-instruct" onClick={()=>draw('')}>{tool==='flat'?'点击图表放置水平线':'拖动或依次选择两个端点'}　取消 <X size={12}/></button>}
  </div>
  <div className="pc-lower">
   <div className="pc-types">{lowerChoices.map(id=><button key={id} aria-pressed={layout.lower===id} onClick={()=>change({lower:id})}>{id}</button>)}</div>
   {layout.lower!=='VOL'?<div className="pc-readings"><Values items={lower} s={s} secondary/></div>:
    <span>{lines.some(l=>l.field)?'拖动止盈止损线进行调整':trades.length?'B 买入　S 卖出':'滚轮缩放 · 拖动平移'}</span>}
  </div>
 </>
}

export function ChartPanel(props){
 const {symbol:s,mode,market,snap,q,interval,setInterval:choose,stale,expand,setExpand,submit,busy,message=()=>{},setSymbol,pause=()=>{}}=props
 const [layout,configure]=useState(()=>readLayout(mode))
 const [dialog,show]=useState(null),[tool,draw]=useState(''),[saved,save]=useState(true)
 const [revision,refresh]=useState(0),[version,reset]=useState(0)
 const grid=!snap.session?.key&&layout.grid
 const doc='marks.'+scope(snap)+'.'+market+'.'+s,offset=snap.anchor||0
 const shapes=useMemo(()=>readShapes(doc,offset),[doc,offset,revision])
 const alerts=useAlerts(snap).filter(a=>!a.triggered)
 function persist(key,data){
   if(!write(key,data)){
    if(saved)message('浏览器存储不可用，偏好仅在当前页面内有效。',true)
    save(false)
   }
 }
 function change(patch){
  draw('')
  const next={...layout,...patch};configure(next);persist('layout.'+mode,next)
 }
 function saveShapes(items){
  if(items.length>120){message('当前图已有 120 个标注，请先撤销旧标注。',true);return}
  persist(doc,items.map(s=>shapeTime(s,-offset)));refresh(n=>n+1)
 }
 function modal(name){pause();draw('');show(name)}
 function close(){show(null)}
 useEffect(()=>{draw('');show(null)},[doc,interval])
 useEffect(()=>{
  if(dialog)return
  const f=e=>{if(e.key==='Escape'){if(tool)draw('');else if(expand)setExpand(false)}}
  window.addEventListener('keydown',f);return()=>window.removeEventListener('keydown',f)
 },[expand,tool,dialog])
 const span=mode==='replay'&&q.window<288?'区间 ':'24h '
 const rate=mode==='replay'?q.historicalFunding==null?(snap.hasFunding?'本步无记录':'未计入'):num(q.historicalFunding*100,5)+'%':!q.last?'—':num(q.funding*100,5)+'%'
 const stats=market==='spot'?[[span+'最高',price(q.high,s)],[span+'最低',price(q.low,s)],[span+'成交量',compact(q.volume)+' '+s]]:
   [[mode==='replay'?'近似标记价':'标记价格',price(q.mark,s)],['资金费率 / 时',rate],[span+'成交量',compact(q.volume)+' '+s]]
 return <><section className={'chartpanel panel pc-chart'+(expand?' expanded':'')}>
  <div className="summary">
   <div className="titleline"><h2>{s}/USD</h2><i className="tag">{markets[market]}</i></div>
   <div className="headline"><b className={tone(q.change)}>{price(q.last,s)}</b><span className={'ret '+tone(q.change)}>{pct(q.change)}</span></div>
   <div className="stats">{stats.map(([name,val])=><div key={name}><span>{name}</span><b>{val}</b></div>)}</div>
  </div>
  <div className="charttools">
   <CandlestickChart size={17}/>
   <div className="intervals">{periods(mode).map(i=>
    <button key={i} className={i===interval?'selected':''} onClick={()=>{choose(i);persist('period.'+mode,i)}}>{periodName[i]}</button>)}</div>
   <div className="endtools">
    {!snap.session?.key&&<IconButton title={grid?'返回单图':'四币同屏'} aria-pressed={grid} onClick={()=>change({grid:!grid})}>{grid?<Square size={16}/>:<Grid2X2 size={16}/>}</IconButton>}
    <IconButton title="图表复位" onClick={()=>{draw('');reset(v=>v+1)}}><RotateCcw size={15}/></IconButton>
    <IconButton title={expand?'退出大图':'放大图表'} onClick={()=>setExpand(!expand)}>{expand?<Minimize size={16}/>:<Maximize size={16}/>}</IconButton>
   </div>
  </div>
  <div className="pc-tools">
   <button title="指标与布局设置" onClick={()=>modal('studies')}><ChartNoAxesCombined size={15}/>指标 <ChevronDown size={12}/></button>
   {!grid&&<>
    <i/>
    {drawings.map(([id,title,Icon])=><IconButton key={id} title={title} aria-pressed={tool===id} onClick={()=>{pause();draw(tool===id?'':id)}}><Icon size={15}/></IconButton>)}
    <IconButton title="撤销上一条画线" disabled={!shapes.length} onClick={()=>{draw('');saveShapes(shapes.slice(0,-1))}}><Undo2 size={15}/></IconButton>
    <button aria-pressed={layout.trades} title="显示或隐藏买卖点" className="pc-fills" onClick={()=>change({trades:!layout.trades})}>B/S</button>
   </>}
   {grid&&<small>点击币种名称打开单图</small>}
   <button className="pc-bell" onClick={()=>modal('alerts')} title="价格提醒"><Bell size={14}/>提醒{!!alerts.length&&<b>{alerts.length}</b>}</button>
  </div>
  {grid?<div className="pc-quad" key={version}>{symbols.map(coin=>
    <MiniChart key={coin+interval} {...{snap,market,interval,layout,s:coin,active:coin===s,rows:props.rows}}
     select={()=>{setSymbol(coin);change({grid:false})}}/>)}</div>:
    <ChartView key={version} {...props} {...{pause,tool,draw,layout,shapes,saveShapes,openAdjust:modal,change}}/>}
 </section>
  {dialog==='studies'&&<StudyMenu layout={layout} change={change} onClose={close} saved={saved}/>}
  {dialog==='alerts'&&<Alerts {...{snap,s,market,message,stale}} onClose={close}/>}
  {dialog?.field&&<Adjust {...{snap,submit,busy,stale}} drag={dialog} onClose={close}/>}
 </>
}

function CloseSeries({rows,s,snap}){
 const clock=t=>{const delta=Math.round((t-snap.anchor-1)/60000);return 'T'+(delta>=0?'+':'')+delta+'m'}
 return <div className="orderbook panel past">
 <div className="ptitle"><h3>历史行情</h3><History size={16}/></div>
 <div className="bookrow bookheaders"><span>开盘时间</span><span>收盘价</span><span>成交量</span></div>
 <div className="pastrows">{rows.slice(-15).reverse().map(([t,o,h,l,c,v])=><div className="bookrow" key={t} title={snap.blind?clock(t):stamp(t,false)}><span>{snap.blind?clock(t):stamp(t,false).slice(-5)}</span><span className={tone(c-o)}>{price(c,s)}</span><span>{compact(v)}</span></div>)}</div>
 <div className="pastnote">{snap.session?.legacy?'旧版仅按收盘价判断触发':snap.detailed?'按 1 分钟明细判断触价':'按 5 分钟高低价判断触价'}<br/>历史数据不含盘口</div>
 </div>
}
export function Book({symbol:s,book,q,mode,rows,pick,now,snap}){
 const [size,setSize]=useState('both')
 if(mode==='replay')return <CloseSeries rows={rows} s={s} snap={snap}/>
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
