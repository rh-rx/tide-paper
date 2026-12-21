import React, { useId, useEffect, useRef, useState } from 'react'
import { Download, RotateCcw } from 'lucide-react'

const initial = 10000
const dollars = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const cash = n => dollars.format(Math.abs(n))
const signed = n => (n <= -.005 ? '−' : n >= .005 ? '+' : '') + cash(n)
const tone = n => n <= -.005 ? 'down' : n >= .005 ? 'up' : ''
const date = ms => new Date(ms).toLocaleString('sv-SE', { hour12: false })

function exportCSV(history, mode) {
  const lines = [['编号','本地时间','品种','市场','操作','方向','成交价或标记价 (USD)','数量','手续费 (USD)','净损益 (USD)']]
  const directions = { buy:'买入', sell:'卖出', long:'多', short:'空' }
  for (const h of [...history].reverse()) {
    lines.push([h.id, date(h.ts), h.symbol, h.market === 'spot' ? '现货' : '永续',
      h.reason, directions[h.side], h.price, h.qty, h.fee, h.pnl])
  }
  const csv = lines.map(row => row.map(value => '"' + String(value).replaceAll('"', '""') + '"').join(',')).join('\r\n')
  const a = document.createElement('a')
  a.download = 'Tide-' + (mode === 'live' ? '实时模拟' : '回放') + '-' + date(Date.now()).slice(0,10) + '.csv'
  a.href = URL.createObjectURL(new Blob(['\uFEFF', csv], {type:'text/csv;charset=utf-8'}))
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

function EquityChart({ data, percent }) {
  const container = useRef(null)
  const gradient = 'equity' + useId().replaceAll(':', '')
  const [width, setWidth] = useState(640)
  const [hover, setHover] = useState(null)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(180, Math.floor(entry.contentRect.width))))
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [])
  const first = data[0][0], last = data[data.length - 1][0]
  const values = data.map(d => d[1])
  const min = Math.min(initial, ...values), max = Math.max(initial, ...values)
  const pad = Math.max((max - min) * .14, .05)
  const top = max + pad, low = min - pad
  const graphWidth = width - (width < 360 ? 78 : 98)
  const x = t => first === last ? graphWidth / 2 : 5 + (t - first) / (last - first) * (graphWidth - 10)
  const y = v => 10 + (top - v) / (top - low) * 166
  const format = n => percent ? ((n / initial - 1) * 100).toFixed(top - low < 10 ? 4 : 2) + '%' : dollars.format(n)
  const pts = data.map(([t,v]) => x(t).toFixed(2) + ',' + y(v).toFixed(2)).join(' ')
  const hit = hover === null ? null : data.reduce((a,b) => Math.abs(x(b[0])-hover) < Math.abs(x(a[0])-hover) ? b : a)
  const ticks = Math.min(1 + Math.floor((last-first)/1000), width < 450 ? 2 : width < 670 ? 4 : 5)
  const stamp = t => last-first < 3600000 ? date(t).slice(11) : last-first < 86400000 ? date(t).slice(11,16) : date(t).slice(5,16)
  const color = values[values.length-1] < initial ? 'var(--down)' : 'var(--accent)'
  return <div ref={container} className="an-chart">
    <svg width="100%" height="207" viewBox={'0 0 ' + width + ' 207'} role="img"
      aria-label={percent ? '累计收益率曲线' : '账户权益曲线'}
      onPointerLeave={() => setHover(null)}
      onPointerMove={e => setHover(e.clientX - e.currentTarget.getBoundingClientRect().left)}>
      <defs><linearGradient id={gradient} x2="0" y2="1">
        <stop offset="0%" stopColor={color} stopOpacity=".22"/>
        <stop offset="100%" stopColor={color} stopOpacity=".015"/>
      </linearGradient></defs>
      {[0,1,2,3,4].map(i => {
        const v = top - (top-low) * i / 4
        return <g key={i}>
          <line x1="0" x2={graphWidth} y1={y(v)} y2={y(v)} stroke="var(--line)"/>
          <text x={width-1} y={y(v)+4} textAnchor="end">{format(v)}</text>
        </g>
      })}
      {Array.from({length:ticks}, (_,i) => {
        const t = ticks === 1 ? first : first + (last-first) * i / (ticks-1)
        const anchor = ticks===1 ? 'middle' : i===0 ? 'start' : i===ticks-1 ? 'end' : 'middle'
        return <text key={i} x={x(t)} y={201} textAnchor={anchor}>{stamp(t)}</text>
      })}
      <polygon points={x(first)+',176 '+pts+' '+x(last)+',176'} fill={'url(#'+gradient+')'}/>
      <line x1={0} x2={graphWidth} y1={y(initial)} y2={y(initial)} stroke="#76859c" strokeDasharray="4 5"/>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round"/>
      {hit && <line x1={x(hit[0])} x2={x(hit[0])} y1={8} y2={176} stroke="#7889a6" strokeDasharray="3 3"/>}
      <circle cx={x(hit ? hit[0] : last)} cy={y(hit ? hit[1] : values[values.length-1])} r="4.5" fill={color} stroke="#10151f" strokeWidth="2"/>
    </svg>
    {hit && <div className="an-tip" style={{left:Math.max(0, Math.min(width-170, x(hit[0]) - 85)), top:y(hit[1]) < 86 ? 110 : 7}}>
      {date(hit[0])}<b>{format(hit[1])}{!percent && ' USD'}</b>
    </div>}
  </div>
}

export default function Analysis({account:a, mode, onReset}) {
  const [percent,setPercent] = useState(false)
  let peak = initial, dd = 0
  for (const n of [...a.curve.map(p => p[1]), a.equity]) {
    peak = Math.max(peak, n)
    dd = Math.max(dd, (peak - n) / peak * 100)
  }
  const coins = {}
  for (const h of [...a.history, ...a.positions]) coins[h.symbol] = (coins[h.symbol] || 0) + h.pnl
  const largest = Math.max(.01, ...Object.values(coins).map(Math.abs))
  const total = a.equity - initial
  const stats = [
    ['累计净收益', signed(total), tone(total)],
    ['最大回撤', dd.toFixed(2) + '%', dd >= .005 ? 'down' : ''],
    ['已实现净收益', signed(a.realized), tone(a.realized)],
    ['持仓浮动盈亏', signed(a.unrealized), tone(a.unrealized)],
    ['累计手续费', cash(a.fees), ''],
    ['资金费净额', signed(a.funding), tone(a.funding)]
  ]
  return <section className="analysis">
    <div className="panel an-equity">
      <header>
        <div>
          <span>账户权益 · USD</span>
          <div className="an-value"><b>{dollars.format(a.equity)}</b>
            <span className={tone(total / 100)}>{signed(total / 100)}%</span>
          </div>
        </div>
        <div className="an-switch">
          {['权益','收益率'].map((t,i) => <button key={t} type="button" aria-pressed={percent===!!i}
            onClick={() => setPercent(!!i)}>{t}</button>)}
        </div>
      </header>
      {a.curve.length && a.history.length ? <EquityChart key={mode} data={a.curve} percent={percent}/>
        : <div className="an-empty">首笔模拟交易成交后，这里将显示{percent ? '收益率' : '权益'}曲线。</div>}
      <footer>起始资金 10,000.00 USD<span>{mode === 'live' ? '每分钟及成交时记录' : '按回放进度记录'}</span></footer>
    </div>
    <div className="panel an-stats">
      <header><strong>收益统计</strong><span>{mode === 'live' ? '实时模拟' : '历史回放'} · USD</span></header>
      <div className="an-grid">
        {stats.map(([label,n,c]) => <div key={label} title={label === '最大回撤' ? '根据权益曲线采样点和当前权益估算' : undefined}>
          <span>{label}</span><b className={c}>{n}</b></div>)}
      </div>
      <footer>
        <button type="button" disabled={!a.history.length} onClick={() => exportCSV(a.history,mode)}>
          <Download size={15}/>导出流水 CSV
        </button>
        <button type="button" onClick={() => onReset()}><RotateCcw size={14}/>重置账户</button>
      </footer>
    </div>
    {!!Object.keys(coins).length && <div className="panel an-coins">
      <header><strong>分币种净收益</strong><span>含持仓盈亏、手续费和资金费 · USD</span></header>
      <div>{Object.entries(coins).sort((x,y) => y[1]-x[1]).map(([symbol,n]) =>
        <div key={symbol} className="an-coin">
          <b>{symbol}</b><b className={tone(n)}>{signed(n)}</b>
          <div><i style={{width:(Math.abs(n)/largest*50)+'%', [n<0?'right':'left']:'50%',
            background:n<0?'var(--down)':'var(--up)'}}/></div>
        </div>)}</div>
    </div>}
  </section>
}
