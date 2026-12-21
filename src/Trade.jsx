import React,{useState,useEffect} from 'react'
import {Wallet,ArrowUpRight,ChevronDown,ArrowDownRight,Info,Inbox} from 'lucide-react'
import {num,qty,digits,price,money,pct,signed,tone,sides,markets,direction,stamp,Coin,Modal,Field,Pair,IconButton,fresh} from './common'

function Protection({tp,sl,setTP,setSL}){
 return <div className="protection">
   <Field label="止盈价" unit="USD" value={tp} onChange={setTP} placeholder="选填"/>
   <Field label="止损价" unit="USD" value={sl} onChange={setSL} placeholder="选填"/>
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
 return <Modal title="调整逐仓杠杆" onClose={onClose}>
  <div className="levnumber"><b>{draft}</b> ×</div>
  <div className="levchoices">{[1,2,5,10,20,50,100].map(n=><button key={n} onClick={()=>set(n)} className={n===draft?'active':''}>{n}×</button>)}</div>
  <input type="range" min="1" max="100" aria-label="杠杆倍数" value={draft} style={{'--fill':draft+'%'}} onChange={e=>set(+e.target.value)}/>
  <p>只影响下一笔模拟订单。每个合约仓位独立计算保证金，倍数越高，价格越容易触及强平线。</p>
  <button className="primary" onClick={()=>{onSet(draft);onClose()}}>确认 {draft}×</button>
 </Modal>
}
export function Trade({symbol:s,market,account:a,q,stale,submit,busy,selection,showHelp}){
 const perp=market==='perp'
 const [buy,changeSide]=useState(true)
 const [type,changeType]=useState('market')
 const [amount,setAmount]=useState(''),[limit,setLimit]=useState('')
 const [lev,setLev]=useState(1),[levOpen,showLev]=useState(false)
 const [protect,toggle]=useState(false),[tp,setTP]=useState(''),[sl,setSL]=useState('')
 const side=perp?(buy?'long':'short'):(buy?'buy':'sell')
 const sell=side==='sell', limitOrder=type==='limit'
 const available=sell?a.positions.find(p=>p.market==='spot'&&p.symbol===s)?.available||0:a.cash
 const rate=perp?.0005:.001
 const max=sell?available:Math.floor(available/(1+rate*lev)*100)/100
 const percent=max?Math.min(100,+amount/max*100)||0:0
 const px=limitOrder?+limit:stale?0:(buy?q.ask*1.0001:q.bid*.9999)
 const notional=+amount*(sell?px:lev)
 const estimated=sell?+amount:notional/px
 const fee=notional*rate
 const liq=px*(1-(buy?1:-1)/lev)/(1-(buy?1:-1)*.0055)
 function setPct(p){
   const n=p===100?max:Math.floor(max*p/100*(sell?1e10:100))/(sell?1e10:100)
   setAmount(n>0?String(n):'')
 }
 function setLimitOrder(p){
    changeType('limit');setLimit(p?String(+p.toFixed(digits(s))):'')
 }
 useEffect(()=>{if(selection?.p)setLimitOrder(selection.p)},[selection])
 function switchSide(next){
  if(next===buy)return
  setAmount('');setTP('');setSL('');changeSide(next)
 }
 async function place(e){
   e.preventDefault()
   const ok=await submit({action:'order',symbol:s,market,type,side,amount:+amount,leverage:lev,
     ...(limitOrder?{price:+limit}:{}),...(perp&&protect?{tp,sl}:{})})
   if(ok){setAmount('');setTP('');setSL('')}
 }
 return <section className={'trade panel '+(buy?'long':'short')}>
   <div className="ptitle"><h3>{perp?'合约下单':'现货下单'}</h3>{perp?
    <button type="button" className="lev" aria-label={'调整杠杆，当前逐仓 '+lev+' 倍'} title="调整杠杆" onClick={()=>showLev(true)}>逐仓 · {lev}× <ChevronDown size={14}/></button>:
    <IconButton title="模拟交易规则" onClick={showHelp}><Info size={16}/></IconButton>}</div>
   <form onSubmit={place} autoComplete="off">
    <div className="sidebtns"><button type="button" className={buy?'buyactive':''} onClick={()=>switchSide(true)}><ArrowUpRight size={17}/>{perp?'做多':'买入'}</button>
    <button type="button" className={buy?'':'sellactive'} onClick={()=>switchSide(false)}><ArrowDownRight size={17}/>{perp?'做空':'卖出'}</button></div>
    <div className="types"><button className={!limitOrder?'on':''} type="button" onClick={()=>changeType('market')}>市价</button>
    <button className={limitOrder?'on':''} type="button" onClick={()=>setLimitOrder(q.last)}>限价</button></div>
    <div className="balance"><span><Wallet size={14}/>可用</span><b>{sell?qty(available)+' '+s:num(available)+' USD'}</b></div>
    {limitOrder?<Field label="委托价" value={limit} onChange={setLimit} unit="USD" extra={<button type="button" className="takeprice" onClick={()=>setLimitOrder(q.last)}>最新</button>}/>:
    <div className="field marketfield"><span>市场价</span><b>{stale?'等待报价':'≈ '+price(px,s)}</b><b>USD</b></div>}
    <Field label={sell?'卖出数量':perp?'保证金':'买入金额'} value={amount} onChange={setAmount} unit={sell?s:'USD'}/>
    <Slide percent={percent} onChange={setPct}/>
    {perp&&<><label className="check"><input type="checkbox" checked={protect} onChange={e=>toggle(e.target.checked)}/>止盈止损</label>
    {protect&&<Protection {...{tp,sl,setTP,setSL}}/>}</>}
    <div className="estimates">
      {perp&&<Pair name="仓位价值">{num(notional)} USD</Pair>}
      <Pair name={sell?'预计到账':perp?'合约数量':'预计买入'}>{sell?num(notional-fee)+' USD':(px>0?qty(estimated):'—')+' '+s}</Pair>
      <Pair name={'手续费 ('+(perp?'0.05':'0.1')+'%)'}>{num(fee,4,2)} USD</Pair>
      {perp&&<Pair name="预估强平价">{px>0&&+amount>0&&liq>0?price(liq,s)+' USD':'—'}</Pair>}
    </div>
    <button disabled={busy||stale} type="submit" className="submit">{stale?'等待有效报价':sides[side]+' '+s}</button>
    <div className="safety">仅模拟成交，不涉及真实资金</div>
   </form>
   {levOpen&&<Leverage value={lev} onClose={()=>showLev(false)} onSet={setLev}/>}
 </section>
}

function PositionDialog({position:p,kind,onClose,submit,busy}){
 const [percent,setPct]=useState(100),[tp,setTP]=useState(p.tp?String(p.tp):''),[sl,setSL]=useState(p.sl?String(p.sl):'')
 const adjust=kind==='protect',spot=p.market==='spot'
 const text=adjust?'设置止盈止损':spot?'卖出现货':'平仓'
 async function confirm(){
  if(await submit({action:kind,id:p.id,...(adjust?{tp,sl}:{percent})}))onClose()
 }
 return <Modal title={text+' · '+p.symbol+'/USD'} onClose={onClose}>
 <div className="posinfo"><Pair name={spot?'持仓均价':'开仓均价'}>{price(p.entry,p.symbol)} USD</Pair>
 <Pair name={spot?'最新价':'标记价'}>{price(p.mark,p.symbol)} USD</Pair>
 <Pair name="未实现盈亏"><span className={tone(p.pnl)}>{signed(p.pnl)} USD</span></Pair></div>
 {adjust?<><Protection {...{tp,sl,setTP,setSL}}/><p>触及标记价时按市价平掉该仓位。留空即可移除对应条件。</p></>:
 <><Pair name={spot?'卖出比例':'平仓比例'}>{percent}%</Pair><Slide percent={percent} onChange={setPct} part/>
 <p>将按市价{spot?'卖出':'平仓'} {qty(p.qty*percent/100)} {p.symbol}，实际价格以成交时的模拟报价为准。</p></>}
 <button disabled={busy} className="primary" onClick={confirm}>{adjust?'保存设置':'确认'+text}</button></Modal>
}

function Instrument({p,jump}){
 return <button className="instrument" onClick={()=>jump(p)}><Coin s={p.symbol} size={20}/>{p.symbol}/USD <i className="tag">{markets[p.market]}</i></button>
}
const tabNames={positions:'当前持仓',orders:'当前委托',history:'成交记录'}
export function Ledger({snap,tab,setTab,submit,busy,jump}){
 const a=snap.account
 const [edit,setEdit]=useState(null),[limit,more]=useState(40)
 const p=a.positions.find(x=>x.id===edit?.id)
 const rows=a[tab]
 const titles={positions:['交易对','方向','持仓数量','持仓均价','最新 / 标记价','保证金 (USD)','预估强平价','未实现盈亏 (USD)','操作'],
 orders:['交易对','委托时间','方向','限价 (USD)','预估数量','冻结 (USD)','止盈 / 止损','操作'],
 history:['交易对','成交时间','操作','成交价 (USD)','数量','手续费 (USD)','净变动 (USD)']}
 return <section className="ledger panel">
  <div className="tabline"><div>{Object.keys(tabNames).map(k=><button key={k} className={tab===k?'on':''} onClick={()=>setTab(k)}>
   {tabNames[k]}{k!=='history'&&<small>{a[k].length}</small>}</button>)}</div>
   <div className="total"><span>可用余额 <b>{money(a.cash)}</b></span><span>未实现盈亏 <b className={tone(a.unrealized)}>{signed(a.unrealized)} USD</b></span></div>
  </div>
  <div className="tablewrap"><table><thead><tr>{titles[tab].map(t=><th key={t}>{t}</th>)}</tr></thead>
   <tbody>{rows.slice(0,limit).map(x=>{
    const s=x.symbol,spot=x.market==='spot',side=<span className={direction(x.side)}>{tab==='positions'&&spot?'持有':sides[x.side]}{!spot&&' '+x.leverage+'×'}</span>
    return <tr key={x.id}><td><Instrument p={x} jump={jump}/></td>
     {tab==='positions'?<>
       <td>{side}</td><td>{qty(x.qty)}</td><td>{price(x.entry,s)}</td><td>{price(x.mark,s)}{!fresh(snap.quotes[x.market+':'+s],snap.now)&&<em className="warning"> 已过期</em>}</td>
       <td>{spot?'—':num(x.margin)}</td><td>{x.liq>0?price(x.liq,s):'—'}</td>
       <td className={tone(x.pnl)}>{signed(x.pnl)} ({pct(x.roe)})</td>
       <td>{!spot&&<button className="act" title="调整止盈止损" onClick={()=>setEdit({id:x.id,kind:'protect'})}>{x.tp||x.sl?(x.tp?price(x.tp,s):'—')+' / '+(x.sl?price(x.sl,s):'—'):'止盈止损'}</button>}
       <button className="act" onClick={()=>setEdit({id:x.id,kind:'close'})}>{spot?'卖出':'平仓'}</button></td>
     </>:tab==='orders'?<>
       <td>{stamp(x.ts)}</td><td>{side}</td><td>{price(x.price,s)}</td><td>{qty(x.qty)}</td><td>{x.side==='sell'?qty(x.qty)+' '+s:num(x.reserved)}</td>
       <td>{x.tp?price(x.tp,s):'—'} / {x.sl?price(x.sl,s):'—'}</td><td><button className="act" disabled={busy} onClick={()=>submit({action:'cancel',id:x.id})}>撤单</button></td>
     </>:<>
       <td>{stamp(x.ts)}</td><td>{x.reason}</td><td>{price(x.price,s)}</td><td>{qty(x.qty)}</td><td>{num(x.fee,6,2)}</td><td className={tone(x.pnl)}>{signed(x.pnl,4)}</td>
     </>}
    </tr>
   })}</tbody></table>
   </div>
   {!rows.length&&<div className="empty"><Inbox strokeWidth={1.4} size={30}/>{{positions:'暂无持仓',history:'暂无成交记录',orders:'暂无未成交委托'}[tab]}</div>}
   {rows.length>limit&&<button className="more" onClick={()=>more(limit+50)}>显示更多</button>}
   {p&&<PositionDialog key={p.id} position={p} kind={edit.kind} onClose={()=>setEdit(null)} submit={submit} busy={busy}/>}
 </section>
}
