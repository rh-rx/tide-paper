// Deterministic, local calculations on linked round trips. No model calls.
export const DAY = 86_400_000
export const total = (list,key) => list.reduce((a,t)=>a+t[key],0)
export const mean = (list,key) => list.length ? total(list,key)/list.length : null
export const closeSeq = g => +g.fills[g.fills.length-1]
export const hold = g => g.end-g.start

export function periods(now, blindOrigin, days, page) {
  if (!days) return [-Infinity, Infinity]
  const elapsed = now-blindOrigin
  const midnight = now-((elapsed % DAY)+DAY)%DAY
  const monday = blindOrigin ? Math.floor(elapsed/DAY)%7 : (new Date(now).getUTCDay()+6)%7
  const first = midnight - ((days===1 ? 0 : days===7 ? monday : days-1) + days*page)*DAY
  return [first, first+days*DAY]
}

export function statistics(closed) {
  const ordered = [...closed].sort((a,b)=>closeSeq(a)-closeSeq(b))
  const winners = ordered.filter(g=>g.net>0), losers = ordered.filter(g=>g.net<0)
  const good = total(winners,'net'), bad = -total(losers,'net')
  let streak=0, longest=0
  for (const g of ordered) {
    streak = g.net<0 ? streak+1 : 0
    longest = Math.max(streak,longest)
  }
  const charges = total(ordered,'fees')
  const volume = total(ordered,'volume')
  const samples = ordered.filter(g=>g.mae!=null&&g.mfe!=null)
  const duration = a => a.length ? a.reduce((v,g)=>v+hold(g),0)/a.length : null
  return {
    count:ordered.length, winRate:ordered.length ? 100*winners.length/ordered.length:null,
    net:good-bad, good,bad, longest, charges, funding:total(ordered,'funding'), volume,
    pf:bad ? good/bad : null, ratio:bad&&winners.length ? good*losers.length/(bad*winners.length):null,
    expectation:mean(ordered,'net'), mae:mean(samples,'mae'), mfe:mean(samples,'mfe'),
    feeRate:volume ? 100*charges/volume : null, samples:samples.length,
    hold:duration(ordered),winHold:duration(winners),lossHold:duration(losers)
  }
}

export function evidence(groups, fillsById) {
  const closed=groups.filter(g=>g.end!=null).sort((a,b)=>closeSeq(a)-closeSeq(b))
  const rows=[...groups].sort((a,b)=>+a.fills[0]-b.fills[0])
  const events=[]
  let cursor=0, consecutive=0, last=null
  for(const g of rows){
    while(cursor<closed.length && closeSeq(closed[cursor])<+g.fills[0]){
      last=closed[cursor++]
      consecutive=last.net<0?consecutive+1:0
    }
    const wait=last?g.start-last.end:null
    const exit=fillsById[g.fills[g.fills.length-1]]
    const early=g.end!=null&&g.net>0&&g.target!=null&&['卖出','平多','平空'].includes(exit?.reason)
      && (g.side==='short' ? g.exit>g.target&&g.entry>g.target : g.exit<g.target&&g.entry<g.target)
    events.push({...g, streak:consecutive, previous:last?.id, wait, early:!!early,
      fast:consecutive>=2 && wait>=0 && wait<=900000,
      larger:consecutive>=2 && g.volume>last.volume+1e-9})
  }
  return events
}

export function score(rows) {
  if (rows.length<5) return null
  const rate = fn=>Math.round(rows.filter(fn).length/rows.length*100)
  const checks = [
    ['风险控制',rate(g=>!g.liquidated && (g.market==='spot'||g.hasStop)),'合约开仓带保护且未强平，现货不计止损要求'],
    ['交易纪律',rate(g=>!g.widened&&!g.fast),'未放宽止损，未在连亏后 15 分钟内再次开仓'],
    ['仓位管理',rate(g=>g.budget&&!g.overBudget&&!g.larger),'有亏损预算、未超支，连亏后未扩大名义金额'],
    ['计划执行',rate(g=>g.completePlan&&!g.early),'入场理由、退出条件及预算齐全，未在目标前主动获利退出']
  ]
  return {grade:Math.round(checks.reduce((a,c)=>a+c[1],0)/checks.length),checks}
}

export function bins(rows, key, names=[]) {
  const items=new Map(names.map(n=>[n,[]]))
  for(const g of rows) {
    const n=key(g)
    if(!items.has(n))items.set(n,[])
    items.get(n).push(g)
  }
  return Array.from(items, ([label, entries])=>({label,entries,count:entries.length,net:total(entries,'net')}))
}
