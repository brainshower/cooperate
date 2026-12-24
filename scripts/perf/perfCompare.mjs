import { bootstrapDiffCI } from './perfStats.mjs'
import { validateArtifact, isTimeMetric } from './perfArtifact.mjs'
export function classify(delta,[lo,hi],epsilon) {
  if(hi<0 || lo>0) return Math.abs(delta)<epsilon?'NEGLIGIBLE':hi<0?'IMPROVED':'REGRESSED'
  return (hi-lo)/2<=epsilon?'NO_CHANGE':'INCONCLUSIVE'
}
export function compareArtifacts(baseline,current,options={}) {
  try {validateArtifact(baseline);validateArtifact(current)}catch(e){return {exitCode:2,error:e.message,rows:[]}}
  const fail=error=>({exitCode:2,error,rows:[]})
  if(baseline.env.windowVisible!==current.env.windowVisible)return fail('visibility-mismatch')
  if(!options.crossMachine && (baseline.env.arch!==current.env.arch || baseline.env.cpu!==current.env.cpu))return fail('machine-mismatch')
  const rows=[],notes=[]
  if(baseline.profile!==current.profile)notes.push('profiles differ; comparing common cells only')
  if(baseline.dirty || current.dirty)notes.push('dirty working tree recorded in an artifact')
  if(options.crossMachine)notes.push('Cross-machine report only: no performance classification')
  for(const b of baseline.cells) {
    const c=current.cells.find(c=>c.id===b.id);if(!c)continue
    // An invalid cell (Spec REQ-010 c4) still forces exit 2, but its retained
    // samples are compared and every row is marked, so a baseline whose cell
    // was invalidated by a broken launch keeps its 40 retained samples as the
    // "before" values (owner ruling, 2026-09-28: the baseline is never re-run)
    // without the invalid flag ever being hidden or an improvement claimed on it.
    const invalidCell=b.invalid||c.invalid?`${b.invalid?.reason||c.invalid?.reason} (${b.invalid?'baseline':'current'})`:null
    if(invalidCell)notes.push(`INVALID CELL ${b.id}: ${invalidCell} — rows shown for transparency, exit 2, never an improvement claim`)
    for(const metric of Object.keys(b.summary)) {
      const bs=b.summary[metric],cs=c.summary[metric];if(!cs)continue
      if(!options.crossMachine && !options.allowDrift && (bs.drift || cs.drift))return fail(`drift: ${b.id}:${metric}`)
      const row={cell:b.id,metric,baseline:bs.median,current:cs.median,wide:bs.wide||cs.wide,launchVariance:bs.launchVariance||cs.launchVariance,...(invalidCell?{invalidCell}:{})}
      if(!options.crossMachine) {
        row.delta=cs.median-bs.median;row.percent=bs.median===0?null:100*row.delta/bs.median
        row.ci=bootstrapDiffCI(b.samples.map(s=>s[metric]),c.samples.map(s=>s[metric]),{seed:options.seed??42})
        const epsilon=isTimeMetric(metric)?Math.max(1,0.05*bs.median):Math.max(1,0.1*bs.median)
        row.classification=classify(row.delta,row.ci,epsilon)
        row.resolution=(row.ci[1]-row.ci[0])/2
      }
      rows.push(row)
    }
  }
  if(!rows.length)return fail('no-common-metrics')
  let exitCode=rows.some(r=>r.classification==='REGRESSED')?1:0
  if(!options.crossMachine && !exitCode && (options.expect??[]).some(e=>!rows.some(r=>`${r.cell}:${r.metric}:improve`===e && r.classification==='IMPROVED' && !r.invalidCell)))exitCode=3
  if(rows.some(r=>r.invalidCell))exitCode=2
  return {exitCode,rows,notes,crossMachine:!!options.crossMachine,baseline:baseline.runId,current:current.runId}
}
const num=x=>x===null?'n/a':Number(x.toFixed(3)).toString()
export function formatReport(result) {
  if(result.error)return `Invalid comparison: ${result.error}\n`
  const lines=[`Baseline: ${result.baseline}; current: ${result.current}`,...result.notes,'']
  if(result.crossMachine) {
    lines.push('| Cell | Metric | Baseline median | Current median |','|---|---|---:|---:|')
    for(const r of result.rows)lines.push(`| ${r.cell} | ${r.metric} | ${num(r.baseline)} | ${num(r.current)} |`)
  } else {
    lines.push('| Cell | Metric | Baseline | Current | Δ | Δ% | 95% CI | Classification |','|---|---|---:|---:|---:|---:|---|---|')
    for(const r of result.rows)lines.push(`| ${r.cell}${r.invalidCell?' (INVALID CELL)':''} | ${r.metric}${r.wide?' (wide)':''}${r.launchVariance?' (launch variance)':''} | ${num(r.baseline)} | ${num(r.current)} | ${num(r.delta)} | ${num(r.percent)} | [${r.ci.map(num).join(', ')}] | ${r.classification}${r.invalidCell?' (not claimable)':''} |`)
    lines.push('','Resolution (95% interval half-width):','', '| Core cell | Metric | Half-width (ms) |','|---|---|---:|')
    for(const r of result.rows.filter(r=>r.cell.endsWith('@core') && ['frames.p95','input.dispatch.p95'].includes(r.metric)))lines.push(`| ${r.cell} | ${r.metric} | ${num(r.resolution)} |`)
  }
  return lines.join('\n')+'\n'
}
