import React,{useEffect,useState,useRef} from 'react'
import {Modal,money,tone,accountID} from './common'
import {Database,ArrowRight,ArrowUpRight,Plus,ChevronRight,Radio,Archive,Copy,BrainCircuit,FlaskConical,History,ScanLine,ChartNoAxesCombined,Eye,Keyboard,ShieldCheck,Monitor,Sun,Moon,PanelRight,PanelsTopLeft,Download,Upload,RefreshCw,Pencil,Palette,Check} from 'lucide-react'

const palettes=['#53d7bb','#82a9fa','#ebba66','#ee8684','#bb96fc','#7ed5ef']
export const keys={home:'首页概览',spot:'现货交易',perp:'永续合约',radar:'市场雷达',time:'交易时光机',strategy:'策略编辑器',coach:'交易教练',privacy:'隐私模式'}
const defaults={theme:'night',flip:false,hidden:false,book:true,ticket:true,width:300,bookWidth:228,language:'zh',compact:false,
  shortcuts:{home:'H',spot:'S',perp:'F',radar:'R',time:'T',strategy:'B',coach:'C',privacy:'P'}}
export function preferences(){
 try{return {...defaults,...JSON.parse(localStorage.getItem('tide.v2.prefs'))}}catch{return defaults}
}
export function usePreferences(){
 const [p,set]=useState(preferences)
 const save=x=>set(old=>({...old,...x}))
 React.useLayoutEffect(()=>{
   const root=document.documentElement
   root.dataset.theme=p.theme
   root.dataset.flip=p.flip?'yes':'no'
   root.lang=p.language==='en'?'en':'zh-CN'
   root.classList.toggle('privacy',p.hidden)
   root.classList.toggle('dense',p.compact)
   localStorage.setItem('tide.v2.prefs',JSON.stringify(p))
   window.dispatchEvent(new Event('resize'))
 },[p])
 return [p,save]
}
export function Welcome({close,start}){
 return <Modal title="欢迎使用 Tide 2.0" onClose={close}>
 <div className="st-welcome">
 <img src="/tide.svg" width="56" alt=""/>
 <h2>从第一笔模拟交易开始</h2>
 <p>用 10,000 美元虚拟本金重放历史行情。所有交易都在本机模拟，无需交易所账号。</p>
 <div><History/> <span><b>01　暂停行情</b>在历史回放里选择一个品种，按「下一根」推进五分钟。</span></div>
 <div><BrainCircuit/> <span><b>02　记录决策</b>在下单区填写交易计划和情绪，成交后到交易教练查看诊断。</span></div>
 <div><FlaskConical/> <span><b>03　换一种做法</b>用交易时光机重做决策，或用策略编辑器测试一组规则。</span></div>
 </div>
 <div className="dialogactions"><button className="secondary" onClick={close}>浏览首页</button><button className="primary" onClick={start}>进入历史回放</button></div></Modal>
}
export function Quick({open}){
 return <div className="st-quick">{[
 ['radar',ScanLine,'市场雷达','关注行情异动'],['time',History,'交易时光机','重做历史决策'],['strategy',FlaskConical,'策略编辑器','测试入场规则'],['coach',BrainCircuit,'交易教练','查看行为诊断']
 ].map(([id,Icon,name,hint])=><button key={id} onClick={()=>open(id)}><i><Icon size={20}/></i><span><b>{name}</b><small>{hint}</small></span><ArrowUpRight size={15}/></button>)}</div>
}
export function DeskTools({open,p,save}){
 return <div className="st-deskbar">
 <button onClick={()=>open('screens')}><PanelsTopLeft size={15}/>多屏看盘</button>
 <button onClick={()=>open('time')}><History size={15}/>交易时光机</button>
 <div/>
 <button aria-pressed={p.book} onClick={()=>save({book:!p.book})}><ChartNoAxesCombined size={15}/>盘口</button>
 <button aria-pressed={p.ticket} onClick={()=>save({ticket:!p.ticket})}><PanelRight size={15}/>下单区</button>
 <button title="恢复布局" onClick={()=>save({width:300,bookWidth:228,book:true,ticket:true})}><RefreshCw size={14}/></button>
 </div>
}
export function Grip({type,p,save}){
 const [min,max]=type==='width'?[274,430]:[208,350]
 const move=x=>save({[type]:Math.min(max,Math.max(min,x))})
 const ref=useRef()
 return <div className={'st-grip '+type} role="separator" aria-orientation="vertical" aria-valuemin={min} aria-valuemax={max} aria-valuenow={p[type]} tabIndex={0} title="拖动调节宽度" onKeyDown={e=>{if(['ArrowRight','ArrowLeft'].includes(e.key)){e.preventDefault();move(p[type]+(e.key==='ArrowRight'?-12:12))}}}
 onPointerDown={e=>{ref.current={x:e.clientX,start:p[type]};e.currentTarget.setPointerCapture(e.pointerId)}}
 onPointerMove={e=>{if(ref.current&&e.currentTarget.hasPointerCapture(e.pointerId)) move(ref.current.start+ref.current.x-e.clientX)}}
 onLostPointerCapture={()=>ref.current=null}/>
}
function Performance({rows}){
 const [relative,toggle]=useState(true)
 const numbers=rows.map(x=>x.points.map(([t,v])=>[t,relative?v*100/x.capital:v]))
 const lines=numbers.flat(),start=Math.min(...lines.map(x=>x[0])),end=Math.max(...lines.map(x=>x[0]))
 const min=Math.min(0,...lines.map(x=>x[1])),max=Math.max(0,...lines.map(x=>x[1]))
 const x=t=>end===start?800:(t-start)*800/(end-start)
 const y=v=>max===min?75:140-130*(v-min)/(max-min)
 const readable=v=>relative?v.toFixed(2)+'%':money(v)
 return <section className="panel st-box"><div className="st-heading"><h3>净收益对比</h3><div className="st-switch">{['按本金比例','美元'].map((t,i)=><button key={t} aria-pressed={relative===!i} onClick={()=>toggle(!i)}>{t}</button>)}</div></div>
 <div className="st-plot"><div><span>{readable(max)}</span><span>{readable(min)}</span></div>
 <svg viewBox="0 0 808 150" preserveAspectRatio="none">
 {[10,42.5,75,107.5,140].map(n=><path key={n} d={'M4 '+n+'H804'} stroke="var(--line)"/>)}
 <path d={'M4 '+y(0)+'H804'} stroke="var(--muted)" strokeDasharray="4 5"/>
 {numbers.map((series,i)=><g key={i} stroke={palettes[i%6]}>
 <polyline fill="none" strokeWidth="2.1" vectorEffect="non-scaling-stroke" points={series.map(([t,v])=>[x(t)+4,y(v)].join(',')).join(' ')}/>
 <circle cx={x(series.at(-1)[0])+4} cy={y(series.at(-1)[1])} r="3" fill={palettes[i%6]}/></g>)}</svg></div>
 <div className="st-legend">{rows.map((r,i)=><span key={r.id}><i style={{background:palettes[i%6]}}/>{r.name}　{readable(numbers[i].at(-1)[1])}</span>)}</div>
 <p>按记录时间对齐，调资不计入净收益。百分比以当前本金为分母。盲测中的账户不参与对比。</p></section>
}
async function binary(op,body){
 const r=await fetch('/api/'+op,{method:body?'POST':'GET',body,headers:{'X-Tide':'paper','X-Profile':accountID,'X-Confirm':'RESTORE','Content-Type':'application/zip'},signal:AbortSignal.timeout(120000)})
 if(!r.ok)throw Error((await r.json()).error)
 if(body)return r.json()
 const url=URL.createObjectURL(await r.blob()),a=document.createElement('a')
 a.href=url;a.download='Tide-backup-'+new Date().toISOString().slice(0,10)+'.zip';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000)
}
export function Accounts({snap,mode,request,notify,page,p,save,open}){
 const [data,set]=useState(),[err,error]=useState(''),[busy,wait]=useState(false),[dlg,dialog]=useState(null),[name,rename]=useState(''),[amount,capital]=useState('10000')
 const [steps,size]=useState(1),[chosen,select]=useState([]),[release,found]=useState()
 const list=data?.profiles||[],selected=list.find(x=>x.id===snap.profile?.id),file=useRef()
 async function run(action={}){
   if(busy)return
   wait(true);error('')
   try{
     if(action.op==='export')await binary('export')
     else if(action.op==='import'){await binary('restore',action.file);location.reload();return}
     else if(action.op==='update'){found(await request('/api/update',{}))}
     else {
       const view=await request('/api/profiles',action)
       if(['new','switch','restore'].includes(action.op)){location.reload();return}
       set(view);if(action.op==='backup')notify('本地备份已创建')
       if(action.op==='sync')notify('已同步推进回放')
     }
     dialog(null)
   }catch(e){error(e.message)}finally{wait(false)}
 }
 useEffect(()=>{run()},[mode])
 useEffect(()=>{if(page==='accounts'&&!dlg&&!busy){const timer=setTimeout(()=>run(),6500);return()=>clearTimeout(timer)}},[data,page,dlg,busy])
 function ask(op,row){
   error('');rename(op==='rename'?row.name:'');capital(String(row?.capital||10000));dialog({op,row})
 }
 const eligible=list.filter(x=>x.sync&&!x.archived&&x.cursor===selected?.cursor)
 const group=eligible.filter(x=>chosen.includes(x.id)||x.id===selected?.id)
 const compare=list.filter(x=>!x.archived&&!x.blind)
 const confirm=()=>dlg.op==='import'?run({op:'import',file:dlg.row}):run({op:dlg.op,id:dlg.row?.id,name:dlg.op==='restore'?dlg.row.name:name,copy:dlg.op==='new'?dlg.row?.id:undefined,capital:+amount,confirm:'RESTORE'})
 const warn=err&&<div className="warningbar" role="alert">{err}</div>
 return <div className="st-studio">
 <div className="st-subnav">{[['accounts','账户管理'],['dataCenter','数据管理'],['appearance','外观与快捷键']].map(([id,t])=><button key={id} aria-current={id===page?'page':undefined} onClick={()=>open(id)}>{t}</button>)}</div>
 {!dlg&&warn}
 {data?.backupError&&<div className="warningbar">{data.backupError}</div>}
 {page==='accounts'?<>
 <div className="st-heading"><div><h2>模拟账户</h2><p>独立本金、费率和交易记录。未归档的实时账户共享行情，后台同步撮合。</p></div>
 <button className="st-action" disabled={busy} onClick={()=>ask('new')}><Plus size={16}/>新建账户</button></div>
 <div className="st-accounts">{list.map((r,i)=><section key={r.id} className={'panel st-box '+(r===selected?'st-current':'')}>
 <div className="st-heading"><h3 translate="no">{r.name}</h3><button title="重命名" onClick={()=>ask('rename',r)}><Pencil size={14}/></button></div>
 <small>{r.archived?'已归档':r===selected?'当前账户':mode==='live'?'实时模拟':'历史回放'} · {r.created}</small>
 <strong>{r.blind&&r!==selected?'••••':money(r.equity)}</strong>
 <div className="st-heading"><span>本金 {money(r.capital)}</span><b className={tone(r.equity-r.capital)}>{r.blind?'—':money(r.equity-r.capital)}</b></div>
 <p>持仓 {r.positions}　挂单 {r.orders}　{mode==='replay'?'K '+r.cursor:''}</p>
 <div className="st-row">
 {r!==selected&&!r.archived&&<button onClick={()=>run({op:'switch',id:r.id})}>切换</button>}
 <button onClick={()=>ask('new',r)}><Copy size={14}/>复制配置</button>
 {r!==selected&&<button onClick={()=>r.archived?run({op:'unarchive',id:r.id}):ask('archive',r)}><Archive size={14}/>{r.archived?'恢复':'归档'}</button>}
 </div></section>)}</div>
 {mode==='replay'&&<section className="panel st-box"><div className="st-heading"><h3>同步回放</h3><button title="刷新进度" onClick={()=>run()}><RefreshCw size={16}/></button></div>
 <p>选择进度相同的多品种账户，用各自的持仓和委托测试同一段行情。独立练习与挑战不参与。</p>
 <div className="st-row">{eligible.map(x=><label key={x.id}><input type="checkbox" checked={group.includes(x)} disabled={x===selected} onChange={()=>select(chosen.includes(x.id)?chosen.filter(k=>x.id!==k):[...chosen,x.id])}/>{x.name}</label>)}
 <select value={steps} onChange={e=>size(+e.target.value)}>{[1,3,6,12,24].map(n=><option key={n} value={n}>{n*5} min</option>)}</select>
 <button disabled={busy||group.length<2||!group.includes(selected)} onClick={()=>run({op:'sync',steps,cursor:selected.cursor,ids:group.map(x=>x.id),generations:Object.fromEntries(group.map(x=>[x.id,x.generation]))})}>同步推进</button></div></section>}
 {compare.length>0&&<Performance rows={compare}/>}
 </>:page==='dataCenter'?<>
 <section className="panel st-box"><h2>本机数据与备份</h2><p>每日启动或跨天时自动备份，保留最近七份每日备份。手动备份单独保存。备份包含全部模拟账户、交易流水、练习和策略，请妥善保管。界面偏好与画线由当前浏览器保存。</p>
 <div className="st-row"><button disabled={busy} onClick={()=>run({op:'backup'})}><Database size={16}/>立即备份</button>
 <button disabled={busy} onClick={()=>run({op:'export'})}><Download size={16}/>导出全部账户</button>
 <input hidden type="file" accept=".zip" ref={file} onChange={e=>{const f=e.target.files[0];if(f)ask('import',f);e.target.value=''}}/>
 <button disabled={busy} onClick={()=>file.current.click()}><Upload size={16}/>从 ZIP 恢复</button></div>
 {data?.backups.map(row=><div className="st-list" key={row.name}><span>{row.name}</span><span>{(row.bytes/1048576).toFixed(2)} MB</span><button onClick={()=>ask('restore',row)}>恢复</button></div>)}</section>
 <section className="panel st-box"><h3>Tide 2.0.0</h3><p>仅在点击检查更新时请求 GitHub 的公开版本信息。不会上传账户或自动安装。</p>
 <div className="st-row"><button disabled={busy||snap.offline} onClick={()=>run({op:'update'})}>检查更新</button>{snap.offline&&<span>纯离线模式</span>}
 {release&&<a href={release.url} target="_blank" rel="noreferrer">{release.info} ↗</a>}</div></section>
 </>:<Appearance {...{p,save,notify,open}}/>}
 {dlg&&<Modal title={{new:'新建模拟账户',rename:'重命名账户',archive:'归档账户',restore:'恢复全部账户',import:'导入整组账户'}[dlg.op]} onClose={()=>{dialog(null);error('')}}>
 <div className="st-fields">
 {['new','rename'].includes(dlg.op)?<><label>账户名称<input maxLength={24} value={name} onChange={e=>rename(e.target.value)} placeholder="例如，波段练习"/></label>
 {dlg.op==='new'&&<><label>初始本金 · USD<input type="number" value={amount} onChange={e=>capital(e.target.value)}/></label><p>{dlg.row?'复制费率、滑点、风险与成交设置。持仓及交易记录从零开始。':'新账户将使用默认费率和风控设置。'}</p></>}</>:<>
 <b>{dlg.row.name}</b><p>{dlg.op==='archive'?'归档后暂停处理此账户的全部委托与持仓。恢复归档时不会补算中断期间的成交。':'仅恢复自己导出的 Tide 2.0 备份。将替换当前全部账户，恢复前先创建一份本地备份。'}</p></>}
 {warn}</div>
 <div className="dialogactions"><button className="secondary" onClick={()=>dialog(null)}>取消</button><button disabled={busy} className="primary" onClick={confirm}>{dlg.op==='new'?'创建并切换':'确认'}</button></div></Modal>}
 </div>
}
function Appearance({p,save,notify,open}){
 const [guide,setGuide]=useState(false)
 return <>
 <section className="panel st-box"><h3>界面外观</h3><div className="st-themes">{[['night','深海',Moon],['day','日光',Sun],['black','纯黑',Monitor]].map(([id,t,I])=><button aria-pressed={p.theme===id} key={id} className={id} onClick={()=>save({theme:id})}><i><I size={24}/><span>Tide</span></i>{t}{p.theme===id&&<Check size={15}/>}</button>)}</div>
 <div className="st-list"><span>语言 / Language</span><select value={p.language} onChange={e=>save({language:e.target.value})}><option value="zh">简体中文</option><option value="en">English</option></select></div>
 <div className="st-list"><span>涨跌配色</span><select value={+p.flip} onChange={e=>save({flip:!!+e.target.value})}><option value="0">绿涨红跌</option><option value="1">红涨绿跌</option></select></div>
 <div className="st-list"><span>紧凑导航</span><input type="checkbox" checked={p.compact} onChange={()=>save({compact:!p.compact})}/></div>
 <div className="st-row"><button onClick={()=>setGuide(true)}>查看新手引导</button></div>
 </section>
 <section className="panel st-box"><h3>自定义快捷键</h3><p>在输入框外按 Alt 与对应字母。快捷键仅切换页面或显示状态，不提交订单。</p>
 <div className="st-keys">{Object.entries(keys).map(([id,t])=><label key={id}>{t} <span>Alt + <select value={p.shortcuts[id]} onChange={e=>save({shortcuts:{...p.shortcuts,[id]:e.target.value}})}>{Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ').map(c=><option key={c} disabled={p.shortcuts[id]!==c&&Object.values(p.shortcuts).includes(c)}>{c}</option>)}</select></span></label>)}</div>
 <div className="st-row"><button onClick={()=>save({shortcuts:defaults.shortcuts})}>重置快捷键</button></div>
 </section>
 {guide&&<Welcome close={()=>setGuide(false)} start={()=>{setGuide(false);open('replay')}}/>}</>
}
