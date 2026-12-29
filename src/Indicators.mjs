// Chart studies use only values at or before the displayed candle. Null = warming up.
const gold='#ebbb64', lavender='#b89afa', blue='#79affb', mint='#5dd7c2', coral='#fa8b92'
const line=(name,values,color)=>({name,values,color})

export function sma(values,n){
  let sum=0
  return values.map((v,i)=>{
    sum+=v
    if(i>=n)sum-=values[i-n]
    return i<n-1?null:sum/n
  })
}

export function ema(values,n){
  let mean=0,count=0
  return values.map(v=>{
    if(v==null)return null
    if(count<n)mean+=(v-mean)/++count
    else mean+=(v-mean)*2/(n+1)
    return count<n?null:mean
  })
}

export function boll(values,n=20,mult=2){
  const mid=sma(values,n)
  const dev=mid.map((m,i)=>{
    if(m==null)return null
    let ss=0
    for(let j=i-n+1;j<=i;j++)ss+=(values[j]-m)**2
    return mult*Math.sqrt(ss/n)
  })
  return {mid,top:mid.map((m,i)=>m==null?null:m+dev[i]),bottom:mid.map((m,i)=>m==null?null:m-dev[i])}
}

export function macd(values){
  const fast=ema(values,12), slow=ema(values,26)
  const dif=fast.map((v,i)=>slow[i]==null?null:v-slow[i])
  const dea=ema(dif,9)
  return {dif,dea,hist:dea.map((v,i)=>v==null?null:2*(dif[i]-v))}
}

export function rsi(values,n=14){
  let up=0,down=0
  return values.map((v,i)=>{
    if(!i)return null
    const d=v-values[i-1]
    up+=(Math.max(d,0)-up)/Math.min(i,n)
    down+=(Math.max(-d,0)-down)/Math.min(i,n)
    return i<n?null:up+down?100*up/(up+down):50
  })
}

export function kdj(rows,n=9){
  const k=[],d=[],j=[]
  let a=50,b=50
  for(let i=0;i<rows.length;i++){
    if(i<n-1){k.push(null);d.push(null);j.push(null);continue}
    let hi=-Infinity,lo=Infinity
    for(let p=i-n+1;p<=i;p++){
      hi=Math.max(rows[p][2],hi)
      lo=Math.min(rows[p][3],lo)
    }
    const rsv=hi>lo?(rows[i][4]-lo)/(hi-lo)*100:50
    a=(2*a+rsv)/3
    b=(2*b+a)/3
    k.push(a);d.push(b);j.push(3*a-2*b)
  }
  return {k,d,j}
}

export function studies(rows,config){
  const close=rows.map(r=>r[4]),overlays=[]
  if(config.ma)overlays.push(line('MA7',sma(close,7),gold),line('MA25',sma(close,25),lavender))
  if(config.ema)overlays.push(line('EMA9',ema(close,9),mint),line('EMA21',ema(close,21),coral))
  if(config.boll){
    const {top,mid,bottom}=boll(close)
    overlays.push(line('上轨',top,blue),line('中轨',mid,'#acbfdf'),line('下轨',bottom,blue))
  }
  let below
  if(config.lower==='MACD'){
    const {dif,dea,hist}=macd(close)
    below={lines:[line('DIF',dif,gold),line('DEA',dea,lavender)],hist,marks:[0]}
  }else if(config.lower==='RSI'){
    below={lines:[line('RSI14',rsi(close),lavender)],marks:[30,70]}
  }else if(config.lower==='KDJ'){
    const {k,d,j}=kdj(rows)
    below={lines:[line('K',k,gold),line('D',d,lavender),line('J',j,mint)],marks:[20,80]}
  }
  return {overlays,below}
}

export function tradePoints(history,market,symbol){
  return history.filter(h=>h.market===market&&h.symbol===symbol&&h.reason!=='资金费'&&h.price>0).map(h=>{
    const buy=h.side==='buy'||h.side==='long'&&h.reason==='开多'||h.side==='short'&&h.reason!=='开空'
    return {buy,ts:h.ts,price:h.price,reason:h.reason}
  })
}

export function reached(alert,q,replay){
  if(!q || !(q.ts>alert.created) || !(q.last>0) || alert.triggered)return false
  const high=replay&&q.barHigh>0?q.barHigh:q.last
  const low=replay&&q.barLow>0?q.barLow:q.last
  return alert.up?high>=alert.price:low<=alert.price
}

export function protectionRequest(position,field,value){
  const {id,tp,sl,slLimit,trailing,tp1,tp1Pct}=position
  return {action:'protect',id,tp,sl,slLimit,trailing,tp1,tp1Pct,[field]:value}
}
