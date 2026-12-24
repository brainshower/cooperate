import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { MB, summarizeSamples } from './stats.mjs'
import { escapeCell } from './artifacts.mjs'
export function readArtifacts(dir, kind) {
  const artifacts = [], warnings = []
  function visit(folder) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name)
      if (entry.isDirectory()) { visit(file); continue }
      if (!entry.name.endsWith('.json') || entry.name === 'summary.json' || entry.name === 'ceilings.json') continue
      try {
        const a = JSON.parse(readFileSync(file, 'utf8'))
        if (a.kind !== kind) continue
        if (a.schemaVersion !== 1 || !a.env || !a.launchId || !Array.isArray(a.samples) || a.samples.some(s => !Number.isFinite(s.elapsedMs) || !['electron', 'descendants', 'pages'].every(k => s[k] === null || Array.isArray(s[k])))) throw new Error('invalid artifact shape')
        summarizeSamples(a.samples) // validate nested metric records before accepting a file
        artifacts.push({ ...a, file })
      } catch (e) { warnings.push(`${file}: ${e.message}`) }
    }
  }
  visit(dir)
  return { artifacts, warnings }
}
export function makeReport(artifacts) {
  const launches = artifacts.map(a => {
    const s = summarizeSamples(a.samples)
    const mb = v => v === null ? null : v / MB
    return { spec: a.spec, testTitle: a.testTitle, launchId: a.launchId, complete: a.complete, environment: JSON.stringify(a.env), file: a.file, peakMemoryMB: mb(s.totalMemoryBytes.peak), endMemoryMB: mb(s.totalMemoryBytes.end), memoryGrowthMB: mb(s.totalMemoryBytes.growth), heapGrowthMB: mb(s.heapUsedBytes.growth), domGrowth: s.domNodes.growth, listenerGrowth: s.listeners.growth, maxDescendants: s.descendantCount.peak }
  }).sort((a, b) => (b.memoryGrowthMB ?? -Infinity) - (a.memoryGrowthMB ?? -Infinity))
  const specs = new Map()
  for (const launch of launches) {
    const key = `${launch.environment}::${launch.spec}`
    if (!specs.has(key)) specs.set(key, [])
    specs.get(key).push(launch)
  }
  const rows = [...specs.values()].map(group => {
    const row = { ...group[0], testTitle: `${group.length} launch(es)`, launchId: 'aggregate', complete: group.every(r => r.complete) }
    for (const key of ['peakMemoryMB', 'endMemoryMB', 'memoryGrowthMB', 'heapGrowthMB', 'domGrowth', 'listenerGrowth', 'maxDescendants']) {
      const values = group.map(r => r[key]).filter(Number.isFinite)
      row[key] = values.length ? Math.max(...values) : null
    }
    return row
  }).sort((a, b) => (b.memoryGrowthMB ?? -Infinity) - (a.memoryGrowthMB ?? -Infinity))
  const num = v => Number.isFinite(v) ? v.toFixed(2) : 'unavailable'
  const groups = new Map()
  for (const row of rows) { if (!groups.has(row.environment)) groups.set(row.environment, []); groups.get(row.environment).push(row) }
  const sections = [...groups].map(([env, group]) => `## Environment\n\n\`\`\`json\n${JSON.stringify(JSON.parse(env), null, 2)}\n\`\`\`\n\n| Spec / test / launch | Complete | Peak MB | End MB | Growth MB | Heap growth MB | DOM growth | Listener growth | Max descendants |\n|---|---|---:|---:|---:|---:|---:|---:|---:|\n` + group.map(r => `| ${escapeCell(`${r.spec} / ${r.testTitle} / ${r.launchId}`)} | ${r.complete} | ${[r.peakMemoryMB, r.endMemoryMB, r.memoryGrowthMB, r.heapGrowthMB, r.domGrowth, r.listenerGrowth, r.maxDescendants].map(num).join(' | ')} |`).join('\n'))
  return { environments: [...groups.keys()].map(e => JSON.parse(e)), rows, launches, markdown: '# E2E telemetry\n\nRanked by maximum launch total-memory growth per spec within each environment. Columns are maxima across launches; individual launches are retained in summary.json. RSS/working-set sums can include shared pages and are not unique physical RAM.\n\n' + sections.join('\n\n') + '\n' }
}
export function checkCeilings(rows, ceilings) {
  return rows.flatMap(r => {
    const c = ceilings[r.spec]; if (!c) return []
    return [['heapGrowthMB', 'maxHeapGrowthMB'], ['domGrowth', 'maxDomNodeGrowth']].flatMap(([metric, ceiling]) => Number.isFinite(c[ceiling]) && Number.isFinite(r[metric]) && r[metric] > c[ceiling] ? [`${r.spec}: ${metric} ${r[metric]} > ${c[ceiling]}`] : [])
  })
}
