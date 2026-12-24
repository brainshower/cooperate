// Shared definitions for renderer windows and across-iteration comparisons.
function requireSample(values, name) {
  if (!values.length || values.some(v => !Number.isFinite(v))) throw new RangeError(`${name}: expected a nonempty finite sample`)
}
export function percentile(values, p) {
  requireSample(values, 'percentile')
  if (!Number.isFinite(p) || p < 0 || p > 100) throw new RangeError('percentile: p must be in [0,100]')
  const x = [...values].sort((a,b) => a-b), h = (x.length-1)*p/100
  return x[Math.floor(h)] + (h-Math.floor(h))*(x[Math.ceil(h)]-x[Math.floor(h)])
}
export function mean(x) { requireSample(x, 'mean'); return x.reduce((a,b) => a+b,0)/x.length }
export function median(x) { requireSample(x, 'median'); return percentile(x,50) }
export function iqr(x) { requireSample(x, 'iqr'); return percentile(x,75)-percentile(x,25) }
export function mad(x) { requireSample(x, 'mad'); const m=median(x); return median(x.map(v=>Math.abs(v-m))) }
export function mulberry32(seed) {
  return () => {
    let t = seed += 0x6D2B79F5
    t = Math.imul(t ^ t >>> 15, t | 1)
    t ^= t + Math.imul(t ^ t >>> 7, t | 61)
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}
export function bootstrapDiffCI(a,b,{B=2000,seed=42}={}) {
  requireSample(a,'bootstrapDiffCI'); requireSample(b,'bootstrapDiffCI')
  if (!Number.isInteger(B) || B < 1) throw new RangeError('bootstrapDiffCI: B must be positive')
  const random=mulberry32(seed), diffs=[]
  const sample=x=>Array.from({length:x.length},()=>x[Math.floor(random()*x.length)])
  for(let i=0;i<B;i++) { const aa=sample(a), bb=sample(b); diffs.push(median(bb)-median(aa)) }
  return [percentile(diffs,2.5),percentile(diffs,97.5)]
}
export function spearmanTrend(values) {
  requireSample(values,'spearmanTrend')
  const sorted=values.map((value,i)=>({value,i})).sort((a,b)=>a.value-b.value), ranks=[]
  for(let i=0;i<sorted.length;) {
    let j=i+1
    while(j<sorted.length && sorted[j].value===sorted[i].value) j++
    for(let k=i;k<j;k++) ranks[sorted[k].i]=(i+j-1)/2
    i=j
  }
  const m=(values.length-1)/2
  let xy=0,xx=0,yy=0
  ranks.forEach((r,i)=>{ xy+=(i-m)*(r-m); xx+=(i-m)**2; yy+=(r-m)**2 })
  return xx && yy ? xy/Math.sqrt(xx*yy) : 0
}

/** REQ-040 c2: a frame-interval bound expressed in refresh periods, never in ms
 *  or fps. `multiple` is the Spec §7.6 factor (1.1 for p50, 2 for p95). */
export function refreshPeriods(ms, refreshPeriodMs) {
  if (!(refreshPeriodMs > 0)) throw new RangeError('refreshPeriods: refreshPeriodMs must be positive')
  return ms / refreshPeriodMs
}
export function withinRefreshPeriods(ms, refreshPeriodMs, multiple) {
  return refreshPeriods(ms, refreshPeriodMs) <= multiple
}
