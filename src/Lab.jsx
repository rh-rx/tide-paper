import React,{useState,useEffect,useRef,useMemo} from 'react'
import {Activity,ArrowRight,ChevronLeft,ChevronRight,Clock3,FlaskConical,GitBranch,History,LockKeyhole,Pause,Play,Plus,RefreshCw,Save,Trash2} from 'lucide-react'
import {money,num,signed,tone} from './common'

const ip=14
const numOrNull=x=>x===''?null:Number(x)
const asMoney=n=>num(n,8,2)
const date=t=>new Date(t).toLocaleString('sv-SE',{hour12:false})
const pairName=k=>k?.split(':')[1]+'/USD · '+(k?.startsWith('spot:')?'现货':'永续')
const colors=['var(--accent)','#a38bf4','#e4a956','#5b9bf0','#ed7194']
const keyChoices=[['ema','EMA'],['sma','MA'],['priceEma','收盘价 / EMA'],['priceSma','收盘价 / MA'],['rsi','RSI'],['volume','成交量 / 前均量'],['macd','MACD · DIF / DEA']]
const relations=[['up','上穿'],['down','下穿'],['gt','高于'],['lt','低于']]
const term=(kind='ema',op='up')=>({kind,op,period:kind==='volume'?20:kind==='rsi'?14:7,value:kind==='volume'?1:kind==='rsi'?70:25})
const defaultRule=()=>({name:'双均线实验',entryMode:'all',exitMode:'any',entry:[term(),term('rsi','lt'),term('volume','gt')],exit:[term('ema','down')],
    direction:'long',leverage:2,fraction:10,hold:24,stop:1.5,take:3})
const configNumber=(obj,keys)=>Object.fromEntries(Object.entries(obj).map(([key,v])=>[key,keys.includes(key)?numOrNull(v):v]))
const normalize=rule=>({...configNumber(rule,['fraction','leverage','take','stop','hold']),
  entry:rule.entry.map(t=>configNumber(t,['period','value'])),exit:rule.exit.map(t=>configNumber(t,['period','value']))})
const savedTitle=(s,i,n)=>(n-i)+'. '+s.config.name+' · '+date(s.created).slice(5,16)

function Field({label,aria=label,value,onChange,min=0,max,step='any',type='number',optional=false,options,disabled=false}){
  const props={'aria-label':aria,value:value??'',onChange:e=>onChange(e.target.value),disabled}
  return <label className="lab-field"><span>{label}</span>
    {options?<select {...props}>{options.map(([v,label])=><option key={v} value={v}>{label}</option>)}</select>
      :<input {...props} type={type} required={!optional} maxLength={type==='text'?40:undefined} min={min} max={max} step={step}
        placeholder={optional?'—':''}/>}
  </label>
}

function Terms({type,rule,change}){
  const entry=type==='entry',name=entry?'入场条件':'信号退出',join=type+'Mode',items=rule[type]
  const edit=(i,data)=>change({[type]:items.map((t,j)=>i===j?{...t,...data}:t)})
  return <section className="lab-terms">
    <div className="lab-row">
      <h3><i>{entry?'01':'02'}</i>{name}</h3>
      <div className="lab-switch">{[['all','全部满足'],['any','任一满足']].map(([id,txt])=>
        <button type="button" key={id} aria-label={name+txt} aria-pressed={rule[join]===id} onClick={()=>change({[join]:id})}>{txt}</button>)}</div>
    </div>
    {items.map(({kind,period,value,op},i)=>{
      const lhs=kind==='priceEma'||kind==='priceSma',cross=kind==='sma'||kind==='ema',macd=kind==='macd'
      const desc=name+(i+1)+' '
      return <div className="lab-predicate" key={i}>
        <Field label="指标" aria={desc+'指标'} options={keyChoices} value={kind} onChange={k=>edit(i,term(k,op))}/>
        {!macd&&<Field label={cross?'快线':'周期'} aria={desc+'周期'} min={2} max={500} step={1} value={period} onChange={x=>edit(i,{period:x})}/>}
        <Field label="关系" aria={desc+'关系'} options={relations} value={op} onChange={x=>edit(i,{op:x})}/>
        {!macd&&!lhs&&<Field label={cross?'慢线':kind==='rsi'?'水平':'倍数'} aria={desc+'比较值'} value={value}
          min={cross?Number(period)+1:0} max={kind==='rsi'?100:1000} step={cross?1:'any'} onChange={x=>edit(i,{value:x})}/>}
        <button type="button" className="lab-x" aria-label={desc+'移除'} title="移除条件" disabled={entry&&items.length===1}
          onClick={()=>change({[type]:items.filter((_,j)=>j!==i)})}><Trash2 size={ip}/></button>
      </div>
    })}
    {items.length<6&&<button type="button" className="lab-add" aria-label={entry?'添加入场条件':'添加退出条件'}
      onClick={()=>change({[type]:[...items,term('priceEma',entry?'up':'down')]})}><Plus size={ip}/> 添加条件</button>}
  </section>
}

function Plot({legs,times,count,progress,observed}){
  const [hover,point]=useState(null)
  const pos=Math.min(count,progress??count)
  const index=Math.min(hover??pos,pos)
  const {hi,lo,paths,base}=useMemo(()=>{
    let hi=-Infinity,lo=Infinity
    for(const leg of legs)for(const v of leg.curve){hi=Math.max(hi,v);lo=Math.min(lo,v)}
    const pad=Math.max(.01,(hi-lo)*.09)
    hi+=pad;lo-=pad
    const y=v=>182*(hi-v)/(hi-lo)
    // Envelope downsampling keeps both the peak and trough within each bucket.
    const paths=legs.map(({curve})=>{
      const points=[0],step=Math.max(1,Math.ceil(count/720))
      for(let i=1;i<curve.length-1;i+=step){
        let min=i,max=i
        for(let j=i+1;j<Math.min(curve.length-1,i+step);j++){
          if(curve[j]>curve[max])max=j
          if(curve[j]<curve[min])min=j
        }
        points.push(Math.min(min,max));if(min!==max)points.push(Math.max(min,max))
      }
      points.push(curve.length-1)
      return points.map(j=>(j*720/count).toFixed(2)+','+y(curve[j]).toFixed(2)).join(' ')
    })
    return {hi,lo,paths,base:y(legs[0].curve[0])}
  },[legs,count])
  const move=e=>{
    const b=e.currentTarget.getBoundingClientRect()
    point(Math.max(0,Math.min(count,Math.round((e.clientX-b.left)*count/b.width))))
  }
  return <div className="lab-plot">
    <div className="lab-row"><h3><Activity size={16}/>模拟权益 · USD</h3><small>{date(times(index))}</small></div>
    <div className="lab-legend">{legs.map((l,i)=><span key={i}><i style={{background:colors[i]}}/>{l.name} <b>{num(l.curve[index])}</b></span>)}</div>
    <div className="lab-graph" onPointerMove={move} onPointerLeave={()=>point(null)}>
      <svg role="img" aria-label="模拟权益曲线" viewBox="0 0 720 182" preserveAspectRatio="none">
        {[0,45.5,91,136.5,182].map(n=><line key={n} x1="0" x2="720" y1={n} y2={n} stroke="var(--line)"/>)}
        <line x1="0" x2="720" y1={base} y2={base} stroke="var(--muted)" strokeDasharray="4 6"/>
        {observed!=null&&observed<count&&<rect x={720*observed/count} width={720*(count-observed)/count} height="182" fill="var(--muted)" opacity=".10"/>}
        <g style={{clipPath:'inset(0 '+(100-100*pos/count)+'% 0 0)'}}>
          {paths.map((points,i)=><polyline key={i} points={points} fill="none" stroke={colors[i]} strokeWidth={i===0?2.2:1.9}
            vectorEffect="non-scaling-stroke" strokeDasharray={i===0?'':'7 3'}/>)}
        </g>
        <line x1={720*index/count} x2={720*index/count} y1="0" y2="182" stroke="var(--muted)"/>
      </svg>
      {[hi,(hi+lo)/2,lo].map((v,i)=><small key={i} style={{top:i*50+'%'}}>{num(v)}</small>)}
    </div>
    <div className="lab-row"><small>{date(times(0)).slice(0,16)}</small><small>{date(times(count)).slice(0,16)}</small></div>
  </div>
}

function Metrics({result,branch=false}){
  const {legs}=result
  const commonPoint=branch?result.observed+1:result.count
  return <div className="lab-table"><table>
    <thead><tr><th>方案</th>{branch&&<th>同段损益</th>}<th>净收益</th><th>最大回撤</th>
    {!branch&&<><th>完整交易</th><th>胜率</th><th>每笔期望</th></>}
    <th>手续费</th><th>资金费</th><th>顺序不定</th><th>期末权益</th></tr></thead>
    <tbody>{legs.map((l,i)=>{
      const paired=l.curve[commonPoint]-l.curve[0]
      return <tr key={i}><td><i style={{background:colors[i]}}/>{l.name}</td>
        {branch&&<td className={tone(paired)}>{signed(paired)}</td>}<td className={tone(l.net)}>{signed(l.net)}</td><td>{num(l.drawdown)}%</td>
        {!branch&&<><td>{l.rounds}</td><td>{l.win==null?'—':num(l.win,1)+'%'}</td><td>{signed(l.expectancy)}</td></>}
        <td>{num(l.fees,4,2)}</td><td>{signed(l.funding,4)}</td><td>{l.uncertain}</td><td>{money(l.equity)}</td></tr>
    })}</tbody></table></div>
}

function Ledger({legs}){
  const [index,setIndex]=useState(0), [page,setPage]=useState(0)
  const leg=legs[Math.min(index,legs.length-1)],rows=leg.history
  const maxPage=Math.max(0,Math.ceil(rows.length/12)-1),p=Math.min(page,maxPage)
  return <section className="lab-ledger">
    <div className="lab-row"><h3>成交明细 <em>{rows.length}</em></h3>
      <div className="lab-switch">{legs.map((s,i)=><button type="button" key={i} aria-pressed={leg===s}
        onClick={()=>{setIndex(i);setPage(0)}}>{s.name}</button>)}</div></div>
    {rows.length?<><div className="lab-table"><table>
      <thead><tr><th>时间</th><th>成交原因</th><th>成交价</th><th>数量</th><th>手续费</th><th>净变动</th><th>成交依据</th></tr></thead>
      <tbody>{rows.slice(p*12,p*12+12).map((h,i)=><tr key={i}>
        <td>{date(h.ts)}</td><td>{h.symbol||''} {h.reason}</td><td>{asMoney(h.price)}</td><td>{num(h.qty,9,0)}</td>
        <td>{num(h.fee,6,2)}</td><td className={tone(h.pnl)}>{signed(h.pnl,4)}</td>
        <td className="lab-reason">{h.trigger}{h.ambiguous&&<span className="warning"> · 另一结果 {h.alternative?.reason}</span>}</td>
      </tr>)}</tbody>
    </table></div>
    {maxPage>0&&<div className="lab-pager"><button type="button" disabled={!p} aria-label="上一页" onClick={()=>setPage(p-1)}><ChevronLeft size={16}/></button>
      <small>{p+1} / {maxPage+1}</small><button type="button" disabled={p===maxPage} aria-label="下一页" onClick={()=>setPage(p+1)}><ChevronRight size={16}/></button></div>}
    </>:<p>本段没有成交。检查指标预热周期和条件组合。</p>}
  </section>
}

function Builder({catalog,api,notify,snap}){
  const [rules,setRules]=useState(catalog.rules)
  const [rule,setRule]=useState(defaultRule)
  const [choice,choose]=useState('')
  const sets=catalog.datasets, initial=sets.find(s=>s.count===8640&&s.keys.includes('perp:BTC'))||sets[0]
  const rates=snap.account.settings
  const [form,setForm]=useState({dataset:initial.id,key:initial.keys.includes('perp:BTC')?'perp:BTC':initial.keys[0],
    compare:'',split:70,capital:rates.capital,fee:+(rates.perpFee*100).toFixed(4),slip:+(rates.slippage*100).toFixed(4)})
  const [running,run]=useState(false), [error,fail]=useState(''), [test,setTest]=useState(null), [holdout,validate]=useState(null)
  const [phase,setPhase]=useState('practice')
  const result=phase==='practice'?test:holdout,locked=!!holdout
  const fields=useRef(null),output=useRef(null)
  const dataset=sets.find(s=>s.id===form.dataset)
  const spot=form.key.startsWith('spot:')
  function clear(){setTest(null);validate(null);setPhase('practice');fail('')}
  function change(patch){clear();setRule({...rule,...patch});choose('')}
  function update(patch){clear();setForm({...form,...patch})}
  function switchPair(key,dataset=form.dataset){
    const market=key.split(':')[0]
    update({key,dataset,fee:+(rates[market+'Fee']*100).toFixed(4)})
    if(market==='spot')change({leverage:1,direction:'long'})
  }
  function load(id){
    const c=rules.find(x=>x.id===id)?.config||defaultRule()
    change(spot?{...c,direction:'long',leverage:1}:c);choose(id)
  }
  async function perform(task){
    run(true);fail('')
    try{
      const strategy=normalize(rule)
      if(task==='save'){
        const saved=await api({action:'save',strategy})
        setRules(v=>[saved,...v]);choose(saved.id);notify('已保存策略版本');return
      }
      const [market,symbol]=form.key.split(':')
      const data=await api({...configNumber(form,['split','capital','fee','slip']),market,symbol,
        action:'run',phase:task,ticket:test?.ticket,strategy})
      if(task==='practice')setTest(data);else validate(data)
      setPhase(task)
      requestAnimationFrame(()=>output.current?.scrollIntoView({behavior:'smooth',block:'start'}))
    }catch(e){fail(e.message)}finally{run(false)}
  }
  const numeric=(k,label,min,max,step)=> <Field label={label} min={min} max={max} step={step} value={rule[k]} onChange={x=>change({[k]:x})}/>
  const savedOptions=rules.map((s,i)=>[s.id,savedTitle(s,i,rules.length)])
  return <>
    <form className="lab-stack" ref={fields} onSubmit={e=>{e.preventDefault();perform('practice')}}>
      <section className="panel lab-top">
        <div className="lab-row"><h2><FlaskConical size={19}/>可视化策略编辑器</h2><span className="lab-pill">本地回测 · 5 分钟</span></div>
        <p>收盘确认信号，下一根开盘模拟执行。先在练习段调整参数，再锁定规则，用未参与调参的尾段验证。</p>
        <div className="lab-grid lab-grid-top">
          <Field label="载入策略" value={choice} options={[['','默认模板'],...savedOptions]} onChange={load} disabled={running||locked}/>
          <Field label="策略名称" type="text" value={rule.name} onChange={x=>change({name:x})} disabled={running||locked}/>
          <button type="button" className="lab-secondary" disabled={running} onClick={()=>perform('save')}><Save size={ip}/>保存新版本</button>
        </div>
      </section>
      <fieldset disabled={running||locked} className="lab-columns">
        <div className="panel lab-edit">
          <Terms type="entry" rule={rule} change={change}/>
          <Terms type="exit" rule={rule} change={change}/>
          <p>双均线填写快线和慢线周期。成交量与此前 N 根均量比较。MACD 采用 12、26、9，指标预热期间不触发信号。</p>
        </div>
        <div className="panel lab-edit">
          <h3><i>03</i>仓位与退出</h3>
          <div className="lab-grid">
            <Field label="交易方向" options={spot?[['long','买入']]:[['long','做多'],['short','做空']]} value={rule.direction} onChange={x=>change({direction:x})}/>
            <Field label="杠杆倍数" value={rule.leverage} min={1} max={100} step={1} disabled={spot} onChange={x=>change({leverage:x})}/>
            {numeric('fraction','余额占比 %',.01,100)}
            {numeric('take','止盈 %',0,99)}{numeric('stop','止损 %',0,99)}{numeric('hold','最长持有根数',0,30000,1)}
          </div>
          <p>单仓运行，永续使用逐仓。投入比例包含入场手续费。止盈、止损或持有期限填 0 可关闭对应规则。</p>
          <h3><i>04</i>数据与成本</h3>
          <div className="lab-grid lab-set">
            <Field label="历史样本" options={sets.map(s=>[s.id,s.name+' · '+s.count])} value={form.dataset} onChange={id=>{
              const s=sets.find(x=>x.id===id);switchPair(s.keys.includes(form.key)?form.key:s.keys[0],id)}}/>
            <Field label="交易对" options={dataset.keys.map(k=>[k,pairName(k)])} value={form.key} onChange={x=>switchPair(x)}/>
          </div>
          <div className="lab-grid">
            {[['capital','本金 USD',1,100000000,.01],['fee','单边手续费 %',0,5,.0001],['slip','滑点 %',0,5,.0001]].map(([k,label,min,max,step])=>
              <Field key={k} label={label} min={min} max={max} step={step} value={form[k]} onChange={x=>update({[k]:x})}/>)}
          </div>
          <div className="lab-grid lab-set">
            <Field label="对照策略" options={[['','不添加对照'],...savedOptions]} value={form.compare} onChange={x=>update({compare:x})}/>
            <Field label="练习段占比 %" value={form.split} min={50} max={90} step={1} onChange={x=>update({split:x})}/>
          </div>
          <div className="lab-split"><span style={{width:Math.min(90,Math.max(0,+form.split))+'%'}}/></div>
          <div className="lab-row"><small>练习段 · {Math.floor(dataset.count*form.split/100)} 根</small>
            <small>验证段 · {dataset.count-Math.floor(dataset.count*form.split/100)} 根</small></div>
        </div>
      </fieldset>
      <section className="panel lab-row lab-submit">
        <p>按时间划分，两段各自空仓起算。对照策略共用样本、本金、费率和滑点。</p>
        <div className="lab-actions">
          {locked?<button type="button" className="lab-secondary" onClick={clear}><RefreshCw size={ip}/>重新编辑</button>
            :<button type="submit" className="lab-primary" disabled={running}><Play size={ip}/>{running?'计算中…':'运行练习段'}</button>}
          <button type="button" className="lab-secondary" disabled={!test||locked||running} onClick={()=>perform('validation')}><LockKeyhole size={ip}/>锁定参数并验证</button>
        </div>
      </section>
    </form>
    {error&&<div role="alert" className="lab-error">{error}</div>}
    {result&&<section ref={output} className="panel lab-out">
      <div className="lab-row"><h2>回测结果 · {pairName(result.pair)}</h2>
        <div className="lab-switch">{[['practice','练习段'],['validation','验证段']].map(([id,title])=>
          <button key={id} type="button" disabled={id==='validation'&&!holdout} aria-pressed={id===phase} onClick={()=>setPhase(id)}>{title}</button>)}</div></div>
      {locked&&<p>参数已锁定。再次调参后请换用尚未查看的样本验证。</p>}
      <Plot legs={result.legs} count={result.count} times={n=>result.start+n*300000-(n?1:0)}/>
      <Metrics result={result}/>
      {result.legs.map((s,i)=><p key={i}><b>{s.name}</b> · {s.signals} 次入场信号 · {s.skipped} 次余额过低跳过 · {s.open?'期末持仓':'期末空仓'}
        {s.rounds<10&&<span className="warning"> · 完整交易少于 10 笔，样本偏少</span>}</p>)}
      <p>模拟整笔成交，半点差 0.005%，仅结算样本提供的资金费。持仓按期末收盘估值，不预扣离场费用。完整交易统计含双边成本。</p>
      <Ledger key={phase} legs={result.legs}/>
    </section>}
  </>
}

function TimeResult({result,live}){
  const last=result.count+1
  const [pos,jump]=useState(last),[playing,play]=useState(false)
  useEffect(()=>{
    if(!playing)return
    if(pos>=last){play(false);return}
    const timer=setTimeout(()=>jump(n=>Math.min(last,n+1)),160)
    return ()=>clearTimeout(timer)
  },[playing,pos,last])
  const at=i=>result.times[i]
  const paired=result.observed+1
  const delta=result.legs[1].curve[paired]-result.legs[0].curve[paired]
  return <section className="panel lab-out">
    <div className="lab-row"><h2><GitBranch size={18}/>分支对比</h2><span className="lab-pill">同段差额　{signed(delta)} USD</span></div>
    <Plot count={last} legs={result.legs} times={at} progress={pos} observed={paired}/>
    <div className="lab-play">
      <button type="button" className="lab-secondary" onClick={()=>{if(pos===last)jump(0);play(v=>!v)}}>
        {playing?<><Pause size={ip}/>暂停</>:<><Play size={ip}/>{pos===last?'重播':'播放'}</>}</button>
      <button type="button" aria-label="上一步" disabled={!pos} onClick={()=>{play(false);jump(pos-1)}}><ChevronLeft size={15}/></button>
      <input type="range" min="0" max={last} value={pos} aria-label="分支回放进度" onChange={e=>{jump(+e.target.value);play(false)}}/>
      <button type="button" aria-label="下一步" disabled={pos===last} onClick={()=>{play(false);jump(pos+1)}}><ChevronRight size={15}/></button>
      <small>{!pos?'决策前':pos===1?'决策后':(pos-1)+' / '+(last-1)}</small>
    </div>
    {paired<last&&<p className="warning">灰色区间只有分支模拟。原始记录截至 {date(at(paired))}，同段损益与差额只比较双方都有记录的区间。</p>}
    <Metrics result={result} branch/>
    <p>同段差额为当前分支减原始记录。表内其余指标按各条曲线的完整区间计算。{live?'横轴每步是一条保存时的行情采样。':'决策后每步推进一根五分钟 K 线。'}</p>
    {result.legs.slice(1).map((s,i)=><p key={i}><b>{s.name}</b> · {s.open?'期末持仓':'期末空仓'} · {s.pending} 笔待成交 {s.warning&&<span className="warning">{s.warning}</span>}</p>)}
    <Ledger legs={result.legs}/>
  </section>
}

function machineForm(ctx,evt){
  return {name:'分支 '+(ctx.saved.length+1),choice:ctx.first?'order':ctx.position&&evt.market==='perp'?'protect':'skip',
    amount:Math.max(.01,+ctx.amount.toFixed(4)),side:evt.market==='spot'?'buy':ctx.side,
    leverage:Math.max(1,Math.floor(ctx.leverage/2)),tp:ctx.tp?+ctx.tp.toFixed(8):'',sl:ctx.sl?+ctx.sl.toFixed(8):'',
    exitAt:0,percent:100}
}

function Decision({ctx,evt,api,book,notify}){
  const demo=book==='demo'
  const [saved,remember]=useState(ctx.saved)
  const [cfg,set]=useState(()=>machineForm(ctx,evt))
  const [steps,length]=useState(ctx.observed||Math.min(96,ctx.total))
  const [pinned,pin]=useState([])
  const [result,show]=useState(null),[pending,busy]=useState(false),[error,fail]=useState('')
  const [examined,change]=useState(false)
  const spot=evt.market==='spot'
  const form=useRef()
  const current=useRef(0)
  function update(patch){set({...cfg,...patch});change(true);fail('')}
  function compare(id){
    change(true)
    pin(pinned.includes(id)?pinned.filter(x=>x!==id):[...pinned,id])
  }
  async function simulate(save){
    if(!form.current.reportValidity())return
    const id=++current.current
    busy(true);fail('')
    try{
      const config=configNumber(cfg,['amount','leverage','percent','exitAt','tp','sl'])
      const next=await api({action:'fork',book,seq:evt.id,config,steps:numOrNull(steps),compare:pinned,save})
      if(current.current!==id)return
      if(next.saved){
        remember(all=>[next.saved,...all]);notify('分支已保存，原账户未改变')
        set(v=>({...v,name:'分支 '+(saved.length+2)}))
      }
      show(next);change(false)
    }catch(e){if(id===current.current)fail(e.message)}finally{if(id===current.current)busy(false)}
  }
  useEffect(()=>{if(demo)simulate(false);return()=>{current.current++}},[])
  const choices=[['skip',ctx.pending?'撤销原委托':'不提交这笔操作'],['hold','保留原有持仓与挂单'],['order','改为市价开仓']]
  if(ctx.position){choices.push(['close','立即减仓或平仓']);if(!spot)choices.push(['protect','重新设置止盈止损'])}
  const fx=(k,label,opts={})=><Field label={label} value={cfg[k]} onChange={x=>update({[k]:x})} {...opts}/>
  return <>
    <div className="lab-columns">
      <section className="panel lab-edit">
        <div className="lab-row"><h3><History size={17}/>决策前快照</h3><span className="lab-pill">{demo?'教学示例':ctx.live?'采样近似':'回放快照'}</span></div>
        <div className="lab-stats">
          <div><small>账户权益</small><b>{money(ctx.value)}</b></div>
          <div><small>可用资金</small><b>{money(ctx.cash)}</b></div>
          <div><small>参考价格</small><b>{asMoney(ctx.mark)}</b></div>
        </div>
        <div className="lab-event">
          <div className="lab-row"><b>{evt.symbol}/USD · {evt.reason} {evt.leverage}×</b><small>{date(evt.ts)}</small></div>
          <div className="lab-row"><small>原成交价 × 数量</small><b>{asMoney(evt.price)} × {num(evt.qty,8,0)}</b></div>
          <div className="lab-row"><small>止盈 / 止损</small><b>{asMoney(evt.tp)} / {asMoney(evt.sl)}</b></div>
          <div className="lab-row"><small>已观察 / 可回放步数</small><b>{ctx.observed} / {ctx.total}</b></div>
        </div>
        <p>{demo?'示例使用内置 BTC 永续行情与虚拟账户，原始操作为 500 美元保证金、5 倍做多。试试降低杠杆或调整保护价。':
          '从该笔成交所在撮合批次之前开始。分支保留当时的设置、持仓和挂单，不重复后续手动操作或调资。'}</p>
        {ctx.live&&<p className="warning">实时盘按保存时的有效报价近似重放，无法还原采样之间的波动、盘口深度或触发顺序。缺少报价时只沿用最近标记价，不模拟新成交。</p>}
        {ctx.pending&&<p>替换原委托时先在分支撤单，再按快照报价提交。跳过自动成交不会移除原有的保护价。</p>}
        {ctx.adjustments>0&&<p>比较时已从原始权益中扣除期间的净调资。</p>}
        {ctx.truncated&&<p className="warning">本次最多展示 30,000 个采样点。</p>}
        {ctx.observed===0&&<p>决策后尚无新增行情记录。{ctx.live?'等待更多采样后刷新。':'可在分支继续播放样本，原账户进度保持不变。'}</p>}
      </section>
      <form ref={form} className="panel lab-edit" onSubmit={e=>{e.preventDefault();simulate(false)}}>
        <fieldset className="lab-stack" disabled={pending}>
          <div className="lab-row"><h3><GitBranch size={16}/>替代决策</h3>
            <button type="button" className="lab-link" onClick={()=>update(machineForm({...ctx,saved},evt))}>重填参数</button></div>
          <div className="lab-grid lab-set">{fx('choice','操作',{options:choices})}{fx('name','分支名称',{type:'text'})}</div>
          {cfg.choice==='order'&&<div className="lab-grid">
            {fx('side','方向',{options:spot?[['buy','买入']]:[['long','做多'],['short','做空']]})}
            {fx('amount',spot?'金额 USD':'保证金 USD',{min:.01})}
            {fx('leverage','杠杆倍数',{min:1,max:100,step:1,disabled:spot})}
          </div>}
          {cfg.choice==='close'&&fx('percent','平仓比例 %',{min:1,max:100})}
          {!spot&&['order','protect'].includes(cfg.choice)&&<div className="lab-grid lab-double">
            {fx('tp','止盈价 · 可选',{optional:true})}{fx('sl','止损价 · 可选',{optional:true})}
          </div>}
          <div className="lab-grid lab-double">
            <Field label="回放步数" value={steps} max={ctx.total} step={1} onChange={x=>{length(x);change(true)}}/>
            {fx('exitAt','定时平仓步数',{min:0,max:+steps,step:1})}
          </div>
          <p>定时平仓填 0 则关闭。重新设置保护价会替换移动止损、分批止盈与止损限价。</p>
          {saved.length>0&&<details open className="lab-saved">
            <summary>已保存分支 · 选择最多 3 个叠加</summary>
            <div>{saved.map((s,i)=><div key={s.id} className="lab-row">
              <label><input type="checkbox" checked={pinned.includes(s.id)} disabled={!pinned.includes(s.id)&&pinned.length===3}
                onChange={()=>compare(s.id)}/>{savedTitle(s,i,saved.length)}</label>
              <button type="button" className="lab-link" onClick={()=>{set(s.config);length(Math.max(+steps,s.config.exitAt));change(true)}}>载入</button>
            </div>)}</div></details>}
          <div className="lab-actions">
            <button type="submit" className="lab-primary"><Play size={ip}/>{pending?'模拟中…':'模拟分支'}</button>
            <button type="button" className="lab-secondary" onClick={()=>simulate(true)}><Save size={ip}/>模拟并保存</button>
          </div>
        </fieldset>
      </form>
    </div>
    {error&&<div className="lab-error" role="alert">{error}</div>}
    {examined&&result&&<p className="warning">参数已修改，下方仍为上次模拟结果。请重新模拟。</p>}
    {result&&<TimeResult key={current.current} result={result} live={ctx.live}/>}
  </>
}

function Machine({catalog,api,notify,refresh}){
  const books=catalog.books.filter(b=>b.fills&&b.id)
  const [book,open]=useState(books[0]?.id||'demo')
  const [rows,update]=useState([]),[seq,pick]=useState('')
  const [ctx,set]=useState(null),[error,fail]=useState('')
  const evt=rows.find(e=>e.id===seq)
  useEffect(()=>{
    let valid=true
    set(null);update([]);fail('');pick('')
    api({action:'events',book}).then(({events})=>{
      if(!valid)return
      update(events);pick(events[0]?.id||'')
      if(!events.length)fail('没有可还原的普通成交，请选择其他场次。')
    }).catch(e=>{if(valid)fail(e.message)})
    return()=>{valid=false}
  },[book])
  useEffect(()=>{
    if(!seq)return
    let valid=true
    set(null);fail('')
    api({action:'context',book,seq}).then(v=>{if(valid)set(v)}).catch(e=>{if(valid)fail(e.message)})
    return()=>{valid=false}
  },[seq])
  return <>
    <section className="panel lab-top">
      <div className="lab-row"><h2><Clock3 size={19}/>交易时光机</h2>
        <button type="button" className="lab-link" onClick={refresh}><RefreshCw size={ip}/>刷新记录</button></div>
      <p>选择历史成交，沿同一段行情比较不同决策。所有分支均在隔离账户内模拟，原始记录不会改变。</p>
      <div className="lab-grid lab-double">
        <Field label="成交来源" options={[...books.map((s,i)=>[s.id,s.live?'实时账户':(i+1)+'. '+(s.key?pairName(s.key):'多品种回放')+' · '+date(s.created).slice(0,16)+' · '+s.fills]),['demo','示例 · BTC 永续 · 96 步']]}
          value={book} onChange={b=>{set(null);pick('');update([]);open(b)}}/>
        <Field label="回到成交前" options={rows.map(h=>[h.id,'#'+h.id+' · '+date(h.ts)+' · '+h.symbol+' '+h.reason+' @ '+asMoney(h.price)])}
          value={seq} onChange={s=>{set(null);pick(s)}}/>
      </div>
      {!books.length&&<p>当前没有可用成交。已载入教学示例，完成模拟交易后可在此选择自己的记录。</p>}
    </section>
    {error?<div role="alert" className="lab-error">{error}</div>:ctx&&evt?<Decision key={book+seq} {...{ctx,evt,api,book,notify}}/>:<p>正在读取历史快照…</p>}
  </>
}

function Workspace({request,notify,snap,page}){
  const [catalog,seed]=useState(null),[error,fail]=useState(''),[n,reload]=useState(0)
  const api=data=>request('/api/lab',data)
  function refresh(){seed(null);fail('');reload(v=>v+1)}
  useEffect(()=>{
    let valid=true
    api({action:'catalog'}).then(c=>{if(valid)seed(c)}).catch(e=>{if(valid)fail(e.message)})
    return()=>{valid=false}
  },[n])
  if(error)return <div className="lab-error">{error} <button onClick={refresh}>重试</button></div>
  if(!catalog)return <div className="loading">正在加载实验室…</div>
  return <div className="lab-v2 lab-stack">{page==='strategy'?<Builder {...{catalog,api,notify,snap}}/>:<Machine {...{catalog,api,notify,refresh}}/>}</div>
}

export function Lab({page,snap,mode,request,notify}){
  if(snap.blind&&!snap.closed)return <div className="panel loading">盲测期间暂停策略实验和交易时光机，请先结束盲测。</div>
  return <Workspace key={page+mode+snap.generation} {...{page,snap,request,notify}}/>
}
