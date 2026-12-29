import React, {useEffect,useRef} from 'react'
import {X} from 'lucide-react'

export const markets={spot:"现货",perp:"永续"}
export const symbols=['BTC','ETH','SOL','DOGE']
export const sides={buy:'买入',sell:'卖出',long:'做多',short:'做空'}
export const digits=s=>s==='DOGE'?7:s==='SOL'?3:2
export const valid=n=>Number.isFinite(n)
export const num=(n,d=2,min=d)=>valid(n)?n.toLocaleString('en-US',{maximumFractionDigits:d,minimumFractionDigits:min}):'—'
export const price=(n,s)=>num(n,digits(s))
export const qty=n=>num(n,8,0)
export const money=n=>valid(n)?(n<0?'-$':'$')+num(Math.abs(n)):'—'
export const DEFAULT_SETTINGS={capital:10000,spotFee:.001,perpFee:.0005,slippage:.0001}
export const formatRate=n=>num(n*100,4,0)+'%'
export const signed=(n,d=2)=>valid(n)?(n>0?'+':'')+num(n,d):'—'
export const pct=n=>valid(n)?signed(n)+'%':'—'
export const tone=n=>n>0?'up':n<0?'down':''
export const direction=s=>s==='buy'||s==='long'?'up':'down'
export const compact=n=>valid(n)?n.toLocaleString('en-US',{notation:'compact',maximumFractionDigits:2}):'—'
export const stamp=(ts,sec=true)=>ts?new Date(ts).toLocaleString('sv-SE').slice(5,sec?19:16):'—'
export const fresh=(q,t)=>q&&t-q.ts<=15000&&q.bid>0&&q.ask>=q.bid
export let accountID=''
export async function api(path,body){
  const r=await fetch('/api/'+path,{
    method:body?'POST':'GET',headers:{'X-Profile':accountID,'X-Tide':'paper','Content-Type':'application/json'},
    body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(['compare','lab','import','profiles'].includes(path.split('?')[0])?75000:12500)})
  const data=await r.json()
  if(!r.ok)throw Error(data.error||'本地服务错误')
  if(!accountID&&data.profile?.id)accountID=data.profile.id
  return data
}
export function Coin({s,size=30}){
  const fill={BTC:'#ff9e22',ETH:'#647fea',SOL:'#06090e',DOGE:'#bd963f'}[s]
  return <svg width={size} height={size} viewBox="0 0 32 32" className="coin" aria-hidden="true">
  <circle cx="16" cy="16" r="16" fill={fill}/>
  {s==='BTC'?<g transform="rotate(14 16 16)" fill="white">
  <path fillRule="evenodd" d="M9 7.8h8.4c3.2 0 5.3 1.6 5.3 4.1a3.6 3.6 0 0 1-2.4 3.6c2 .4 3.4 1.6 3.4 4 0 3-2.2 4.7-6.2 4.7H9v-2.4h1.3c.6 0 1-.4 1-1V11.2c0-.6-.4-1-1-1H9zm6 2.6v4h1.9c1.5 0 2.5-.8 2.5-2s-1-2-2.5-2zm0 6.4v4.8h2.1c2 0 3-.8 3-2.4s-1.2-2.4-3.2-2.4z"/>
  <path d="M13.6 5v4m4-4v4m-4 14v4m4-4v4" stroke="white" strokeWidth="1.85"/></g>:
  s==='ETH'?<g fill="white"><path d="M16 3.4 8.3 16.2 16 20.7Z"/><path opacity=".68" d="M16 3.4 23.7 16.2 16 20.7Z"/><path d="M16 22.2 8.3 17.7 16 28.6Z"/><path opacity=".68" d="M16 22.2 23.7 17.7 16 28.6Z"/><path opacity=".2" fill="#182956" d="M8.3 16.2 16 12.7 23.7 16.2 16 20.7Z"/></g>:
  s==='SOL'?<g><path fill="#46efb6" d="M6 11.3 10 7h16l-4 4.3Z"/><path fill="#60cce8" d="M6 13.8h16l4 4.3H10Z"/><path fill="#9662fa" d="M6 25 10 20.7h16L22 25Z"/></g>:
  <g fill="#fff"><text x="7" y="24" fontSize="22" fontWeight="bold">Ð</text></g>}
  </svg>
}
export function IconButton({title,children,...p}){
 return <button type="button" title={title} aria-label={title} className="iconbtn" {...p}>{children}</button>
}
export function Modal({title,onClose,children}){
 const panel=useRef(null)
 useEffect(()=>{
   const opener=document.activeElement
   panel.current.focus({preventScroll:true})
   return ()=>opener?.focus({preventScroll:true})
 },[])
 function keepFocus(e){
   if(e.key!=='Tab')return
   const items=panel.current.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],summary')
   const first=items[0],last=items[items.length-1]
   if(e.shiftKey&&(e.target===first||e.target===panel.current)){e.preventDefault();last?.focus()}
   else if(!e.shiftKey&&e.target===last){e.preventDefault();first?.focus()}
 }
 useEffect(()=>{const f=e=>{if(e.key==='Escape')onClose()}; window.addEventListener('keydown',f);return()=>window.removeEventListener('keydown',f)},[onClose])
 return <div className="overlay" onMouseDown={e=>{if(e.target===e.currentTarget)onClose()}}>
  <section ref={panel} tabIndex={-1} onKeyDown={keepFocus} className="dialog panel" role="dialog" aria-label={title} aria-modal="true"><header><h2>{title}</h2><IconButton title="关闭" onClick={onClose}><X size={20}/></IconButton></header>{children}</section>
 </div>
}
export function Field({label,value,onChange,unit,placeholder='0.00',extra,autoFocus}){
 return <label className="field"><span>{label}</span><input type="text" inputMode="decimal" autoFocus={autoFocus} aria-label={label} placeholder={placeholder}
   value={value} onChange={e=>{const v=e.target.value.replace(/。/g,'.');if(/^\d{0,14}(\.\d{0,14})?$/.test(v))onChange(v)}}/>{extra}<b>{unit}</b></label>
}
export function Pair({name,children}){return <div className="pair"><span>{name}</span><strong>{children}</strong></div>}
