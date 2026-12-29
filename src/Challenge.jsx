import React, {useEffect, useState} from 'react'
import {ArrowRight,Award,CalendarDays,ChartNoAxesCombined,Check,ChevronDown,ChevronRight,
  CircleHelp,Clock3,Coins,EyeOff,History,Medal,MountainSnow,NotebookPen,ShieldCheck,
  Target,Trophy,Waves} from 'lucide-react'
import {api,markets,money,num,pct,tone,Modal} from './common'

const themes={
  daily:[CalendarDays,'#62e5c4','每个本地自然日可抽取一次。切换场次后仍可继续，提前结束也会用掉当天的机会。'],
  capital:[Target,'#85baff','以一万美元开始，目标是扣除交易成本后，权益增加至少 100 美元。'],
  small:[Coins,'#f1bf71','用 100 美元模拟本金争取 2 美元净收益，观察小额交易中的成本占比。'],
  survival:[ShieldCheck,'#8ed7b1','完成至少 8 笔有效交易。保持账户权益为正，全程避开强平。'],
  extreme:[Waves,'#fe967c','从所选品种波动排名前 10% 的窗口随机抽取。按每根 K 线含跳空的对数振幅累加排名。'],
  discipline:[NotebookPen,'#c6a6ff','结束时最近 20 笔完整交易须连续守纪。每次入场填写理由、退出条件和亏损上限，不放宽止损，不突破首次入场的亏损预算。'],
  drawdown:[ChartNoAxesCombined,'#70cae6','用一万美元本金争取 50 美元净收益。在整个挑战期间，权益从前期高点回落不能超过 1%。']
}

const pairName=k=>k.split(':')[1]+'/USD · '+markets[k.split(':')[0]]
const created=t=>new Date(t).toLocaleString('sv-SE').slice(0,16)
const hours=steps=>num(steps/12,1,0)+' 小时'
const color=r=>({'--ch-color':themes[r.kind][1]})
const icon=(r,size=21)=>React.createElement(themes[r.kind][0],{size,strokeWidth:1.75})
const round=(n)=>num(n,0)+' 分'
const status=c=>c.finished?c.status:c.progress?'继续挑战':'进入挑战'

function Rules(){
  return <details className="ch-rules">
    <summary><CircleHelp size={15}/>通关与计分规则 <ChevronDown size={14}/></summary>
    <p>走完全部步数，至少完成一笔有效交易，满足关卡目标，全程无强平。结束时应空仓且没有挂单。提前结束、有未结持仓或委托、无有效交易均不计分。</p>
    <p>同一仓位从入场到全部平仓算一笔，分批平仓合并计算。入场、平仓时间相同的交易不计为有效交易，并中断守纪连续记录。每次操作及回放推进后，按权益相对先前峰值的跌幅计算最大回撤。</p>
    <p>净收益最高 40 分，达标取满分，没有收益目标的关卡按 1% 计算。回撤控制最高 30 分，回撤达到关卡上限或发生强平时为 0 分。执行纪律最高 30 分，按有效交易中的守纪比例计算。</p>
    <p>每次入场都需填写理由、退出条件及最大模拟亏损，且不放宽止损、不超过首次入场的亏损预算、未强平，才计为守纪。计划文字由自己复核。低于要求笔数时各项按完成比例折算。</p>
    <p>计分后按得分累积经验，通关额外奖励 25 XP。每 150 XP 升一级，最高 6 级。普通重练不计挑战成绩。</p>
  </details>
}

function Result({ch}){
  const achieved=ch.kind==='discipline'?ch.streak:ch.trades
  return <div className="ch-result">
    <div className="ch-result-title">{ch.passed?<Medal size={19}/>:icon(ch,19)}
      <b>{ch.passed?'已获得「'+ch.badge+'」徽章':ch.status}</b>
      <strong>{ch.finished?'':'暂估 '}{round(ch.score)}{ch.finished?' · +'+ch.xp+' XP':''}</strong>
    </div>
    <p>{ch.objective}　·　{ch.progress} / {ch.steps} 步</p>
    <div className="ch-numbers">
      <span>净收益率<b className={tone(ch.returnPct)}>{pct(ch.returnPct)}</b></span>
      <span>最大回撤<b className={ch.maxDrawdown>ch.limit?'down':''}>{num(ch.maxDrawdown)}%</b></span>
      <span>有效交易<b>{ch.trades} 笔</b></span>
      <span>连续守纪<b>{ch.streak} 笔</b></span>
    </div>
    {(!ch.finished||ch.eligible)&&<p>收益 {ch.points.profit} / 40　回撤控制 {ch.points.risk} / 30　纪律 {ch.points.discipline} / 30</p>}
    {ch.finished&&!ch.passed&&<p className="warning">{ch.problems?.join(' · ')}{!ch.eligible?' · 本场不计分':''}</p>}
    {!ch.finished&&<p className="warning">{achieved<ch.required?'还需 '+(ch.required-achieved)+' 笔'+(ch.kind==='discipline'?'连续守纪':'有效')+'交易。':''}
      {ch.liquidations||ch.maxDrawdown>ch.limit?'已触及失败条件，仍可继续练习。':''}
      {ch.remaining?'请在结束前平仓并撤单。':''}</p>}
  </div>
}

export function ChallengeBar({snap,navigate}){
  const [open,show]=useState(false)
  const ch=snap?.challenge
  if(!ch)return null
  const warn=ch.remaining>0&&!ch.finished&&ch.steps-ch.progress<=3
  return <>
    <section className="ch-bar panel" style={color(ch)} aria-label="本场挑战进度">
      <strong>{icon(ch,17)} {ch.name}</strong>
      <span>{ch.objective}</span>
      <span>收益 <b className={tone(ch.returnPct)}>{pct(ch.returnPct)}</b></span>
      <span>回撤 <b className={ch.maxDrawdown>ch.limit?'down':''}>{num(ch.maxDrawdown)}%</b></span>
      <span>{ch.kind==='discipline'?'连续守纪 '+ch.streak:'有效交易 '+ch.trades} 笔</span>
      {ch.finished?<strong>{ch.status} · {round(ch.score)} · +{ch.xp} XP</strong>:
        warn?<b className="warning">结束前请平仓并撤单</b>:ch.liquidations||ch.maxDrawdown>ch.limit?<b className="warning">已触及失败条件</b>:null}
      <button onClick={()=>show(true)}>{ch.finished?'查看成绩':'挑战详情'}<ChevronRight size={14}/></button>
    </section>
    {open&&<Modal title={ch.name} onClose={()=>show(false)}>
      <div className="ch-dialog" style={color(ch)}>
        <Result ch={ch}/>
        <p>{themes[ch.kind][2]}</p>
        <Rules/>
        <button className="primary" onClick={()=>{show(false);navigate('challenge')}}>前往挑战中心</button>
      </div>
    </Modal>}
  </>
}

function Profile({profile:p,tab,change}){
  return <section className="ch-profile panel">
    <div className="ch-level"><div className="ch-emblem"><MountainSnow size={25}/></div>
      <div><div className="ch-level-row"><b>Lv.{p.level}　{p.title}</b><small>{num(p.xp,0)} {p.next?' / '+p.next:''} XP</small></div>
        <div className="ch-progress"><i style={{width:p.progress+'%'}}/></div></div>
    </div>
    <div className="ch-stat"><small>完成场次</small><b>{p.completed}</b></div>
    <div className="ch-stat"><small>成功通关</small><b>{p.passed}</b></div>
    <div className="ch-stat"><small>个人最高分</small><b>{p.best}</b></div>
    <button className="ch-badge-link" onClick={()=>change(tab==='badges'?'list':'badges')}><Award size={18}/> 徽章 {p.badges.length} / 7 <ChevronRight size={14}/></button>
  </section>
}

function Setup({rule:r,snap,datasets,busy,close,act}){
  const [dataset,pick]=useState(snap.session?.dataset)
  const [selected,choose]=useState(snap.session?.key)
  const [issue,fail]=useState('')
  const sample=datasets.find(d=>d.id===dataset)||datasets[0]
  const pair=sample.keys.includes(selected)?selected:sample.keys[0]
  const [market,symbol]=pair.split(':')
  const available=sample.count-1-sample.lead
  const enough=available>=r.steps
  return <Modal title={r.name} onClose={close}>
    <div className="ch-dialog" style={color(r)}>
      <div className="ch-goal">{icon(r)}<strong>{r.objective}</strong></div>
      <p>{themes[r.kind][2]}</p>
      <label>历史样本<select value={sample.id} disabled={busy} onChange={e=>{pick(e.target.value);fail('')}}>
        {datasets.map(d=><option key={d.id} value={d.id}>{d.name} · {num(d.count,0)} 根 · {d.version.slice(0,6)}</option>)}
      </select></label>
      <label>交易品种<select value={pair} disabled={busy} onChange={e=>{choose(e.target.value);fail('')}}>
        {sample.keys.map(k=><option value={k} key={k}>{pairName(k)}</option>)}
      </select></label>
      <div className="ch-setup-info"><b>{money(r.capital)}</b><span><Clock3 size={14}/>{r.steps} 步 · {hours(r.steps)}</span><span><EyeOff size={14}/>盲测</span></div>
      <p>本金和成本固定，手续费 {market==='spot'?'0.1%':'0.05%'}，滑点 0.01%。将自动保存原场次并新建独立回放账户。</p>
      <p className="ch-hint">至少完成 {r.required} 笔有效交易，全程无强平，走完全部步数前平仓并撤单。提前结束不计分。</p>
      <Rules/>
      {(!enough||issue)&&<div role="alert" className="ch-error">{!enough?'此样本预热后仅剩 '+available+' 步，请选择更长的样本。':issue}</div>}
      <button className="primary" disabled={!enough||busy||snap.mode!=='replay'}
        onClick={()=>{fail('');act({action:'challenge',challenge:r.kind,dataset:sample.id,market,symbol},fail)}}>
        {busy?'正在创建…':'开始挑战'} <ArrowRight size={17}/>
      </button>
    </div>
  </Modal>
}

function Art(){
  return <svg className="ch-art" viewBox="0 0 250 180" fill="none" aria-hidden="true">
    {[74,56,38,20].map(n=><circle key={n} cx="154" cy="81" r={n} stroke="currentColor" opacity=".19" strokeDasharray={n===56?'3 4':undefined}/>)}
    <path d="M27 81h222 M154 0v175" stroke="currentColor" opacity=".23" strokeDasharray="3 6"/>
    <path d="m6 145 38-22 27 1 32-33 23 7 28-17 20-14 16-4 22-31 34-11" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"/>
    <circle cx="154" cy="81" r="5" fill="currentColor"/>
    <circle cx="154" cy="81" r="9" stroke="currentColor"/>
  </svg>
}

function ChallengeCard({r,records,best,daily,onChoose,onView}){
  const featured=r.kind==='daily'
  const earned=records.some(s=>s.challenge.kind===r.kind&&s.challenge.passed)
  const old=featured&&daily
  return <button className={'ch-card panel'+(featured?' ch-daily':'')} style={color(r)} onClick={()=>old?onView(old):onChoose(r)}>
    {featured&&<Art/>}
    <div className="ch-card-top"><i>{icon(r)}</i>{earned&&<span><Check size={13}/>{r.badge}</span>}</div>
    <h3>{r.name}</h3>
    <p>{r.objective}</p>
    <div className="ch-meta">{money(r.capital).split('.')[0]}<i/> {r.steps} 步 <i/>{hours(r.steps)}</div>
    <div className="ch-card-base"><small>{best!=null?'最佳 '+round(best):featured?'每日限一次':'尚无成绩'}</small>
      <strong>{old?(old.finished?'查看今日结果':'继续今日挑战'):'选择挑战'} <ArrowRight size={14}/></strong></div>
  </button>
}

function Records({records,view}){
  const [filter,select]=useState('all')
  const visible=records.filter(s=>filter==='all'||(filter==='passed'?s.challenge.passed:filter==='open'?!s.finished:s.finished))
  return <div className="ch-records">
    <div className="ch-filters">{[['all','全部'],['open','进行中'],['ended','已结束'],['passed','已通关']].map(([v,t])=>
      <button key={v} aria-pressed={filter===v} onClick={()=>select(v)}>{t}</button>)}</div>
    {!visible.length&&<p className="ch-empty panel">暂无符合条件的挑战记录</p>}
    {visible.map(s=>{
      const ch=s.challenge
      return <details className="ch-record panel" key={s.id} style={color(ch)}>
        <summary>
          <span className="ch-record-icon">{icon(ch,19)}</span>
          <span><b>{ch.name}</b><small>{pairName(s.key)} · {created(s.created)} 创建</small></span>
          <span className="ch-steps">{s.progress} / {s.steps} 步</span>
          <span className={ch.passed?'up':''}>{ch.status}</span><b>{ch.finished?round(ch.score):'—'}</b><ChevronDown size={16}/>
        </summary>
        <div className="ch-record-full"><Result ch={ch}/>
          <button className="ch-more" onClick={()=>view(s)}>{ch.finished?'查看本场复盘':status(ch)} <ArrowRight size={14}/></button>
        </div>
      </details>
    })}
  </div>
}

function Badges({rules,records}){
  return <div className="ch-grid">
    {rules.map(r=>{
      const won=records.filter(s=>s.challenge.kind===r.kind&&s.challenge.passed)
      return <article key={r.kind} className={'ch-medal panel'+(won.length?'':' ch-locked')} style={color(r)}>
        <div className="ch-emblem"><Award size={32}/></div><h3>{r.badge}</h3>
        <p>{r.name} · {won.length?'通关 '+won.length+' 次':'尚未解锁'}</p>
        <small>{won.length?'首次获得于 '+created(won.at(-1).created).slice(0,10):r.objective}</small>
      </article>
    })}
  </div>
}

export default function Challenge({snap,submit,busy,navigate}){
  const [data,store]=useState(null),[tab,change]=useState('list'),[rule,pick]=useState(null)
  const [error,fail]=useState(''),[reload,retry]=useState(0)
  useEffect(()=>{
    let stop=false
    fail('');pick(null)
    api('library').then(value=>{if(!stop)store(value)}).catch(e=>{if(!stop)fail(e.message)})
    return()=>{stop=true}
  },[snap.generation,reload])
  if(!data?.challenges)return <div className="loading">{error||(!data?'正在读取训练进度…':'请重启 Tide 服务后使用训练挑战')}
    {error&&<button className="ch-more" onClick={()=>retry(reload+1)}>重新载入</button>}</div>
  const {rules,profile,bestByKind,daily}=data.challenges
  const records=data.sessions.filter(s=>s.challenge).sort((a,b)=>b.created-a.created)
  const today=records.find(s=>s.id===daily)
  const current=records.find(s=>!s.finished)
  const ready=snap.mode==='replay'
  async function act(req,onFail){
    if(busy||!ready)return
    if(data.sessions[0]?.id!==snap.session?.id){onFail('当前场次已改变，请重新打开挑战中心。');return}
    if(await submit(req,onFail))pick(null)
  }
  function view(s){
    if(!ready){fail('请先切换到历史回放');return}
    if(s.id===snap.session.id)navigate(s.finished?'journal':s.key.split(':')[0])
    else act({action:'resume',id:s.id},fail)
  }
  return <div className="ch-hub">
    <Profile profile={profile} tab={tab} change={change}/>
    <div className="ch-row">
      <div className="ch-tabs">{[['list','训练挑战',Trophy],['history','挑战记录',History],['badges','我的徽章',Medal]].map(([id,t,Icon])=>
        <button key={id} aria-pressed={tab===id} onClick={()=>{fail('');change(id)}}><Icon size={16}/>{t}</button>)}</div>
      {current&&tab==='list'&&<button className="ch-more" onClick={()=>view(current)}>继续{current.challenge.name} · {current.progress}/{current.steps} <ArrowRight size={14}/></button>}
    </div>
    {!ready&&<p className="ch-error">请切换到「历史回放」再开始挑战。</p>}
    {error&&<p role="alert" className="ch-error">{error}</p>}
    {tab==='list'?<>
      <div className="ch-grid">{rules.map(r=><ChallengeCard key={r.kind} r={r} records={records} best={bestByKind[r.kind]} daily={today}
        onChoose={r=>{fail('');pick(r)}} onView={view}/>)}</div>
      <Rules/>
    </>:tab==='history'?<Records records={records} view={view}/>:<Badges rules={rules} records={records}/>}
    {rule&&<Setup {...{rule,snap,busy,act,datasets:data.datasets}} close={()=>{if(!busy)pick(null)}}/>}
  </div>
}
