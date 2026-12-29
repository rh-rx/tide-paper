import {Mood} from './Coach'
import React,{useState,useEffect} from 'react'
import {Wallet,ArrowUpRight,ChevronDown,ArrowDownRight,Info,Calculator,ShieldCheck,Inbox,NotebookPen,ChartCandlestick} from 'lucide-react'
import {num,qty,digits,price,money,pct,signed,tone,sides,markets,direction,Coin,Modal,Field,Pair,IconButton,fresh,formatRate,DEFAULT_SETTINGS} from './common'
import {PlanEditor, FillDialog, displayTime} from './Journal'

import {preview,impact,sizeForRisk} from './risk.mjs'

function costs(account,market,locked){
 const settings=account.settings??DEFAULT_SETTINGS
 return {
   rate:locked?.feeRate??(market==='perp'?settings.perpFee:settings.spotFee),
   slippage:locked?.slippage??settings.slippage
 }
}
function marketPrice(q,buy,slippage){
 return buy?q.ask*(1+slippage):q.bid*(1-slippage)
}

const orderTypes={market:'市价',limit:'限价',stop:'条件市价',stopLimit:'条件限价'}
const text=v=>v==null?'':String(v)
function initialProtection(p={}){
 return {tp:text(p.tp),sl:text(p.sl),slLimit:text(p.slLimit),trailing:p.trailing?String(+(p.trailing*100).toFixed(6)):'',
   tp1:text(p.tp1),tp1Pct:text(p.tp1Pct??50)}
}
function protectionParams(v){
 return {tp:v.tp,sl:v.sl,slLimit:v.slLimit||null,trailing:v.trailing?+v.trailing/100:null,
   tp1:v.tp1||null,tp1Pct:v.tp1?+v.tp1Pct:null}
}
function Protection({value,change,triggered=false}){
 const field=(id,label,unit='USD')=><Field label={label} unit={unit} value={value[id]} onChange={v=>change(prev=>({...prev,[id]:v}))} placeholder="选填"/>
 return <div className="protection">
   {field('tp','止盈价')}{field('sl','止损价')}
   <details className="or-extra" open={!!(value.slLimit||value.trailing||value.tp1)||undefined}>
    <summary>移动止损 · 分批止盈 · 止损限价</summary>
    {field('trailing','移动回撤','%')}
    {field('tp1','首批止盈价')}{value.tp1&&field('tp1Pct','首批平仓比例','%')}
    {field('slLimit','止损限价')}
    <small>首批按指定比例平仓，余仓使用止盈价。止损限价需先填止损价，跳空可能无法成交。{triggered?'原止损已触发。':''}</small>
   </details>
 </div>
}
function Slide({percent,onChange,part=false}){
 return <div className="slidewrap">
  <input type="range" min={part?1:0} max="100" aria-label={part?'平仓比例':'下单比例'} value={Math.round(percent)} style={{'--fill':percent+'%'}} onChange={e=>onChange(+e.target.value)}/>
  <div className="stops">{[part?1:0,25,50,75,100].map(p=><button type="button" key={p} className={p===Math.round(percent)?'on':''} onClick={()=>onChange(p)}>{p}%</button>)}</div>
 </div>
}
function Leverage({value,onSet,onClose}){
 const [draft,set]=useState(value)
 return <Modal title="调整合约杠杆" onClose={onClose}>
  <div className="levnumber"><b>{draft}</b> ×</div>
  <div className="levchoices">{[1,2,5,10,20,50,100].map(n=><button key={n} onClick={()=>set(n)} className={n===draft?'active':''}>{n}×</button>)}</div>
  <input type="range" min="1" max="100" aria-label="杠杆倍数" value={draft} style={{'--fill':draft+'%'}} onChange={e=>set(+e.target.value)}/>
  <p>只影响后续模拟委托。逐仓独立计算保证金，全仓共享可用资金。杠杆越高，价格越容易触及强平线。</p>
  <button className="primary" onClick={()=>{onSet(draft);onClose()}}>确认 {draft}×</button>
 </Modal>
}
export function Trade({symbol:s,market,account:a,q,stale,submit,busy,selection,showHelp,snap,showRisk,pause}){
 const perp=market==='perp'
 const [mood,feel]=useState('')
 const [buy,changeSide]=useState(true)
 const [type,changeType]=useState('market')
 const [amount,setAmount]=useState(''),[limit,setLimit]=useState(''),[trigger,setTrigger]=useState('')
 const [lev,setLev]=useState(1),[levOpen,showLev]=useState(false)
 const [marginMode,mode]=useState('isolated')
 const [protect,toggle]=useState(false),[fields,update]=useState(()=>initialProtection())
 const [plan,setPlan]=useState(null),[planning,openPlan]=useState(false)
 const [budget,changeBudget]=useState(''),[problem,report]=useState('')
 const [spotLevels,spotChange]=useState({sl:'',tp:''})
 const side=perp?(buy?'long':'short'):(buy?'buy':'sell')
 const sell=side==='sell', limitOrder=type==='limit'||type==='stopLimit',conditional=type.startsWith('stop')
 const available=sell?a.positions.find(p=>p.market==='spot'&&p.symbol===s)?.available||0:a.cash
 const {rate:taker,slippage}=costs(a,market)
 const model=a.execution||{},risk=a.risk||{},cfg=risk.config||{}
 const maker=model[market+'Maker']??taker
 const passive=limitOrder&&!conditional&&+limit>0&&(buy?q.ask>+limit:q.bid<+limit)
 const rate=passive?maker:taker
 const reserve=limitOrder&&(conditional||model.latencyMs||(!passive&&model.partial))?Math.max(maker,taker):rate
 const max=sell?available:Math.floor(available*100/(1+reserve*lev)*(1+Number.EPSILON))/100
 const percent=max?Math.min(100,+amount/max*100)||0:0
 const levels=perp?fields:spotLevels
 const stop=protect?+levels.sl:0,target=protect?+levels.tp:0
 const input={q,model,base:slippage,lev,buy,sell,rate,exitRate:taker,limit:limitOrder?+limit:0,
   trigger:conditional?+trigger:0,sl:stop,tp:target,tp1:perp&&protect?+fields.tp1:0,
   fraction:+fields.tp1Pct/100,marginMode,equity:a.equity,cash:a.cash,positions:a.positions,symbol:s}
 const est=preview(input,+amount)
 const {entry:px,quantity:estimated,notional,fee,liq,distance}=est
 const sign=buy?1:-1
 const atRisk=perp&&!conditional&&!passive&&+amount>0&&distance!=null&&distance<=0
 const estimateReady=!stale&&(!conditional||+trigger>0)&&(!limitOrder||+limit>0)
 const defaultBudget=(plan?.maxLoss??Math.max(0,a.equity*(cfg.budgetPct||1)/100)).toFixed(2)
 const high=perp&&lev>=(cfg.warnLeverage||10)
 const locked=!sell&&risk.locked
 function setPct(p){
   const n=p===100?max:Math.floor(max*p/100*(sell?1e10:100))/(sell?1e10:100)
   setAmount(n>0?String(n):'')
 }
 function chooseType(t,p){
   changeType(t);report('')
   if(t==='limit'||t==='stopLimit')setLimit(p?String(+p.toFixed(digits(s))):'')
 }
 useEffect(()=>{if(selection?.p)chooseType('limit',selection.p)},[selection])
 function switchSide(next){
  if(next===buy)return
  setAmount('');setTrigger('');update(initialProtection());spotChange({sl:'',tp:''});setPlan(null);report('');changeBudget('');changeSide(next)
 }
 function calculate(){
   const n=estimateReady?sizeForRisk(input,+(budget||defaultBudget),max):0
   if(!n){report('请检查入场价、止损方向、可用余额和预算。');return}
   setAmount(n.toFixed(2));report('')
 }
 async function place(e){
   e.preventDefault()
   const request={action:'order',mood,symbol:s,market,type,side,amount:+amount,leverage:lev,
     ...(limitOrder?{price:+limit}:{}),...(conditional?{triggerPrice:+trigger}:{}),
     ...(perp?{marginMode,...(protect?protectionParams(fields):{})}:{}),...(!sell&&plan?{plan}:{})}
   if(await submit(request)){
     feel('')
     setAmount('');setTrigger('');update(initialProtection());setPlan(null);changeBudget('');report('');spotChange({sl:'',tp:''})
   }
 }
 if(snap?.closed)return <section className="trade panel">
   <div className="ptitle"><h3>本场已结束</h3><NotebookPen size={16}/></div>
   <div className="j-summary">
    <span>期末权益 · USD</span><b>{num(a.equity)}</b>
    <Pair name="净收益"><span className={tone(a.equity-a.settings.capital)}>{signed(a.equity-a.settings.capital)}</span></Pair>
    <Pair name="累计手续费">{num(a.fees,4,2)} USD</Pair>
    <Pair name="未平持仓">{a.positions.length} 笔</Pair>
    <Pair name="剩余委托">{a.orders.length} 笔</Pair>
    <p>账户已冻结，未平仓按最后报价估值。前往「资产分析 → 交易复盘」查看交易计划和实际成交。</p>
   </div>
 </section>
 return <section className={'trade panel '+(buy?'long':'short')}>
   <div className="ptitle"><h3>{perp?'合约下单':'现货下单'}</h3>{perp?
    <div className="or-leverage">
      <select value={marginMode} aria-label="保证金模式" onChange={e=>mode(e.target.value)}><option value="isolated">逐仓</option><option value="cross">全仓</option></select>
      <button type="button" className="lev" aria-label={'调整杠杆，当前 '+lev+' 倍'} onClick={()=>{pause();showLev(true)}}>{lev}× <ChevronDown size={14}/></button>
    </div>:<IconButton title="模拟交易规则" onClick={showHelp}><Info size={16}/></IconButton>}</div>
   <form onSubmit={place} autoComplete="off">
    <div className="sidebtns"><button type="button" className={buy?'buyactive':''} onClick={()=>switchSide(true)}><ArrowUpRight size={17}/>{perp?'做多':'买入'}</button>
    <button type="button" className={!buy?'sellactive':''} onClick={()=>switchSide(false)}><ArrowDownRight size={17}/>{perp?'做空':'卖出'}</button></div>
    <div className="types or-types">{Object.entries(orderTypes).map(([id,name])=><button type="button" key={id} className={type===id?'on':''} onClick={()=>chooseType(id,q.last)}>{name}</button>)}</div>
    <div className="balance"><span><Wallet size={14}/>可用</span><b>{sell?qty(available)+' '+s:num(available)+' USD'}</b></div>
    {conditional&&<><Field label="触发价" value={trigger} onChange={setTrigger} unit="USD"/><small className="or-note">{trigger&&q.last?(perp?'标记价':'最新价')+(+trigger>=(q.mark||q.last)?' ≥ ':' ≤ ')+price(+trigger,s)+' 时提交'+(limitOrder?'限价':'市价')+'单':'根据触发价与当前价的位置自动判定方向。'}</small></>}
    {limitOrder?<Field label="委托价" value={limit} onChange={setLimit} unit="USD" extra={<button type="button" className="takeprice" onClick={()=>setLimit(String(q.last||''))}>最新</button>}/>:
    <div className="field marketfield"><span>预估成交价</span><b>{!estimateReady?'等待报价':'≈ '+price(px,s)}</b><b>USD</b></div>}
    <Field label={sell?'卖出数量':perp?'保证金':'买入金额'} value={amount} onChange={setAmount} unit={sell?s:'USD'}/>
    <Slide percent={percent} onChange={setPct}/>
    {!sell&&<div className="j-plan-line">
      <label className="check"><input type="checkbox" checked={protect} onChange={e=>toggle(e.target.checked)}/>{perp?'止盈止损':'风险测算'}</label>
      <button type="button" aria-label="交易计划" onClick={()=>{pause();openPlan(true)}} className={plan?'ready':''}><NotebookPen size={14}/>{plan?'已填计划':'交易计划'}</button>
    </div>}
    {!sell&&protect&&<>
      {perp?<Protection value={fields} change={update}/>:<div className="protection">
       <Field label="参考止损价" value={spotLevels.sl} onChange={sl=>spotChange({...spotLevels,sl})} unit="USD"/>
       <Field label="参考目标价" value={spotLevels.tp} onChange={tp=>spotChange({...spotLevels,tp})} unit="USD"/>
       <small>现货参考价仅用于测算，不自动卖出。</small></div>}
      <Field label="亏损预算" value={budget} onChange={changeBudget} unit="USD" placeholder={defaultBudget}/>
      <button className="or-size" type="button" onClick={calculate}><Calculator size={14}/>按预算反算{perp?'保证金':'买入金额'}</button>
      {problem&&<small role="alert" className="warning">{problem}</small>}
    </>}
    <div className="estimates">
      {perp&&<Pair name="仓位价值">{num(notional)} USD</Pair>}
      <Pair name={sell?'预计到账':perp?'合约数量':'预计买入'}>{sell?num(notional-fee)+' USD':(px>0?qty(estimated):'—')+' '+s}</Pair>
      <Pair name={'预估 '+(passive?'Maker':'Taker')+' '+formatRate(rate)}>{num(fee,6,2)} USD</Pair>
      {perp&&<Pair name="强平价 / 距离">{px>0&&+amount>0&&liq>0?price(liq,s)+' / '+num(distance,1)+'%':'—'}</Pair>}
      {protect&&!sell&&<>
       <Pair name="预计亏损 / 占权益"><span className="down">{est.loss?money(est.loss)+' / '+num(est.risk)+'%':'—'}</span></Pair>
       <Pair name="目标净收益 / 盈亏比"><span className={tone(est.profit)}>{est.profit!=null?money(est.profit):'—'}　{est.ratio?num(est.ratio)+' : 1':'—'}</span></Pair>
       <small className="or-note">按当前价差、滑点及双边费用估算，不含资金费。跳空、延迟和未成交可能使实际亏损超出预算。</small>
      </>}
    </div>
    {perp&&marginMode==='cross'&&<small className="or-note">全仓共享可用资金，其他仓位盈亏也会影响实际强平价。</small>}
    {high&&<div className="or-alert" role="alert">当前杠杆 {lev}×，已达到高杠杆提醒线。</div>}
    {est.loss>+(budget||defaultBudget)&&!sell&&<div className="or-alert">估算亏损超过本次预算</div>}
    {perp&&stop>0&&liq>0&&sign*(stop-liq)<=0&&amount&&<div className="or-alert">可能先强平再触及止损</div>}
    {atRisk&&<div className="or-alert">按当前标记价，成交后将立即强平</div>}
    {locked&&<div className="or-alert">{risk.message} · 约 {risk.minutesLeft} 分钟</div>}
    <Mood value={mood} onChange={feel}/>
    <button disabled={busy||stale||locked||!estimateReady||atRisk} type="submit" className="submit">{stale?'等待有效报价':locked?'暂停新增仓位':sides[side]+' '+s}</button>
    <div className="or-footer"><span>仅模拟 · 连亏 {risk.streak||0} 笔</span><button type="button" onClick={showRisk}><ShieldCheck size={13}/>风控设置</button></div>
   </form>
   {levOpen&&<Leverage value={lev} onClose={()=>showLev(false)} onSet={setLev}/>}
   {planning&&<PlanEditor initial={plan} symbol={s} side={side} onSave={setPlan} onClose={()=>openPlan(false)}/>}
 </section>
}

function PositionDialog({position:p,snap,kind,onClose,submit,busy}){
 const [mood,feel]=useState('')
 const [percent,setPct]=useState(100),[fields,update]=useState(()=>initialProtection(p))
 const adjust=kind==='protect',spot=p.market==='spot'
 const text=adjust?'设置止盈止损':spot?'卖出现货':'平仓'
 const {rate,slippage}=costs(snap.account,p.market,spot?null:p)
 const quote=snap.quotes[p.market+':'+p.symbol]
 const closeQty=p.qty*percent/100
 const execution=spot?snap.account.execution:{...snap.account.execution,dynamic:!!p.dynamic}
 const fee=fresh(quote,snap.now)?marketPrice(quote,p.side==='short',impact(quote,closeQty,execution||{},slippage))*closeQty*rate:null
 async function confirm(){
  if(await submit({action:kind,id:p.id,...(adjust?protectionParams(fields):{percent,mood})}))onClose()
 }
 return <Modal title={text+' · '+p.symbol+'/USD'} onClose={onClose}>
 <div className="posinfo"><Pair name={spot?'持仓均价':'开仓均价'}>{price(p.entry,p.symbol)} USD</Pair>
 <Pair name={spot?'最新价':'标记价'}>{price(p.mark,p.symbol)} USD</Pair>
 <Pair name="未实现盈亏"><span className={tone(p.pnl)}>{signed(p.pnl)} USD</span></Pair></div>
 {adjust?<><Protection value={fields} change={update} triggered={p.slTriggered}/><p>留空即可移除对应条件。止损默认按市价模拟成交。</p></>:
 <><Pair name={spot?'卖出比例':'平仓比例'}>{percent}%</Pair><Slide percent={percent} onChange={setPct} part/>
 <Pair name={'预计手续费 ('+formatRate(rate)+')'}>{fee===null?'等待有效报价':num(fee,6,2)+' USD'}</Pair>
 <p>将按市价{spot?'卖出':'平仓'} {qty(closeQty)} {p.symbol}。{spot?'使用当前设置':'沿用开仓委托锁定的费率和滑点'}，基础滑点 {formatRate(slippage)}。实际费用以成交时的模拟报价为准。</p></>}
 {!adjust&&<Mood value={mood} onChange={feel}/>}
 <button disabled={busy} className="primary" onClick={confirm}>{adjust?'保存设置':'确认'+text}</button></Modal>
}

function Instrument({p,jump}){
 return <button className="instrument" onClick={()=>jump(p)}><Coin s={p.symbol} size={20}/>{p.symbol}/USD <i className="tag">{markets[p.market]}</i></button>
}
const tabNames={positions:'当前持仓',orders:'当前委托',history:'成交记录'}
export function Ledger({snap,tab,setTab,submit,busy,jump}){
 const a=snap.account
 const [edit,setEdit]=useState(null),[limit,more]=useState(40)
 const [fill,inspect]=useState(null)
 const p=a.positions.find(x=>x.id===edit?.id)
 const rows=a[tab]
 const titles={positions:['交易对','方向','持仓数量','持仓均价','最新 / 标记价','保证金 (USD)','预估强平价','未实现盈亏 (USD)','操作'],
 orders:['交易对','委托时间','方向','委托 / 触发价','剩余量 / 进度','冻结 (USD)','止盈 / 止损','操作'],
 history:['交易对','成交时间','操作','成交价 (USD)','数量','手续费 (USD)','净变动 (USD)','成交依据']}
 return <section className="ledger panel">
  <div className="tabline"><div>{Object.keys(tabNames).map(k=><button key={k} className={tab===k?'on':''} onClick={()=>setTab(k)}>
   {tabNames[k]}{k!=='history'&&<small>{a[k].length}</small>}</button>)}</div>
   <div className="total"><span>可用余额 <b>{money(a.cash)}</b></span><span>未实现盈亏 <b className={tone(a.unrealized)}>{signed(a.unrealized)} USD</b></span></div>
  </div>
  <div className="tablewrap"><table><thead><tr>{titles[tab].map(t=><th key={t}>{t}</th>)}</tr></thead>
   <tbody>{rows.slice(0,limit).map(x=>{
    const s=x.symbol,spot=x.market==='spot',side=<span className={direction(x.side)}>{tab==='positions'&&spot?'持有':sides[x.side]}{!spot&&' '+x.leverage+'×'}{!spot&&tab!=='history'&&<small className="or-meta">{x.marginMode==='cross'?'全仓':'逐仓'}</small>}</span>
    const locked=tab==='orders'||(tab==='positions'&&!spot)
    const {rate,slippage}=costs(a,x.market,x)
    return <tr key={x.id} title={locked?'下单时已锁定手续费率 '+formatRate(rate)+'，滑点 '+formatRate(slippage):undefined}><td><Instrument p={x} jump={jump}/></td>
     {tab==='positions'?<>
       <td>{side}{x.slTriggered&&<small className="or-meta warning">止损已触发 · 等待限价</small>}{x.trailStop>0&&<small className="or-meta">移动止损 {price(x.trailStop,s)}</small>}{x.tp1>0&&<small className="or-meta">首批 {price(x.tp1,s)}</small>}</td><td>{qty(x.qty)}</td><td>{price(x.entry,s)}</td><td>{price(x.mark,s)}{!fresh(snap.quotes[x.market+':'+s],snap.now)&&<em className="warning"> 已过期</em>}</td>
       <td>{spot?'—':num(x.margin)}</td><td>{x.liq>0?price(x.liq,s):'—'}</td>
       <td className={tone(x.pnl)}>{signed(x.pnl)} ({pct(x.roe)})</td>
       <td>{!spot&&<button disabled={snap.closed} className="act" title="调整止盈止损" onClick={()=>setEdit({id:x.id,kind:'protect'})}>{x.tp||x.sl?(x.tp?price(x.tp,s):'—')+' / '+(x.sl?price(x.sl,s):'—'):'止盈止损'}</button>}
       <button disabled={snap.closed} className="act" onClick={()=>setEdit({id:x.id,kind:'close'})}>{snap.closed?'已冻结':spot?'卖出':'平仓'}</button></td>
     </>:tab==='orders'?<>
       <td>{displayTime(snap,x.ts)}</td><td>{side}{x.reduceId&&<small className="or-meta">减仓</small>}</td><td>{orderTypes[x.type]||'限价'} {x.price?price(x.price,s):''}
         {x.triggerPrice>0&&<small className="or-meta">{x.triggered?'已触发':x.triggerAbove?'≥':'≤'} {price(x.triggerPrice,s)}</small>}
         {x.readyAt>snap.now&&<small className="or-meta">延迟中</small>}</td><td>{qty(x.qty)}
         <small className="or-meta">已成交 {num(x.filledPct||0,1)}%{x.queueAhead>0?' · 前方 '+qty(x.queueAhead):''}</small></td><td>{x.side==='sell'?qty(x.qty)+' '+s:num(x.reserved)}</td>
       <td>{x.tp?price(x.tp,s):'—'} / {x.sl?price(x.sl,s):'—'}</td><td><button className="act" disabled={busy} onClick={()=>submit({action:'cancel',id:x.id})}>撤单</button></td>
     </>:<>
       <td>{displayTime(snap,x.ts)}</td><td>{x.reason}{x.role&&<small className="or-meta">{x.role==='maker'?'Maker':'Taker'}</small>}</td><td>{price(x.price,s)}</td><td>{qty(x.qty)}</td><td>{num(x.fee,6,2)}</td><td className={tone(x.pnl)}>{signed(x.pnl,4)}</td>
       <td><button className={'act j-evidence'+(x.ambiguous?' uncertain':'')} onClick={()=>inspect(x)}>
         <ChartCandlestick size={14}/>{x.ambiguous?'顺序不确定':'成交详情'}</button></td>
     </>}
    </tr>
   })}</tbody></table>
   </div>
   {!rows.length&&<div className="empty"><Inbox strokeWidth={1.4} size={30}/>{{positions:'暂无持仓',history:'暂无成交记录',orders:'暂无未成交委托'}[tab]}</div>}
   {rows.length>limit&&<button className="more" onClick={()=>more(limit+50)}>显示更多</button>}
   {p&&!snap.closed&&<PositionDialog key={p.id} position={p} snap={snap} kind={edit.kind} onClose={()=>setEdit(null)} submit={submit} busy={busy}/>}
   {fill&&<FillDialog snap={snap} fill={fill} onClose={()=>inspect(null)}/>}
 </section>
}
