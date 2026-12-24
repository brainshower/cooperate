import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readArtifacts } from './profile/telemetryReport.mjs'
import { escapeCell, writeJson } from './profile/artifacts.mjs'
import { MB, lifecycleTrends, summarizeSamples } from './profile/stats.mjs'
import { writeFileSync } from 'node:fs'
const num = x => Number.isFinite(x) ? x.toFixed(3) : 'unavailable'
const scaled = (v, scale) => Number.isFinite(v) ? v / scale : null
function flatten(value, prefix = '', out = {}) {
  if (value && typeof value === 'object' && Object.keys(value).length) for (const [key, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${key}` : key, out)
  else if (prefix) out[prefix] = value
  return out
}
function environments(artifacts) {
  const rows = artifacts.map(a => ({ launchId: a.launchId, values: flatten(a.env) }))
  const keys = new Set(rows.flatMap(r => Object.keys(r.values))), common = {}
  for (const key of keys) if (rows.every(r => Object.hasOwn(r.values, key) && JSON.stringify(r.values[key]) === JSON.stringify(rows[0].values[key]))) common[key] = rows[0].values[key]
  return { common, differences: rows.map(r => ({ launchId: r.launchId, values: Object.fromEntries([...keys].filter(k => !Object.hasOwn(common, k)).map(k => [k, Object.hasOwn(r.values, k) ? r.values[k] : '(not recorded)'])) })), fullEnvByLaunch: Object.fromEntries(artifacts.map(a => [a.launchId, a.env])) }
}
export function writeProfileReport(dir, out = dir) {
  const lifecycle = readArtifacts(dir, 'lifecycle'), cpu = readArtifacts(dir, 'cpu'), soak = readArtifacts(dir, 'soak')
  const reshow = readArtifacts(dir, 'terminal-reshow')
  const streaming = readArtifacts(dir, 'optimization-streaming')
  const all = [...lifecycle.artifacts, ...cpu.artifacts, ...soak.artifacts, ...reshow.artifacts, ...streaming.artifacts]
  const warnings = [...new Set([...lifecycle.warnings, ...cpu.warnings, ...soak.warnings, ...reshow.warnings, ...streaming.warnings])]
  const rows = lifecycle.artifacts.map(a => ({ ...a, trends: lifecycleTrends(a.samples, a.count ?? a.samples.length) }))
    .sort((a, b) => (b.trends.heapUsedBytes.growth ?? -Infinity) - (a.trends.heapUsedBytes.growth ?? -Infinity))
  mkdirSync(out, { recursive: true })
  const env = environments(all)
  writeJson(path.join(out, 'environment-appendix.json'), env)
  writeJson(path.join(out, 'analysis.json'), { analysisVersion: 2, sourceDirectory: path.resolve(dir), lifecycle: rows.map(({ samples: _samples, env: _env, ...r }) => r), cpu: cpu.artifacts.map(({ env: _env, samples: _samples, ...a }) => a), soak: soak.artifacts.map(({ env: _env, samples: _samples, ...a }) => a) })
  const limitations = [...warnings, ...all.flatMap(a => (a.errors ?? []).map(e => `${a.launchId}: ${e.source}: ${e.message}`))]
  let text = '# Cate profiling report\n\nAnalysis version 2. MB = 1,048,576 bytes. Flags identify positive trends for investigation, not confirmed leaks.\n\n## Findings\n\n'
  const flagged = rows.flatMap(a => Object.entries(a.trends).filter(([, t]) => t.flagged).map(([metric, t]) => ({ a, metric, t })))
  text += '| Panel / launch | Metric | Growth | slope/cycle | R² | Monotonic growth |\n|---|---|---:|---:|---:|---|\n'
  for (const { a, metric, t } of flagged) {
    const scale = metric.endsWith('Bytes') ? MB : 1
    text += `| ${escapeCell(`${a.panelType} / ${a.launchId}`)} | ${metric.replace('Bytes', 'MB')} | ${num(scaled(t.growth, scale))} | ${num(scaled(t.slopePerCycle, scale))} | ${num(t.r2)} | ${t.monotonicGrowth} |\n`
  }
  if (!flagged.length) text += '\nNo positive trend met the rule with five complete measured cycles; this is not evidence of absence of leaks.\n'
  const survivors = rows.flatMap(a => (a.processExit ?? []).filter(c => c.observation?.survivors?.length).map(c => `${a.panelType}/${a.launchId}, ${c.phase} cycle ${c.cycle}: ${c.observation.survivors.length} survivors after ${num(c.observation.waitedMs / 1000)} s`))
  text += '\n' + survivors.map(s => `- ${escapeCell(s)}`).join('\n')
  for (const a of cpu.artifacts) {
    const idle = a.summaries?.renderer?.idleShare
    text += `\n- CPU ${a.launchId}: workload ${escapeCell(a.workload?.load ?? 'light (legacy)')}; renderer interval idle ${num(scaled(idle, 0.01))}%; ${a.workload?.load === 'active' ? idle < 0.5 ? 'active-load target met' : 'active-load target unmet or unavailable' : 'light workload; no active-load target'}.\n`
  }
  for (const a of soak.artifacts) text += `\n- Soak ${a.launchId}: ${a.steadyStateAvailable === false ? 'steady-state unavailable' : a.startup?.settled ? 'startup settled before measured interval' : 'legacy series includes startup; no recorded steady-state boundary'}.\n`
  for (const a of reshow.artifacts) {
    text += `\n### Terminal re-show / ${a.launchId}\n\nStatus: ${escapeCell(a.status)}. Counts are completed terminal re-shows (creation uses terminals created).\n\n| Phase | Count | Terminal stack ms | Stack ms / terminal | All non-idle ms / terminal |\n|---|---:|---:|---:|---:|\n`
    for (const kind of ['creation', 'canvas-reshow', 'dock-reshow']) {
      const phases = (Array.isArray(a.phases) ? a.phases : Object.values(a.phases ?? {})).filter(p => p.kind === kind)
      const count = phases.reduce((n, p) => n + (kind === 'creation' ? p.terminalCount : p.completedReshows), 0)
      const sum = pick => phases.length && phases.every(p => Number.isFinite(pick(p))) ? phases.reduce((n, p) => n + pick(p), 0) : null
      const stack = sum(p => p.summaries?.renderer?.categories?.terminalAttach?.inclusiveMs)
      const active = sum(p => p.summaries?.renderer?.nonIdleMs)
      text += `| ${kind} | ${count} | ${num(stack)} | ${num(count > 0 && stack !== null ? stack / count : null)} | ${num(count > 0 && active !== null ? active / count : null)} |\n`
    }
  }
  for (const a of cpu.artifacts.filter(a => a.summaries?.renderer?.categories)) {
    text += `\n### Optimization CPU / ${a.launchId}\n\nWorkload: ${escapeCell(JSON.stringify(a.workload))}.\n\n| Stack category | Inclusive ms | Matching samples |\n|---|---:|---:|\n`
    for (const [name, v] of Object.entries(a.summaries.renderer.categories)) text += `| ${name} | ${num(v.inclusiveMs)} | ${v.samples} |\n`
    text += '\nEach category is the union of matching sampled stacks, weighted by time deltas. Zero samples mean below sampling resolution, not proof of zero work. Unmapped/minified frames can reduce attribution; compare source-map builds. Categories can overlap.\n'
  }
  for (const a of rows.filter(a => a.listeners)) {
    const l = a.listeners
    text += `\n### Listener listing / ${escapeCell(a.panelType)} / ${a.launchId}\n\n${escapeCell(l.scope)}\n\n`
    for (const [label, delta] of [['Global and ancestors', l.delta], ['Body descendants', l.subtreeDelta], ['Media queries', l.mediaQueryDelta]]) {
      text += `\n${label}: ${delta?.total?.before ?? 'unavailable'} → ${delta?.total?.after ?? 'unavailable'}; delta ${delta?.total?.delta ?? 'unavailable'}.\n\n| Event | Before | After | Delta |\n|---|---:|---:|---:|\n`
      for (const r of delta?.countsByEvent ?? []) text += `| ${escapeCell(r.type)} | ${r.before} | ${r.after} | ${r.delta} |\n`
      text += '\n| Target | Event / capture | Handler source (zero-based) | Before | After | Delta |\n|---|---|---|---:|---:|---:|\n'
      for (const r of delta?.rows ?? []) if (r.delta) text += `| ${escapeCell(r.target)} | ${escapeCell(r.type)} / ${r.useCapture} | ${escapeCell(`${r.source.url}:${r.source.lineNumber}:${r.source.columnNumber}`)} | ${r.before} | ${r.after} | ${r.delta} |\n`
    }
    text += `\nMissing targets before: ${escapeCell(JSON.stringify(l.before?.missingTargets))}; after: ${escapeCell(JSON.stringify(l.after?.missingTargets))}.\n\n| Connected DOM signature | Before | After | Delta |\n|---|---:|---:|---:|\n`
    for (const r of l.domDelta ?? []) if (r.delta) text += `| ${escapeCell(r.target)} | ${r.before} | ${r.after} | ${r.delta} |\n`
  }
  for (const a of streaming.artifacts) {
    text += `\n### Streaming reply / ${a.launchId}\n\nStatus: ${escapeCell(a.status)}; workload ${escapeCell(JSON.stringify(a.workload))}.\n\n${escapeCell(a.renderCountMethod)}\n\n| Replay | Chunks delivered | Streaming frames | Streaming renders | Completion renders | Pinned | Interval ms |\n|---|---:|---:|---:|---:|---|---:|\n`
    for (const key of ['cpuReplay', 'renderReplay']) {
      const r = a[key] ?? {}
      text += `| ${key} | ${r.chunksDelivered ?? 'unavailable'} | ${r.streamingFrames ?? 'unavailable'} | ${r.streamingRenders ?? 'not counted'} | ${r.completionRenders ?? 'not counted'} | ${r.pinnedToBottom ?? 'unavailable'} | ${num(r.intervalMs)} |\n`
    }
  }
  text += `\nCollection limitations: ${limitations.length ? limitations.map(escapeCell).join('; ') : 'no recorded collector errors; sampling and workload limits still apply'}.\n\nWhat this suggests: investigate flagged series and process survivors with longer isolated runs; no flag is a leak verdict.\n\n## Environment\n\nCommon fields appear once; full per-launch JSON is in [environment-appendix.json](environment-appendix.json).\n\n| Common field | Value |\n|---|---|\n`
  for (const [key, value] of Object.entries(env.common)) text += `| ${escapeCell(key)} | ${escapeCell(JSON.stringify(value))} |\n`
  text += '\n| Launch | Differing field | Value |\n|---|---|---|\n'
  for (const r of env.differences) for (const [key, value] of Object.entries(r.values)) text += `| ${escapeCell(r.launchId)} | ${escapeCell(key)} | ${escapeCell(JSON.stringify(value))} |\n`
  text += '\nWhat this suggests: compare matching environments and workload modes only; background-load notes remain relevant.\n\n## Panel lifecycle\n\nAt least five complete measured cycles are required to flag positive growth: monotonic nondecreasing with an increase, or positive slope with R² ≥ 0.8. Last-five range is a secondary spread, not uncertainty. Memory rows use MB; other rows use counts.\n\n'
  for (const a of rows) {
    text += `### ${escapeCell(a.panelType)} / ${a.launchId}\n\nStatus: ${escapeCell(a.status ?? 'not recorded')}; ${escapeCell(a.skippedReason ?? '')}\n\n`
    if (a.status === 'skipped') continue
    text += '| Metric | N | Growth | slope/cycle | R² | Monotonic growth | Last-five range | Flag / evidence |\n|---|---:|---:|---:|---:|---|---:|---|\n'
    for (const [key, t] of Object.entries(a.trends)) {
      const scale = key.endsWith('Bytes') ? MB : 1
      text += `| ${key.replace('Bytes', 'MB')} | ${t.n} | ${num(scaled(t.growth, scale))} | ${num(scaled(t.slopePerCycle, scale))} | ${num(t.r2)} | ${t.monotonicGrowth ?? 'unavailable'} | ${num(scaled(t.rangeLastFive, scale))} | ${t.flagged ?? 'unavailable'} / ${t.evidence} |\n`
    }
    text += `\nDetached native snapshot nodes: ${a.detached?.first?.count ?? 'unavailable'} → ${a.detached?.last?.count ?? 'unavailable'}.\n\n`
  }
  text += 'What this suggests: per-cycle trends expose repeated accumulation that a five-point range cannot distinguish from endpoint growth.\n\n## Process exit observations\n\nThese are processes first observed during a cycle, not proven panel ownership; pre-existing services are excluded from its exit wait. Ages come from ps, not inferred from archived sample spacing.\n\n'
  for (const a of rows.filter(a => a.status !== 'skipped')) {
    text += `### ${escapeCell(a.panelType)} / ${a.launchId}\n\n`
    if (!a.processExit) { text += 'Not recorded in this historical run; process ages and exit latency unavailable.\n\n'; continue }
    text += '| Phase / cycle | PID / start time | Command | Age s at last observation | Exit latency ms | Still present / ms since close |\n|---|---|---|---:|---:|---|\n'
    for (const c of a.processExit) {
      if (!c.observation) { text += `| ${c.phase} / ${c.cycle} | unavailable | | | | collection failed |\n`; continue }
      for (const p of c.observation.processes) text += `| ${c.phase} / ${c.cycle} | ${p.pid} / ${escapeCell(p.startTime ?? 'unknown')} | ${escapeCell(p.command)} | ${num(p.ageSeconds)} | ${num(p.exitLatencyMs)} | ${c.observation.survivors.some(s => s.identity === p.identity) ? `yes / ${num(c.observation.waitedMs)}` : 'no'} |\n`
    }
    text += '\n'
  }
  text += 'What this suggests: delayed exits and survivors can be distinguished within the observation deadline; survivors alone do not establish a leak.\n\n## Retention attribution\n\n'
  for (const a of rows.filter(a => a.status !== 'skipped')) {
    text += `### ${escapeCell(a.panelType)} / ${a.launchId}\n\n`
    if (a.retention) {
      text += '| Snapshot group | Start count | End count | Count growth | Retained growth MB |\n|---|---:|---:|---:|---:|\n'
      for (const r of a.retention) text += `| ${escapeCell(r.constructor)} | ${r.startCount} | ${r.endCount} | ${r.countGrowth} | ${num(r.retainedGrowthBytes / MB)} |\n`
    } else text += 'No retained-size diff available; original analysis thresholds and collector errors govern snapshot attribution.\n'
    text += `\nSnapshots: ${(a.snapshots ?? []).map(escapeCell).join(', ') || 'unavailable'}.\n\n`
  }
  text += 'What this suggests: same-group retained subtrees are unioned; groups overlap and must not be added into total heap growth.\n\n## CPU profiles\n\nNon-idle shares use sampled time excluding only `(idle)`; GC/runtime work remains. Inclusive stacks overlap. Legacy summaries without the new fields display unavailable rather than invented active shares.\n\n'
  for (const a of cpu.artifacts) for (const processName of ['main', 'renderer']) {
    const s = a.summaries?.[processName]
    text += `### ${processName} / ${a.launchId}\n\n`
    if (!s) { text += 'Profile unavailable.\n\n'; continue }
    text += `Interval ${num(s.durationMs)} ms; sampled ${num(s.sampledMs)} ms; idle ${num(s.idleMs)} ms; non-idle ${num(s.nonIdleMs)} ms; ${s.samples} samples.\n\n`
    for (const [label, data] of [['Self', s.self], ['Inclusive', s.total]]) {
      text += `#### Top 25 by ${label}\n\n| Function | Source / zero-based line:column | Mapped | Self ms | Inclusive ms | Self interval % | Inclusive interval % | Self non-idle % | Inclusive non-idle % |\n|---|---|---|---:|---:|---:|---:|---:|---:|\n`
      for (const r of data ?? []) text += `| ${escapeCell(r.functionName)} | ${escapeCell(`${r.url || '(runtime)'}:${r.lineNumber}:${r.columnNumber}`)} | ${r.mapped} | ${num(r.selfMs)} | ${num(r.totalMs)} | ${num(scaled(r.selfShare, 0.01))} | ${num(scaled(r.totalShare, 0.01))} | ${num(scaled(r.selfNonIdleShare, 0.01))} | ${num(scaled(r.totalNonIdleShare, 0.01))} |\n`
    }
    text += '\n| Source file | Self ms | Inclusive ms | Self interval % | Self non-idle % | Inclusive non-idle % |\n|---|---:|---:|---:|---:|---:|\n'
    for (const r of (s.files ?? []).slice(0, 25)) text += `| ${escapeCell(r.file)} | ${num(r.selfMs)} | ${num(r.totalMs)} | ${num(scaled(r.selfShare, 0.01))} | ${num(scaled(r.selfNonIdleShare, 0.01))} | ${num(scaled(r.totalNonIdleShare, 0.01))} |\n`
    text += `\nRaw profile: ${escapeCell(a.profiles?.[processName])}.\n\n`
  }
  text += 'What this suggests: interval shares describe the whole scripted interval; non-idle shares describe its sampled active work, not multicore CPU utilization.\n\n## Soak\n\n'
  for (const a of soak.artifacts) {
    text += `### ${a.launchId}\n\nAgent mode: ${escapeCell(a.agentMode ?? 'intercepted (legacy fixture)')}; ${a.agentMode === 'real-pi' ? 'actual Pi processes with a local scripted provider; no paid model calls' : 'agents are intercepted; no real Pi process is exercised by these agents'}.\n\nRequested ${num(scaled(a.requestedDurationMs, 1000))} s; actual ${num(scaled(a.actualDurationMs, 1000))} s. Startup: ${a.startup ? a.startup.settled ? 'settled' : 'not settled; steady-state unavailable' : 'not recorded separately (legacy series includes startup)'}.\n\n`
    if (a.steadyStateAvailable === false) continue
    const summary = summarizeSamples(a.samples)
    text += '| Metric | N | Slope / minute | Intercept | R² |\n|---|---:|---:|---:|---:|\n'
    for (const [key, v] of Object.entries(summary)) if (key.startsWith('process.') || ['heapUsedBytes', 'domNodes', 'listeners', 'descendantCount', 'descendantMemoryBytes'].includes(key)) {
      const scale = key.endsWith('Bytes') ? MB : 1
      text += `| ${key.replace('Bytes', 'MB')} | ${v.n} | ${num(scaled(v.slopePerMinute, scale))} | ${num(scaled(v.intercept, scale))} | ${num(v.r2)} |\n`
    }
    text += '\nFit: value = intercept + slope × elapsed minutes.\n\n| Elapsed s | Descendants |\n|---:|---:|\n'
    for (const s of a.samples) text += `| ${num(s.elapsedMs / 1000)} | ${s.descendants?.length ?? 'unavailable'} |\n`
  }
  text += '\nWhat this suggests: startup and steady-state must be interpreted separately; a short series cannot establish long-session stability.\n\n## Collection limitations\n\n' + (limitations.map(escapeCell).join('\n\n') || 'No recorded collector errors.') + '\n'
  const file = path.join(out, 'profile-report.md'); writeFileSync(file, text)
  return file
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), index = args.indexOf('--out')
  if (!args[0] || (index >= 0 && !args[index + 1])) throw new Error('Usage: node scripts/profile-report.mjs <dir> [--out <directory>]')
  console.log(writeProfileReport(args[0], index >= 0 ? args[index + 1] : undefined))
}
