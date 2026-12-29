import React,{useState} from 'react'
import {ArrowRight,RotateCcw,Wallet,SlidersHorizontal,ShieldCheck} from 'lucide-react'
import {DEFAULT_SETTINGS,Modal,money,num} from './common'

const defaults={...DEFAULT_SETTINGS,spotMaker:null,perpMaker:null,latencyMs:0,dynamic:false,partial:false,participation:.01,queuePct:0,
  budgetPct:1,dailyLimit:0,lossStreak:0,cooldown:30,warnLeverage:10}
const tabs=[['account','本金和费率',Wallet],['execution','模拟成交',SlidersHorizontal],['risk','风险管理',ShieldCheck]]
const schema={
  capital:['模拟本金','USD',1,100000000,2],
  spotFee:['现货 Taker','%',0,5,4,100],perpFee:['永续 Taker','%',0,5,4,100],
  spotMaker:['现货 Maker','%',0,5,4,100],perpMaker:['永续 Maker','%',0,5,4,100],
  slippage:['基础滑点','%',0,5,4,100],latencyMs:['委托延迟','毫秒',0,60000,0],
  participation:['流动性参与比例','%',.01,100,4,100],queuePct:['排在前方的比例','%',0,100,4,100],
  budgetPct:['单笔预算占权益','%',.01,100,2],dailyLimit:['单日亏损限额','USD',0,100000000,2],
  lossStreak:['连续亏损阈值','笔',0,50,0],cooldown:['冷静期','分钟',1,1440,0],warnLeverage:['高杠杆提醒','×',1,100,0]
}
const groups={account:['capital','spotFee','spotMaker','perpFee','perpMaker','slippage'],
  execution:['latencyMs','dynamic','partial','participation','queuePct'],
  risk:['budgetPct','dailyLimit','lossStreak','cooldown','warnLeverage']}
const display=(key,v)=>v==null?'':typeof v==='boolean'?v:String(+(v*(schema[key]?.[5]||1)).toFixed(5))
const convert=values=>Object.fromEntries(Object.entries(values).map(([k,v])=>[k,display(k,v)]))

export default function SettingsDialog({snap,submit,busy,onClose,initialTab}){
  const {account:a}=snap,locked=!!snap.challenge
  const [gen]=useState(snap.generation)
  const [tab,switchTab]=useState(locked?'risk':initialTab||'account')
  const [base]=useState(()=>convert({...defaults,...a.settings,...a.execution,...a.risk?.config}))
  const [draft,edit]=useState(base)
  const change=(k,v)=>edit(d=>({...d,[k]:v}))
  const changed=Object.keys(base).some(k=>base[k]!==draft[k])
  const next={account:{},execution:{},risk:{}},issues={}
  for(const [group,keys] of Object.entries(groups))for(const id of keys){
    const v=draft[id],bucket=id.endsWith('Maker')?'execution':group
    if(!schema[id]){next[bucket][id]=v;continue}
    const [label,unit,min,max,precision,scale=1]=schema[id]
    if(id.endsWith('Maker')&&!v){next.execution[id]=null;continue}
    if(!/^(?:\d+\.?\d*|\.\d+)$/.test(v)||+v<min||+v>max||(v.split('.')[1]?.length||0)>precision)
      issues[id]=label+'须为 '+min+' 至 '+max+' '+unit+'，'+(precision?'最多 '+precision+' 位小数':'请填整数')
    next[bucket][id]=+(+v/scale).toFixed(6)
  }
  const balance=a.cash+next.account.capital-a.settings.capital
  if(!issues.capital&&balance < -1e-8)issues.capital='减少的本金超过可用余额，请先撤单或平仓'
  const error=gen!==snap.generation?'账户已更新，请重新打开设置':!a.risk?'请重启本机服务以使用新版设置':Object.values(issues)[0]
  const field=(id,placeholder='')=><label className="cfg-field" key={id}>
    <span>{schema[id][0]}</span><span className="cfg-input"><input inputMode="decimal" type="text" maxLength={16} placeholder={placeholder}
      aria-label={schema[id][0]} disabled={busy} aria-invalid={!!issues[id]} value={draft[id]}
      onChange={e=>change(id,e.target.value.trim().replace(/[。．]/g,'.'))}/><span>{schema[id][1]}</span></span></label>
  function toggle(id,title,text){
    return <label className="or-toggle"><span><strong>{title}</strong><small>{text}</small></span><input type="checkbox" checked={draft[id]} disabled={busy} onChange={e=>change(id,e.target.checked)}/></label>
  }
  async function save(e){
    e.preventDefault()
    if(!error&&changed&&!busy&&await submit(locked?{action:'risk',risk:next.risk}:{action:'settings',settings:next.account,execution:next.execution,risk:next.risk}))onClose()
  }
  return <Modal title="交易设置" onClose={()=>{if(!busy)onClose()}}>
    <form className="config config19" onSubmit={save}>
      <div className="or-tabs">{tabs.map(([k,t,Icon])=><button key={k} type="button" disabled={locked&&k!=='risk'} aria-pressed={k===tab} onClick={()=>switchTab(k)}><Icon size={15}/>{t}</button>)}</div>
      <div className="cfg-scope">
        <strong className={snap.mode==='live'?'up':'warning'}>{locked?'挑战 · 本金与成本已锁定':snap.mode==='live'?'实时模拟':snap.session.key?'当前练习':'历史回放'}</strong>
        <button type="button" disabled={busy} onClick={()=>edit({...draft,...Object.fromEntries(groups[tab].map(k=>[k,display(k,defaults[k])]))})}><RotateCcw size={13}/>恢复本页默认</button>
      </div>
      {tab==='account'?<>
        {field('capital')}
        <div className="cfg-presets">{[1000,10000,50000,100000].map(n=><button key={n} type="button" aria-pressed={+draft.capital===n} onClick={()=>change('capital',String(n))}>{num(n,0)}</button>)}</div>
        <div className="cfg-preview"><span>可用余额</span><b>{money(a.cash)}</b><ArrowRight size={14}/><strong>{issues.capital?'—':money(Math.max(0,balance))}</strong></div>
        <p>调整本金只增减可用余额，保留持仓及流水。调资不计入盈亏。</p>
        <div className="or-grid">{field('spotFee')}{field('spotMaker','跟随 Taker')}{field('perpFee')}{field('perpMaker','跟随 Taker')}{field('slippage')}</div>
        <p>立即成交按 Taker 收费，挂入后成交按 Maker 收费。Maker 留空时跟随对应 Taker。费率与滑点范围 0% 至 5%。</p>
        <div className="cfg-example"><span>成交 1,000 USD</span><span>现货吃单 {money(next.account.spotFee*1000)}</span><span>永续吃单 {money(next.account.perpFee*1000)}</span></div>
      </>:tab==='execution'?<>
        {field('latencyMs')}
        <p>范围 0 至 60,000 毫秒。0 为即时处理。历史回放按可用的分钟或 5 分钟行情推进，无法精确还原毫秒级成交。</p>
        {toggle('dynamic','动态滑点','在基础滑点上按委托规模和估算流动性增加，额外最多 2%。')}
        {toggle('partial','部分成交和排队','按每次可用量分次成交，剩余委托可撤销。')}
        {draft.partial&&<div className="or-grid">{field('participation')}{field('queuePct')}</div>}
        <p>每次可用量按估算流动性乘参与比例计算，排在前方的量先消耗。参与比例为 0.01% 至 100%，排队比例为 0% 至 100%。</p>
        <p>回放按成交量估算，实时行情使用可用深度或成交量估算。无法还原真实撮合队列。</p>
      </>:<>
        <div className="or-grid">{groups.risk.map(k=>field(k))}</div>
        <p>单笔预算用于反算下单金额。杠杆达到指定倍数时提示风险。两项均不会代你下单。</p>
        <p>亏损限额和连亏阈值填 0 可关闭。按日累计已实现净变动（含费用），触及限额后到下个 UTC 日才解除。盲测从起点每 24 小时换日。</p>
        <p>连亏按完整平仓交易计算，冷静期从最后一笔亏损起算，回放按行情时间推进。限制生效时暂停开仓和增仓挂单，仍可减仓及撤单。</p>
      </>}
      {error&&<div className="cfg-error" role="alert">{error}</div>}
      <div className="dialogactions"><button type="button" className="secondary" disabled={busy} onClick={onClose}>取消</button>
        <button className="primary" type="submit" disabled={busy||!!error||!changed}>{busy?'保存中…':'保存设置'}</button></div>
    </form>
  </Modal>
}
