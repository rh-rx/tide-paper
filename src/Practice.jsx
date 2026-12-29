import React,{useEffect,useState} from 'react'
import {Clock3, EyeOff, Eye, ArrowRight, RotateCcw, FileUp, Check, Database} from 'lucide-react'
import {api, Modal, markets, symbols, money, num, formatRate} from './common'
import Compare from './Compare'

const tabs=[['new','新建练习'],['runs','我的场次'],['data','历史数据']]
const pairName=key=>key?key.split(':')[1]+'/USD · '+markets[key.split(':')[0]]:'多品种回放'
const date=ms=>new Date(ms).toLocaleString('sv-SE').slice(0,16)
const length=n=>n>0?(n>=12?Math.floor(n/12)+' 时 ':'')+(n%12?n%12*5+' 分':''):'—'
const asPair=key=>({market:key.split(':')[0],symbol:key.split(':')[1]})
const allKeys=symbols.flatMap(s=>['spot:'+s,'perp:'+s])
const sampleLabel=d=>d.name+' · '+num(d.count,0)+' 根 · '+d.version.slice(0,6)
export const visibleRange=s=>date(s.startTime+1)+' 至 '+date(s.endTime+1)

export function ComparePage({snap,symbol,market,open}){
  const [data,set]=useState(null), [error,fail]=useState('')
  useEffect(()=>{
    let stop=false
    api('library').then(d=>{if(!stop)set(d)}).catch(e=>fail(e.message))
    return()=>{stop=true}
  },[snap.generation])
  if(error||!data)return <div className="loading">{error||'正在读取本地历史样本…'}</div>
  if(data.blind||snap.blind)return <section className="panel pr-locked"><EyeOff size={25}/><h3>盲测进行中</h3>
    <p>策略对比会展示整段行情。请先在历史回放中结束盲测，再进行对比。</p>
    <button onClick={open}>返回历史回放</button></section>
  return <Compare snap={snap} datasets={data.datasets} initialSymbol={symbol} initialMarket={market}/>
}

function selectPair(value,options,onChange){
  return <label>交易品种<select aria-label="交易品种" value={value} onChange={e=>onChange(e.target.value)}>
    {options.map(k=><option key={k} value={k}>{pairName(k)}</option>)}</select></label>
}

function exampleCSV(minutes,perp){
  // Generate a short fictional price series to demonstrate the file format offline.
  const rows=['timestamp,open,high,low,close,volume'+(perp?',funding':'')]
  let open=100
  for(let n=0;n<360;n+=minutes){
    const close=+(100+Math.sin((n+minutes)/16)*2+(n+minutes)/250).toFixed(2)
    const row=[1704067200+n*60,open,(Math.max(open,close)+.1).toFixed(2),(Math.min(open,close)-.1).toFixed(2),close,20+n%11]
    if(perp)row.push(n%60===0?'0.0001':'')
    rows.push(row.join(','))
    open=close
  }
  return 'data:text/csv;charset=utf-8,'+encodeURIComponent(rows.join('\r\n'))
}

function PracticeList({sessions,act,busy}){
  return <div className="pr-list">
    {sessions.map((s,i)=><article key={s.id}>
      <div className="pr-title"><strong>{s.challenge?.name&&s.challenge.name+" · "}{pairName(s.key)}</strong>
        <span className={i===0?'up':'muted'}>{i===0?'当前 · ':''}{s.finished?'已结束':s.blind?'盲测':s.legacy?'旧版收盘价':'区间回放'}</span></div>
      <div className="pr-meta">第 {s.progress} / {s.steps} 步　·　{num(s.fills,0)} 条流水　·　样本 {s.dataset.slice(0,6)}</div>
      <div className="pr-row"><small>{s.startTime?visibleRange(s):'时间区间将在练习结束后揭晓'}<br/>场次 {s.id.slice(0,6)}　·　起始 {money(s.initial.capital)}</small>
        <div>{!!s.key&&(!s.blind||s.finished)&&<button disabled={busy} onClick={()=>act({action:'retry',id:s.id})}><RotateCcw size={13}/>重练</button>}
        {i>0&&<button className="pr-on" disabled={busy} onClick={()=>act({action:'resume',id:s.id})}>{s.finished?'查看结果':'继续练习'}</button>}</div>
      </div></article>)}
  </div>
}

function ImportPane({offline,samples,added,pending,setPending,fail,initial}){
  const [kind,source]=useState('csv'),[key,choose]=useState(initial),[period,interval]=useState(5)
  const [days,span]=useState(0)
  const [file,setFile]=useState(null), [name,rename]=useState('')
  const [success,saved]=useState('')
  async function load(){
    fail('');setPending(true);saved('')
    try{
      const body={source:kind,...asPair(key)}
      if(kind==='kraken'&&key.startsWith('perp:'))body.days=days
      if(kind==='csv'){
        if(!file||!file.size||file.size>20_000_000)throw Error('请选择 20 MB 以内的非空 CSV 文件')
        let text
        try{text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())}
        catch{throw Error('文件编码无效，请另存为 UTF-8 CSV')}
        Object.assign(body,{name:name.trim()||pairName(key).replace('/','-'),minutes:period,text})
      }
      const result=await api('import',body)
      const duplicate=samples.some(d=>d.id===result.id)
      saved((duplicate?'样本已存在，直接复用':'已保存到本机')+' · '+sampleLabel(result))
      added(result)
    }catch(e){fail(e.message)}finally{setPending(false)}
  }
  return <>
    <div className="pr-kind">{[['csv','导入 CSV'],['kraken','获取近期行情']].map(([k,t])=>
      <button key={k} type="button" aria-pressed={kind===k} disabled={pending} onClick={()=>{source(k);fail('');saved('')}}>{t}</button>)}</div>
    <div className="pr-grid">{selectPair(key,allKeys,choose)}
      {kind==='kraken'&&key.startsWith('perp:')&&<label>下载区间<select aria-label="下载区间" value={days} onChange={e=>span(+e.target.value)}>
       <option value="0">近期行情</option>{[7,30,90].map(n=><option key={n} value={n}>最近 {n} 天</option>)}</select></label>}
      {kind==='csv'&&<label>文件周期<select aria-label="文件周期" value={period} onChange={e=>interval(+e.target.value)}>
        <option value="5">5 分钟</option><option value="1">1 分钟 · 合并并保留明细</option></select></label>}
    </div>
    {kind==='csv'?<>
      <label className="pr-upload"><FileUp size={19}/><span>{file?.name||'选择本地 CSV 文件'}</span>
        <input type="file" accept=".csv,text/csv" disabled={pending} aria-label="选择 CSV" onChange={e=>{
          const f=e.target.files[0];setFile(f);rename(f?.name.replace(/\.csv$/i,'').slice(0,48)||'');fail('');saved('')
        }}/></label>
      {file&&<label>样本名称<input maxLength={48} value={name} onChange={e=>rename(e.target.value)}/></label>}
      <p>按时间升序，至少 30 根完整的 5 分钟 K 线，每份最多 30,000 根。时间为开盘时间，支持秒、毫秒或 ISO 格式。无时区时按 UTC 读取。</p>
      <code>timestamp,open,high,low,close,volume[,funding]</code>
      <a className="pr-example" href={exampleCSV(period,key.startsWith('perp:'))}
        download={'Tide-虚构示例-'+key.replace(':','-')+'-'+period+'m.csv'}>下载 {period} 分钟 CSV 示例（虚构行情）</a>
      <p>第一行数据从整 5 分钟开始。可选 funding 只在永续整点填写小数费率，其余留空。文件只在本机保存。</p>
    </>:<p>{offline?'当前以离线模式启动。请用普通模式启动后再获取，或直接导入 CSV。':'从 Kraken 读取已收盘的 5 分钟行情。永续可选 7、30、90 天，近期行情最多 720 根。只保存连续的区间，现货长区间请导入 CSV。'}</p>}
    {success&&<div role="status" className="pr-success"><Check size={15}/>{success}</div>}
    <button className="primary" type="button" disabled={pending||(kind==='csv'?!file:offline)} onClick={load}>
      {pending?'正在校验…':kind==='csv'?'校验并保存':'获取并保存'}</button>
    <div className="pr-title"><strong>本地样本 · {samples.length}</strong></div>
    <div className="pr-samples">{samples.map(d=><div key={d.id}>
      <Database size={15}/><span>{d.name}<small>{d.keys.length===1?pairName(d.keys[0]):d.keys.length===2?'BTC、ETH · 永续':'四币种 · 现货与永续'} · {d.detailed?'有分钟明细':'5 分钟'} · {d.version.slice(0,6)}</small></span>
      <b>{num(d.count,0)} 根</b></div>)}</div>
  </>
}

export default function Practice({page,snap,submit,onClose,busy,initial}){
  const [tab,change]=useState(page),[lib,store]=useState(null),[dataset,pick]=useState(snap.session.dataset)
  const [pair,choose]=useState(initial),[steps,setSteps]=useState('72'),[blind,hide]=useState(true)
  const [capital,setCapital]=useState(String(snap.account.settings.capital))
  const [manual,locate]=useState(false),[start,offset]=useState(''),[pending,setPending]=useState(false)
  const [issue,fail]=useState(''),[sessionId]=useState(snap.session.id)
  const disabled=busy||pending
  useEffect(()=>{
    let stop=false
    api('library').then(data=>{
      if(stop)return
      store(data)
      const sample=data.datasets.find(d=>d.id===dataset)||data.datasets[0]
      setSteps(String(Math.min(72,sample.count-1-sample.lead)))
    }).catch(e=>fail(e.message))
    return()=>{stop=true}
  },[])
  function added(d){
    store(v=>({...v,datasets:v.datasets.some(x=>x.id===d.id)?v.datasets:[...v.datasets,d]}))
    pick(d.id);choose(d.keys[0]);setSteps(String(Math.min(72,d.count-1-d.lead)));offset('')
  }
  async function act(payload){
    if(disabled)return
    if(snap.session.id!==sessionId){fail('当前窗口的场次已更新，请关闭后重试。');return}
    fail('')
    await submit(payload,fail)
  }
  const sample=lib?.datasets.find(d=>d.id===dataset)
  const max=sample?sample.count-sample.lead-1:0
  const key=sample?.keys.includes(pair)?pair:sample?.keys[0]
  const settings=snap.account.settings
  function begin(e){
    e.preventDefault()
    act({action:'new',dataset,...asPair(key),steps:+steps,blind,settings:{...settings,capital:+capital},
         ...(!blind&&manual?{start:+start}:{})})
  }
  return <Modal title="回放训练" onClose={()=>{if(!disabled)onClose()}}>
   <div className="practice">
    <div className="pr-tabs">{tabs.map(([id,title])=><button key={id} aria-pressed={id===tab} disabled={disabled} onClick={()=>{change(id);fail('')}}>{title}</button>)}</div>
    {issue&&<div role="alert" className="cfg-error">{issue}</div>}
    {!lib?!issue&&<p>正在读取本地样本…</p>:tab==='runs'?<PracticeList sessions={lib.sessions} act={act} busy={disabled}/>:
     tab==='data'?<ImportPane offline={snap.offline} samples={lib.datasets} {...{added,pending,setPending,fail,initial}}/>:
     sample&&<form onSubmit={begin}>
      <label>历史样本<select aria-label="历史样本" value={dataset} onChange={e=>{
        const d=lib.datasets.find(x=>x.id===e.target.value)
        pick(d.id);if(!d.keys.includes(pair))choose(d.keys[0]);setSteps(String(Math.min(72,d.count-1-d.lead)));offset('');fail('')
      }}>{lib.datasets.map(d=><option key={d.id} value={d.id}>{sampleLabel(d)}</option>)}</select></label>
      <div className="pr-grid">{selectPair(key,sample.keys,choose)}
       <label>起始本金 · USD<input required type="number" aria-label="起始本金" value={capital} min="1" max="100000000" step="0.01" onChange={e=>setCapital(e.target.value)}/></label>
      </div>
      <div className="pr-grid">
       <label>练习步数 · 最多 {max} 步<input required type="number" min="1" max={max} aria-label="练习步数" value={steps} onChange={e=>setSteps(e.target.value)}/></label>
       <div className="pr-clock"><Clock3 size={15}/>{length(+steps)}<small>每步 5 分钟</small></div>
      </div>
      <div className="pr-presets">{[12,36,72,144,288].filter(n=>n<max).concat(max).map(n=>
        <button type="button" key={n} aria-pressed={+steps===n} onClick={()=>setSteps(String(n))}>{n===max?'最长':length(n)}</button>)}</div>
      <div className="pr-kind">{[[true,'随机盲测',EyeOff],[false,'普通练习',Eye]].map(([v,t,Icon])=>
        <button key={t} type="button" aria-pressed={blind===v} onClick={()=>{hide(v);fail('')}}><Icon size={15}/>{t}</button>)}</div>
      {blind?<p>随机抽取未重复的区间，尽量避免重叠。盲测中隐藏真实日期并锁定策略对比，结束后可以重练。</p>:
       <><label className="pr-checkbox"><input type="checkbox" checked={manual} onChange={e=>locate(e.target.checked)}/>指定起点，否则随机抽取</label>
       {manual&&<label>起始 K 线索引 · {sample.lead} 至 {sample.count-1-steps}<input required type="number" min={sample.lead} max={sample.count-1-steps} value={start} onChange={e=>offset(e.target.value)}/></label>}</>}
      <div className="pr-details">
        <span>区间触发 · {sample.detailed?'1 分钟明细':'5 分钟高低价'}</span>
        <span>手续费 {formatRate(key.startsWith('spot')?settings.spotFee:settings.perpFee)}　滑点 {formatRate(settings.slippage)}</span>
      </div>
      <p>沿用当前费率和滑点。旧场次会自动保存到「我的场次」，可随时继续。</p>
      <button className="primary" disabled={disabled} type="submit">{blind?'开始盲测':'开始练习'} <ArrowRight size={16}/></button>
     </form>}
   </div>
  </Modal>
}
