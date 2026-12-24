// Processes sampled over time (REQ-074): app.perf every 5 minutes, memory growth explained by an
// allocation sample, and a busy process, each within its limits. Made-up processes and figures.
// Test Plan: journal-improvements §3.1
import Ajv2020 from 'ajv/dist/2020'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { makeJournalEvent, type JournalInput } from './envelope'
import { buildSchema, LINE_CAP, lineCapOf } from './kinds'
import {
  ALLOCATION_MS, ALLOCATION_PROCESS_GAP_MS, ALLOCATIONS_PER_DAY, BUSY_CPU, BUSY_EVENTS_PER_HOUR, BUSY_MS, createProcessSamples,
  GROWTH_MB, GROWTH_PANELS_LEVEL, GROWTH_RECORD_GAP_MS, GROWTH_SHARE, GROWTH_SPAN_MS, PERF_EVENT_MS, SAMPLE_MS,
  type AllocationTarget, type PerfCounts, type ProcessReading,
} from './processSamples'
import { JournalTimeline } from './timeline'

const START = new Date(2026, 11, 17, 0, 0).getTime()
const MIN = 60_000
const BUNDLE = 'file:///Applications/Synthetic.app/Contents/Resources/app.asar/dist/main/index.js'
const ajv = new Ajv2020({ strictTypes: false, addUsedSchema: false, keywords: ['x-cooperate'] })
const validate = ajv.compile(buildSchema())
const timeline = new JournalTimeline()

beforeEach(() => { vi.useFakeTimers({ now: START }) })
afterEach(() => { vi.useRealTimers() })

interface Proc { type: ProcessReading['type']; name?: string; cpu: number; rss: number | ((min: number) => number); heap?: number | ((min: number) => number); profile?: string }

function sampler(procs: Record<string, Proc>, options: { counts?: (min: number) => PerfCounts; allocation?: boolean; runtimes?: ProcessReading[] } = {}) {
  const events: Array<JournalInput & { id: string }> = []
  const cpuSeconds: Record<string, number> = {}
  let last = START
  const minutes = () => (Date.now() - START) / MIN
  const value = (v: number | ((min: number) => number) | undefined) => (typeof v === 'function' ? v(minutes()) : v)
  const read = (): ProcessReading[] => {
    const elapsed = (Date.now() - last) / 1000
    last = Date.now()
    return Object.entries(procs).map(([key, proc]) => {
      cpuSeconds[key] = (cpuSeconds[key] ?? 0) + (proc.cpu / 100) * elapsed
      const heap = value(proc.heap)
      return { key, type: proc.type, ...(proc.name ? { name: proc.name } : {}), cpuSeconds: cpuSeconds[key], rssMb: value(proc.rss)!, ...(heap !== undefined ? { heapMb: heap } : {}), ...(proc.profile ? { profile: proc.profile } : {}) }
    })
  }
  const profiles: string[] = []
  const allocations = { started: [] as string[], cancelled: 0 }
  const target = (process: string): AllocationTarget => ({
    start: async () => { allocations.started.push(process) },
    stop: async () => ({
      profile: { head: { callFrame: { functionName: '(root)', url: '', lineNumber: -1, columnNumber: -1 }, selfSize: 0, children: [
        { callFrame: { functionName: 'cacheRows', url: BUNDLE, lineNumber: 99, columnNumber: 4 }, selfSize: 80 * 1024 * 1024, children: [] },
        { callFrame: { functionName: 'parseIndex', url: BUNDLE, lineNumber: 199, columnNumber: 2 }, selfSize: 12 * 1024 * 1024, children: [
          { callFrame: { functionName: 'cacheRows', url: BUNDLE, lineNumber: 99, columnNumber: 4 }, selfSize: 8 * 1024 * 1024 },
        ] },
        { callFrame: { functionName: 'readFile', url: 'node:internal/fs/promises', lineNumber: 20, columnNumber: 1 }, selfSize: 2 * 1024 * 1024 },
        { callFrame: { functionName: 'pageScript', url: 'https://fixture.test/app.js', lineNumber: 1, columnNumber: 1 }, selfSize: 50 * 1024 * 1024 },
      ] } },
      types: [{ name: 'old_space', mb: 512.4 }, { name: 'large_object_space', mb: 40 }],
    }),
    cancel: () => { allocations.cancelled++ },
  })
  const counts = options.counts ?? (() => ({ windows: 1, panels: { editor: 2, terminal: 1 }, terminals: 1, chats: 1, agents: 0, workspaces: 1 }))
  const samples = createProcessSamples({
    record: input => {
      const event = makeJournalEvent(timeline.stamp(), input, x => x)
      expect(validate(event), `${input.kind} ${ajv.errorsText(validate.errors)}`).toBe(true)
      expect(Buffer.byteLength(JSON.stringify(event))).toBeLessThanOrEqual(lineCapOf(input.kind))
      events.push({ ...input, id: event.id })
      return event.id
    },
    read,
    counts: () => counts(minutes()),
    ...(options.runtimes ? { runtimes: async () => options.runtimes! } : {}),
    profile: async process => { profiles.push(process); return true },
    ...(options.allocation === false ? {} : { allocation: target }),
    resolver: { positions: async (url, positions) => (url === BUNDLE ? positions.map(({ line }) => ({ source: 'src/main/synthetic/rowCache.ts', line: line + 1000, col: 1 })) : undefined) },
  })
  samples.start()
  const of = (kind: string) => events.filter(event => event.kind === kind).map(event => event.data as Record<string, any>)
  return { samples, events, of, profiles, allocations }
}

const quiet = { main: { type: 'main', cpu: 5, rss: 300, heap: 120, profile: 'main' }, 'window:3': { type: 'window', cpu: 10, rss: 500, heap: 200, profile: 'window:3' } } satisfies Record<string, Proc>

test('T-U-24.3.17 the limits are named constants', () => {
  expect({ SAMPLE_MS, PERF_EVENT_MS, BUSY_CPU, BUSY_MS, BUSY_EVENTS_PER_HOUR }).toStrictEqual({ SAMPLE_MS: 10_000, PERF_EVENT_MS: 300_000, BUSY_CPU: 90, BUSY_MS: 30_000, BUSY_EVENTS_PER_HOUR: 6 })
  expect({ GROWTH_SPAN_MS, GROWTH_SHARE, GROWTH_MB, GROWTH_PANELS_LEVEL, GROWTH_RECORD_GAP_MS }).toStrictEqual({ GROWTH_SPAN_MS: 7_200_000, GROWTH_SHARE: 0.5, GROWTH_MB: 200, GROWTH_PANELS_LEVEL: 2, GROWTH_RECORD_GAP_MS: 3_600_000 })
  expect({ ALLOCATION_MS, ALLOCATION_PROCESS_GAP_MS, ALLOCATIONS_PER_DAY }).toStrictEqual({ ALLOCATION_MS: 30_000, ALLOCATION_PROCESS_GAP_MS: 3_600_000, ALLOCATIONS_PER_DAY: 6 })
})

test('T-U-24.3.17 app.perf is written every 5 minutes with every process, its CPU over the interval, memory and the counts', async () => {
  const { of } = sampler({ ...quiet, 'gpu:9': { type: 'gpu', cpu: 2, rss: 150 }, 'page:11': { type: 'page', name: 'fixture.test', cpu: 1, rss: 90 } },
    { runtimes: [{ key: 'runtime:ws', type: 'runtime', cpu: 3, rssMb: 110, heapMb: 40 }] })
  await vi.advanceTimersByTimeAsync(PERF_EVENT_MS - SAMPLE_MS)
  expect(of('app.perf')).toStrictEqual([])
  await vi.advanceTimersByTimeAsync(PERF_EVENT_MS + SAMPLE_MS)
  const perf = of('app.perf')
  expect(perf).toHaveLength(2)
  expect(perf[0].procs).toStrictEqual([
    { type: 'window', cpu: 10, rssMb: 500, heapMb: 200 }, { type: 'main', cpu: 5, rssMb: 300, heapMb: 120 },
    { type: 'runtime', cpu: 3, rssMb: 110, heapMb: 40 }, { type: 'gpu', cpu: 2, rssMb: 150 }, { type: 'page', name: 'fixture.test', cpu: 1, rssMb: 90 },
  ])
  expect(perf[0].counts).toStrictEqual({ windows: 1, panels: { editor: 2, terminal: 1 }, terminals: 1, chats: 1, agents: 0, workspaces: 1 })
})

test('T-U-24.3.17 a line that would be too long folds the smallest processes into one other entry', async () => {
  const many: Record<string, Proc> = { ...quiet }
  for (let i = 0; i < 80; i++) many[`page:${i}`] = { type: 'page', name: `site-${i}.fixture.test`, cpu: 0.5, rss: 40 + i }
  const { of } = sampler(many)
  await vi.advanceTimersByTimeAsync(PERF_EVENT_MS)
  const [perf] = of('app.perf')
  const other = perf.procs.find((proc: { type: string }) => proc.type === 'other')
  expect(other).toBeDefined()
  expect(perf.procs.slice(0, 2).map((proc: { type: string }) => proc.type)).toStrictEqual(['window', 'main'])
  const kept = perf.procs.filter((proc: { type: string }) => proc.type === 'page')
  expect(Math.round(kept.reduce((sum: number, proc: { rssMb: number }) => sum + proc.rssMb, 0) + other.rssMb)).toBe(Array.from({ length: 80 }, (_, i) => 40 + i).reduce((a, b) => a + b))
  expect(Math.min(...kept.map((proc: { rssMb: number }) => proc.rssMb))).toBeGreaterThan(40)
  expect(Buffer.byteLength(JSON.stringify(perf))).toBeLessThan(LINE_CAP)
})

test('T-U-24.3.18 memory that grows by half and 200 MB over 2 hours with level counts writes app.memory.growth with an allocation summary', async () => {
  const { of, allocations, samples } = sampler({ ...quiet, main: { ...quiet.main, heap: min => 400 + 2 * min } })
  await vi.advanceTimersByTimeAsync(GROWTH_SPAN_MS + 2 * PERF_EVENT_MS)
  expect(allocations.started).toStrictEqual(['main'])
  const [growth] = of('app.memory.growth')
  expect(growth).toMatchObject({ process: 'main', fromMb: 410, toMb: 650, overMin: 120 })
  expect(growth.samples.length).toBeLessThanOrEqual(24)
  expect(growth.samples.at(-1)).toStrictEqual({ ago: expect.any(Number), mb: 650 })
  expect(growth.allocation.top[0]).toStrictEqual({ fn: 'cacheRows', file: 'src/main/synthetic/rowCache.ts', line: 1100, mb: 88 })
  expect(growth.allocation.top[1]).toMatchObject({ fn: 'parseIndex', mb: 12 })
  expect(growth.allocation.top[2]).toStrictEqual({ fn: 'readFile', file: 'node:internal/fs/promises', line: 21, col: 2, mb: 2 })
  expect(growth.allocation.top).toHaveLength(3)
  expect(growth.allocation.types).toStrictEqual([{ name: 'old_space', mb: 512.4 }, { name: 'large_object_space', mb: 40 }])
  expect(JSON.stringify(growth)).not.toMatch(/fixture\.test|Applications|file:/)
  // The window, level, has none; the main process isn't written again within the hour.
  await vi.advanceTimersByTimeAsync(GROWTH_RECORD_GAP_MS - 4 * PERF_EVENT_MS)
  expect(of('app.memory.growth')).toHaveLength(1)
  samples.stop()
})

test('T-U-24.3.18 growth while panels are opened, or growth short of 200 MB, writes nothing', async () => {
  const rising = sampler({ ...quiet, main: { ...quiet.main, heap: min => 400 + 2 * min } },
    { counts: min => ({ windows: 1, panels: { editor: 2 + Math.floor(min / 30) }, terminals: 0, chats: 0, agents: 0, workspaces: 1 }) })
  await vi.advanceTimersByTimeAsync(GROWTH_SPAN_MS + 2 * PERF_EVENT_MS)
  expect(rising.of('app.memory.growth')).toStrictEqual([])
  rising.samples.stop()
  const small = sampler({ ...quiet, main: { ...quiet.main, heap: min => 100 + min } })
  await vi.advanceTimersByTimeAsync(GROWTH_SPAN_MS + 2 * PERF_EVENT_MS)
  expect(small.of('app.memory.growth')).toStrictEqual([])
  small.samples.stop()
})

test('T-U-24.3.18 resident memory growth of a process with no sampler is written without an allocation summary', async () => {
  const { of } = sampler({ ...quiet, 'gpu:9': { type: 'gpu', cpu: 2, rss: min => 300 + 3 * min } })
  await vi.advanceTimersByTimeAsync(GROWTH_SPAN_MS + 2 * PERF_EVENT_MS)
  const [growth] = of('app.memory.growth')
  expect(growth).toMatchObject({ process: 'gpu', fromMb: 315, toMb: 675 })
  expect(growth.allocation).toBeUndefined()
})

test('T-U-24.3.18 allocation samples are capped per process an hour and per day', async () => {
  const { of, allocations } = sampler({ ...quiet, main: { ...quiet.main, heap: min => 400 * Math.pow(1.5, min / 100) } })
  await vi.advanceTimersByTimeAsync(24 * 60 * MIN)
  const growth = of('app.memory.growth')
  expect(growth.length).toBeGreaterThan(ALLOCATIONS_PER_DAY)
  expect(allocations.started).toHaveLength(ALLOCATIONS_PER_DAY)
  expect(growth.filter(event => event.allocation)).toHaveLength(ALLOCATIONS_PER_DAY)
})

test('T-U-24.3.18 capture turned off during an allocation sample cancels it and writes nothing', async () => {
  const { of, allocations, samples } = sampler({ ...quiet, main: { ...quiet.main, heap: min => 400 + 2 * min } })
  await vi.advanceTimersByTimeAsync(GROWTH_SPAN_MS + PERF_EVENT_MS + SAMPLE_MS)
  expect(allocations.started).toStrictEqual(['main'])
  samples.stop()
  expect(allocations.cancelled).toBe(1)
  await vi.advanceTimersByTimeAsync(ALLOCATION_MS * 2)
  expect(of('app.memory.growth')).toStrictEqual([])
  expect(vi.getTimerCount()).toBe(0)
})

test('T-U-24.3.18 a process over 90% of a core for 30 s writes app.cpu.busy once and starts its profile, capped per hour', async () => {
  const procs: Record<string, Proc> = { ...quiet, 'window:3': { ...quiet['window:3'], cpu: 96 } }
  const { of, profiles } = sampler(procs)
  await vi.advanceTimersByTimeAsync(BUSY_MS - SAMPLE_MS)
  expect(of('app.cpu.busy')).toStrictEqual([])
  await vi.advanceTimersByTimeAsync(SAMPLE_MS)
  expect(of('app.cpu.busy')).toStrictEqual([{ process: 'window', cpu: 96, ms: 30_000 }])
  expect(profiles).toStrictEqual(['window:3'])
  // Still busy: not written again.
  await vi.advanceTimersByTimeAsync(5 * MIN)
  expect(of('app.cpu.busy')).toHaveLength(1)
  // Busy again and again: at most BUSY_EVENTS_PER_HOUR in an hour.
  for (let i = 0; i < 20; i++) {
    procs['window:3'].cpu = 10; await vi.advanceTimersByTimeAsync(SAMPLE_MS)
    procs['window:3'].cpu = 96; await vi.advanceTimersByTimeAsync(BUSY_MS)
  }
  expect(of('app.cpu.busy')).toHaveLength(BUSY_EVENTS_PER_HOUR)
})

test('T-U-24.3.19 a flag gets the latest process samples, busiest first, each with its age', async () => {
  const { samples } = sampler({ ...quiet, 'page:11': { type: 'page', name: 'fixture.test', cpu: 40, rss: 90 } })
  await vi.advanceTimersByTimeAsync(2 * SAMPLE_MS + 3000)
  expect(samples.recent()).toStrictEqual([
    { ago: 3000, type: 'page', name: 'fixture.test', cpu: 40, rssMb: 90 },
    { ago: 3000, type: 'window', cpu: 10, rssMb: 500, heapMb: 200 },
    { ago: 3000, type: 'main', cpu: 5, rssMb: 300, heapMb: 120 },
  ])
})

test('T-U-24.3.17 nothing runs before capture starts or after it stops', () => {
  const reads = vi.fn(() => [] as ProcessReading[])
  const samples = createProcessSamples({ record: () => undefined, read: reads, counts: () => ({ windows: 0, panels: {}, terminals: 0, chats: 0, agents: 0, workspaces: 0 }) })
  expect(vi.getTimerCount()).toBe(0)
  samples.start()
  expect(vi.getTimerCount()).toBe(1)
  samples.stop()
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(PERF_EVENT_MS)
  expect(samples.recent()).toStrictEqual([])
})
