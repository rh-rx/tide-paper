// Pure radar operations shared by the scanner, watchlist and alert monitor.
export const kinds=['above','below','move5','move15','move60','ratio','funding']
export const periodNames={'5m':'5 分钟','15m':'15 分钟','1h':'1 小时','4h':'4 小时'}
export function sortRows(rows,key,asc){
 return [...rows].sort((a,b)=>{
   if(key!=='key'&&a.fresh!==b.fresh)return a.fresh?-1:1
   const l=a[key],r=b[key]
   if(l==null||r==null)return l==null&&r==null?0:l==null?1:-1
   return (asc?1:-1)*(l>r?1:l<r?-1:0)
 })
}
export function signal(row,kind){
 if(!row?.fresh||!kinds.includes(kind))return null
 const value=['above','below'].includes(kind)?row.price:row[kind]
 if(!Number.isFinite(value))return null
 return value*(kind==='funding'?100:1)
}
export function hits(rule,row){
 if(rule.done||rule.key!==row?.key||!Number.isFinite(rule.target)||rule.target<=0)return false
 const value=signal(row,rule.kind)
 if(value===null)return false
 return rule.kind==='below'?value<=rule.target:Math.abs(value)>=rule.target
}
export function finishRules(rules,rows){
 const map=new Map(rows.map(r=>[r.key,r]))
 return rules.map(rule=>{
   const row=map.get(rule.key)
   return hits(rule,row)?{...rule,done:true,at:row.ts,observed:signal(row,rule.kind)}:rule
 })
}
export function resolvePicks(picks,keys,count){
 const slots=Array.from({length:Math.min(keys.length,count)},(_,i)=>picks[i])
 return slots.map((item,i)=>{
   if(keys.includes(item)&&slots.indexOf(item)===i)return item
   const next=keys.find(k=>!slots.includes(k))
   slots[i]=next
   return next
 })
}
export function priceDigits(n){
 return n>=100?2:n>=1?4:n>=.01?6:8
}
