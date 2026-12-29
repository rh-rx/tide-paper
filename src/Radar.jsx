import React,{useState,useEffect,useRef} from 'react'
import {ArrowUpRight,ArrowDown,ArrowUp,ArrowDownUp,Bell,BellPlus,ChartNoAxesCombined,Star,RefreshCw,Search,Radio,Grid2X2,List,RotateCcw,Trash2,Maximize,Minimize,Link2,Link2Off,CandlestickChart,X,Activity} from 'lucide-react'
import {markets,symbols,num,pct,tone,compact,Coin,IconButton,Modal} from './common'
import {translate} from './locale'
import {kinds,periodNames,sortRows,finishRules,resolvePicks,priceDigits} from './radar.mjs'

const initial={stars:[],rules:[],count:4,choices:[],interval:'5m',candle:true,linked:true,depth:60}
const memo=new Map()
const scope=(snap,mode)=>'tide.radar.2.'+(snap?.profile?.id||'main')+'.'+mode
const validKey=k=>typeof k==='string'&&/^(spot|perp):[A-Z0-9]{2,10}$/.test(k)
const price=x=>Number.isFinite(x)?num(x,priceDigits(x),2):'—'
const amount=x=>Number.isFinite(x)?'$'+compact(x):'—'
const multiple=x=>Number.isFinite(x)?num(x,2)+'×':'—'
const rate=x=>Number.isFinite(x)?(x>0?'+':'')+num(x*100,5,3)+'%':'—'
const signalNames={above:'价格达到或高于',below:'价格达到或低于',move5:'5 分钟涨跌幅绝对值',move15:'15 分钟涨跌幅绝对值',move60:'1 小时涨跌幅绝对值',ratio:'5 分钟量比',funding:'小时资金费率绝对值'}
const unit=k=>['above','below'].includes(k)?'USD':k==='ratio'?'×':'%'
const nameOf=key=>{const [m,s]=key.split(':');return s+' · '+markets[m]}
const rowTitle=r=>r.symbol+'/USD · '+markets[r.market]
const defaultChoices=['spot:BTC','spot:ETH','spot:SOL','spot:DOGE','perp:BTC','perp:ETH']
function read(key){
 let obj=memo.get(key)
 if(!obj)try{obj=JSON.parse(localStorage.getItem(key))}catch{}
 if(!obj||typeof obj!=='object')return initial
 return {...initial,...obj,
   count:[1,2,4,6].includes(obj.count)?obj.count:4,
   depth:[30,60,120].includes(obj.depth)?obj.depth:60,
   interval:Object.hasOwn(periodNames,obj.interval)?obj.interval:'5m',
   choices:Array.isArray(obj.choices)?obj.choices.filter(validKey).slice(0,6):[],
   stars:Array.isArray(obj.stars)?obj.stars.filter(validKey):[],
   rules:Array.isArray(obj.rules)?obj.rules.filter(r=>r&&validKey(r.key)&&kinds.includes(r.kind)&&Number.isFinite(r.target)&&r.target>0):[]}
}
function save(key,patch){
 const value={...read(key),...patch}
 try{localStorage.setItem(key,JSON.stringify(value));memo.delete(key)}
 catch{memo.set(key,value)}
 window.dispatchEvent(new Event('tide-radar-change'))
}
function usePrefs(key){
 const [,refresh]=useState(0)
 useEffect(()=>{
   const change=()=>refresh(s=>s+1)
   window.addEventListener('tide-radar-change',change)
   window.addEventListener('storage',change)
   return()=>{window.removeEventListener('tide-radar-change',change);window.removeEventListener('storage',change)}
 },[])
 return [read(key),patch=>save(key,patch)]
}
function useRadar(snap,mode,request,params,enabled=true){
 const [result,setResult]=useState({}),[stamp,reload]=useState(0)
 const ref=useRef(request);ref.current=request
 const session=mode==='replay'?snap?.session?.id:null
 const token=JSON.stringify([scope(snap,mode),session,snap?.blind,params])
 const cursor=mode==='replay'?snap?.cursor:0
 useEffect(()=>{
   if(!enabled||cursor===undefined)return
   let active=true,timer
   async function poll(){
     try{
       const data=await ref.current('/api/radar',{...params,session})
       if(active)setResult({token,data,cursor})
     }catch(e){
       if(active)setResult({token,issue:e.message,cursor})
     }
     if(active&&mode==='live')timer=setTimeout(poll,4500)
   }
   poll()
   return()=>{active=false;clearTimeout(timer)}
 },[token,enabled,cursor,stamp])
 return [result.token===token?result.data:null,result.token===token?result.issue:null,()=>reload(i=>i+1),result.cursor===cursor]
}

// Monitor only enabled instruments on the visible account. One-shot rules are
// re-read just before firing so a completed or deleted alert is not repeated.
export function RadarMonitor({snap,mode,request,notify}){
 const key=scope(snap,mode),[prefs]=usePrefs(key)
 const active=prefs.rules.filter(x=>!x.done)
 const keys=[...new Set(active.map(x=>x.key))]
 const rulesVersion=active.map(r=>r.id).join(',')
 const [data,,,synced]=useRadar(snap,mode,request,{keys},!!snap&&snap.mode===mode&&keys.length>0)
 useEffect(()=>{
   if(!data||!synced||!active.length)return
   if(mode==='live'&&Date.now()-data.now>15000)return
   const original=read(key).rules, updated=finishRules(original,data.rows)
   const fired=updated.filter((r,i)=>r.done&&!original[i].done)
   if(!fired.length)return
   save(key,{rules:updated})
   notify(fired.slice(0,3).map(r=>'雷达提醒 · '+nameOf(r.key)+' '+signalNames[r.kind]+' '+num(r.observed,8,0)+unit(r.kind)).join('\n'))
 },[data,synced,key,rulesVersion])
 return null
}

function StarToggle({on,toggle,row}){
 return <button type="button" title={on?'移出自选':'加入自选'} aria-label={(on?'移出自选 ':'加入自选 ')+rowTitle(row)} aria-pressed={on}
   className={'rd-star '+(on?'rd-gold':'')} onClick={toggle}><Star size={15} fill={on?'currentColor':'none'}/></button>
}
function Badge({row}){
 return symbols.includes(row.symbol)?<Coin s={row.symbol} size={25}/>:<i className="rd-mono">{row.symbol.slice(0,2)}</i>
}
function Spark({row}){
 const a=row.series
 if(a.length<2)return <span className="muted">—</span>
 const low=Math.min(...a),diff=Math.max(...a)-low
 const points=a.map((v,i)=>[i/(a.length-1)*92,diff?27-24*(v-low)/diff:15].join(',')).join(' ')
 return <svg className={'rd-spark '+tone(a.at(-1)-a[0])} viewBox="0 0 92 30" aria-hidden="true">
  <polygon points={'0,30 '+points+' 92,30'} fill="currentColor" opacity=".09"/>
  <polyline points={points} stroke="currentColor" strokeWidth="1.5" fill="none"/></svg>
}

function AlarmManager({rows,selected,prefs,persist,close,notify}){
 const [target,edit]=useState(''),[key,pick]=useState(selected||rows[0]?.key||'')
 const [kind,choose]=useState('above'),[issue,warn]=useState('')
 const item=rows.find(r=>r.key===key)
 function store(next){persist({rules:next});warn('')}
 function add(e){
   e.preventDefault()
   if(!item||!(+target>0)||+target>1e12||!Number.isFinite(+target)){warn('请输入大于 0 的有效阈值');return}
   if(prefs.rules.some(r=>!r.done&&r.key===key&&r.kind===kind&&r.target===+target)){warn('相同提醒已在监测中');return}
   const active=prefs.rules.filter(r=>!r.done)
   if(active.length>=36){warn('最多同时监测 36 条提醒');return}
   const rule={key,target:+target,kind,id:Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)}
   store([rule,...active,...prefs.rules.filter(r=>r.done).slice(0,24)])
   edit('')
   notify('已添加雷达提醒 · '+nameOf(key))
 }
 return <Modal title="雷达提醒" onClose={close}>
   <form className="rd-form" onSubmit={add}>
    <label>交易对<select value={key} onChange={e=>{pick(e.target.value);choose('above');edit('')}}>
     {rows.map(r=><option value={r.key} key={r.key}>{rowTitle(r)}</option>)}
    </select></label>
    <label>触发条件<select value={kind} onChange={e=>{choose(e.target.value);edit('')}}>
     {kinds.filter(k=>k!=='funding'||item?.market==='perp').map(k=><option key={k} value={k}>{signalNames[k]}</option>)}
    </select></label>
    <label>阈值 · {unit(kind)}<input value={target} inputMode="decimal" placeholder={item?.fresh&&kind==='above'?String(item.price):'0.00'} required
     onChange={e=>{if(/^\d{0,13}(\.\d{0,10})?$/.test(e.target.value))edit(e.target.value)}}/></label>
    <button className="primary" disabled={!item}>添加提醒</button>
    {issue&&<div role="alert" className="down">{issue}</div>}
   </form>
   <p>按当前账户与模式保存。界面打开时监测，条件已满足会立即提醒一次。涨跌、量比使用已收盘的 K 线，量比为最近 5 分钟成交量除以前 20 根均量。</p>
   <div className="rd-alarm-list">{prefs.rules.map(rule=><div key={rule.id}>
    <div><strong>{nameOf(rule.key)}</strong> · {signalNames[rule.kind]} {rule.target}{unit(rule.kind)}
     <small>{rule.done?'已触发 · '+num(rule.observed,10,0)+unit(rule.kind):rows.some(r=>r.key===rule.key)?'等待触发':'当前场次无此行情'}</small></div>
    {rule.done&&<IconButton title="重新启用" disabled={prefs.rules.filter(r=>!r.done).length>=36||prefs.rules.some(r=>!r.done&&r.key===rule.key&&r.kind===rule.kind&&r.target===rule.target)} onClick={()=>store(prefs.rules.map(r=>r.id===rule.id?{...r,done:false}:r))}><RotateCcw size={14}/></IconButton>}
    <IconButton title="删除雷达提醒" onClick={()=>store(prefs.rules.filter(r=>r.id!==rule.id))}><Trash2 size={15}/></IconButton>
   </div>)}</div>
 </Modal>
}

function Segments({options,value,pick}){
 return <div className="rd-seg">{options.map(([key,label])=><button type="button" key={key} aria-pressed={value===key} onClick={()=>pick(key)}>{label}</button>)}</div>
}
function Breadth({rows,detail}){
 const active=rows.filter(r=>r.fresh),adv=active.filter(r=>r.change>0).length,dec=active.filter(r=>r.change<0).length
 const rated=active.filter(r=>r.change!=null).length
 const cards=[['涨跌幅最高','change',pct],['估算成交额最高','turnover',amount],['5 分钟量比最高','ratio',multiple]]
 return <div className="rd-overview">
  <div className="panel rd-split">
   <small><Activity size={15}/>市场宽度 · {rated} 对</small>
   <div><b className="up">{adv} 涨</b><span>{rated-adv-dec} 平</span><b className="down">{dec} 跌</b></div>
   <div className="rd-gauge"><i style={{width:adv/(rated||1)*100+'%'}}/><i style={{width:dec/(rated||1)*100+'%'}}/></div>
  </div>
  {cards.map(([title,key,fmt])=>{
    const r=sortRows(active.filter(r=>r[key]!=null),key,false)[0]
    return <button type="button" className="panel rd-leader" key={key} disabled={!r} onClick={()=>detail(r.key)}>
     <small>{title}<ArrowUpRight size={13}/></small>
     {r?<><b>{r.symbol}<small>{markets[r.market]}</small></b><div><strong className={key==='change'?tone(r.change):''}>{fmt(r[key])}</strong><Spark row={r}/></div></>:<span>数据不足</span>}
    </button>
  })}
 </div>
}

function DrawChart({bars,row,stamp,point,line,blind,anchor}){
 const [index,change]=useState(null)
 if(!bars.length)return <div className="rd-placeholder">暂缺已收盘的 K 线</div>
 const bottom=Math.min(...bars.map(r=>r[3])), top=Math.max(...bars.map(r=>r[2]))
 const pad=(top-bottom||top*.001)*.075, range=top-bottom+pad*2
 const volume=Math.max(1e-12,...bars.map(r=>r[5])), dx=600/bars.length
 const y=n=>5+((top+pad-n)/range)*186, x=i=>(i+.5)*dx
 const chosen=stamp==null?-1:bars.findIndex(b=>b[0]===stamp)
 const active=bars[chosen]||bars.at(-1)
 const time=ts=>blind?'T'+(ts>=anchor+1?'+':'')+Math.round((ts-anchor-1)/60000)+'m':new Date(ts).toLocaleString('sv-SE').slice(5,16)
 const shape=bars.map((r,i)=>x(i)+','+y(r[4])).join(' ')
 const pointAt=i=>{const k=Math.max(0,Math.min(i,bars.length-1));change(k);point(bars[k][0])}
 return <div className="rd-chartbox">
  <div className="rd-ohlc"><span>{time(active[0])}</span><span>开 {price(active[1])}</span><span>高 {price(active[2])}</span><span>低 {price(active[3])}</span><span className={tone(active[4]-active[1])}>收 {price(active[4])}</span><span>量 {compact(active[5])}</span></div>
  <div className="rd-chart">
   <svg viewBox="0 0 600 245" role="img" aria-label={rowTitle(row)+' '+translate('K 线图，方向键逐根查看')} preserveAspectRatio="none" tabIndex={0}
     onPointerLeave={()=>{point(null);change(null)}} onBlur={()=>point(null)}
     onPointerMove={e=>{const rect=e.currentTarget.getBoundingClientRect();pointAt(Math.floor((e.clientX-rect.left)*bars.length/rect.width))}}
     onKeyDown={e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();pointAt((index??(bars.length-1))+(e.key==='ArrowLeft'?-1:1))}}}>
     {[0,1,2,3,4].map(n=><line key={n} x1="0" x2="600" y1={5+n*46.5} y2={5+n*46.5} stroke="var(--line)" vectorEffect="non-scaling-stroke"/>)}
     {bars.map(([t,o,h,l,c,v],i)=>{
       const fill=c>=o?'var(--up)':'var(--down)'
       return <g key={t} fill={fill}>
         {!line&&<><line x1={x(i)} x2={x(i)} y1={y(h)} y2={y(l)} stroke={fill} vectorEffect="non-scaling-stroke"/>
         <rect x={i*dx+dx*.175} y={Math.min(y(o),y(c))} width={dx*.65} height={Math.max(1,Math.abs(y(o)-y(c)))}/></>}
         <rect opacity=".58" x={i*dx+dx*.175} y={244-42*v/volume} width={dx*.65} height={42*v/volume}/>
       </g>
     })}
     {line&&<><polygon points={'0,191 '+shape+' 600,191'} fill="var(--accent)" opacity=".06"/>
       <polyline points={shape} vectorEffect="non-scaling-stroke" fill="none" strokeWidth="1.6" stroke="var(--accent)"/></>}
     {chosen>=0&&<line x1={x(chosen)} x2={x(chosen)} y1="0" y2="245" stroke="var(--muted)" strokeDasharray="4 3"/>}
     <line x1="0" x2="600" y1={y(active[4])} y2={y(active[4])} stroke="var(--accent)" strokeDasharray="3 4"/>
   </svg>
   <aside><span>{price(top)}</span><b style={{top:y(active[4])/245*100+'%'}}>{price(active[4])}</b><span>{price(bottom)}</span></aside>
  </div>
  <div className="rd-x"><span>{time(bars[0][0])}</span><span>{time(bars.at(-1)[0])}</span></div>
 </div>
}

function MarketCharts({rows,prefs,persist,selection,snap,mode,request,openTrade,watch,star}){
 const [hover,cross]=useState(null),[big,maximise]=useState(false)
 const tickers=rows.map(r=>r.key)
 const {count,interval,candle,linked,depth}=prefs
 const choices=resolvePicks(prefs.choices.length?prefs.choices:defaultChoices,tickers,6)
 const picks=selection?[selection]:choices.slice(0,count)
 const [result,issue,refresh]=useRadar(snap,mode,request,{keys:picks,charts:picks,interval})
 useEffect(()=>{
   if(!big)return
   const escape=e=>{if(e.key==='Escape')maximise(false)}
   window.addEventListener('keydown',escape)
   return()=>window.removeEventListener('keydown',escape)
 },[big])
 function swap(idx,next){
   const list=choices.slice(),before=list.indexOf(next)
   if(before>=0)list[before]=list[idx]
   list[idx]=next;cross(null);persist({choices:list})
 }
 return <div className={'rd-screen'+(big?' rd-full':'')}>
  <div className="rd-row rd-chart-opts">
   {!selection&&<Segments value={count} pick={n=>persist({count:n})} options={[1,2,4,6].map(n=>[n,n+' 屏'])}/>}
   <Segments value={interval} pick={interval=>{cross(null);persist({interval})}} options={Object.entries(periodNames)}/>
   <select aria-label="显示根数" value={depth} onChange={e=>persist({depth:+e.target.value})}>{[30,60,120].map(n=><option value={n} key={n}>{n} 根</option>)}</select>
   <IconButton title={candle?'切换折线图':'切换 K 线图'} onClick={()=>persist({candle:!candle})}>{candle?<ChartNoAxesCombined size={17}/>:<CandlestickChart size={17}/>}</IconButton>
   {!selection&&<>
    <button className={'rd-ctl '+(linked?'rd-active':'')} aria-pressed={linked} onClick={()=>{cross(null);persist({linked:!linked})}}>{linked?<Link2 size={15}/>:<Link2Off size={15}/>}联动光标</button>
    <IconButton title={big?'退出全屏':'全屏看盘'} onClick={()=>maximise(!big)}>{big?<Minimize size={16}/>:<Maximize size={16}/>}</IconButton>
   </>}
   <IconButton title="刷新图表" onClick={refresh}><RefreshCw size={15}/></IconButton>
  </div>
  {issue&&<div className="down" role="alert">{issue}</div>}
  {!selection&&tickers.length<count&&<p className="muted">当前样本仅有 {tickers.length} 个可用交易对，已自动缩减屏数。</p>}
  <div className={'rd-tiles rd-count-'+picks.length}>{picks.map((key,i)=>{
    const row=result?.rows.find(r=>r.key===key)||rows.find(r=>r.key===key)
    if(!row)return null
    const bars=(result?.charts[key]||[]).slice(-depth)
    const dataTime=hover&&(linked||hover.key===key)?hover.stamp:null
    return <article className="panel rd-tile" key={key}>
      <div className="rd-row">
        <Badge row={row}/>
        {selection?<b>{rowTitle(row)}</b>:<select aria-label={'第 '+(i+1)+' 屏品种'} value={key} onChange={e=>swap(i,e.target.value)}>
          {rows.map(r=><option value={r.key} key={r.key}>{rowTitle(r)}</option>)}</select>}
        <StarToggle row={row} on={prefs.stars.includes(key)} toggle={()=>star(key)}/>
        <strong>{price(row.price)}</strong><b className={tone(row.change)}>{row.fresh?pct(row.change):'待更新'}</b>
        {watch&&<IconButton title={'设置提醒 '+nameOf(key)} onClick={()=>watch(key)}><BellPlus size={15}/></IconButton>}
        {row.tradable?<button type="button" className="rd-trade" onClick={()=>openTrade(row.market,row.symbol)}>模拟交易<ArrowUpRight size={13}/></button>:<small>仅看盘</small>}
      </div>
      {result?<DrawChart bars={bars} row={row} stamp={dataTime} point={stamp=>cross(stamp===null?null:{stamp,key})} line={!candle} blind={snap.blind} anchor={snap.anchor}/>:<div className="rd-placeholder">{issue?'无法读取行情':'正在获取图表…'}</div>}
      {bars.length>0&&!row.ready&&<div className="rd-warn">K 线暂未更新，仅展示历史数据。</div>}
    </article>
  })}</div>
  <small className="rd-note">仅使用已结束的 5 分钟 K 线。较长周期按现有数据聚合，首尾可能不足一个完整周期。{linked&&!selection?' 移动光标可查看同一时间各品种的价格。':''}</small>
 </div>
}
const columns=[['key','交易对'],['price','最新价 · USD'],['change','涨跌幅'],['move5','5 分钟'],['move15','15 分钟'],['move60','1 小时'],['ratio','量比'],['turnover','估算成交额'],['funding','小时资金费率']]
function Board({rows,prefs,star,watch,detail,order,setOrder,openTrade}){
 const [sort,asc]=order
 function toggle(k){setOrder([k,k===sort?!asc:k==='key'])}
 return <div className="rd-tablewrap"><table className="rd-tbl">
  <thead><tr>{columns.map(([key,title])=>{
   const Icon=sort!==key?ArrowDownUp:asc?ArrowUp:ArrowDown
   return <th key={key} aria-sort={sort===key?(asc?'ascending':'descending'):'none'}><button onClick={()=>toggle(key)}>{title}<Icon size={12}/></button></th>
  })}<th>近 3 小时</th><th>操作</th></tr></thead>
  <tbody>{rows.map(r=><tr key={r.key}>
   <td><div className="rd-row">
     <StarToggle row={r} on={prefs.stars.includes(r.key)} toggle={()=>star(r.key)}/>
     <button className="rd-pair" onClick={()=>detail(r.key)}><Badge row={r}/><span>{r.symbol}<small>{markets[r.market]} / USD</small></span></button>
   </div></td>
   <td><b>{price(r.price)}</b>{!r.fresh&&<small>{r.ts?'已过期':'待更新'}</small>}</td>
   {['change','move5','move15','move60'].map(k=><td key={k} className={tone(r[k])}>{pct(r[k])}</td>)}
   <td className={r.ratio>=2?'rd-gold':''}>{multiple(r.ratio)}</td>
   <td title={'成交量 '+compact(r.volume)+' '+r.symbol}>{amount(r.turnover)}<small>{compact(r.volume)} {r.symbol}</small></td>
   <td className={tone(r.funding)}>{rate(r.funding)}</td>
   <td><button title={'查看图表 '+nameOf(r.key)} onClick={()=>detail(r.key)}><Spark row={r}/></button></td>
   <td><div className="rd-row">
    <IconButton title={'设置提醒 '+nameOf(r.key)} onClick={()=>watch(r.key)}><BellPlus size={15}/></IconButton>
    {r.tradable?<button className="rd-trade" onClick={()=>openTrade(r.market,r.symbol)}>交易<ArrowUpRight size={12}/></button>:<button className="rd-trade rd-soft" onClick={()=>detail(r.key)}>看盘</button>}
   </div></td>
  </tr>)}</tbody>
 </table></div>
}
function Heat({rows,detail,metric}){
 return <div className="rd-heat">{rows.map(row=>{
    const v=row[metric],pctLevel=v==null?0:Math.round(Math.min(.52,.09+Math.abs(v)*.048)*100)
    return <button key={row.key} onClick={()=>detail(row.key)} style={{'--rd-color':v>0?'var(--up)':v<0?'var(--down)':'var(--muted)','--rd-level':pctLevel+'%'}}>
       <span>{row.symbol}<small>{markets[row.market]}</small></span>
       <strong>{pct(v)}</strong><small>{price(row.price)}</small>
    </button>
 })}</div>
}

export function Radar(props){
 return <Scanner {...props} key={scope(props.snap,props.mode)+'.'+props.snap?.session?.id+'.'+props.page}/>
}
function Scanner({page,snap,mode,request,notify,openTrade}){
 const replay=mode==='replay',multi=page==='screens',faves=page==='favorites'
 const storeKey=scope(snap,mode)
 const [prefs,persist]=usePrefs(storeKey)
 const [filter,market]=useState('all'),[search,find]=useState(''),[heat,showHeat]=useState(false)
 const [order,setOrder]=useState(['turnover',false]),[metric,changeMetric]=useState('change')
 const [detail,view]=useState(''),[alarm,ask]=useState(null)
 const [data,issue,reload]=useRadar(snap,mode,request,{})
 const rows=data?.rows||[]
 const candidates=rows.filter(r=>(!faves||prefs.stars.includes(r.key))&&(filter==='all'||r.market===filter))
 const selected=sortRows(candidates.filter(r=>(r.symbol+'/USD').includes(search.toUpperCase().trim())),...order)
 const active=rows.filter(r=>r.fresh).length
 const ready=rows.filter(r=>r.ready).length
 const short=rows.some(r=>r.window&&r.window<288)
 const pending=prefs.rules.filter(r=>!r.done).length
 function star(key){
    const on=prefs.stars.includes(key)
    persist({stars:on?prefs.stars.filter(x=>x!==key):[...prefs.stars,key]})
    notify(nameOf(key)+(on?' 已移出自选':' 已加入自选'))
 }
 const actions={star,prefs,persist,snap,mode,request,openTrade}
 const controls={...actions,rows}
 return <div className="rd">
   <div className="rd-row rd-head">
    <div className="rd-status"><Radio size={16}/><b>{replay?'回放行情':'Kraken · USD'}</b><span>{active} / {rows.length} 对{replay?' 可见':' 正常'}</span>
     {!replay&&data&&ready<rows.length&&<span>短周期数据 {ready} / {rows.length}</span>}</div>
    <div className="rd-row">
      <button className="rd-ctl" onClick={()=>ask('')} disabled={!rows.length}><Bell size={15}/>雷达提醒{pending>0&&<b>{pending}</b>}</button>
      <IconButton title="刷新雷达" onClick={reload}><RefreshCw size={15}/></IconButton>
    </div>
   </div>
   {memo.has(storeKey)&&<small className="rd-warn">本机存储不可用，本次偏好只在当前窗口生效。</small>}
   {issue?<div className="rd-empty panel" role="alert">{issue}<button className="rd-ctl" onClick={reload}>重试</button></div>
   :!data?<div className="rd-empty panel">正在读取雷达…</div>
   :multi?<MarketCharts {...controls} watch={ask}/>:
   <>
    <Breadth rows={candidates} detail={view}/>
    <div className="rd-main panel">
     <div className="rd-row rd-menu">
       <Segments options={[[ 'all','全部'],['spot','现货'],['perp','永续']]} value={filter} pick={market}/>
       <label className="rd-search"><Search size={15}/><input aria-label="搜索币种" value={search} onChange={e=>find(e.target.value)} placeholder="搜索币种"/>{search&&<button aria-label="清空搜索" onClick={()=>find('')}><X size={13}/></button>}</label>
       <div className="rd-switch">
        <button className={'rd-ctl '+(!heat?'rd-active':'')} aria-pressed={!heat} onClick={()=>showHeat(false)}><List size={15}/>排行</button>
        <button className={'rd-ctl '+(heat?'rd-active':'')} aria-pressed={heat} onClick={()=>showHeat(true)}><Grid2X2 size={14}/>热力图</button>
       </div>
     </div>
     <div className="rd-row rd-submenu">{heat?
       <Segments options={columns.slice(2,6)} value={metric} pick={changeMetric}/>:
       <Segments options={[['change','涨跌榜'],['turnover','成交额榜'],['volume','成交量榜'],['ratio','放量榜'],['move5','短时异动'],['funding','资金费率榜']]} value={order[0]} pick={key=>{
         if(key==='funding')market('perp')
         else if(order[0]==='funding')market('all')
         setOrder([key,key===order[0]?!order[1]:false])
       }}/>}
       <small>{!heat&&order[0]==='volume'?'按基础币数量 · ':''}{selected.length} 个交易对</small>
     </div>
     {!selected.length?<div className="rd-empty">{faves&&!prefs.stars.length?'还没有自选交易对。打开市场雷达，点币种旁的星标即可加入。':'当前筛选或回放场次下没有匹配的交易对'}</div>
      :heat?<Heat rows={selected} detail={view} metric={metric}/>:<Board {...actions} rows={selected} order={order} setOrder={setOrder} watch={ask} detail={view}/>}
    </div>
    <div className="rd-note">
     <p>{replay?(snap.session?.key?'仅展示当前练习可见的数据。':'离线回放使用样本内的行情。'):'公开行情分批加载，超过 15 秒的报价不参与排行或提醒。额外交易对仅供看盘。'}{replay&&'缺少历史资金费时显示横线。'}</p>
     <p>{short?'样本不足 24 小时，涨跌幅与成交额按可见区间计算。':'涨跌幅、估算成交额按过去 24 小时统计。'}量比使用最新已收盘 5 分钟成交量与此前 20 根均量的比值。短时异动按 5 分钟涨跌幅排序。</p>
    </div>
   </>}
   {detail&&<Modal title={nameOf(detail)} onClose={()=>view('')}><div className="rd-detail">
      <MarketCharts {...controls} selection={detail}/>
      <button className="rd-ctl" onClick={()=>{ask(detail);view('')}}><BellPlus size={15}/>设置雷达提醒</button>
   </div></Modal>}
   {alarm!==null&&<AlarmManager {...controls} notify={notify} selected={alarm} close={()=>ask(null)}/>}
 </div>
}

export default Radar
