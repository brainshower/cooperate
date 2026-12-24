// Where the work counters and process samples meet the journal, written by a real JournalWriter
// (REQ-073 – REQ-075): a flag's perf.evidence carries the last minute's counters and the latest
// process samples; a storm is written as app.storm; memory growth starts a real allocation sample
// of this process and writes app.memory.growth with what it found. Made-up names and figures.
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Ajv2020 from 'ajv/dist/2020'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import type { ContextEnvelope } from '../../shared/contextCapture'
import { mainAllocationTarget } from './allocationTargets'
import type { JournalEvent } from './envelope'
import { JournalWriter } from './journalWriter'
import { buildSchema } from './kinds'
import { createLagCapture } from './lagCapture'
import { createProcessSamples, GROWTH_SPAN_MS, PERF_EVENT_MS, SAMPLE_MS, type ProcessReading } from './processSamples'
import { COUNTER_WINDOW_MS, createWorkCounters, STORM_LIMITS } from './workCounters'

const build = { version: '1.0', commit: 'synthetic', build: 'test', pi: '1.0', computer: 'synthetic', electron: '1.0', node: '22', os: 'fixture', role: 'computer' } as const
const ajv = new Ajv2020({ strictTypes: false, keywords: ['x-cooperate'] })
const validate = ajv.compile(buildSchema())
const envelope = { capturedAt: '2026-12-17T10:00:00.000Z', path: [], rendering: { windowId: 0, panel: null, location: null } } as unknown as ContextEnvelope

let root: string | undefined
let stopAll: (() => Promise<void>) | undefined
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now: Date.parse('2026-12-17T10:00:00.000Z') }) })
afterEach(async () => {
  vi.useRealTimers()
  await stopAll?.(); stopAll = undefined
  if (root) await rm(root, { recursive: true, force: true })
  root = undefined
})

async function journal(heap: (minutes: number) => number) {
  root = await mkdtemp(path.join(tmpdir(), 'journal-work-'))
  const folder = path.join(root, 'journal')
  await mkdir(folder)
  const late: { lag?: ReturnType<typeof createLagCapture> } = {}
  const writer = new JournalWriter({ userData: root, build, onFailure: () => {}, flagEvidence: envelope => late.lag?.flagEvidence(envelope) })
  const lag = late.lag = createLagCapture({
    active: () => writer.status !== 'off', record: event => writer.recordEvent(event), save: (name, contents) => writer.saveEvidence(name, contents),
    windowTarget: () => undefined, mainTarget: () => undefined,
  })
  const work = createWorkCounters({ record: event => writer.recordEvent(event) })
  const started = Date.now()
  let cpuSeconds = 0
  const read = (): ProcessReading[] => {
    cpuSeconds += 0.5
    const minutes = (Date.now() - started) / 60_000
    return [{ key: 'main:1', type: 'main', cpuSeconds, rssMb: 300 + heap(minutes), heapMb: heap(minutes), profile: 'main' }]
  }
  const samples = createProcessSamples({
    record: event => writer.recordEvent(event), read, allocation: process => (process === 'main' ? mainAllocationTarget() : undefined), allocationMs: 50,
    counts: () => ({ windows: 1, panels: { editor: 1 }, terminals: 0, chats: 0, agents: 0, workspaces: 1 }),
  })
  lag.provide({ counters: at => work.recent(at), perf: at => samples.recent(at) })
  await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
  work.start(); samples.start()
  stopAll = async () => { work.stop(); samples.stop(); await writer.stop('quit') }
  const lines = async (): Promise<JournalEvent[]> => {
    await writer.flush()
    const runs = path.join(folder, 'runs')
    const out: JournalEvent[] = []
    for (const day of await readdir(runs)) for (const file of await readdir(path.join(runs, day))) {
      if (file.endsWith('.jsonl')) out.push(...(await readFile(path.join(runs, day, file), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line)))
    }
    return out
  }
  return { writer, work, samples, lines }
}

test('T-I-24.3.19 a flag\'s perf.evidence carries the last minute of work counters and the latest process samples; a storm reaches the journal', async () => {
  const { writer, work, lines } = await journal(() => 120)
  for (let window = 0; window < 3; window++) {
    for (let i = 0; i < STORM_LIMITS.ipcCalls + 20; i++) work.ipc('synthetic:canvas-state', 200, 0.1)
    work.windowTotals(2, [{ what: 'render', name: 'SyntheticNode', count: 120 }])
    await vi.advanceTimersByTimeAsync(COUNTER_WINDOW_MS)
  }
  await expect(writer.saveFlag('Synthetic: dragging lags', 'key', envelope)).resolves.toBe('written')
  const events = await lines()
  const storm = events.find(event => event.kind === 'app.storm')!
  expect(validate(storm), ajv.errorsText(validate.errors)).toBe(true)
  expect(storm).toMatchObject({ fp: 'app.storm:ipc:synthetic:canvas-state', data: { what: 'ipc', name: 'synthetic:canvas-state', count: 520, process: 'main', alongside: [{ what: 'render', name: 'SyntheticNode', count: 120 }] } })
  const flag = events.findIndex(event => event.kind === 'user.flag')
  const evidence = events[flag + 1]
  expect(evidence.kind).toBe('perf.evidence')
  expect(validate(evidence), ajv.errorsText(validate.errors)).toBe(true)
  const counters = evidence.data!.counters as Array<Record<string, unknown>>
  expect(counters).toContainEqual({ ago: 0, what: 'ipc', name: 'synthetic:canvas-state', count: 520, bytes: 104_000, ms: 52, process: 'main' })
  expect(counters).toContainEqual({ ago: 20_000, what: 'render', name: 'SyntheticNode', count: 120, process: 'window' })
  expect(evidence.data!.perf).toStrictEqual([{ ago: 0, type: 'main', cpu: 5, rssMb: 420, heapMb: 120 }])
})

test('T-I-24.3.18 memory growth starts a real allocation sample of this process and writes app.memory.growth with what it found', async () => {
  const { lines } = await journal(minutes => 400 + 2 * minutes)
  await vi.advanceTimersByTimeAsync(GROWTH_SPAN_MS + PERF_EVENT_MS + SAMPLE_MS)
  await vi.advanceTimersByTimeAsync(100)
  await vi.waitFor(async () => expect((await lines()).some(event => event.kind === 'app.memory.growth')).toBe(true))
  const growth = (await lines()).find(event => event.kind === 'app.memory.growth')!
  expect(validate(growth), ajv.errorsText(validate.errors)).toBe(true)
  expect(growth).toMatchObject({ fp: 'app.memory.growth:main', data: { process: 'main', fromMb: 410, toMb: 650, overMin: 120 } })
  const allocation = growth.data!.allocation as { top: Array<{ file: string }>; types: Array<{ name: string }> }
  expect(allocation.types.map(type => type.name)).toContain('old_space')
  for (const site of allocation.top) expect(site.file).not.toMatch(/^\/|^[A-Za-z]:\\|file:/)
  expect((await lines()).filter(event => event.kind === 'app.perf').length).toBeGreaterThanOrEqual(25)
})
