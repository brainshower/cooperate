import { it, expect } from 'vitest'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { writeProfileReport } from '../profile-report.mjs'
it('reports separate terminal creation and reshow weighted costs before the environment', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'profile-optimization-'))
  try {
    const phase = (kind, completedReshows, inclusiveMs) => ({ kind, terminalCount: 2, completedReshows, summaries: { renderer: { nonIdleMs: inclusiveMs * 2, categories: { terminalAttach: { inclusiveMs } } } } })
    writeFileSync(path.join(dir, 'terminal-reshow.json'), JSON.stringify({ schemaVersion: 1, kind: 'terminal-reshow', launchId: 'reshow', env: {}, samples: [], status: 'complete', phases: [phase('creation', 0, 20), phase('canvas-reshow', 4, 12), phase('dock-reshow', 2, 10), phase('dock-reshow', 4, 20)] }))
    const text = readFileSync(writeProfileReport(dir), 'utf8')
    expect(text).toContain('| creation | 2 | 20.000 | 10.000 | 20.000 |')
    expect(text).toContain('| canvas-reshow | 4 | 12.000 | 3.000 | 6.000 |')
    expect(text).toContain('| dock-reshow | 6 | 30.000 | 5.000 | 10.000 |')
    expect(text.indexOf('Terminal re-show')).toBeLessThan(text.indexOf('## Environment'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
const sample = (v, i) => ({ reason: `cycle-${i + 1}`, elapsedMs: i * 1333, electron: [], descendants: [], pages: [{ heap: { usedSize: v }, dom: { nodes: v, jsEventListeners: v, documents: 1 } }] })
it('puts all metric findings before common environment and per-launch differences, preserving source files', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'profile-report-test-')), out = path.join(root, 'out')
  try {
    for (const [launchId, focused] of [['one', true], ['two', false]]) writeFileSync(path.join(root, `${launchId}.json`), JSON.stringify({ schemaVersion: 1, kind: 'lifecycle', launchId, spec: 'x', panelType: 'terminal', status: 'complete', env: { machineTag: 'm2', windows: [{ focused }] }, samples: [378, 380, 382, 384, 386].map(sample), errors: [] }))
    const before = readFileSync(path.join(root, 'one.json'), 'utf8')
    const file = writeProfileReport(root, out)
    const text = readFileSync(file, 'utf8')
    expect(text.indexOf('## Findings')).toBeLessThan(text.indexOf('## Environment'))
    expect(text).toContain('slope/cycle')
    expect(text).not.toContain('±')
    const analysis = JSON.parse(readFileSync(path.join(out, 'analysis.json'), 'utf8'))
    expect(analysis.analysisVersion).toBe(2)
    expect(analysis.lifecycle[0].trends.listeners.flagged).toBe(true)
    const env = JSON.parse(readFileSync(path.join(out, 'environment-appendix.json'), 'utf8'))
    expect(env.common.machineTag).toBe('m2')
    expect(env.differences[0].values['windows.0.focused']).toBe(true)
    expect(readFileSync(path.join(root, 'one.json'), 'utf8')).toBe(before)
    expect(existsSync(path.join(root, 'profile-report.md'))).toBe(false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
it('retains legacy CPU reports without raw files and identifies unavailable steady-state evidence', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'profile-report-old-'))
  try {
    writeFileSync(path.join(dir, 'cpu.json'), JSON.stringify({ schemaVersion: 1, kind: 'cpu', launchId: 'cpu', env: {}, samples: [], summaries: { renderer: { durationMs: 100, samples: 10, self: [], total: [], files: [] } }, errors: [] }))
    writeFileSync(path.join(dir, 'soak.json'), JSON.stringify({ schemaVersion: 1, kind: 'soak', launchId: 'soak', env: {}, samples: [], startup: { settled: false, observations: [] }, steadyStateAvailable: false, errors: [] }))
    const text = readFileSync(writeProfileReport(dir), 'utf8')
    expect(text).toContain('non-idle')
    expect(text).toContain('steady-state unavailable')
    expect(text).toContain('unavailable')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
