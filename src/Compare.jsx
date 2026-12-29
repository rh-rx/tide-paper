import React, {useState, useMemo, useRef} from 'react'
import {ArrowDown, Copy, FlaskConical, LockKeyhole, Play, RefreshCw} from 'lucide-react'
import {api, DEFAULT_SETTINGS, markets, money, num, signed, tone, formatRate} from './common'

const labels = ['A','B']
const phases = {practice:'练习段', validation:'验证段'}
const initialRules = [{take:'1.2',stop:'0.6',hold:'12'},{take:'2',stop:'1',hold:'24'}]
const time = ms => new Date(ms).toLocaleString('sv-SE', {hour12:false})
const when = ms => time(ms).slice(0,16)
const px = n => num(n,8,2)
const zeroRate = n => String(Number((n*100).toFixed(4)))
const defaults = s => ({capital:String(s.capital), spotFee:zeroRate(s.spotFee),
  perpFee:zeroRate(s.perpFee),slippage:zeroRate(s.slippage)})

function Numeric({label,value,set,min=0,max,step='any',unit,aria=label}) {
  return <label className="cmp-field"><span>{label}</span>
    <div><input type="number" min={min} max={max} step={step} value={value}
      required aria-label={aria} onChange={e=>set(e.target.value)}/><small>{unit}</small></div>
  </label>
}

function Option({label,value,set,values}) {
  return <label className="cmp-field"><span>{label}</span>
    <select aria-label={label} value={value} onChange={e=>set(e.target.value)}>
      {values.map(([id,name])=><option key={id} value={id}>{name}</option>)}
    </select>
  </label>
}

function ExitRules({index,rule,update,copy}) {
  const name = labels[index]
  return <section className={'cmp-rule cmp-'+name}>
    <div><h3><i>{name}</i>退出规则</h3>
      <button type="button" onClick={copy}><Copy size={13}/>复制 {labels[1-index]} 的规则</button>
    </div>
    <div className="cmp-grid">
      {['take','stop','hold'].map((id,i)=>{
        const label=['止盈','止损','最长持有'][i]
        return <Numeric key={id} label={label} aria={name+' '+label} value={rule[id]}
          set={v=>update({...rule,[id]:v})} step={i===2?1:.0001}
          max={i===2?30000:99} unit={i===2?'根':'%'}/>
      })}
    </div>
  </section>
}

function EquityLines({segment}) {
  const {start,end,count,legs}=segment
  const [cursor,setCursor]=useState(null)
  const {paths,high,low,y}=useMemo(()=>{
    const a=legs[0].curve,b=legs[1].curve
    const top=Math.max(...a,...b),bottom=Math.min(...a,...b)
    const pad=Math.max((top-bottom)*.08,.01)
    const high=top+pad,low=bottom-pad
    const y=v=>180*(high-v)/(high-low)
    // Preserve local extrema, including transient drawdowns in long imports.
    const paths=legs.map(({curve})=>{
      const indexes=[0]
      const width=Math.max(1,Math.ceil(count/700))
      for(let i=1;i<count;i+=width) {
        let min=i,max=i
        for(let j=i+1;j<Math.min(count,i+width);j++) {
          if(curve[j]<curve[min])min=j
          if(curve[j]>curve[max])max=j
        }
        indexes.push(Math.min(min,max))
        if(min!==max)indexes.push(Math.max(min,max))
      }
      indexes.push(count)
      return indexes.map(i=>(i*700/count).toFixed(2)+','+y(curve[i]).toFixed(2)).join(' ')
    })
    return {paths,high,low,y}
  },[segment])
  const index=cursor??count
  const move=e=>{
    const bounds=e.currentTarget.getBoundingClientRect()
    setCursor(Math.min(count,Math.max(0,Math.round(count*(e.clientX-bounds.left)/bounds.width))))
  }
  return <section className="cmp-plot">
    <div className="cmp-plot-head"><b>模拟权益 · USD</b>
      {legs.map((leg,i)=><span key={i} className={'cmp-'+labels[i]}>{labels[i]}　{num(leg.curve[index])}</span>)}
    </div>
    <div className="cmp-graph" onPointerMove={move} onPointerLeave={()=>setCursor(null)}>
      <svg role="img" aria-label="A 与 B 的模拟权益曲线" viewBox="0 0 700 180" preserveAspectRatio="none">
        {[0,45,90,135,180].map(t=><line key={t} x1="0" x2="700" y1={t} y2={t} stroke="#263143"/>)}
        <line x1="0" x2="700" y1={y(legs[0].curve[0])} y2={y(legs[0].curve[0])} stroke="#71849c" strokeDasharray="3 5"/>
        {paths.map((p,i)=><polyline key={i} points={p} fill="none" stroke={'var(--cmp-'+labels[i]+')'}
          strokeWidth={i?1.9:2.1} vectorEffect="non-scaling-stroke" strokeDasharray={i?'6 4':undefined}/>)}
        {cursor!==null&&<line x1={index*700/count} x2={index*700/count} y1="0" y2="180" stroke="#97a9c1"/>}
      </svg>
      {[high,(high+low)/2,low].map((m,i)=><span key={i} style={{top:(i*50)+'%'}}>{num(m)}</span>)}
    </div>
    <div className="cmp-range">{cursor!==null?<span>{time(start+index*300000-(index?1:0))} · 第 {index} 根</span>
      :<><span>{when(start)}</span><span>{when(end)}</span></>}</div>
  </section>
}

function Summary({segment,perp}) {
  const metrics=[
    ['净收益 · USD',l=><b className={tone(l.net)}>{signed(l.net)}</b>],
    ['收益率',l=>signed(l.returnPct)+'%'],
    ['最大回撤',l=>num(l.drawdown)+'%'],
    ['累计手续费 · USD',l=>num(l.fees,4,2)],
    ...(perp?[['资金费净额 · USD',l=>segment.fundingEvents?signed(l.funding,4):'未计入']]:[]),
    ['成交笔数 / 完整交易',l=>l.fills+' / '+l.rounds],
    ['顺序不确定',l=>l.uncertain+' 次'],
    ['期末状态',l=>l.open?'未平仓':'空仓'],
    ['期末浮盈亏 · USD',l=>l.open?signed(l.unrealized):'—']
  ]
  return <div className="cmp-summary">
    <div><span>对照指标</span><strong className="cmp-A">规则 A</strong><strong className="cmp-B">规则 B</strong></div>
    {metrics.map(([title,value])=><div key={title}><span>{title}</span>
      {segment.legs.map((leg,i)=><span key={i}>{value(leg)}</span>)}</div>)}
  </div>
}

function AuditRow({event,letter}) {
  if(!event)return <tr><td className={'cmp-'+letter}>{letter}</td><td colSpan={7}>此规则无对应记录</td></tr>
  const h=event
  return <tr><td className={'cmp-'+letter}>{letter}</td><td>{time(h.ts)}</td>
    <td>{h.reason}{h.ambiguous&&<em className="warning"> · 顺序不确定</em>}</td>
    <td>{px(h.price)}</td><td>{num(h.qty,10,0)}</td>
    <td>{num(h.fee,6,2)}</td><td className={tone(h.pnl)}>{signed(h.pnl,4)}</td>
    <td className="cmp-reason">{h.trigger||'市价成交'}
      {h.ambiguous&&h.alternative&&<span>另一结果 · {h.alternative.reason} {px(h.alternative.price)} USD</span>}</td>
  </tr>
}

const pageSize=10
function Audit({segment}) {
  const {legs,firstDifference}=segment
  const [page,setPage]=useState(0)
  const [open,setOpen]=useState(false)
  const target=useRef(null)
  const count=Math.max(...legs.map(l=>l.history.length))
  const pages=Math.ceil(count/pageSize)
  function jump(){
    setPage(Math.floor(firstDifference/pageSize))
    setOpen(true)
    requestAnimationFrame(()=>target.current?.scrollIntoView({block:'center'}))
  }
  if(!count)return null
  return <div className="cmp-audit">
    {firstDifference===null?<strong>两组逐笔记录一致</strong>:<div className="cmp-first">
      <button type="button" onClick={jump}>首个差异 · 第 {firstDifference+1} 条 <ArrowDown size={14}/></button>
      {legs.map(({history},i)=>{
        const h=history[firstDifference]
        return <span key={i}><b className={'cmp-'+labels[i]}>{labels[i]}</b> {h?
          time(h.ts)+' · '+h.reason+' · '+px(h.price):'无对应记录'}</span>
      })}
    </div>}
    <details open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
      <summary>逐笔核对 · 含资金费</summary>
      <div className="tablewrap">
        <table><thead><tr>{['规则','本地时间','操作','成交或标记价','数量','手续费','净变动','触发依据'].map(h=>
          <th key={h}>{h}</th>)}</tr></thead>
          {Array.from({length:Math.min(pageSize,count-page*pageSize)},(_,offset)=>{
            const i=page*pageSize+offset
            return <tbody key={i} ref={i===firstDifference?target:null} className={i===firstDifference?'cmp-diff':''}>
              {legs.map((l,n)=><AuditRow key={n} letter={labels[n]} event={l.history[i]}/>)}
            </tbody>
          })}
        </table>
      </div>
      {pages>1&&<div className="cmp-pager">
        <button disabled={page===0} onClick={()=>setPage(page-1)}>上一页</button>
        <span>{page+1} / {pages}</span>
        <button disabled={page+1>=pages} onClick={()=>setPage(page+1)}>下一页</button>
      </div>}
    </details>
  </div>
}

function Results({report,changePhase,phase}) {
  const seg=report[phase]
  const {request:r}=report
  const small=seg.legs.some(l=>l.rounds<10)
  return <section className="cmp-results panel" aria-label="回测结果">
    <div className="cmp-title">
      <h3>回测结果 <small>{r.symbol}/USD · {markets[r.market]} · {seg.count} 根</small></h3>
      <div className="cmp-tabs">{Object.entries(phases).map(([id,text])=>
        <button key={id} disabled={!report[id]} aria-pressed={id===phase} onClick={()=>changePhase(id)}>{text}</button>)}</div>
    </div>
    <div className="cmp-report">
      <EquityLines key={phase} segment={seg}/>
      <Summary segment={seg} perp={r.market==='perp'}/>
    </div>
    <div className="cmp-explain">
      <p>触发 {seg.candidates} 个信号，两组同步入场 {seg.entries} 次。因仍有持仓跳过 {seg.busy} 次，因可用余额不足跳过 {seg.insufficient} 次。</p>
      {seg.legs.some(l=>l.open)&&<p>未平仓头寸统一按期末收盘价 {px(seg.legs[0].mark)} USD 估值，未预扣退出费用。</p>}
      <p>按每根收盘权益计算最大回撤。{seg.detailBars?'使用 '+seg.detailBars+' 根的分钟明细。':''}
        {r.market==='perp'&&(seg.fundingEvents?'仅计入样本提供的 '+seg.fundingEvents+' 个资金费时点。':'本段缺少历史资金费，未计入。')}
        {seg.legs.some(l=>l.uncertain>0)&&'无法确定触发顺序时采用期末权益较低的路径。'}</p>
      {small&&<p className="warning">完整交易不足 10 笔，样本偏少。{!seg.candidates?'此区间没有触发所选信号。':'结果仅用于观察规则差异。'}</p>}
    </div>
    <Audit key={phase} segment={seg}/>
  </section>
}

function keyFor(dataset,symbol,market) {
  if(!dataset)return ''
  return dataset.keys.find(k=>k===market+':'+symbol)??dataset.keys[0]
}

// Track how much of this instrument was already inspected through comparison.
// No account settings or results are stored here. Private windows may block storage.
function exposure(sample) {
  try { return Number(localStorage.getItem('tide.compare.seen.'+sample))||0 }
  catch { return 0 }
}

export default function Compare({snap,datasets=[],initialSymbol='BTC',initialMarket='spot'}) {
  const settings=snap?.account?.settings??DEFAULT_SETTINGS
  const [source,setSource]=useState(snap?.session?.dataset??'')
  const [pair,setPair]=useState('')
  const [signal,setSignal]=useState('periodic')
  const [period,setPeriod]=useState('12')
  const [split,setSplit]=useState('70')
  const [direction,setDirection]=useState('long')
  const [leverage,setLeverage]=useState('1')
  const [amount,setAmount]=useState(()=>String(Math.min(1000,Math.floor(settings.capital*10)/100)))
  const [costs,setCosts]=useState(()=>defaults(settings))
  const [rules,setRules]=useState(initialRules)
  const [report,setReport]=useState(null)
  const [phase,setPhase]=useState('practice')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [seen,setSeen]=useState({})
  const results=useRef(null)
  const sourceData=datasets.find(d=>d.id===source)??datasets[0]
  const key=sourceData?.keys.includes(pair)?pair:keyFor(sourceData,initialSymbol,initialMarket)
  const [market,symbol]=key.split(':')
  const feeId=market==='spot'?'spotFee':'perpFee'
  const perp=market==='perp'
  const editCost=id=>v=>setCosts({...costs,[id]:v})
  const updateRule=(index,value)=>setRules(rules.map((r,i)=>index===i?value:r))
  const sample=sourceData?sourceData.version+'-'+key:''
  const overlap=Math.max(seen[sample]||0,exposure(sample))>Number(split)
  const train=Math.floor((sourceData?.count??0)*Number(split)/100)
  const rate=id=>Number((Number(costs[id])/100).toFixed(6))
  async function run(validation){
    if(busy||!sourceData)return
    const next=validation?'validation':'practice'
    if(validation&&report.sample!==sample){setError('样本已变化，请重新运行练习段。');return}
    const request=validation?report.request:{
      dataset:sourceData.id,symbol,market,split:+split,signal,period:+period,
      direction:perp?direction:'long',leverage:perp?+leverage:1,amount:+amount,
      rules:rules.map(r=>({take:+r.take,stop:+r.stop,hold:+r.hold})),
      settings:{capital:+costs.capital,spotFee:rate('spotFee'),perpFee:rate('perpFee'),slippage:rate('slippage')}
    }
    setBusy(true);setError('')
    try{
      const result=await api('compare',{...request,phase:next,...(validation?{ticket:report.ticket}:{})})
      if(!result[next]?.legs)throw Error('未收到对照结果，请重试')
      setSource(sourceData.id);setPair(key)
      setReport({...report,request,sample,ticket:result.ticket,overlap,[next]:result[next]})
      setPhase(next)
      const viewed=Math.max(seen[sample]||0,exposure(sample),validation?100:request.split)
      setSeen({...seen,[sample]:viewed})
      try { localStorage.setItem('tide.compare.seen.'+sample,String(viewed)) } catch {}
      requestAnimationFrame(()=>results.current?.scrollIntoView({block:'start'}))
    }catch(e){
      setError(e.name==='TimeoutError'?'回测超时，请使用较短的样本。':e.message)
    }finally{setBusy(false)}
  }
  function edit(){
    setReport(null);setPhase('practice');setError('')
  }
  if(!sourceData)return <div className="panel loading">正在读取对照样本…</div>
  return <div className="cmp">
    <form className="cmp-setup panel" onSubmit={e=>{e.preventDefault();if(!report)run(false)}}>
      <div className="cmp-title">
        <h2><FlaskConical size={19}/>策略对比</h2>
        <span>独立模拟 · 不影响交易账户</span>
      </div>
      <fieldset disabled={busy||!!report}>
        <div className="cmp-shared">
          <section>
            <h3>共同入场条件</h3>
            <div className="cmp-grid">
              <Option label="行情样本" value={sourceData.id} set={v=>{
                const d=datasets.find(d=>String(d.id)===v)
                setSource(d.id);setPair(keyFor(d,symbol,market))
              }} values={datasets.map(d=>[d.id,d.name])}/>
              <Option label="品种与市场" value={key} set={setPair} values={sourceData.keys.map(k=>{
                const [m,s]=k.split(':')
                return [k,s+'/USD · '+markets[m]]
              })}/>
              <Option label="练习 / 验证" value={split} set={setSplit} values={[50,60,70,80,90].map(n=>[n,n+'% / '+(100-n)+'%'])}/>
              <Option label="入场信号" value={signal} set={setSignal} values={[
                ['periodic','固定间隔'],['cross',perp&&direction==='short'?'收盘下穿均线':'收盘上穿均线'],
                ['breakout',perp&&direction==='short'?'收盘跌破前低':'收盘突破前高']
              ]}/>
              <Numeric label="入场周期" value={period} set={setPeriod} min={2} max={288} step={1} unit="根"/>
              <Numeric label="入场名义金额" value={amount} set={setAmount} min={.01} max={1e10} step={.01} unit="USD"/>
              {perp&&<>
                <Option label="合约方向" value={direction} set={setDirection} values={[['long','做多'],['short','做空']]}/>
                <Numeric label="逐仓杠杆" value={leverage} set={setLeverage} min={1} max={100} step={1} unit="×"/>
                <div className="cmp-margin">单笔保证金 <b>{+leverage?money(+amount/+leverage):'—'}</b></div>
              </>}
            </div>
            <div className="cmp-costs"><h3>本金与成本</h3>
              <button type="button" onClick={()=>setCosts(defaults(settings))}><RefreshCw size={12}/>载入账户设置</button>
            </div>
            <div className="cmp-grid">
              <Numeric label="回测本金" min={1} max={100000000} step={.01} value={costs.capital} set={editCost('capital')} unit="USD"/>
              <Numeric label={markets[market]+'手续费'} max={5} step={.0001} value={costs[feeId]} set={editCost(feeId)} unit="%"/>
              <Numeric label="回测滑点" max={5} step={.0001} value={costs.slippage} set={editCost('slippage')} unit="%"/>
            </div>
          </section>
          <div className="cmp-rules">
            {rules.map((r,i)=><ExitRules key={i} index={i} rule={r}
              update={v=>updateRule(i,v)} copy={()=>updateRule(i,{...rules[1-i]})}/>)}
            <p>按成交价设置涨跌幅，先触发的条件生效。填 0 关闭该条件，每组至少保留一项。</p>
          </div>
        </div>
      </fieldset>
      <div className="cmp-run" ref={results}>
        <div><strong>练习 {train} 根　验证 {sourceData.count-train} 根</strong>
          <p>每根 5 分钟，按时间顺序分段。先用前段调整规则，锁定参数后再揭晓后段。</p>
        </div>
        {report&&<button type="button" disabled={busy} className="secondary" onClick={edit}>重新编辑</button>}
        {!report?<button className="primary" disabled={busy} type="submit"><Play size={15}/>{busy?'正在回测…':'运行练习段'}</button>:
          !report.validation?<button className="primary" disabled={busy} type="button" onClick={()=>run(true)}>
            <LockKeyhole size={15}/>{busy?'正在验证…':'锁定参数并验证'}</button>:<span><LockKeyhole size={15}/>已完成验证</span>}
      </div>
      {error&&<p role="alert" className="cmp-error">{error}</p>}
      {(report?.validation?report.overlap:overlap)&&<p className="warning">此验证段包含已在本机回测过的区间。结果可用于复查，独立验证请换用未查看的样本。</p>}
      <details className="cmp-method"><summary>查看计算规则与样本版本</summary>
        <p>每段独立从空仓开始。固定间隔在第一根收盘后首次发出信号，之后每隔指定根数再发一次。均线信号比较相邻两根的收盘价与各自简单均线。突破信号比较收盘价和此前指定根数的高低点。</p>
        <p>信号只用已结束的 K 线，两组均在下一根开盘按市价入场。任一组仍持仓或可用余额不足，两组都跳过该信号。最长持有根数包含入场当根。现货退出由策略模拟。未模拟排队与部分成交。</p>
        <p>样本版本 {sourceData.version} · 区间触价模型 ohlc-v2 · 总价差 0.01% · 手续费 {formatRate(rate(feeId))} · 滑点 {formatRate(rate('slippage'))}</p>
      </details>
    </form>
    {report&&<Results report={report} phase={phase} changePhase={setPhase}/>}
  </div>
}
