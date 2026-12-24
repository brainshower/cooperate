// Test Plans: optimization-capture §4.3.1, journal-improvements §3.1
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, vi, test } from 'vitest'
import { CAPTURE_JOURNAL_REPORT } from '../../shared/ipc-channels'
import { makeJournalEvent, type JournalInput } from './envelope'
import { COUNTER_WINDOW_MS, createWorkCounters, WINDOW_ENTRIES_PER_WINDOW } from './workCounters'
import { journalReport } from './journalReport'
import { JournalTimeline } from './timeline'

test('T-U-24.1.31 admits only renderer report variants and stamps them in main with the source time preserved', () => {
  const at = Date.parse('2026-12-11T12:00:00.000Z')
  const timeline = new JournalTimeline({ wall: () => at + 500, mono: () => 1, offset: () => 0 })
  const renderer = journalReport({
    kind: 'renderer-error', at, message: 'Synthetic fault', stack: 'Synthetic stack',
    v: 99, seq: 20, mono: 800, srcTs: 'forged', ts: 'forged',
  })
  expect(renderer?.kind).toBe('renderer-error')
  if (renderer?.kind !== 'renderer-error') throw new Error('The renderer error did not arrive')
  const event = makeJournalEvent(timeline.stamp(), renderer.event, input => input)
  expect(event).toMatchObject({
    kind: 'app.unhandled', v: 1, seq: 1, mono: 0, ts: '2026-12-11T12:00:00.500Z', srcTs: '2026-12-11T12:00:00.000Z',
    data: { where: 'renderer', message: 'Synthetic fault', stack: 'Synthetic stack' },
  })
  expect(journalReport({ kind: 'panel-load', at, workspaceId: 'fixture', panelId: 'panel', report: { kind: 'load-ok', reload: false, ms: 5 } }))
    .toMatchObject({ kind: 'panel-load', workspaceId: 'fixture', panelId: 'panel', at })
  for (const packet of [
    { kind: 'user.flag', at, data: { note: 'Synthetic spoof' } },
    { kind: 'renderer-error', at: Infinity, message: 'Synthetic error' },
    { kind: 'panel-load', at, workspaceId: 'fixture', panelId: 'panel', report: { kind: 'agent.tool.call', args: {} } },
    { kind: 'panel-load', at, workspaceId: 'fixture', report: { kind: 'render-error' } },
  ]) {
    expect(journalReport(packet)).toBeUndefined()
  }
})

const appRoot = path.resolve(__dirname, '../../..')

/** The preload bundles the build emits, read from the preload build's input list. */
function preloadEntries(): Record<string, string> {
  const config = readFileSync(path.join(appRoot, 'electron.vite.config.ts'), 'utf8')
  const block = config.slice(config.indexOf('preload: {'), config.indexOf('renderer: {') > 0 ? config.indexOf('renderer: {') : undefined)
  const entries: Record<string, string> = {}
  for (const match of block.matchAll(/(\w+):\s*resolve\(__dirname,\s*'([^']+)'\)/g)) entries[match[1]] = path.join(appRoot, match[2])
  return entries
}

/** Every source file a preload entry pulls in through its value imports (type-only imports are dropped by the build). */
function preloadSources(entry: string): Map<string, string> {
  const sources = new Map<string, string>()
  const visit = (file: string) => {
    if (sources.has(file)) return
    const text = readFileSync(file, 'utf8')
    sources.set(file, text)
    for (const match of text.matchAll(/^\s*(?:import|export)\s+(type\s+)?[^'"]*?from\s+'(\.{1,2}\/[^']+)'/gm)) {
      if (match[1]) continue
      const base = path.resolve(path.dirname(file), match[2])
      const resolved = [base + '.ts', base + '.tsx', path.join(base, 'index.ts')].find(candidate => existsSync(candidate))
      if (resolved) visit(resolved)
    }
  }
  visit(entry)
  return sources
}

/** Whether a source uses the report channel (the channel list that only declares it does not count). */
function usesReportChannel(file: string, text: string): boolean {
  if (file.endsWith(path.join('shared', 'ipc-channels.ts'))) return false
  return text.includes('CAPTURE_JOURNAL_REPORT') || text.includes(`'${CAPTURE_JOURNAL_REPORT}'`) || text.includes(`"${CAPTURE_JOURNAL_REPORT}"`)
}

test('T-U-24.1.31 the report channel is reachable only from the host window preload, not from extension, artifact or browser guest preloads', () => {
  const entries = preloadEntries()
  expect(Object.keys(entries).sort()).toStrictEqual(['artifactFrame', 'browserGuest', 'extensionHost', 'index'])
  const hostUses = [...preloadSources(entries.index)].filter(([file, text]) => usesReportChannel(file, text))
  expect(hostUses.map(([file]) => path.relative(appRoot, file))).toStrictEqual([path.join('src', 'preload', 'index.ts')])
  for (const guest of ['browserGuest', 'extensionHost', 'artifactFrame']) {
    const reached = [...preloadSources(entries[guest])].filter(([file, text]) => usesReportChannel(file, text)).map(([file]) => path.relative(appRoot, file))
    expect(reached, `${guest} preload reaches the report channel`).toStrictEqual([])
  }
})

test('T-U-24.1.31 the structure check notices a guest preload that sends on the report channel', () => {
  expect(usesReportChannel('src/preload/extensionHost.ts', `ipcRenderer.send(CAPTURE_JOURNAL_REPORT, { kind: 'renderer-error' })`)).toBe(true)
  expect(usesReportChannel('src/preload/browserGuest.ts', `ipcRenderer.send('${CAPTURE_JOURNAL_REPORT}', {})`)).toBe(true)
  expect(usesReportChannel(path.join('src', 'shared', 'ipc-channels.ts'), `export const CAPTURE_JOURNAL_REPORT = '${CAPTURE_JOURNAL_REPORT}'`)).toBe(false)
  expect(usesReportChannel('src/preload/browserGuest.ts', `ipcRenderer.send('browser:autofill', {})`)).toBe(false)
})

test('T-U-24.3.14 a window\'s batch of slow frames is admitted only in its known shape, bounded, with anything else dropped', () => {
  const at = Date.parse('2026-12-17T10:00:00.000Z')
  const script = { url: 'file:///synthetic/dist/renderer/assets/index-CYDDHqBo.js', fn: 'layoutCards', char: 18, ms: 300 }
  const frame = { at, ms: 420, layoutMs: 120, scripts: [script], panels: { kanban: 1, editor: 2 } }
  expect(journalReport({ kind: 'slow-frames', at, frames: [frame] })).toStrictEqual({ kind: 'slow-frames', frames: [frame] })
  const messy = journalReport({ kind: 'slow-frames', at, frames: [
    { ...frame, extra: 'synthetic', scripts: [...Array(7).fill(script), { url: 5, fn: 'x', ms: 1 }, { ...script, source: 'let x' }], panels: { kanban: 1, 'Synthetic title': 3, editor: -1, map: 1.5 } },
    { at, ms: Number.NaN, scripts: [] },
    { at: 'yesterday', ms: 300, scripts: [] },
    ...Array(30).fill({ at, ms: 250, scripts: [] }),
  ] })
  if (messy?.kind !== 'slow-frames') throw new Error('The batch did not arrive')
  expect(messy.frames).toHaveLength(20)
  expect(messy.frames[0]).toStrictEqual({ at, ms: 420, layoutMs: 120, scripts: Array(5).fill(script), panels: { kanban: 1 } })
  expect(journalReport({ kind: 'slow-frames', at, frames: 'synthetic' })).toBeUndefined()
  expect(journalReport({ kind: 'slow-frames', at, frames: [] })).toBeUndefined()
})

test('T-U-24.3.16 a window\'s 10-second totals are admitted only in their known shape, bounded, with anything else dropped', () => {
  const at = Date.parse('2026-12-17T10:00:00.000Z')
  const counts = [{ what: 'render', name: 'SyntheticList', count: 250 }, { what: 'store', name: 'synthetic', count: 40 }]
  expect(journalReport({ kind: 'work-counts', at, counts, heapMb: 210 })).toStrictEqual({ kind: 'work-counts', counts, heapMb: 210 })
  expect(journalReport({ kind: 'work-counts', at, counts: [] })).toStrictEqual({ kind: 'work-counts', counts: [] })
  const messy = journalReport({ kind: 'work-counts', at, heapMb: -4, counts: [
    { what: 'ipc', name: 'synthetic:sync', count: 900 },
    { what: 'render', name: '/synthetic/home/notes.md', count: 900 },
    { what: 'render', name: 'SyntheticList', count: 1.5 },
    { what: 'render', name: 'SyntheticList', count: 0 },
    { what: 'store', name: 'synthetic', count: 3, extra: 'synthetic' },
    ...Array(400).fill({ what: 'render', name: 'SyntheticRow', count: 1 }),
  ] })
  if (messy?.kind !== 'work-counts') throw new Error('The totals did not arrive')
  expect(messy.counts[0]).toStrictEqual({ what: 'store', name: 'synthetic', count: 3 })
  expect(messy.counts).toHaveLength(WINDOW_ENTRIES_PER_WINDOW)
  expect(messy.heapMb).toBeUndefined()
  expect(journalReport({ kind: 'work-counts', at, counts: 'synthetic' })).toBeUndefined()
})

test('T-I-24.3.16 a window\'s totals reach main\'s counters and a render storm is recorded with the channel storm beside it', () => {
  const events: JournalInput[] = []
  const work = createWorkCounters({ record: event => { events.push(event); return undefined } })
  try {
    vi.useFakeTimers()
    work.start()
    for (let i = 0; i < 520; i++) work.ipc('synthetic:canvas-state', 100, 0)
    const report = journalReport({ kind: 'work-counts', at: Date.now(), counts: [{ what: 'render', name: 'SyntheticNode', count: 900 }] })
    if (report?.kind !== 'work-counts') throw new Error('The totals did not arrive')
    work.windowTotals(2, report.counts)
    vi.advanceTimersByTime(COUNTER_WINDOW_MS)
    const storms = events.map(event => event.data as Record<string, unknown>)
    expect(storms.find(storm => storm.what === 'render')).toMatchObject({ name: 'SyntheticNode', count: 900, process: 'window', alongside: [{ what: 'ipc', name: 'synthetic:canvas-state', count: 520 }] })
  } finally { work.stop(); vi.useRealTimers() }
})
