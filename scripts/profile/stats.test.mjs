import { describe, it, expect } from 'vitest'
import { summarize, summarizeSamples, descendants, parsePs } from './stats.mjs'
import { readArtifacts, makeReport, checkCeilings } from './telemetryReport.mjs'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

describe('measurement maths', () => {
  it('fits actual irregular times and retains missingness', () => {
    expect(summarize([{ t: 0, v: 10 }, { t: 1000, v: null }, { t: 2000, v: 14 }, { t: 5000, v: 20 }])).toMatchObject({ start: 10, end: 20, peak: 20, growth: 10, slopePerMinute: expect.closeTo(120), r2: 1, n: 3, noise: null })
    expect(summarize([])).toMatchObject({ start: null, end: null, slopePerMinute: null })
    expect(summarize([{ t: 1, v: 3 }, { t: 1, v: 4 }]).slopePerMinute).toBeNull()
  })
  it('prints tail range as noise only with five valid tail samples', () => {
    expect(summarize([10, 11, 12, 13, 14, 15].map((v, t) => ({ t, v })))).toMatchObject({ noise: 4, outsideNoise: true })
    expect(summarize([10, 10, 10, 10, 10].map((v, t) => ({ t, v })))).toMatchObject({ noise: 0, outsideNoise: false })
  })
  it('deduplicates Electron descendants while walking through reported parents', () => {
    const rows = parsePs('1 0 100 0.1 /app\n2 1 200 0.2 /Electron Helper\n3 2 300 2.0 /bin/zsh\n4 8 900 9 /unrelated')
    expect(descendants(rows, 1, [1, 2])).toStrictEqual([{ pid: 3, ppid: 2, rssBytes: 307200, cpuPercent: 2, command: 'zsh' }])
  })
  it('does not fabricate a total when any required source is missing', () => {
    expect(summarizeSamples([{ elapsedMs: 0, electron: null, descendants: [], pages: [] }]).totalMemoryBytes.start).toBeNull()
  })
})
it('handles malformed and interrupted runs, ignores its own summary, enforces only configured ceilings', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'profile-unit-'))
  try {
    writeFileSync(path.join(dir, 'bad.json'), '{')
    writeFileSync(path.join(dir, 'summary.json'), '{}')
    const launch = { schemaVersion: 1, kind: 'telemetry', env: { machineTag: 'test', gitSha: 'abc' }, spec: 'x.spec.ts', launchId: '1', complete: false, samples: [{ elapsedMs: 0, electron: [], descendants: [], pages: [] }] }
    writeFileSync(path.join(dir, 'launch.json'), JSON.stringify(launch))
    const { artifacts, warnings } = readArtifacts(dir, 'telemetry')
    expect(artifacts).toHaveLength(1)
    expect(warnings).toHaveLength(1)
    expect(makeReport(artifacts).rows[0].complete).toBe(false)
    expect(checkCeilings([{ spec: 'x', heapGrowthMB: 3, domGrowth: 5 }], {})).toStrictEqual([])
    expect(checkCeilings([{ spec: 'x', heapGrowthMB: 3, domGrowth: 5 }], { x: { maxHeapGrowthMB: 2 } })).toHaveLength(1)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('enables ceilings only in the explicitly opted-in report command', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'profile-guard-test-'))
  try {
    const samples = [0, 3 * 1024 * 1024].map((usedSize, i) => ({ elapsedMs: i * 1000, electron: [], descendants: [], pages: [{ id: '1', heap: { usedSize, totalSize: usedSize }, dom: { documents: 1, nodes: i * 100, jsEventListeners: 0 } }] }))
    writeFileSync(path.join(dir, 'launch.json'), JSON.stringify({ schemaVersion: 1, kind: 'telemetry', env: {}, launchId: '1', spec: 'guard.spec.ts', complete: true, samples }))
    const ceilings = path.join(dir, 'ceilings.json')
    writeFileSync(ceilings, JSON.stringify({ 'guard.spec.ts': { maxHeapGrowthMB: 2, maxDomNodeGrowth: 50 } }))
    const run = env => spawnSync(process.execPath, [fileURLToPath(new URL('../e2e-telemetry-report.mjs', import.meta.url)), dir], { encoding: 'utf8', env: { ...process.env, ...env } })
    expect(run({ CATE_E2E_TELEMETRY_GUARD: '0', CATE_E2E_TELEMETRY_CEILINGS: '/missing/ceilings.json' }).status).toBe(0)
    const guarded = run({ CATE_E2E_TELEMETRY_GUARD: '1', CATE_E2E_TELEMETRY_CEILINGS: ceilings })
    expect(guarded.status).toBe(1)
    expect(guarded.stderr).toContain('heapGrowthMB 3 > 2')
    expect(guarded.stderr).toContain('domGrowth 100 > 50')
    writeFileSync(ceilings, '{}')
    expect(run({ CATE_E2E_TELEMETRY_GUARD: '1', CATE_E2E_TELEMETRY_CEILINGS: ceilings }).status).toBe(0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
