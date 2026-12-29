// Deterministic previews. These are reference prices, never binding fills.
export function impact(q,units,model,base=0) {
  const pool=q.liquidity!=null?q.liquidity:q.volume>0?q.volume/288:10000/(q.mark||q.last||1)
  const size=model.partial?Math.min(units,pool*model.participation):units
  return base+(model.dynamic?Math.min(.02,.002*Math.sqrt(Math.max(0,size)/Math.max(pool,1e-12))):0)
}

export function preview(input, amount){
  const {q,model,base,lev,buy,sell,rate,exitRate,limit,trigger,sl,tp,tp1,fraction,marginMode,cash,equity}=input
  const sign=buy?1:-1
  const mid=q.mark||q.last
  const spread=mid>0?Math.min(.5,Math.max(0,(q.ask-q.bid)/(2*mid))):0
  const reference=trigger>0?trigger*(1+sign*spread):buy?q.ask:q.bid
  const units=sell?amount:amount*lev/reference
  const slip=impact(q,units,model,base)
  const marketPrice=reference*(1+sign*slip)
  const immediate=!trigger&&(buy?q.ask<=limit:q.bid>=limit)
  const entry=limit>0?(immediate?(buy?Math.min(limit,marketPrice):Math.max(limit,marketPrice)):limit):marketPrice
  const notional=sell?amount*entry:amount*lev
  const fee=rate*notional
  const quantity=sell?amount:notional/entry
  const collateral=marginMode==='cross'?Math.max(amount,cash-fee):amount
  let liq=quantity>0?Math.max(0,(entry-sign*collateral/quantity)/(1-sign*(.005+exitRate))):0
  let direction=sign
  if(marginMode==='cross'&&quantity>0&&input.positions){
    const mark=trigger||((limit&&!immediate)?entry:mid)
    let slope=quantity*(sign-.005-exitRate)
    let buffer=cash-fee+sign*quantity*(mark-entry)-quantity*mark*(.005+exitRate)
    for(const p of input.positions){
      if(p.marginMode!=='cross'||p.market!=='perp')continue
      const m=p.symbol===input.symbol?mark:p.mark
      const side=p.side==='long'?1:-1
      buffer+=p.margin-(p.pledged||0)+side*p.qty*(m-p.entry)-p.qty*m*(.005+p.feeRate)
      if(p.symbol===input.symbol)slope+=p.qty*(side-.005-p.feeRate)
    }
    liq=buffer<=0?mark:slope?Math.max(0,mark-buffer/slope):0
    direction=Math.sign(slope)
  }
  const referenceMark=trigger||((limit&&!immediate)?entry:mid)
  const distance=liq&&referenceMark>0?direction*(referenceMark-liq)*100/referenceMark:null
  function proceeds(at,part=1){
    if(!(at>0&&entry>0&&quantity>0))return null
    const exit=at*(1-sign*spread)*(1-sign*impact(q,quantity*part,{...model,partial:false},base))
    return ((exit-entry)*sign-exit*exitRate)*quantity*part-fee*part
  }
  const validStop=sl>0&&(entry-sl)*sign>0
  const loss=validStop&&quantity>0?-proceeds(sl):null
  const split=tp1>0&&fraction>0&&fraction<1
  const profit=tp>0&&quantity>0?(split?proceeds(tp1,fraction)+proceeds(tp,1-fraction):proceeds(tp)):null
  return {entry,quantity,notional,slip,fee,liq,distance,loss,profit,
    risk:loss&&equity>0?100*loss/equity:null,ratio:loss&&profit>0?profit/loss:null}
}

export function sizeForRisk(input,budget,max){
  if(!(budget>0&&max>0&&input.sl>0)||input.sell)return 0
  let lo=0,hi=Math.floor(max*100)
  if((hi+1)/100<=max)hi++
  if(!Number.isSafeInteger(hi))return 0
  while(lo<hi){
    const mid=lo+Math.ceil((hi-lo)/2)
    const {loss}=preview(input,mid/100)
    if(loss>0&&loss<=budget)lo=mid
    else hi=mid-1
  }
  return lo/100
}
