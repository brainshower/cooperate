// Counters of repeated work and the storms they record (REQ-073): limits per 10-second window,
// once per source per minute with repeats, the counters alongside, fixed memory, nothing with
// capture off. Made-up names only.
// Test Plan: journal-improvements §3.1
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { JournalInput } from './envelope'
import {
  ALONGSIDE_SHARE, COUNTER_WINDOW_MS, COUNTERS_PER_WINDOW, createWorkCounters, NAMES_PER_KIND, RECENT_WINDOWS,
  STORM_GAP_MS, STORM_LIMITS, STORMS_PER_HOUR, WINDOW_ENTRIES_PER_WINDOW,
} from './workCounters'

const START = new Date(2026, 11, 17, 9).getTime()
beforeEach(() => { vi.useFakeTimers({ now: START }) })
afterEach(() => { vi.useRealTimers() })

function counters() {
  const events: JournalInput[] = []
  const work = createWorkCounters({ record: event => { events.push(event); return `evt_${events.length}` } })
  work.start()
  const storms = () => events.filter(event => event.kind === 'app.storm').map(event => event.data as Record<string, any>)
  return { work, events, storms }
}
const times = (n: number, call: () => void) => { for (let i = 0; i < n; i++) call() }
const tick = () => vi.advanceTimersByTime(COUNTER_WINDOW_MS)

test('T-U-24.3.16 the starting limits are named constants', () => {
  expect(COUNTER_WINDOW_MS).toBe(10_000)
  expect(STORM_LIMITS).toStrictEqual({ render: 200, ipcCalls: 500, ipcBytes: 5_000_000, store: 300, fileWrites: 60, runtime: 200 })
  expect(STORM_GAP_MS).toBe(60_000)
  expect(STORMS_PER_HOUR).toBe(12)
  expect(ALONGSIDE_SHARE).toBe(0.25)
  expect(NAMES_PER_KIND).toBe(128)
  expect(RECENT_WINDOWS * COUNTERS_PER_WINDOW).toBe(60)
  expect(WINDOW_ENTRIES_PER_WINDOW).toBe(256)
})

test('T-U-24.3.16 a component, a channel, a store, a file kind and a runtime method past their limits each write one app.storm; at the limit nothing', () => {
  const { work, storms } = counters()
  times(STORM_LIMITS.ipcCalls - 1, () => work.ipc('synthetic:quiet', 10, 0.1))
  times(STORM_LIMITS.fileWrites - 1, () => work.file('write', 'session.json', 100, 1))
  times(STORM_LIMITS.runtime - 1, () => work.runtime('file.stat', 50, 1))
  times(500, () => work.file('read', 'board card', 100, 1))
  work.windowTotals(3, [{ what: 'render', name: 'SyntheticList', count: STORM_LIMITS.render - 1 }, { what: 'store', name: 'synthetic', count: STORM_LIMITS.store - 1 }])
  tick()
  expect(storms()).toStrictEqual([])

  times(STORM_LIMITS.ipcCalls, () => work.ipc('synthetic:sync', 100, 0.2))
  work.ipc('synthetic:big', 3_000_000, 4); work.ipc('synthetic:big', 2_000_000, 4)
  times(STORM_LIMITS.fileWrites, () => work.file('write', 'board card', 2000, 2))
  times(STORM_LIMITS.runtime, () => work.runtime('file.readFile', 400, 1))
  work.windowTotals(3, [{ what: 'render', name: 'SyntheticList', count: STORM_LIMITS.render }, { what: 'store', name: 'synthetic', count: STORM_LIMITS.store }])
  tick()
  const found = storms()
  expect(found.map(storm => `${storm.what}:${storm.name}:${storm.process}`).sort()).toStrictEqual([
    'file:board card:main', 'ipc:synthetic:big:main', 'ipc:synthetic:sync:main', 'render:SyntheticList:window', 'runtime:file.readFile:main', 'store:synthetic:window',
  ])
  expect(found.find(storm => storm.name === 'synthetic:sync')).toMatchObject({ count: 500, windowMs: COUNTER_WINDOW_MS, bytes: 50_000, ms: 100 })
  expect(found.find(storm => storm.name === 'synthetic:big')).toMatchObject({ count: 2, bytes: 5_000_000 })
  expect(found.find(storm => storm.what === 'file')).toMatchObject({ count: 60, bytes: 120_000 })
  for (const storm of found) expect(JSON.stringify(storm)).not.toMatch(/[\\/]/)
  // Reads of one kind of file have no limit of their own: the runtime method's covers them.
  expect(found.some(storm => storm.what === 'file' && storm.name === 'board card' && storm.count === 500)).toBe(false)
})

test('T-U-24.3.16 a storm that continues is recorded once a minute with repeats, and its tail when it stops', () => {
  const { work, storms } = counters()
  for (let window = 0; window < 8; window++) { times(600, () => work.ipc('synthetic:sync', 10, 0)); tick() }
  // Windows 0 and 6 write; 1-5 are folded into the second line's repeats.
  expect(storms()).toHaveLength(2)
  expect(storms()[0].repeats).toBeUndefined()
  expect(storms()[1].repeats).toBe(5)
  // Window 7 storms too; then it stops, and a minute after the last line its tail is written.
  for (let window = 0; window < 6; window++) tick()
  expect(storms()).toHaveLength(3)
  expect(storms()[2].repeats).toBe(1)
  for (let window = 0; window < 12; window++) tick()
  expect(storms()).toHaveLength(3)
})

test('T-U-24.3.16 a storm carries the other counters high in the same window, ranked, at most 5, never itself', () => {
  const { work, storms } = counters()
  times(800, () => work.ipc('synthetic:sync', 10, 0))
  work.windowTotals(2, [
    { what: 'render', name: 'SyntheticRowA', count: 180 }, { what: 'render', name: 'SyntheticRowB', count: 120 },
    { what: 'render', name: 'SyntheticRowC', count: 90 }, { what: 'render', name: 'SyntheticRowD', count: 60 },
    { what: 'store', name: 'synthetic', count: 150 }, { what: 'store', name: 'syntheticLow', count: 10 },
  ])
  times(30, () => work.file('write', 'session.json', 10, 0))
  tick()
  const [storm] = storms()
  expect(storm.name).toBe('synthetic:sync')
  expect(storm.alongside).toStrictEqual([
    { what: 'render', name: 'SyntheticRowA', count: 180 }, { what: 'render', name: 'SyntheticRowB', count: 120 },
    { what: 'store', name: 'synthetic', count: 150 }, { what: 'file', name: 'session.json', count: 30 },
    { what: 'render', name: 'SyntheticRowC', count: 90 },
  ].sort((a, b) => share(b) - share(a)))
  function share(entry: { what: string; count: number }) {
    return entry.count / (entry.what === 'render' ? STORM_LIMITS.render : entry.what === 'store' ? STORM_LIMITS.store : STORM_LIMITS.fileWrites)
  }
})

test('T-U-24.3.16 storms are capped per hour across sources', () => {
  const { work, storms } = counters()
  for (let i = 0; i < STORMS_PER_HOUR + 10; i++) times(STORM_LIMITS.runtime, () => work.runtime(`synthetic.method${i}`, 1, 0))
  tick()
  expect(storms()).toHaveLength(STORMS_PER_HOUR)
})

test('T-U-24.3.16 the counters\' memory is fixed: names past the limit are counted together as other', () => {
  const { work, storms } = counters()
  for (let i = 0; i < NAMES_PER_KIND * 4; i++) times(5, () => work.ipc(`synthetic:channel${i}`, 1, 0))
  expect(work.names('ipc')).toBe(NAMES_PER_KIND + 1)
  tick()
  expect(storms()).toStrictEqual([expect.objectContaining({ what: 'ipc', name: 'other', count: 5 * NAMES_PER_KIND * 3 })])
  // A window's totals are capped too.
  work.windowTotals(1, Array.from({ length: WINDOW_ENTRIES_PER_WINDOW * 2 }, (_, i) => ({ what: 'render' as const, name: `SyntheticRow${i}`, count: 1 })))
  tick()
  expect(work.recent().length).toBeLessThanOrEqual(RECENT_WINDOWS * COUNTERS_PER_WINDOW)
})

test('T-U-24.3.16 with capture off nothing is counted and no timer runs', () => {
  const events: JournalInput[] = []
  const work = createWorkCounters({ record: event => { events.push(event); return undefined } })
  expect(work.on).toBe(false)
  times(1000, () => work.ipc('synthetic:sync', 10, 0))
  work.windowTotals(1, [{ what: 'render', name: 'SyntheticList', count: 900 }])
  expect(vi.getTimerCount()).toBe(0)
  work.start()
  expect(vi.getTimerCount()).toBe(1)
  tick()
  expect(events).toStrictEqual([])
  times(1000, () => work.ipc('synthetic:sync', 10, 0))
  work.stop()
  expect(vi.getTimerCount()).toBe(0)
  expect(work.recent()).toStrictEqual([])
  work.start(); tick()
  expect(events).toStrictEqual([])
})

test('T-U-24.3.19 a flag gets the last minute of counters, per window, each with its age', () => {
  const { work } = counters()
  for (let window = 0; window < RECENT_WINDOWS + 2; window++) {
    times(40 + window, () => work.ipc('synthetic:sync', 10, 0))
    times(3, () => work.file('read', 'board card', 10, 0))
    tick()
  }
  vi.advanceTimersByTime(4000)
  const recent = work.recent()
  expect(recent.length).toBeGreaterThan(0)
  expect(Math.max(...recent.map(entry => entry.ago))).toBeLessThan(60_000 + 4000)
  expect(recent.find(entry => entry.what === 'ipc' && entry.ago === 4000)).toMatchObject({ name: 'synthetic:sync', count: 40 + RECENT_WINDOWS + 1, process: 'main' })
  expect(recent.find(entry => entry.what === 'file')).toMatchObject({ name: 'board card', op: 'read', count: 3 })
  expect(new Set(recent.map(entry => entry.ago)).size).toBe(RECENT_WINDOWS)
})
