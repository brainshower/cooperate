// Test Plan: optimization-capture §4.4.2
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { readCaptureStatistics } from './captureStatistics'
import { rebuildJournalIndex, type JournalRunIndex } from './journalIndex'
import { SCHEMA_VERSION } from './kinds'
import { JournalWriter } from './journalWriter'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'

test('T-U-24.1.38 reads a million-event journal from its indexes and fills dates in the writer’s timezone', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-statistics-'))
  const index = path.join(root, 'index')
  const at = '2026-12-12T01:00:00.000Z'
  const now = Date.parse(at)
  const stats = () => readCaptureStatistics(root, now, -180)
  const writeRows = (name: string, entries: unknown[]) =>
    writeFile(path.join(index, name + '.jsonl'), entries.map(row => JSON.stringify(row)).join('\n') + '\n')
  try {
    await mkdir(index)
    await expect(stats()).resolves.toMatchObject({ at, days: [], bytes: 0, events: 0, sessions: 0 })
    const makeDay = (index: number) => new Date(Date.parse('2026-11-12') + index * 86_400_000).toISOString().slice(0, 10)
    const first: Partial<JournalRunIndex> = {
      day: makeDay(0), events: 1_000_000, bytes: 900_000, byLevel: { error: 4, info: 999_996, warn: 0, debug: 0 },
      toolCalls: 31, toolErrors: 2, bashCalls: 8, bashFailed: 2, flags: 3, lastFlagTs: '2026-11-12T18:45:00.000Z',
      crashesWithoutPanel: 1, crashesWithPanel: 1, runCrashed: 1,
    }
    await Promise.all([
      writeRows('runs', [first]),
      writeRows('sessions', [{ ws: 'first' }, { ws: 'first' }, { ws: 'second' }]),
      writeRows('days', [{ day: makeDay(0), bytes: 950_000 }, { day: makeDay(5), bytes: 50 }]),
    ])
    const start = performance.now()
    const figures = await stats()
    expect(performance.now() - start).toBeLessThan(1_000)
    expect(figures).toMatchObject({
      at, bytes: 950_050, events: 1_000_000, sessions: 3, workspaces: 2, flags: 3, lastFlagTs: first.lastFlagTs,
      toolCalls: 31, toolErrors: 2, bashCalls: 8, bashFailed: 2, appCrashes: 2, panelCrashes: 1,
    })
    expect(figures.days).toStrictEqual(Array.from({ length: 30 }, (_, i) => ({
      day: makeDay(i), bytes: i === 0 ? 950_000 : i === 5 ? 50 : 0, events: i === 0 ? 1_000_000 : 0,
    })))
    await writeFile(path.join(index, 'runs.jsonl'), '{invalid index\n')
    await expect(stats()).rejects.toBeInstanceOf(SyntaxError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.38 counts failed shell commands without aborted ones and splits app and panel crashes, from run files through the index', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-statistics-dispositions-'))
  const day = '2026-12-10'
  const now = Date.parse('2026-12-10T20:00:00.000Z')
  let seq = 0
  const line = (kind: string, level: string, extra: Record<string, unknown> = {}) => JSON.stringify({
    v: SCHEMA_VERSION, id: 'evt_' + String(++seq).padStart(26, '0'), ts: `2026-12-10T12:00:${String(seq).padStart(2, '0')}.000Z`,
    seq, kind, level, run: 'run_01ARZ3NDEKTSV4RRFFQ69G5FAV', ...extra,
  })
  const bash = (outcome: string) => line('agent.tool.call', 'info', { data: { tool: 'bash', shell: { outcome } } })
  try {
    await mkdir(path.join(root, 'runs', day), { recursive: true })
    await mkdir(path.join(root, 'index', 'live'), { recursive: true })
    await writeFile(path.join(root, 'runs', day, 'run_01ARZ3NDEKTSV4RRFFQ69G5FAV.jsonl'), [
      line('run.start', 'info'),
      bash('success'), bash('failure'), bash('timeout'), bash('execution-error'), bash('aborted'),
      line('agent.tool.call', 'info', { data: { tool: 'read' } }),
      line('agent.tool.error', 'error', { data: { tool: 'read' } }),
      line('app.crash', 'error', { panel: 'panel-fixture', data: {} }),
      line('app.crash', 'error', { data: {} }),
      line('run.crashed', 'error', { data: { prevRun: 'run_01ARZ3NDEKTSV4RRFFQ69G5FAW' } }),
      line('user.flag', 'info', { data: { note: 'Synthetic', via: 'cli' } }),
      line('run.end', 'info', { data: {} }),
    ].join('\n') + '\n')
    await rebuildJournalIndex(root, now)
    const figures = await readCaptureStatistics(root, now, 0)
    expect(figures).toMatchObject({
      toolCalls: 6, toolErrors: 1, bashCalls: 5, bashFailed: 3, appCrashes: 2, panelCrashes: 1, flags: 1,
      lastFlagTs: expect.stringMatching(/^2026-12-10T12:00:/), events: 13,
    })
    expect(figures.days).toStrictEqual([{ day, bytes: expect.any(Number), events: 13 }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.38 keeps the last figures and their time while paused, also after a restart, and gives none for an empty journal', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-statistics-paused-'))
  const journal = path.join(root, 'journal')
  const detached = path.join(root, 'detached')
  const build = { build: 'test', version: 'synthetic', commit: 'synthetic', electron: '1', node: '22', os: 'fixture', pi: '1', computer: 'fixture', role: 'computer' } as const
  const writer = new JournalWriter({ userData: root, build, onFailure: () => {} })
  let restarted: JournalWriter | undefined
  try {
    await mkdir(journal)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: journal })
    // Only the start event: Settings shows Nothing yet.
    expect((await writer.statistics())?.events).toBe(0)
    await expect(writer.saveFlag('Synthetic flag', 'cli')).resolves.toBe('written')
    await rebuildJournalIndex(journal, Date.now())
    const read = await writer.statistics()
    expect(read).toMatchObject({ flags: 1, at: expect.any(String) })
    expect(read!.events).toBeGreaterThan(0)
    await rename(journal, detached)
    await writer.checkFolder()
    expect(writer.status).toBe('paused')
    await expect(writer.statistics()).resolves.toStrictEqual(read)
    await writer.stop('quit')
    restarted = new JournalWriter({ userData: root, build, onFailure: () => {} })
    await restarted.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: journal })
    expect(restarted.status).toBe('paused')
    expect(restarted.collected).toStrictEqual(read)
    await expect(restarted.statistics()).resolves.toStrictEqual(read)
  } finally {
    await restarted?.stop('quit')
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})
