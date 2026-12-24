import path from 'node:path'
export const MB = 1024 * 1024
export function summarize(points) {
  const valid = points.filter(p => Number.isFinite(p.t) && Number.isFinite(p.v))
  const n = valid.length, values = valid.map(p => p.v)
  const start = values[0] ?? null, end = values.at(-1) ?? null
  const meanT = n ? valid.reduce((s, p) => s + p.t, 0) / n : 0
  const meanV = n ? values.reduce((s, v) => s + v, 0) / n : 0
  const xx = valid.reduce((s, p) => s + (p.t - meanT) ** 2, 0)
  const xy = valid.reduce((s, p) => s + (p.t - meanT) * (p.v - meanV), 0)
  const slope = n > 1 && xx > 0 ? xy / xx : null
  const residual = slope === null ? null : valid.reduce((s, p) => s + (p.v - meanV - slope * (p.t - meanT)) ** 2, 0)
  const yy = values.reduce((s, v) => s + (v - meanV) ** 2, 0)
  const tail = points.slice(-5).map(p => p.v)
  const noise = tail.length === 5 && tail.every(Number.isFinite) ? Math.max(...tail) - Math.min(...tail) : null
  const growth = n ? end - start : null
  return { n, start, end, peak: n ? Math.max(...values) : null, growth, slopePerMinute: slope === null ? null : slope * 60000, intercept: slope === null ? null : meanV - slope * meanT, r2: residual === null ? null : yy === 0 ? 1 : Math.max(0, 1 - residual / yy), noise, outsideNoise: noise === null || growth === null ? null : growth > noise }
}
const sum = (xs, fn) => xs === null || xs === undefined || xs.some(x => !Number.isFinite(fn(x))) ? null : xs.reduce((s, x) => s + fn(x), 0)
export function sampleMetrics(s) {
  const electronMemoryBytes = sum(s.electron, p => p.workingSetBytes)
  const descendantMemoryBytes = sum(s.descendants, p => p.rssBytes)
  return {
    totalMemoryBytes: electronMemoryBytes === null || descendantMemoryBytes === null ? null : electronMemoryBytes + descendantMemoryBytes,
    electronMemoryBytes, descendantMemoryBytes,
    electronCount: s.electron?.length ?? null, descendantCount: s.descendants?.length ?? null,
    heapUsedBytes: sum(s.pages, p => p.heap?.usedSize), heapTotalBytes: sum(s.pages, p => p.heap?.totalSize),
    documents: sum(s.pages, p => p.dom?.documents), domNodes: sum(s.pages, p => p.dom?.nodes), listeners: sum(s.pages, p => p.dom?.jsEventListeners),
  }
}
export function summarizeSamples(samples) {
  const metrics = samples.map(s => ({ t: s.elapsedMs, ...sampleMetrics(s) }))
  const keys = Object.keys(sampleMetrics({}))
  const types = [...new Set(samples.flatMap(s => (s.electron ?? []).map(p => p.type)))]
  const out = Object.fromEntries(keys.map(k => [k, summarize(metrics.map(s => ({ t: s.t, v: s[k] })))]))
  for (const type of types) out[`process.${type}.memoryBytes`] = summarize(samples.map(s => ({ t: s.elapsedMs, v: s.electron === null ? null : sum(s.electron?.filter(p => p.type === type), p => p.workingSetBytes) })))
  for (const id of new Set(samples.flatMap(s => (s.pages ?? []).map(p => p.id)))) {
    for (const [key, read] of Object.entries({ heapUsedBytes: p => p.heap?.usedSize, domNodes: p => p.dom?.nodes, listeners: p => p.dom?.jsEventListeners, documents: p => p.dom?.documents })) {
      out[`page.${id}.${key}`] = summarize(samples.map(s => ({ t: s.elapsedMs, v: read(s.pages?.find(p => p.id === id) ?? {}) })))
    }
  }
  for (const pid of new Set(samples.flatMap(s => (s.electron ?? []).map(p => p.pid)))) {
    for (const key of ['workingSetBytes', 'privateBytes', 'cumulativeCpuSeconds']) out[`electron.${pid}.${key}`] = summarize(samples.map(s => ({ t: s.elapsedMs, v: s.electron?.find(p => p.pid === pid)?.[key] })))
  }
  for (const pid of new Set(samples.flatMap(s => (s.descendants ?? []).map(p => p.pid)))) {
    for (const key of ['rssBytes', 'cpuPercent']) out[`descendant.${pid}.${key}`] = summarize(samples.map(s => ({ t: s.elapsedMs, v: s.descendants?.find(p => p.pid === pid)?.[key] })))
  }
  for (const id of new Set(samples.flatMap(s => (s.pages ?? []).map(p => p.id)))) {
    for (const key of ['nodes', 'workspaces']) out[`page.${id}.counts.${key}`] = summarize(samples.map(s => ({ t: s.elapsedMs, v: s.pages?.find(p => p.id === id)?.counts?.[key] })))
    const types = new Set(samples.flatMap(s => Object.keys(s.pages?.find(p => p.id === id)?.counts?.panelsByType ?? {})))
    for (const type of types) out[`page.${id}.panels.${type}`] = summarize(samples.map(s => {
      const counts = s.pages?.find(p => p.id === id)?.counts?.panelsByType
      return { t: s.elapsedMs, v: counts ? counts[type] ?? 0 : null }
    }))
  }
  return out
}
export function parsePs(text) {
  return text.trim().split('\n').flatMap(line => {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(.+)$/)
    return m ? [{ pid: +m[1], ppid: +m[2], rssBytes: +m[3] * 1024, cpuPercent: +m[4], command: path.basename(m[5]) }] : []
  })
}
export function descendants(rows, root, reported = []) {
  const ids = new Set([root]); let changed = true
  while (changed) { changed = false; for (const p of rows) if (ids.has(p.ppid) && !ids.has(p.pid)) { ids.add(p.pid); changed = true } }
  const excluded = new Set([root, ...reported])
  return rows.filter(p => ids.has(p.pid) && !excluded.has(p.pid))
}

export const lifecycleMetricKeys = ['heapUsedBytes', 'domNodes', 'listeners', 'documents', 'electronCount', 'descendantCount', 'electronMemoryBytes', 'descendantMemoryBytes']
export function lifecycleTrend(values, cycles = values.map((_, i) => i + 1), completeCycles = true) {
  const s = summarize(values.map((v, i) => ({ t: cycles[i], v })))
  const complete = completeCycles && values.every(Number.isFinite)
  const evidence = !complete ? 'incomplete' : values.length < 5 ? 'insufficient' : 'complete'
  const monotonicGrowth = complete && values.length > 1 ? values.at(-1) > values[0] && values.every((v, i) => i === 0 || v >= values[i - 1]) : null
  const slopePerCycle = s.slopePerMinute === null ? null : s.slopePerMinute / 60000
  return { n: s.n, start: s.start, end: s.end, growth: s.growth, slopePerCycle, r2: s.r2, monotonicGrowth, rangeLastFive: s.noise, evidence, flagged: evidence !== 'complete' ? null : s.growth > 0 && (monotonicGrowth || (slopePerCycle > 0 && s.r2 >= 0.8)) }
}
export function lifecycleTrends(samples, expectedCount = samples.length) {
  const cycles = samples.map((s, i) => /^cycle-(\d+)$/.test(s.reason ?? '') ? Number(s.reason.slice(6)) : i + 1)
  const complete = samples.length === expectedCount && cycles.every((c, i) => c === i + 1) && samples.every(s => s.cycleValidity?.gcComplete !== false)
  const metrics = samples.map(sampleMetrics)
  return Object.fromEntries(lifecycleMetricKeys.map(k => [k, lifecycleTrend(metrics.map(m => m[k]), cycles, complete)]))
}
