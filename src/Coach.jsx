import React,{useEffect,useMemo,useRef,useState} from 'react'
import {Activity, ArrowRight, Award, BadgeCheck, Ban, BookOpen, Brain, CalendarDays,
  ChartColumn, Check, ChevronLeft, ChevronRight, CircleDashed, Clock3, Coins, Crosshair,
  FilePenLine, FlaskConical, Gauge, HeartPulse, Info, LockKeyhole, RefreshCw, Search,
  ShieldCheck, Sparkles, Star, Target, Trophy, Waves} from 'lucide-react'
import {Modal,money,num,price,qty,tone,markets,sides} from './common'
import {performance} from './performance.mjs'
import {DAY,total,bins,hold,score,periods,evidence,statistics} from './coachMath.mjs'

const choices={calm:'冷静',fear:'恐惧',greed:'贪婪',rush:'急躁',worry:'焦虑',confidence:'自信'}
const emotions=Object.entries(choices)
const timing=ms=>ms==null?'—':ms>=DAY?num(ms/DAY,1)+' 天':ms>=3600000?num(ms/3600000,1)+' 小时':ms>=60000?num(ms/60000,1)+' 分钟':num(ms/1000,1)+' 秒'
const percentage=(v,n=1)=>v==null?'—':num(v,n)+'%'
const ymd=ms=>new Date(ms).toISOString().slice(0,10)
const when=(snap,ts)=>ts==null?'—':snap.blind?'第 '+Math.max(0,Math.ceil((ts-snap.anchor)/300000))+' 步':new Date(ts).toISOString().replace('T',' ').slice(0,16)
const selected=(on)=>on?'co-selected':''
const units=(n)=>n+' 笔'
const labels=['一','二','三','四','五','六','日']
const asc = (a,b)=>Number(b.fills.at(-1))-Number(a.fills.at(-1))

export function Mood({value,onChange}){
  return <label className="co-mood">
    <span><HeartPulse size={14}/> 心理状态</span>
    <select aria-label="心理状态" value={value||''} onChange={e=>onChange(e.target.value)}>
      <option value="">选填</option>{emotions.map(([id,label])=><option key={id} value={id}>{label}</option>)}
    </select>
  </label>
}

function Card({icon:Icon,title,hint,children,className=''}){
  return <section className={'panel co-card '+className}>
    <header><h3>{Icon&&<Icon size={17}/>}{title}</h3>{hint&&<span className="co-caption">{hint}</span>}</header>
    {children}
  </section>
}
function Metric({title,value,extra,color}){
  return <div className="co-metric"><span>{title}</span><b className={color}>{value}</b>{extra&&<small>{extra}</small>}</div>
}
function Blank({text='暂无完整交易。完成一次开仓和平仓后，这里将展示真实统计。'}){
  return <div className="co-blank"><Waves size={22}/>{text}</div>
}
function Steps({at,back,forward,disableBack,disableNext}){
  return <div className="co-steps">
    <button type="button" disabled={disableBack} title="上一页" onClick={back}><ChevronLeft size={15}/></button>
    <span>{at}</span>
    <button type="button" disabled={disableNext} title="下一页" onClick={forward}><ChevronRight size={15}/></button>
  </div>
}
function Pager({items,children,size=10}){
  const [page,change]=useState(0)
  const count=Math.max(1,Math.ceil(items.length/size)), p=Math.min(count-1,page)
  return <>{children(items.slice(p*size,(p+1)*size))}
    {count>1&&<Steps at={p+1+' / '+count} disableBack={!p} disableNext={p===count-1} back={()=>change(p-1)} forward={()=>change(p+1)}/>}</>
}

function Annotate({fill,snap,save,close}){
  const [mood,setMood]=useState(fill.mood),[note,setNote]=useState(fill.note)
  const [pending,wait]=useState(false),[err,error]=useState('')
  async function submit(e){
    e.preventDefault()
    if(pending)return
    wait(true);error('')
    try{await save({op:'annotate',id:fill.id,rev:fill.rev,note,mood});close()}
    catch(e){error(e.message);wait(false)}
  }
  return <Modal title={'复盘备注 · #'+fill.id} onClose={close}>
    <form className="co-editor" onSubmit={submit}>
      <div className="co-flex"><b>{fill.symbol} · {fill.reason}</b><span>{when(snap,fill.ts)}</span></div>
      <p>成交价 {price(fill.price,fill.symbol)} USD · 数量 {qty(fill.qty)}</p>
      <div className="co-tags">{emotions.map(([key,label])=>
        <button key={key} type="button" className={selected(mood===key)} aria-pressed={mood===key} onClick={()=>setMood(mood===key?'':key)}>{label}</button>)}</div>
      <div className="co-flex"><span>再次点击可取消选择</span><span>{note.length} / 500</span></div>
      <textarea aria-label="复盘备注" rows={5} maxLength={500} value={note} onChange={e=>setNote(e.target.value)}
        placeholder="当时为什么这样操作？哪一条计划需要调整？"/>
      <small>只保存到当前模拟账户，不会改动成交数据。</small>
      {err&&<p className="down" role="alert">{err}</p>}
      <div className="dialogactions"><button type="button" className="secondary" onClick={close}>取消</button>
        <button className="primary" disabled={pending}>保存记录</button></div>
    </form>
  </Modal>
}
function Details({g,ctx}){
  const {snap,byId,edit}=ctx
  return <details className="co-detail">
    <summary>
      <b>#{g.id} · {g.symbol} {sides[g.side]} {g.leverage}×</b>
      <span>{when(snap,g.start)}</span>
      <strong className={tone(g.net)}>{g.end==null?'持仓中':money(g.net)}</strong>
    </summary>
    <div className="co-story">
      <div>{markets[g.market]} · {g.end==null?'持仓中':timing(hold(g))} · 手续费 {money(g.fees)} · 资金费 {money(g.funding)}</div>
      <div>入场 {price(g.entry,g.symbol)} → 退出 {price(g.exit,g.symbol)} · 目标 {price(g.target,g.symbol)} · 预算 {money(g.budget)}</div>
      <div>理由 · {g.reason||'未填写'}　退出条件 · {g.rule||'未填写'}</div>
      <div>MAE {percentage(g.mae,3)}　MFE {percentage(g.mfe,3)}　放宽止损 {g.widened} 次</div>
      {g.fast&&<div>前一笔交易 #{g.previous} · 连亏 {g.streak} 笔后 {timing(g.wait)} 再次开仓</div>}
      {g.increased.map(x=><div key={x.fill}>上笔 #{x.previous} 净收益 {money(x.net)} · 上笔名义本金 {money(x.volume)}</div>)}
      {g.ambiguous&&<b>本次回放包含触发顺序不确定的成交。</b>}
      {g.fills.map(id=>{
        const f=byId[id]
        return f&&<div key={id} className="co-receipt">
          <div className="co-flex"><b>#{id} {f.reason}　{when(snap,f.ts)}</b><span className={tone(f.pnl)}>{money(f.pnl)}</span></div>
          <div>{qty(f.qty)} × {price(f.price,f.symbol)}　{f.trigger}</div>
          {!f.funding&&<div className="co-flex"><span>{choices[f.mood]||'未标注'}　{f.note}</span>
            <button className="co-link" onClick={()=>edit(f)}>编辑备注 <FilePenLine size={14}/></button></div>}
        </div>
      })}
    </div>
  </details>
}
function Breakdown({ctx,title,items,close}){
  return <Modal title={title} onClose={close}>
    <div className="co-breakdown">
      <div className="co-flex"><span>按持仓归组 · {units(items.length)}</span><span>展开查看成交依据</span></div>
      <Pager items={[...items].sort(asc)}>{page=>page.map(g=><Details g={g} key={g.id} ctx={ctx}/>)}</Pager>
    </div>
  </Modal>
}
function QuickBars({items,ctx,unit='',emptyLabel='暂无可用样本'}){
  const max=items.reduce((m,b)=>Math.max(m, Math.abs(b.net)),0)||1
  if(!items.some(b=>b.count))return <Blank text={emptyLabel}/>
  return <div className="co-bars">{items.map(({label,count,net,entries})=>
    <button className="co-bar" key={label} disabled={!count} onClick={()=>ctx.drill(label+unit,entries)}>
      <span>{label}{unit}</span><em>{units(count)}</em><div><i style={{width:(Math.abs(net)/max*100)+'%'}} className={tone(net)}/></div>
      <b className={tone(net)}>{count?money(net):'—'}</b>
    </button>)}</div>
}
function Hours({rows,ctx}){
  const items=bins(rows,g=>new Date(g.start).getUTCHours(),Array.from({length:24},(_,i)=>i))
  const max=items.reduce((m,b)=>Math.max(m,Math.abs(b.net)),0)||1
  return <div className="co-hours">{items.map(({label,count,net,entries})=>
    <button key={label} disabled={!count} onClick={()=>ctx.drill(label+':00 UTC',entries)} title={label+':00 · '+units(count)+' · '+money(net)}>
      <span><i className={tone(net)} style={{height:(Math.abs(net)*50/max)+'%'}}/></span>
      <small>{('0'+label).slice(-2)}</small>
    </button>)}</div>
}

function Finding({label,rows,ctx,advice}){
  return <button className="co-finding" disabled={!rows.length} onClick={()=>ctx.drill(label,rows)}>
    <span><b>{label}</b>{advice&&<small>{advice}</small>}</span>
    <span className={rows.length?'co-warn':'muted'}>{units(rows.length)} <ChevronRight size={16}/></span>
  </button>
}
function Ratings({grade,title,children}){
  return <div className="co-ratings">
    <div className="co-orbit" style={{'--co-mark':(grade||0)*3.6+'deg'}}><div>
      <b>{grade??'—'}</b><small>{title}</small>
    </div></div>
    <div>{children}</div>
  </div>
}
function Report({rows,open,ctx,metrics}){
  const rating=score(rows)
  const checks=[
    ['未设置开仓止损',g=>g.market==='perp'&&!g.hasStop,'在模拟开仓前检查固定或移动止损设置。'],
    ['止损被放宽或撤掉',g=>g.widened>0,'记录每次调整的理由，再与原计划比较。'],
    ['实际亏损超过预算',g=>g.overBudget,'核对价差、滑点和手续费在损失中的占比。'],
    ['连亏后快速重开',g=>g.fast,'对比连续两笔亏损后 15 分钟内和其他时段的记录。'],
    ['连亏后增加仓位',g=>g.larger,'核对连亏后下一笔的名义金额和上一笔的差异。'],
    ['持有浮亏时加仓',g=>g.adds>0,'检查同方向已有持仓的成本，再复盘加仓理由。'],
    ['计划未写完整',g=>!g.completePlan,'练习在开仓前写下理由、退出条件和最大模拟亏损。'],
    ['目标前主动获利退出',g=>g.early,'对照目标价与实际退出均价，记录提前退出理由。'],
    ['发生强平',g=>g.liquidated,'核对入场杠杆、保护价与预估强平价之间的距离。']
  ].map(([label,test,advice])=>({label,rows:rows.filter(test),advice}))
  const priorities=checks.filter(c=>c.rows.length).sort((a,b)=>b.rows.length-a.rows.length).slice(0,3)
  const fast=rows.filter(g=>g.wait!=null&&g.wait>=0&&g.wait<300000)
  const noStop=open.filter(g=>g.market==='perp'&&!g.hasStop)
  return <>
    <div className="co-grid">
      <Card icon={Brain} title="交易行为评分" hint={units(rows.length)+' · 每项等权'} className="co-feature">
        <Ratings grade={rating?.grade} title={rating?'综合分':'待评估'}>
          {(rating?.checks||['风险控制','交易纪律','仓位管理','计划执行'].map(k=>[k,null])).map(([name,value,desc])=>
          <div key={name} title={desc} className="co-scale"><span>{name}</span><div><i style={{width:(value||0)+'%'}}/></div><b>{value??'—'}</b></div>)}
        </Ratings>
        {rating?<details className="co-explain"><summary>查看评分规则</summary>{rating.checks.map(([k,,desc])=><p key={k}>{k} · {desc}的占比</p>)}</details>:
          <p className="co-note">至少 5 笔完整交易后评分。样本不足时只显示已观察到的事实。</p>}
      </Card>
      <Card icon={Target} title="下次练习重点" hint="按出现笔数排序">
        {priorities.length?priorities.map((p,i)=><Finding key={p.label} {...p} ctx={ctx} label={'0'+(i+1)+'　'+p.label}/>):
          <Blank text={rows.length?'本期未命中诊断规则。可在相同回放区间复练，比较执行偏差。':'完成首笔模拟交易后，将依据本期记录列出最多三项改进建议。'}/>}
      </Card>
    </div>
    <div className="co-strip">
      <Metric title="已平仓净收益" value={money(metrics.net)} color={tone(metrics.net)} extra={units(rows.length)}/>
      <Metric title="盈利单持仓均时" value={timing(metrics.winHold)}/>
      <Metric title="亏损单持仓均时" value={timing(metrics.lossHold)}/>
      <Metric title="手续费 / 入场名义额" value={percentage(metrics.feeRate,3)} extra={money(metrics.charges)}/>
    </div>
    <div className="co-grid">
      <Card icon={Search} title="逐笔诊断" hint="点击查看依据">
        {checks.map(c=><Finding key={c.label} label={c.label} rows={c.rows} ctx={ctx}/>)}
        {open.length>0&&<Finding label="在持仓中 · 开仓未设止损" rows={noStop} ctx={ctx}/>}
      </Card>
      <div className="co-stack">
        <Card icon={Clock3} title="重复开仓成本" hint="上次平仓后 5 分钟内">
          <Finding label={'合计手续费 '+money(total(fast,'fees'))} rows={fast} ctx={ctx}/>
          <p className="co-note">按完整交易汇总双边手续费。连亏与重开间隔按同一账户的全部成交顺序判断。</p>
        </Card>
        <Card icon={Gauge} title="杠杆表现" hint="净收益 · USD">
          <QuickBars items={bins(rows,g=>g.leverage).sort((a,b)=>a.label-b.label)} unit="×" ctx={ctx}/>
        </Card>
        <Card icon={Clock3} title="入场时段" hint={ctx.snap.blind?'盲测隐藏':'UTC · 净收益'}>
          {ctx.snap.blind?<Blank text="结束盲测后显示真实交易时段。"/>:<Hours rows={rows} ctx={ctx}/>}
        </Card>
      </div>
    </div>
    <p className="co-note"><Info size={14}/> 基于本地规则统计，只描述模拟操作。提前退出、重开等行为需要结合计划复盘，评分仅作训练参考。</p>
  </>
}

function Paths({snap}){
  const {equity,curve,settings,capitalChanges}=snap.account
  const points=curve.slice()
  if(points.length&&points.at(-1)[0]===snap.now)points[points.length-1]=[snap.now,equity]
  else points.push([snap.now,equity])
  const {normalized,drawdown}=performance({equity,curve:points,capitalChanges},settings.capital)
  let peak=100
  const dd=normalized.map(([,n])=>{peak=Math.max(n,peak);return 100*(peak-n)/peak})
  const values=points.map(p=>p[1])
  const lo=Math.min(...values), hi=Math.max(...values)
  const [active,set]=useState(null)
  const n=points.length
  const at=active==null?n-1:Math.min(active,n-1)
  const x=i=>i*1000/Math.max(1,n-1)
  const path=fn=>points.map((p,i)=>(i?'L':'M')+x(i).toFixed(2)+' '+fn(p,i).toFixed(2)).join('')
  const area=path((p,i)=>151+dd[i]/(drawdown||1)*44)
  const line=path(([t,v])=>hi===lo?64:120-(v-lo)/(hi-lo)*110)
  const green='var(--accent)',red='var(--down)'
  return <Card icon={Activity} title="账户权益与水下回撤" hint="当前账户全程 · 不随筛选变化">
    <div className="co-flex co-legend"><span>{when(snap,points[at][0])}</span><b>{money(values[at])}</b><span className="down">-{percentage(dd[at],2)}</span><span>最大回撤 {percentage(drawdown,2)}</span></div>
    <svg viewBox="0 0 1000 200" preserveAspectRatio="none" className="co-path" role="img" aria-label="上方为账户权益，下方为按调资前后收益率衔接的回撤"
      onPointerMove={e=>{const box=e.currentTarget.getBoundingClientRect();set(Math.max(0,Math.round((e.clientX-box.left)/box.width*(n-1))))}} onPointerLeave={()=>set(null)}>
      {[10,65,120,151,196].map(y=><path key={y} d={'M0 '+y+'H1000'} stroke="var(--line)" strokeDasharray="4 4"/>)}
      <path d={line+' L1000 128 H0 Z'} fill={green} opacity={n===1?0:.08}/>
      {n===1?<path d="M0 64H1000" stroke={green} strokeWidth="2"/>:<path d={line} stroke={green} strokeWidth="2" fill="none"/>}
      <path d={area+' L1000 151 H0 Z'} fill={red} fillOpacity=".24" stroke={red} strokeWidth="1.4"/>
      <path d={'M'+x(at)+' 0V200'} stroke="var(--muted)" strokeDasharray="4 3"/>
    </svg>
    <div className="co-flex co-caption"><span>{when(snap,points[0][0])}</span><span>按记录顺序 · 回撤已调整本金变动</span><span>{when(snap,points.at(-1)[0])}</span></div>
  </Card>
}

function Calendar({rows,ctx}){
  const year=new Date(ctx.snap.now).getUTCFullYear()
  const [choice,set]=useState(null)
  const years=[...new Set([year,...rows.map(g=>new Date(g.end).getUTCFullYear())])].sort((a,b)=>b-a)
  if(ctx.snap.blind)return null
  const y=choice||years[0]
  const grouped=bins(rows,g=>ymd(g.end)), data=new Map(grouped.map(b=>[b.label,b]))
  const max=grouped.reduce((x,b)=>Math.max(x,Math.abs(b.net)),0)||1
  const start=Date.UTC(y,0,1), length=(Date.UTC(y+1,0,1)-start)/DAY
  const gap=(new Date(start).getUTCDay()+6)%7
  return <Card title="全年收益热力图" icon={CalendarDays} hint={
    <select value={y} aria-label="年份" onChange={e=>set(+e.target.value)}>{years.map(n=><option value={n} key={n}>{n}</option>)}</select>}>
    <div className="co-calendar"><div className="co-year">
      {Array.from({length:gap},(_,i)=><i key={i}/>)}
      {Array.from({length},(_,i)=>{
        const t=start+i*DAY, d=ymd(t), bucket=data.get(d), v=bucket?.net||0
        const desc=d+(bucket?' · '+units(bucket.count)+' · '+money(v):'')
        return <button key={d} disabled={!bucket} title={desc} aria-label={desc} onClick={()=>ctx.drill(d,bucket.entries)}
          style={{background:bucket?'color-mix(in srgb, '+(v<0?'var(--down)':v>0?'var(--up)':'var(--muted)')+' '+(24+76*Math.abs(v)/max)+'%, var(--soft))':'var(--soft)'}}/>
      })}
    </div></div>
    <div className="co-flex co-caption"><span>按平仓日合并净收益 · UTC · 从周一到周日</span><span><b className="down">亏损</b>　深浅代表金额　<b className="up">盈利</b></span></div>
  </Card>
}
function Stats({rows,metrics:m,ctx,calendar}){
  const {snap}=ctx
  return <>
    <div className="co-strip">
      <Metric title="净收益" value={money(m.net)} color={tone(m.net)} extra={units(m.count)+'完整交易'}/>
      <Metric title="盈利因子" value={num(m.pf)} extra="总盈利 / 总亏损绝对值"/>
      <Metric title="每笔期望值" value={money(m.expectation)} extra={'胜率 '+percentage(m.winRate)}/>
      <Metric title="盈亏比" value={num(m.ratio)} extra="平均盈利 / 平均亏损绝对值"/>
      <Metric title="最大连续亏损" value={units(m.longest)} extra={'平均持仓 '+timing(m.hold)}/>
      <Metric title="平均不利变动 · MAE" value={percentage(m.mae,3)} extra={units(m.samples)+'有效样本'}/>
      <Metric title="平均有利变动 · MFE" value={percentage(m.mfe,3)} extra={units(m.samples)+'有效样本'}/>
      <Metric title="手续费占比" value={percentage(m.feeRate,3)} extra="分母为入场名义额"/>
    </div>
    <p className="co-note">单次入场持仓按成交价及回放收盘价或本机采样价计算方向调整后的 MAE 和 MFE，不含杠杆，可能漏掉盘中极值。分母为零时显示 —。</p>
    <Paths snap={snap}/>
    <Calendar rows={calendar} ctx={ctx}/>
    <div className="co-grid">
      <Card icon={Coins} title="品种贡献" hint="净收益 · USD">
        <QuickBars items={bins(rows,g=>g.symbol).sort((a,b)=>b.net-a.net)} ctx={ctx}/>
      </Card>
      <Card icon={ChartColumn} title="方向对比" hint="净收益 · USD">
        <QuickBars items={bins(rows,g=>g.market==='spot'?'现货':sides[g.side],['现货','做多','做空'])} ctx={ctx}/>
      </Card>
      <Card icon={Gauge} title="杠杆与盈亏">
        <QuickBars items={bins(rows,g=>g.leverage).sort((a,b)=>a.label-b.label)} ctx={ctx} unit="×"/>
      </Card>
      <Card icon={Clock3} title="持仓周期">
        <QuickBars ctx={ctx} items={bins(rows,g=>hold(g)<900000?'不足 15 分':hold(g)<3600000?'15 分至 1 时':hold(g)<DAY?'1 至 24 小时':'至少 1 天',
          ['不足 15 分','15 分至 1 时','1 至 24 小时','至少 1 天'])}/>
      </Card>
      {!snap.blind&&<Card icon={CalendarDays} title="开仓星期" hint="UTC · 净收益">
        <QuickBars items={bins(rows,g=>'周'+labels[(new Date(g.start).getUTCDay()+6)%7],labels.map(k=>'周'+k))} ctx={ctx}/>
      </Card>}
      <div className="co-stack">
        {!snap.blind&&<Card icon={Clock3} title="入场时段" hint="UTC · 净收益"><Hours rows={rows} ctx={ctx}/></Card>}
        <Card icon={Coins} title="交易成本" hint="已计入净收益">
          <div className="co-flex"><span>手续费</span><b>{money(m.charges)}</b><span>资金费净额</span><b>{money(m.funding)}</b></div>
          <p className="co-note">成交价已包含实际模拟滑点，不重复扣除。</p>
        </Card>
      </div>
    </div>
  </>
}

function Mind({rows,ctx,fills}){
  const [type,change]=useState('mood'),[filter,choose]=useState('all')
  const subset=fills.filter(f=>!f.funding)
  const selectedFills=subset.filter(f=>filter==='all'||(filter==='notes'?f.note:f.mood===filter))
  const streak=rows.filter(g=>g.streak>=2)
  const marked=subset.filter(f=>f.mood)
  return <>
    <div className="co-grid">
      <Card icon={HeartPulse} title="状态与净收益" hint={<div className="co-tags">
        {[['mood','首次开仓'],['exitMood','最终平仓']].map(([k,t])=><button key={k} onClick={()=>change(k)} className={selected(k===type)}>{t}</button>)}
      </div>}>
        <QuickBars items={bins(rows.filter(g=>g[type]),g=>choices[g[type]],Object.values(choices))} ctx={ctx}
          emptyLabel="开仓和平仓时都可以选填状态。也可以在下方补录已有成交。"/>
        <p className="co-note">仅使用主动选择的状态，每笔完整交易计一次。样本只反映关联，不推断你的感受或原因。</p>
      </Card>
      <Card icon={Waves} title="连续亏损后的行为" hint="前序连续亏损 ≥ 2 笔">
        <Finding label="此后的完整交易" rows={streak} ctx={ctx}/>
        <Finding label="15 分钟内再次开仓" rows={streak.filter(g=>g.fast)} ctx={ctx}/>
        <Finding label="入场名义额高于前一笔" rows={streak.filter(g=>g.larger)} ctx={ctx}/>
        <div className="co-flex co-pulse"><Metric title="连亏后净收益" value={money(total(streak,'net'))}/>
          <Metric title="已标注成交" value={marked.length+' / '+subset.length}/></div>
      </Card>
    </div>
    <Card icon={BookOpen} title="开平仓记录" hint={<select aria-label="筛选心理状态" value={filter} onChange={e=>choose(e.target.value)}>
      <option value="all">全部状态</option><option value="">未标注</option><option value="notes">有复盘备注</option>
      {emotions.map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>}>
      {selectedFills.length?<Pager items={selectedFills} key={filter}>{page=><div className="tablewrap"><table>
        <thead><tr>{['流水','成交时间','交易','成交价','本次净变动','心理状态','备注','操作'].map(t=><th key={t}>{t}</th>)}</tr></thead>
        <tbody>{page.map(f=><tr key={f.id}>
          <td>#{f.id}</td><td>{when(ctx.snap,f.ts)}</td><td>{f.symbol} · {f.reason}</td>
          <td>{price(f.price,f.symbol)}</td><td className={tone(f.pnl)}>{money(f.pnl)}</td>
          <td>{choices[f.mood]||'—'} {f.mood&&(f.atOrder?'· 下单时':'· 补录')}</td>
          <td><div className="co-cut" title={f.note}>{f.note||'—'}</div></td>
          <td><button className="co-link" onClick={()=>ctx.edit(f)}><FilePenLine size={14}/>{f.note||f.mood?'编辑':'补录'}</button></td>
        </tr>)}</tbody>
      </table></div>}</Pager>:<Blank text="当前筛选条件下没有开平仓记录。"/>}
      <p className="co-note">按成交时间筛选，拆单与分批平仓会分别列出。净变动为该次流水的实际记账额。</p>
    </Card>
  </>
}

function Growth({data}){
  const {counts:c,sources,xp,level,challengeCount}=data
  const ranks=[[1,'交易新手'],[5,'市场观察者'],[10,'纪律交易员'],[20,'风险管理师'],[30,'策略研究员'],[50,'交易大师']]
  const title=ranks.filter(([n])=>level>=n).at(-1)[1]
  const achievements=[
    ['reviewDays',30,'复盘习惯','连续 30 个 UTC 日为不同成交留下复盘备注',CalendarDays],
    ['streakPlan',50,'执行纪律','连续 50 笔计划完整、遵守预算且未放宽止损',ShieldCheck],
    ['trades',100,'百次练习','完成 100 笔有持仓时间的完整交易',Star],
    ['blind',10,'盲测探索','完成 10 次有成交并走完全程的盲测',Crosshair],
    ['backtest',1,'策略起步','首次成功完成策略编辑器回测',FlaskConical],
    ['streakBudget',20,'守住预算','连续 20 笔有预算、未超支、未强平',Target],
    ['challenges',challengeCount,'全关通达','通过全部训练挑战',Trophy]
  ]
  const completed=achievements.filter(([k,n])=>c[k]>=n).length
  const sourcesText={plans:'执行纪律 · 每笔 3 XP',budgets:'遵守预算 · 每笔 2 XP',reviews:'记录复盘 · 每天 5 XP',
    challenges:'训练挑战 · 结算经验',tests:'首次回测 · 25 XP',blind:'完成盲测 · 每场 15 XP'}
  return <>
    <div className="co-grid">
      <Card icon={Award} title="个人成长" className="co-feature" hint={completed+' / '+achievements.length+' 枚成就'}>
        <Ratings grade={level} title="LEVEL"><div className="co-rank">
          <h2>{title}</h2><div className="co-flex"><span>{num(xp,0)} XP</span><span>{level===50?'已满级':'升级还需 '+(100-xp%100)+' XP'}</span></div>
          <div className="co-progress"><i style={{width:(level===50?100:xp%100)+'%'}}/></div>
        </div></Ratings>
        <div className="co-milestones">{ranks.map(([n,v])=><div key={n} className={level>=n?'co-reached':''}><b>Lv.{n}</b><br/>{v}</div>)}</div>
      </Card>
      <Card icon={Sparkles} title="成长经验" hint="每 100 XP 升一级">
        {Object.entries(sources).map(([k,v])=><div className="co-source" key={k}><span>{sourcesText[k]}</span><b>+ {v}</b></div>)}
      </Card>
    </div>
    <div className="co-badges">{achievements.map(([k,goal,name,rule,Icon])=>{
      const done=c[k]>=goal
      return <article key={k} className={'panel co-medal '+(done?'co-earned':'')}><div className="co-flex">
        <span className="co-symbol"><Icon size={24}/></span>
        {done?<span><BadgeCheck size={16}/> 已达成</span>:<span><CircleDashed size={14}/>{c[k]} / {goal}</span>}</div>
        <h3>{name}</h3><p>{rule}</p><div className="co-progress"><i style={{width:Math.min(100,c[k]/goal*100)+'%'}}/></div>
      </article>
    })}</div>
    <p className="co-note">汇总当前账户的实时模拟与保留的回放场次。连续交易在单一场次内统计，需实际持有一段时间。复盘按各笔首次保存非空备注的 UTC 日计算，清空备注或重置账户会重算进度。成长等级与挑战等级分别显示。</p>
  </>
}

function Summary({page,data,snap,save}){
  const [days,period]=useState(page==='coach'?7:0), [past,move]=useState(0)
  const [symbol,pick]=useState(''),[market,choose]=useState('')
  const [active,pop]=useState(null),[entry,edit]=useState(null)
  const byId=useMemo(()=>Object.fromEntries(data.fills.map(f=>[f.id,f])),[data])
  const annotated=useMemo(()=>evidence(data.groups,byId),[data,byId])
  const [from,to]=periods(snap.now,snap.blind?snap.anchor:0,days,past)
  const inWindow=ts=>ts>=from&&ts<to
  const within=g=>(!symbol||g.symbol===symbol)&&(!market||g.market===market)
  const universe=annotated.filter(within)
  const calendar=universe.filter(g=>g.end!=null)
  const rows=calendar.filter(g=>inWindow(g.end))
  const open=universe.filter(g=>g.end==null&&inWindow(g.start))
  const metrics=statistics(rows)
  const fills=data.fills.filter(f=>within(f)&&inWindow(f.ts))
  const oldest=data.fills.at(-1)?.ts
  const ctx={byId,snap,edit:f=>{pop(null);edit(f)},drill:(title,items)=>pop({title,items})}
  const title=page==='coach'?'本地交易诊断':page==='stats'?'完整交易表现':'交易心理记录'
  return <>
    <div className="co-filter">
      <div className="co-flex"><h2>{title}</h2><div className="co-tags">
        {[[1,'日报'],[7,'周报'],[30,'近 30 天'],[0,'全部']].map(([d,label])=><button key={d} className={selected(days===d)} onClick={()=>{period(d);move(0)}}>{label}</button>)}
      </div></div>
      <div className="co-flex">
        <select aria-label="筛选品种" value={symbol} onChange={e=>pick(e.target.value)}>
          <option value="">全部品种</option>{[...new Set(data.fills.map(f=>f.symbol))].sort().map(s=><option key={s}>{s}</option>)}
        </select>
        <select aria-label="筛选市场" value={market} onChange={e=>choose(e.target.value)}>
          <option value="">全部市场</option><option value="spot">现货</option><option value="perp">永续</option>
        </select>
        <button className="co-link" disabled={!rows.length} onClick={()=>ctx.drill('完整交易',rows)}>查看 {units(rows.length)} <ArrowRight size={14}/></button>
      </div>
    </div>
    <div className="co-flex co-caption">
      {days?<Steps at={when(snap,from).split(' 00:')[0]+' — '+when(snap,Math.min(to-1,snap.now))} disableBack={!oldest||from<=oldest} disableNext={!past}
        back={()=>move(past+1)} forward={()=>move(past-1)}/>:<span>全部记录</span>}
      <span>{snap.blind?'按练习时间':'UTC'} · 按最终平仓时间归组，含双边费用与资金费 {rows.length<10?' · 少于 10 笔，样本有限':''} {data.missing>0?' · 未能归组 '+data.missing+' 条流水':''}</span>
    </div>
    {page==='coach'?<Report {...{rows,open,ctx,metrics}}/>:page==='stats'?<Stats {...{rows,metrics,ctx,calendar}}/>:<Mind {...{rows,ctx,fills}}/>}
    {active&&<Breakdown ctx={ctx} {...active} close={()=>pop(null)}/>}
    {entry&&<Annotate fill={entry} snap={snap} save={save} close={()=>edit(null)}/>}
  </>
}

function Workspace({page,snap,request,notify}){
  const [data,set]=useState(null),[error,fail]=useState(''),[refresh,bump]=useState(0)
  const seq=useRef(0), generation=snap.generation
  const growth=page==='achievements'
  useEffect(()=>{
    const token=++seq.current
    fail('')
    request('/api/coach',{op:growth?'growth':'report',generation}).then(r=>{
      if(token===seq.current)set(r)
    }).catch(e=>{if(token===seq.current)fail(e.message)})
    return ()=>{seq.current++}
  },[generation,snap.account.history.length,snap.account.protections?.length,refresh,growth])
  async function save(body){
    const token=++seq.current
    const result=await request('/api/coach',{...body,generation})
    if(token===seq.current)set(result)
    else bump(v=>v+1)
    notify('已保存心理状态与复盘备注')
  }
  return <div className="co-view">
    {error&&<div className="co-flex co-alert" role="alert"><span>{error}</span><button className="co-link" onClick={()=>bump(v=>v+1)}><RefreshCw size={14}/> 重试</button></div>}
    {data?(growth?<Growth data={data}/>:<Summary {...{page,data,snap,save}}/>):!error&&<div className="loading">正在核对本地成交记录…</div>}
  </div>
}
export function Coach(props){
  if(props.snap.private)return <div className="panel co-blank"><LockKeyhole size={20}/>隐私模式已隐藏分析记录</div>
  return <Workspace key={[props.page,props.mode,props.snap.generation].join('/')} {...props}/>
}
export default Coach
