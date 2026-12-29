import React, {useEffect, useState} from 'react'
import {ArrowUpRight, ChartCandlestick, ChevronDown, ClipboardList, Filter} from 'lucide-react'
import {api, Coin, Field, formatRate, markets, Modal, money, num, price, qty, sides, signed, tone} from './common'

export function displayTime(snap, t, full=false) {
  if (t==null) return '—'
  if (snap.blind) return '第'+Math.max(0,Math.ceil((t-snap.anchor)/300000))+'步'
  const date=new Date(t).toLocaleString('sv-SE',{hour12:false})
  return full?date:date.slice(5)
}

export function PlanEditor({initial, symbol, side, onSave, onClose}) {
  const [draft,set]=useState(()=>({
    reason:initial?.reason||'',exit:initial?.exit||'',tags:initial?.tags||'',
    maxLoss:String(initial?.maxLoss??''),target:String(initial?.target??'')
  }))
  const change=(key,value)=>set(prev=>({...prev,[key]:value}))
  const invalid=['maxLoss','target'].some(k=>draft[k]!=='' && !(+draft[k]>0&&+draft[k]<=1e12))
  const tags=draft.tags.trim().split(/[,，、\s]+/).filter(Boolean)
  const error=invalid?'金额和退出价需大于零，或留空。':
    (tags.length>6||tags.some(t=>t.length>16))?'最多 6 个标签，每个不超过 16 字。':''
  function save(e){
    e.preventDefault()
    if(error)return
    const plan={...draft,maxLoss:+draft.maxLoss||null,target:+draft.target||null}
    onSave(Object.values(plan).some(Boolean)?plan:null)
    onClose()
  }
  function text(key,label,placeholder,max=120) {
    return <label className="j-text">{label}
      <input aria-label={label} type="text" value={draft[key]} placeholder={placeholder} maxLength={max}
        onChange={e=>change(key,e.target.value)}/>
    </label>
  }
  return <Modal title={'交易计划 · '+sides[side]+' '+symbol} onClose={onClose}>
    <form className="j-plan-form" onSubmit={save} autoComplete="off">
      <p>随本次委托保存，用于复盘。这里的价格和亏损上限只作记录，不会触发下单或平仓。</p>
      {text('reason','入场理由','这次交易想验证什么？')}
      {text('exit','预定退出条件','什么情况下结束交易？')}
      <Field label="计划退出价" placeholder="选填" unit="USD" value={draft.target} onChange={v=>change('target',v)}/>
      <Field label="最大模拟亏损" placeholder="选填" unit="USD" value={draft.maxLoss} onChange={v=>change('maxLoss',v)}/>
      {text('tags','标签','用逗号分隔，最多 6 个',60)}
      {error&&<span role="alert" className="down">{error}</span>}
      <div className="dialogactions">
        <button type="button" className="secondary" onClick={()=>{onSave(null);onClose()}}>清除计划</button>
        <button type="submit" className="primary" disabled={!!error}>保存计划</button>
      </div>
    </form>
  </Modal>
}

function CandleView({rows, fill, snap}){
  const [selected,pick]=useState(null)
  const bars=rows.filter(r=>r[0]<=fill.ts).slice(-42)
  if(!bars.length) return <p>没有可用的历史 K 线，下方保留了原始成交数据。</p>
  const last=bars.length-1
  const i=selected===null?last:Math.min(last,selected)
  const [time,open,high,low,close]=bars[i]
  const max=Math.max(fill.price,...bars.map(r=>r[2]))
  const min=Math.min(fill.price,...bars.map(r=>r[3]))
  const y=v=>12+(max-v)/(max-min||1)*114
  const w=416/bars.length
  const px=v=>price(v,fill.symbol)
  const hasEvent=fill.ts-bars[last][0]<300000
  return <div className="j-chart">
    <div><b>{displayTime(snap,time)}</b><span>开 {px(open)}</span><span>高 {px(high)}</span><span>低 {px(low)}</span><span>收 {px(close)}</span></div>
    <svg viewBox="0 0 516 146" role="img" aria-label="成交时的五分钟行情"
      onPointerLeave={()=>pick(null)} onPointerMove={e=>{
        const box=e.currentTarget.getBoundingClientRect()
        pick(Math.max(0,Math.floor((e.clientX-box.left)*516/box.width/w)))
      }}>
      {[12,69,126].map(n=><line key={n} x1="0" x2="416" y1={n} y2={n} stroke="var(--line)"/>)}
      <rect x={w*i} width={w} height="140" y="0" fill="#ffffff0d"/>
      {bars.map(([t,o,h,l,c],k)=>{
        const x=(k+.5)*w, color=c>=o?'var(--up)':'var(--down)'
        return <g key={t}>
          <line x1={x} x2={x} y1={y(h)} y2={y(l)} stroke={color}/>
          <rect x={x-Math.min(8,w*.31)} width={Math.min(16,w*.62)} y={y(Math.max(o,c))}
            height={Math.max(1,Math.abs(y(o)-y(c)))} fill={color}/>
        </g>
      })}
      <line x1="0" y1={y(fill.price)} x2="421" y2={y(fill.price)} stroke="#f1be68" strokeDasharray="4 4"/>
      {hasEvent&&<circle cx={416-w*.5} cy={y(fill.price)} r="3.4" fill="#f1be68"/>}
      <text x="514" textAnchor="end" y={y(fill.price)+4} fill="#f1be68" fontSize="13">{px(fill.price)}</text>
    </svg>
    <small>5 分钟 K 线 · 虚线为{fill.reason==='资金费'?'结算标记价':'成交价'}{!hasEvent?' · 仅能显示成交前行情':''}</small>
  </div>
}

function PlanSnapshot({plan:p, symbol:s}) {
  if(!p)return null
  return <div className="j-frozen">
    <b>委托时快照</b>
    <span>本金 {money(p.capital)} · 可用 {money(p.cash)} · {p.leverage}×</span>
    <span>同向持仓 {p.heldCount} 笔，共 {qty(p.heldQty)} {s}</span>
    <span>{p.limit?'限价 '+price(p.limit,s):'市价'} · {p.leverage>1?'保证金':'金额'} {money(p.amount)} · 止盈 {price(p.tp,s)} · 止损 {price(p.sl,s)}</span>
    <span>费率 {formatRate(p.feeRate)} · 滑点 {formatRate(p.slippage)}</span>
    {p.reason&&<span>入场理由　{p.reason}</span>}{p.exit&&<span>退出条件　{p.exit}</span>}
    {p.target&&<span>计划退出价　{price(p.target,s)} USD</span>}{p.maxLoss&&<span>最大模拟亏损　{money(p.maxLoss)}</span>}
    {p.tags?.length>0&&<span>标签　{p.tags.join(' · ')}</span>}
  </div>
}

const models={'ohlc-v2':'区间触发 v2','close-v1':'收盘价 v1','live':'实时模拟'}
export function FillDialog({snap,fill:h,onClose}){
  const [bars,set]=useState(null)
  const {symbol:s,market,ts,alternative:alt}=h
  useEffect(()=>{
    let cancelled=false
    const q=new URLSearchParams({mode:snap.mode,market,symbol:s,ts,generation:snap.generation})
    api('review-bars?'+q).then(r=>{if(!cancelled)set(Array.isArray(r)?r:[])})
      .catch(()=>{if(!cancelled)set([])})
    return ()=>{cancelled=true}
  },[snap.mode,snap.generation,market,s,ts])
  return <Modal title={s+' · '+markets[market]+' · '+h.reason+' #'+h.id} onClose={onClose}>
    <div className="j-fill">
      <div className="j-between"><span>{displayTime(snap,ts,true)}</span><span>{models[h.model]||h.model||'旧版记录'}</span></div>
      {bars===null?<p>正在读取成交时的行情…</p>:<CandleView rows={bars} fill={h} snap={snap}/>}
      <div className="j-values">
        <span>{h.reason==='资金费'?'标记价':'成交价'}<b>{price(h.price,s)}</b></span>
        <span>数量<b>{qty(h.qty)} {s}</b></span>
        <span>净变动 · USD<b className={tone(h.pnl)}>{signed(h.pnl,4)}</b></span>
        <span>手续费 · USD<b>{num(h.fee,6,2)}</b></span>
        <span>{h.role==='maker'?'Maker ':h.role==='taker'?'Taker ':''}费率<b>{h.feeRate==null?'—':formatRate(h.feeRate)}</b></span>
        <span>模拟滑点<b>{h.slippage==null?'—':formatRate(h.slippage)}</b></span>
        {h.market==='perp'&&h.marginMode&&<span>保证金模式<b>{h.marginMode==='cross'?'全仓':'逐仓'}</b></span>}
      </div>
      <p>{h.trigger||'历史流水未记录触发细节。'}{h.model==='ohlc-v2'&&market==='perp'?' 回放按成交价近似标记价。':''}</p>
      {h.ambiguous&&<div className="j-uncertain"><b>顺序不确定</b> · 同一根 K 线存在不同的价格路径，按期末权益较低的情形记账。
        {alt&&<div>另一结果　{alt.reason}{alt.price!=null?' · '+price(alt.price,s)+' USD':''}
          {alt.pnl!=null?' · 净变动 '+signed(alt.pnl,4)+' USD':''}{alt.equity!=null?' · 权益 '+money(alt.equity):''}</div>}
      </div>}
      <PlanSnapshot plan={h.plan} symbol={s}/>
    </div>
  </Modal>
}

function weekNumber(t,snap) {
  if(snap.blind)return Math.max(0,Math.floor((t-snap.anchor)/604800000))
  const d=new Date(t)
  d.setHours(0,0,0,0)
  d.setDate(d.getDate()-(d.getDay()+6)%7)
  return d.getTime()
}

function TradeRow({g,snap,byId,inspect}){
  const first=byId.get(g.entries[0]), s=g.symbol, p=first?.plan
  const editList=snap.account.protections||[]
  const stop=val=>price(val,s)
  const label=g.market==='spot'?'现货':sides[g.side]+' '+g.leverage+'×'
  const hints=g.overBudget?'超出亏损上限':g.widened.length?'曾放宽止损':g.ambiguous?'顺序不确定':
    g.adds.length?'浮亏加仓':g.increased.length?'亏损后放大金额':''
  const rowButton=id=><button type="button" className="j-link" onClick={()=>inspect(byId.get(id))}>#{id}</button>
  return <details className="j-row">
    <summary>
      <div><Coin s={s} size={22}/><b>{s}</b> {label}</div>
      <span>{displayTime(snap,g.end??g.start)}</span>
      <span>{hints?<em className="warning">{hints}</em>:g.tags.join(' · ')||'#'+g.id}</span>
      <b className={tone(g.net)}>{signed(g.net,4)} USD</b>
      <ChevronDown size={15}/>
    </summary>
    <div className="j-content">
      <div className="j-values">
        <span>加权入场价<b>{stop(g.entry)}</b></span><span>实际退出均价<b>{stop(g.exit)}</b></span>
        <span>持仓余额<b>{qty(g.remaining)} {s}</b></span>
        <span>累计手续费<b>{num(g.fees,6,2)} USD</b></span><span>资金费净额<b>{signed(g.funding,4)} USD</b></span>
        <span>{g.end==null?'已实现净收益':'整笔净收益'}<b className={tone(g.net)}>{signed(g.net,4)} USD</b></span>
      </div>
      <div className="j-notes">
        <div>入场理由　{p?.reason||'未填写'}</div>
        <div>预定退出　{p?.exit||'未填写'}{p?.target?' · 目标 '+stop(p.target):''}
          {g.targetDiff!=null?' · 实际均价减目标价 '+signed(g.targetDiff,s==='DOGE'?7:4):''}</div>
        {p?.maxLoss!=null&&<div>最大模拟亏损　{money(p.maxLoss)}
          {g.end==null?' · 待平仓':g.overBudget?<strong className="down"> · 超出 {money(-g.net-p.maxLoss)}</strong>:' · 未超出'}</div>}
        {g.tags.length>0&&<div>标签　{g.tags.join(' · ')}</div>}
        {g.edits.map(n=>{
          const e=editList[n]
          return e&&<div key={n} className={e.wider?'warning':''}>{displayTime(snap,e.ts)}　{e.wider?'放宽止损':'调整保护价'} · 止损 {stop(e.oldSL)} → {stop(e.sl)} · 止盈 {stop(e.oldTP)} → {stop(e.tp)}</div>
        })}
        {g.adds.map(a=><div key={a.fill} className="warning">浮亏加仓　{rowButton(a.fill)} 成交时同向持仓均价 {stop(a.basis)}，上笔入场 {rowButton(a.source)}</div>)}
        {g.increased.map(a=><div key={a.fill} className="warning">亏损后放大金额　上笔仓位 #{a.previous} 名义金额 {money(a.volume)}，净收益 {signed(a.net,4)} USD。本笔入场 {rowButton(a.fill)}</div>)}
      </div>
      <div className="j-trail">{g.fills.map(id=>{
        const h=byId.get(id)
        return h&&<button key={id} type="button" onClick={()=>inspect(h)}>
          <span>#{id}　{displayTime(snap,h.ts)}　{h.reason}　{stop(h.price)}</span>
          <span>{h.ambiguous&&<b className="warning">顺序不确定 · </b>}查看图表 <ArrowUpRight size={13}/></span>
        </button>
      })}</div>
    </div>
  </details>
}

function GroupList({title,items,...props}) {
  const [limit,more]=useState(16)
  if(!items.length)return null
  return <div className="j-bucket">
    <h4>{title}<span>{items.length}</span></h4>
    {items.slice(0,limit).map(g=><TradeRow key={g.id} g={g} {...props}/>)}
    {items.length>limit&&<button className="j-link" type="button" onClick={()=>more(limit+32)}>显示更多交易</button>}
  </div>
}

export default function Journal({snap}){
  const {account:a,mode,blind,generation}=snap
  const [data,update]=useState(null),[error,fail]=useState(false),[attempt,retry]=useState(0)
  const [week,period]=useState(''),[symbol,choose]=useState(''),[lev,leverage]=useState('')
  const [tag,category]=useState(''),[status,filter]=useState(''),[fill,inspect]=useState(null)
  const history=a.history, edits=a.protections||[]
  useEffect(()=>{
    let stopped=false
    fail(false)
    api('review?mode='+mode+'&generation='+generation)
      .then(r=>{if(!stopped)update(r)}).catch(()=>{if(!stopped)fail(true)})
    return ()=>{stopped=true}
  },[mode,generation,history[0]?.id,edits.length,blind,attempt])
  if(error)return <section className="journal panel">复盘暂时不可用。<button className="j-link" onClick={()=>retry(attempt+1)}>重新读取</button></section>
  if(!data)return <div className="loading">正在整理成交流水…</div>
  const byId=new Map(history.map(h=>[h.id,h]))
  const weeks=new Set(), symbols=new Set(), levels=new Set(), tags=new Set()
  for(const g of data.groups){
    weeks.add(weekNumber(g.end??g.start,snap))
    symbols.add(g.symbol);levels.add(g.leverage)
    for(const t of g.tags)tags.add(t)
  }
  const selected=data.groups.filter(g=>
    (!symbol||g.symbol===symbol)&&(!lev||g.leverage===+lev)&&(!tag||g.tags.includes(tag))&&
    (!week||weekNumber(g.end??g.start,snap)===+week)&&(!status||(
      status==='unplanned'?!g.planned:status==='budget'?g.overBudget:
      status==='wider'?g.widened.length:status==='adds'?g.adds.length:
      status==='bigger'?g.increased.length:g.ambiguous)))
  const complete=selected.filter(g=>g.end!=null), active=selected.filter(g=>g.end==null)
  const share=(n,d)=>d?(n/d*100).toFixed(1)+'%':'—'
  const wins=complete.filter(g=>g.net>0), losses=complete.filter(g=>g.net<0)
  const mean=items=>items.length?items.reduce((n,g)=>n+g.net,0)/items.length:null
  const avgWin=mean(wins),avgLoss=mean(losses)
  const count=key=>selected.reduce((n,g)=>n+g[key].length,0)
  const metrics=[
    ['整笔平仓',complete.length+' 笔'],['扣费后胜率',share(wins.length,complete.length)],
    ['平均盈利',avgWin==null?'—':money(avgWin)],['平均亏损',avgLoss==null?'—':money(-avgLoss)],
    ['盈亏比',avgWin&&avgLoss?(avgWin/-avgLoss).toFixed(2):'—'],
    ['有计划占比',share(selected.filter(g=>g.planned).length,selected.length)],
    ['放宽止损',count('widened')+' 次'],['浮亏加仓',count('adds')+' 次'],['亏损后放大金额',count('increased')+' 次']
  ]
  const listProps={snap,byId,inspect}
  const filtered=week||symbol||tag||lev||status
  return <>
    <section className="panel journal">
      <div className="j-between j-title">
        <h3><ClipboardList size={17}/>交易复盘</h3>
        <span>{mode==='live'?'实时模拟':blind?'盲测训练':'历史回放'} · {complete.length} 笔已平仓，{active.length} 笔进行中</span>
      </div>
      {data.groups.length>0?<><div className="j-filters">
        <Filter size={15}/>
        <select aria-label="复盘时段" value={week} onChange={e=>period(e.target.value)}>
          <option value="">全部时段</option>
          {[...weeks].sort((a,b)=>b-a).map(t=><option key={t} value={t}>{blind?'第 '+(t+1)+' 周':displayTime(snap,t,true).slice(0,10)+' 起 7 天'}</option>)}
        </select>
        <select aria-label="复盘币种" value={symbol} onChange={e=>choose(e.target.value)}>
          <option value="">全部币种</option>{[...symbols].map(s=><option key={s}>{s}</option>)}
        </select>
        <select aria-label="复盘杠杆" value={lev} onChange={e=>leverage(e.target.value)}>
          <option value="">全部杠杆</option>{[...levels].sort((a,b)=>a-b).map(n=><option key={n} value={n}>{n}×</option>)}
        </select>
        <select aria-label="复盘标签" value={tag} onChange={e=>category(e.target.value)}>
          <option value="">全部标签</option>{[...tags].map(t=><option key={t}>{t}</option>)}
        </select>
        <select aria-label="执行情况" value={status} onChange={e=>filter(e.target.value)}>
          <option value="">全部执行情况</option>
          <option value="unplanned">无计划</option><option value="budget">超过亏损上限</option>
          <option value="wider">放宽止损</option><option value="adds">浮亏加仓</option>
          <option value="bigger">亏损后放大金额</option><option value="ambiguous">顺序不确定</option>
        </select>
        {filtered&&<button className="j-link" onClick={()=>{period('');choose('');leverage('');category('');filter('')}}>清除筛选</button>}
      </div>
      <div className="j-caption">{week?'周报':'全部交易汇总'} · 收益指标仅含完整平仓交易，含手续费和已结算资金费。点击交易查看计划、实际成交和图表。</div>
      <div className="j-metrics">{metrics.map(([name,value])=><div key={name}><span>{name}</span><b>{value}</b></div>)}</div>
      <details className="j-rules"><summary>统计口径</summary>
        同一合约从开仓到全部平仓计一笔，现货从空仓到清仓计一笔。按平仓周汇总，未平仓按入场周列示。周报的行为统计跟随所属交易。盈亏比为平均盈利除以平均亏损绝对值。
        首次入场写明理由、退出条件、目标价或最大模拟亏损任一项即计为有计划。浮亏加仓指新入场成交价相对同向持仓均价不利。
        亏损后放大金额指上笔同品种同方向净亏后，下一次入场名义金额超过上笔累计入场金额。未设置止损后新增止损不计为放宽，撤销已有止损计入。
      </details>
      {!selected.length&&<div className="j-empty">没有符合筛选条件的交易。</div>}
      <GroupList title="已平仓 · 有计划" items={complete.filter(g=>g.planned)} {...listProps}/>
      <GroupList title="已平仓 · 无计划" items={complete.filter(g=>!g.planned)} {...listProps}/>
      <GroupList title="进行中 · 有计划" items={active.filter(g=>g.planned)} {...listProps}/>
      <GroupList title="进行中 · 无计划" items={active.filter(g=>!g.planned)} {...listProps}/>
      </>:<div className="j-empty">暂无可复盘的完整入场记录。下单前可点「交易计划」记录理由和退出条件。</div>}
      {data.unmatched.length>0&&<details className="j-legacy"><summary>未归组流水 · {data.unmatched.length} 条</summary>
        <p>旧流水缺少仓位编号或完整入场数据，已保留原记录，未纳入复盘统计。</p>
        {data.unmatched.map(id=>byId.has(id)&&<button key={id} className="j-link" onClick={()=>inspect(byId.get(id))}>#{id} {byId.get(id).symbol} · {byId.get(id).reason} <ChartCandlestick size={13}/></button>)}
      </details>}
    </section>
    {fill&&<FillDialog snap={snap} fill={fill} onClose={()=>inspect(null)}/>}
  </>
}
