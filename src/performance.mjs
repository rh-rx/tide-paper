// Chain each period's growth at the equity just before a capital adjustment.
// Several edits and fills may share one timestamp in a paused replay.
export function performance({curve, equity, capitalChanges=[]}, capital) {
  const start = capitalChanges[0]?.previous ?? capital
  let base = start, growth = 100, peak = 100, drawdown = 0, i = 0
  function index(value) {
    const n = base > 0 ? growth * (value/base) : growth
    peak = Math.max(peak,n)
    drawdown = Math.max(drawdown,100*(peak-n)/peak)
    return n
  }
  function applyChanges(time) {
    while (i<capitalChanges.length && capitalChanges[i].ts<=time) {
      const {before,delta} = capitalChanges[i++]
      growth = index(before)
      base = before + delta
    }
  }
  const normalized = curve.map(([time,value])=>{
    applyChanges(time)
    return [time,index(value)]
  })
  applyChanges(Infinity)
  const gain = index(equity)-100
  return {start, normalized, gain, drawdown}
}
