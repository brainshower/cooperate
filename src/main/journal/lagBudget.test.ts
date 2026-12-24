// The journal stays small on a busy day (REQ-075 AC5): two windows that stutter all working day,
// the main process stalling twice a minute around the clock, and a flag every two hours. Lines are
// measured as the writer would write them.
// Test Plan: journal-improvements §3.1
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { makeJournalEvent, type JournalInput } from './envelope'
import { journalFingerprint } from './fingerprint'
import { createLagCapture } from './lagCapture'
import { JournalTimeline } from './timeline'
import { PROFILES_PER_DAY } from './cpuProfiles'
import { SLOW_FRAME_EVENTS_PER_HOUR } from './slowFrames'
import type { CpuProfile } from './profileSummary'
import { lineCapOf } from './kinds'
import { ALLOCATIONS_PER_DAY, BUSY_EVENTS_PER_HOUR, createProcessSamples, type ProcessReading } from './processSamples'
import { COUNTER_WINDOW_MS, createWorkCounters, STORMS_PER_HOUR } from './workCounters'

// The journal's day is the computer's local day, and so is the profiles' daily limit.
const DAY = new Date(2026, 11, 17).getTime()
const HOUR = 3_600_000
const BUNDLE = 'file:///Applications/Synthetic.app/Contents/Resources/app.asar/dist/renderer/assets/index-CYDDHqBo.js'
const PROFILE: CpuProfile = {
  nodes: [{ id: 1, callFrame: { functionName: '(root)', url: '', lineNumber: -1, columnNumber: -1 } },
    ...Array.from({ length: 40 }, (_, i) => ({ id: i + 2, callFrame: { functionName: `syntheticWorkWithALongerName${i}`, url: BUNDLE, lineNumber: 1000 + i, columnNumber: 12 } }))],
  samples: Array.from({ length: 1000 }, (_, i) => (i % 40) + 2), startTime: 0, endTime: 10_000_000,
}

// A whole simulated day: about 3 s here, past Vitest's 5 s default on a slow CI runner.
const BUSY_DAY_TIMEOUT_MS = 30_000

beforeEach(() => { vi.useFakeTimers({ now: DAY }) })
afterEach(() => { vi.useRealTimers() })

test('T-U-24.3.20 a synthetic busy day stays well under 1 MB of lag lines, with slow frames and profiles capped per hour and per day', { timeout: BUSY_DAY_TIMEOUT_MS }, async () => {
  const timeline = new JournalTimeline()
  const lines: Array<{ kind: string; at: number; bytes: number }> = []
  const record = (input: JournalInput) => {
    const event = makeJournalEvent(timeline.stamp(), input, value => value)
    event.fp = journalFingerprint(event)
    lines.push({ kind: input.kind, at: Date.now(), bytes: Buffer.byteLength(JSON.stringify(event)) + 1 })
    return event.id
  }
  const target = () => ({ start: async () => {}, stop: async () => PROFILE, cancel: () => {} })
  const lag = createLagCapture({
    active: () => true, record, save: async name => `2026-12-17/${name}`, savedToday: async () => 0,
    windowTarget: () => target(), mainTarget: () => target(),
  })
  const scripts = Array.from({ length: 5 }, (_, i) => ({ url: BUNDLE, fn: `syntheticRenderStepWithALongName${i}`, char: 1000 * i, ms: 60 - i }))
  const panels = { editor: 3, terminal: 2, cateAgent: 1, kanban: 1, browser: 2 }
  for (let at = DAY; at < DAY + 24 * HOUR; at += 500) {
    const working = at >= DAY + 9 * HOUR && at < DAY + 17 * HOUR
    if (working) for (const window of [1, 2]) await lag.windowFrames(window, 'file://', [{ at, ms: 260, layoutMs: 40, scripts, panels }])
    if ((at - DAY) % 30_000 === 0) lag.mainStall(at, 400)
    if ((at - DAY) % (2 * HOUR) === 0 && at > DAY) {
      const flag = lag.flagEvidence({ capturedAt: new Date(at).toISOString(), path: [], rendering: { windowId: 1, panel: null, location: null } } as never)
      for (const input of flag?.('evt_01A260F8120074458F6D035852') ?? []) record(input)
    }
    await vi.advanceTimersByTimeAsync(500)
  }
  await vi.advanceTimersByTimeAsync(60_000)

  const total = lines.reduce((sum, line) => sum + line.bytes, 0)
  expect(total).toBeLessThan(1024 * 1024)
  const byHour = (kind: string) => {
    const counts = new Map<number, number>()
    for (const line of lines) if (line.kind === kind) counts.set(Math.floor((line.at - DAY) / HOUR), (counts.get(Math.floor((line.at - DAY) / HOUR)) ?? 0) + 1)
    return Math.max(0, ...counts.values())
  }
  expect(byHour('app.slowframe')).toBeLessThanOrEqual(SLOW_FRAME_EVENTS_PER_HOUR)
  expect(lines.filter(line => line.kind === 'app.profile').length).toBeLessThanOrEqual(PROFILES_PER_DAY)
  // Three processes, one profile each every 10 minutes at most.
  expect(byHour('app.profile')).toBeLessThanOrEqual(18)
  expect(lines.filter(line => line.kind === 'perf.evidence')).toHaveLength(11)
  // Every line fits its cap, so nothing was cut.
  for (const line of lines) expect(line.bytes).toBeLessThanOrEqual(line.kind === 'perf.evidence' ? 32768 : line.kind === 'app.profile' ? 8192 : 2048)
})

test('T-U-24.3.20 a synthetic busy day of slow frames, repeated work and process samples stays under 1 MB together, with storms and busy processes capped per hour', { timeout: BUSY_DAY_TIMEOUT_MS }, async () => {
  const timeline = new JournalTimeline()
  const lines: Array<{ kind: string; at: number; bytes: number; allocation?: boolean }> = []
  const record = (input: JournalInput) => {
    const event = makeJournalEvent(timeline.stamp(), input, value => value)
    event.fp = journalFingerprint(event)
    lines.push({ kind: input.kind, at: Date.now(), bytes: Buffer.byteLength(JSON.stringify(event)) + 1, allocation: !!(input.data as { allocation?: unknown } | undefined)?.allocation })
    return event.id
  }
  const work = createWorkCounters({ record })
  // Fifteen processes all day: two windows (one busy now and then), extension and browser pages,
  // the GPU and utilities; main's heap keeps growing.
  const started = Date.now()
  const cpuSeconds = new Map<string, number>()
  let busyWindow = false
  const read = (): ProcessReading[] => {
    const minutes = (Date.now() - started) / 60_000
    const procs: Array<Omit<ProcessReading, 'cpuSeconds' | 'key'> & { key: string; share: number }> = [
      { key: 'main:1', type: 'main', share: 8, rssMb: 400 + 2 * minutes, heapMb: 200 + 2 * minutes, profile: 'main' },
      { key: 'window:2', type: 'window', share: busyWindow ? 97 : 12, rssMb: 600, heapMb: 250, profile: 'window:1' },
      { key: 'window:3', type: 'window', share: 4, rssMb: 380, heapMb: 140, profile: 'window:2' },
      { key: 'gpu:4', type: 'gpu', share: 6, rssMb: 220 },
      ...Array.from({ length: 5 }, (_, i) => ({ key: `extension:${10 + i}`, type: 'extension' as const, name: `synthetic-extension-${i}`, share: 1, rssMb: 90 })),
      ...Array.from({ length: 4 }, (_, i) => ({ key: `page:${20 + i}`, type: 'page' as const, name: `site-${i}.synthetic-fixture.test`, share: 2, rssMb: 150 })),
      ...Array.from({ length: 2 }, (_, i) => ({ key: `utility:${30 + i}`, type: 'utility' as const, share: 0.3, rssMb: 40 })),
    ]
    return procs.map(({ share, ...proc }) => {
      cpuSeconds.set(proc.key, (cpuSeconds.get(proc.key) ?? 0) + share / 10)
      return { ...proc, cpuSeconds: cpuSeconds.get(proc.key)! }
    })
  }
  const target = () => ({
    start: async () => {}, cancel: () => {},
    stop: async () => ({ profile: { head: { callFrame: { functionName: '(root)', url: '', lineNumber: -1, columnNumber: -1 }, selfSize: 0, children: Array.from({ length: 30 }, (_, i) => ({ callFrame: { functionName: `syntheticAllocatorWithALongName${i}`, url: BUNDLE, lineNumber: i, columnNumber: 1 }, selfSize: (i + 1) * 1e6 })) } },
      types: Array.from({ length: 25 }, (_, i) => ({ name: `synthetic_space_${i}`, mb: i })) }),
  })
  const samples = createProcessSamples({
    record, read, allocation: () => target(), profile: async () => true, allocationMs: 1000,
    counts: () => ({ windows: 2, panels: { editor: 4, terminal: 3, cateAgent: 2, browser: 4, extension: 5 }, terminals: 3, chats: 2, agents: 1, workspaces: 2 }),
  })
  // Part 1's lag evidence on the same day: two windows stuttering all working day, the main
  // process stalling twice a minute, a flag every two hours.
  const profileTarget = () => ({ start: async () => {}, stop: async () => PROFILE, cancel: () => {} })
  const lag = createLagCapture({ active: () => true, record, save: async name => `2026-12-17/${name}`, savedToday: async () => 0, windowTarget: () => profileTarget(), mainTarget: () => profileTarget() })
  lag.provide({ counters: at => work.recent(at), perf: at => samples.recent(at) })
  const scripts = Array.from({ length: 5 }, (_, i) => ({ url: BUNDLE, fn: `syntheticRenderStepWithALongName${i}`, char: 1000 * i, ms: 60 - i }))
  work.start(); samples.start()
  for (let at = 0; at < 24 * HOUR; at += COUNTER_WINDOW_MS) {
    const working = at >= 9 * HOUR && at < 17 * HOUR
    if (working) for (const window of [1, 2]) for (let i = 0; i < 20; i++) await lag.windowFrames(window, 'file://', [{ at: DAY + at + i * 500, ms: 260, layoutMs: 40, scripts, panels: { editor: 3, terminal: 2 } }])
    if (at % 30_000 === 0) lag.mainStall(DAY + at, 400)
    if (at % (2 * HOUR) === 0 && at > 0) {
      const flag = lag.flagEvidence({ capturedAt: new Date(DAY + at).toISOString(), path: [], rendering: { windowId: 1, panel: null, location: null } } as never)
      for (const input of flag?.('evt_01A260F8120074458F6D035852') ?? []) record(input)
    }
    // A steady storm on two channels and a runtime method around the clock, and render and store
    // storms in working hours.
    for (let i = 0; i < 600; i++) work.ipc('synthetic:dock-sync', 300, 0.05)
    for (let i = 0; i < 250; i++) work.runtime('file.writeFile', 50, 1)
    for (let i = 0; i < 70; i++) work.file('write', 'session.json', 4000, 1)
    if (working) work.windowTotals(1, [{ what: 'render', name: 'SyntheticNode', count: 900 }, { what: 'store', name: 'synthetic', count: 400 }])
    busyWindow = working && at % (20 * 60_000) < 60_000
    await vi.advanceTimersByTimeAsync(COUNTER_WINDOW_MS)
  }
  work.stop(); samples.stop()

  const total = lines.reduce((sum, line) => sum + line.bytes, 0)
  expect(lines.filter(line => line.kind === 'app.perf').length).toBeGreaterThanOrEqual(287)
  expect(lines.filter(line => line.kind === 'perf.evidence')).toHaveLength(11)
  expect(lines.filter(line => line.kind === 'app.slowframe').length).toBeGreaterThan(0)
  // The always-on lines (app.perf) are well under 1 MB, and so is the whole day with every
  // triggered line at its hourly cap.
  expect(lines.filter(line => line.kind === 'app.perf').reduce((sum, line) => sum + line.bytes, 0)).toBeLessThan(512 * 1024)
  expect(total).toBeLessThan(1024 * 1024)
  const byHour = (kind: string) => {
    const counts = new Map<number, number>()
    for (const line of lines) if (line.kind === kind) counts.set(Math.floor((line.at - DAY) / HOUR), (counts.get(Math.floor((line.at - DAY) / HOUR)) ?? 0) + 1)
    return Math.max(0, ...counts.values())
  }
  expect(byHour('app.storm')).toBeLessThanOrEqual(STORMS_PER_HOUR)
  expect(byHour('app.cpu.busy')).toBeLessThanOrEqual(BUSY_EVENTS_PER_HOUR)
  expect(lines.filter(line => line.kind === 'app.cpu.busy').length).toBeGreaterThan(0)
  const allocations = lines.filter(line => line.kind === 'app.memory.growth' && line.allocation).length
  expect(allocations).toBeGreaterThan(0)
  expect(allocations).toBeLessThanOrEqual(ALLOCATIONS_PER_DAY)
  expect(byHour('app.memory.growth')).toBeLessThanOrEqual(1)
  for (const line of lines) expect(line.bytes).toBeLessThanOrEqual(lineCapOf(line.kind))
})
