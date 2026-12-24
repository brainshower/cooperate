// Processes sampled over time (REQ-074): memory that keeps growing slows CoOperate over a day, and a
// single moment can't show it. While capture is on, every 10 seconds each process's CPU (from its
// cumulative CPU time) and memory are read; every 5 minutes `app.perf` records them with counts of
// what is open. A process that grows by half and 200 MB over 2 hours while panels and workspaces
// stay level writes `app.memory.growth`, after a 30-second allocation sample of it where one can be
// taken (main or a window). A process over 90% of a core for 30 s writes `app.cpu.busy` and starts
// a CPU profile within its limits (cpuProfiles.ts).
//
// Names and sizes only: an allocation sample is V8's sampling heap profiler, never a heap snapshot,
// and records functions, files and sizes, never a string's contents. With capture off nothing is
// read and no timer runs; turning it off cancels a running sample.
import type { JournalInput } from './envelope'
import { LINE_CAP, PERF_EVIDENCE_LIMITS, WORK_EVIDENCE_LIMITS } from './kinds'
import type { ProfileTrigger } from './cpuProfiles'
import { journalSourceFile } from './profileSummary'

/** How often processes are read. */
export const SAMPLE_MS = 10_000
/** How often `app.perf` is written. */
export const PERF_EVENT_MS = 300_000
/** A process over this share of one core … */
export const BUSY_CPU = 90
/** … for this long is busy. */
export const BUSY_MS = 30_000
/** The most `app.cpu.busy` events in an hour. */
export const BUSY_EVENTS_PER_HOUR = 6
/** Growth is looked for over this span … */
export const GROWTH_SPAN_MS = 7_200_000
/** … by this share … */
export const GROWTH_SHARE = 0.5
/** … and at least this many MB. */
export const GROWTH_MB = 200
/** Panels may open or close by this many while memory grows and still count as level. */
export const GROWTH_PANELS_LEVEL = 2
/** A process's growth is written at most this often. */
export const GROWTH_RECORD_GAP_MS = 3_600_000
/** How long an allocation sample runs. */
export const ALLOCATION_MS = 30_000
/** At most one allocation sample per process in this long … */
export const ALLOCATION_PROCESS_GAP_MS = 3_600_000
/** … and at most this many in a day. */
export const ALLOCATIONS_PER_DAY = 6
/** The sampling heap profiler's mean interval between samples, in bytes. */
export const ALLOCATION_INTERVAL_BYTES = 32_768
/** Room left in `app.perf`'s line for the envelope around its data. */
const ENVELOPE_BYTES = 512
const HOUR_MS = 3_600_000
const MB = 1024 * 1024

export type ProcessType = 'main' | 'window' | 'extension' | 'page' | 'gpu' | 'utility' | 'runtime' | 'other'
/** One process as read now. `cpuSeconds`: its cumulative CPU time (preferred); `cpu`: a share
 *  already computed. `profile`: the process as the profilers name it (`main`, `window:<id>`). */
export interface ProcessReading { key: string; type: ProcessType; name?: string; cpuSeconds?: number; cpu?: number; rssMb: number; heapMb?: number; profile?: string }
export interface PerfCounts { windows: number; panels: Record<string, number>; terminals: number; chats: number; agents: number; workspaces: number }
export interface HeapNode { callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number }; selfSize: number; children?: HeapNode[] }
export interface HeapSamplingProfile { head: HeapNode }
/** A process whose allocations can be sampled; `types`: what it can say cheaply of what it holds. */
export interface AllocationTarget {
  start(intervalBytes: number): Promise<void>
  stop(): Promise<{ profile: HeapSamplingProfile; types: Array<{ name: string; count?: number; mb?: number }> }>
  cancel(): void
  appOrigin?: string
}
export interface ProcessSamplesOptions {
  record: (event: JournalInput) => string | undefined
  /** Every process now (app.getAppMetrics, with the heaps known). */
  read: () => ProcessReading[]
  /** The workspaces' runtimes, read with each `app.perf`. */
  runtimes?: () => Promise<ProcessReading[]>
  counts: () => PerfCounts
  /** Starts a CPU profile within its limits (REQ-072 AC4). */
  profile?: (process: string, trigger: ProfileTrigger, cause?: string) => Promise<boolean>
  allocation?: (process: string) => AllocationTarget | undefined
  resolver?: { positions(url: string, positions: Array<{ line: number; col: number }>): Promise<Array<{ source: string; line: number; col: number } | undefined> | undefined> }
  now?: () => number
  /** How long an allocation sample runs (tests). */
  allocationMs?: number
}

interface Sample { at: number; heapMb?: number; rssMb: number; panels: number; workspaces: number }
type Proc = { type: ProcessType; name?: string; cpu: number; rssMb: number; heapMb?: number }
interface AllocationSite { fn: string; file: string; line: number; col?: number; mb: number }

const round1 = (value: number) => Math.round(value * 10) / 10
const dayOf = (at: number) => { const date = new Date(at); return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}` }
const panelTotal = (counts: PerfCounts) => Object.values(counts.panels).reduce((sum, n) => sum + n, 0)
const procOf = (reading: ProcessReading, cpu: number): Proc => ({
  type: reading.type, ...(reading.name ? { name: reading.name.slice(0, 253) } : {}), cpu: round1(cpu), rssMb: Math.round(reading.rssMb),
  ...(typeof reading.heapMb === 'number' ? { heapMb: Math.round(reading.heapMb) } : {}),
})

/** The allocation sites holding the most sampled memory, by function and file, never a page's
 *  script; and their total. */
function allocationSites(profile: HeapSamplingProfile, appOrigin?: string): Array<AllocationSite & { url: string; bytes: number }> {
  const sites = new Map<string, AllocationSite & { url: string; bytes: number }>()
  const stack: HeapNode[] = profile?.head ? [profile.head] : []
  for (let visited = 0; stack.length && visited < 200_000; visited++) {
    const node = stack.pop()!
    if (Array.isArray(node.children)) stack.push(...node.children)
    if (!(node.selfSize > 0) || !node.callFrame) continue
    const { functionName, url, lineNumber, columnNumber } = node.callFrame
    const file = journalSourceFile(url ?? '', appOrigin)
    if (file === undefined) continue
    const line = lineNumber >= 0 ? lineNumber + 1 : 0
    const col = columnNumber >= 0 ? columnNumber + 1 : undefined
    const key = `${functionName}\0${url}\0${line}\0${col}`
    const found = sites.get(key)
    if (found) found.bytes += node.selfSize
    else sites.set(key, { fn: (functionName || '(anonymous)').slice(0, 80), file, line, ...(col !== undefined && file ? { col } : {}), url: url ?? '', bytes: node.selfSize, mb: 0 })
  }
  return [...sites.values()].sort((a, b) => b.bytes - a.bytes).slice(0, WORK_EVIDENCE_LIMITS.sites)
    .map(site => ({ ...site, mb: round1(site.bytes / MB) }))
}

export function createProcessSamples(options: ProcessSamplesOptions) {
  const now = options.now ?? (() => Date.now())
  let timer: ReturnType<typeof setInterval> | undefined
  let ticks = 0
  const previous = new Map<string, { cpuSeconds: number; at: number }>()
  let period = new Map<string, { reading: ProcessReading; cpu: number; n: number }>()
  let latest: { at: number; procs: Proc[] } | undefined
  const busy = new Map<string, { since: number; cpu: number; n: number; recorded: boolean }>()
  const busyAt: number[] = []
  const history = new Map<string, Sample[]>()
  const grewAt = new Map<string, number>()
  const sampledAt = new Map<string, number>()
  let allocationDay = { key: '', count: 0 }
  const running = new Map<string, { target: AllocationTarget; timer?: ReturnType<typeof setTimeout>; cancelled: boolean }>()

  /** The CPU share since this process was last read. */
  function cpuOf(reading: ProcessReading, at: number): number | undefined {
    if (typeof reading.cpuSeconds !== 'number') return typeof reading.cpu === 'number' ? reading.cpu : undefined
    const before = previous.get(reading.key)
    previous.set(reading.key, { cpuSeconds: reading.cpuSeconds, at })
    if (!before || at <= before.at) return undefined
    return Math.max(0, (100 * (reading.cpuSeconds - before.cpuSeconds) * 1000) / (at - before.at))
  }

  function readAll(at: number): Array<{ reading: ProcessReading; cpu: number }> {
    let readings: ProcessReading[]
    try { readings = options.read() } catch { return [] }
    const read: Array<{ reading: ProcessReading; cpu: number }> = []
    for (const reading of readings) {
      const cpu = cpuOf(reading, at)
      if (cpu !== undefined) read.push({ reading, cpu })
    }
    const seen = new Set(readings.map(reading => reading.key))
    for (const key of previous.keys()) if (!seen.has(key) && !key.startsWith('runtime:')) previous.delete(key)
    for (const key of busy.keys()) if (!seen.has(key)) busy.delete(key)
    return read
  }

  function watchBusy(reading: ProcessReading, cpu: number, at: number): void {
    if (cpu <= BUSY_CPU) { busy.delete(reading.key); return }
    let state = busy.get(reading.key)
    if (!state) busy.set(reading.key, (state = { since: at - SAMPLE_MS, cpu: 0, n: 0, recorded: false }))
    state.cpu += cpu; state.n++
    if (state.recorded || at - state.since < BUSY_MS) return
    state.recorded = true
    while (busyAt.length && busyAt[0] <= at - HOUR_MS) busyAt.shift()
    if (busyAt.length >= BUSY_EVENTS_PER_HOUR) return
    busyAt.push(at)
    const id = options.record({ kind: 'app.cpu.busy', data: {
      process: reading.type, ...(reading.name ? { name: reading.name.slice(0, 253) } : {}), cpu: round1(state.cpu / state.n), ms: at - state.since,
    } })
    if (reading.profile) void options.profile?.(reading.profile, 'cpu', id).catch(() => false)
  }

  function tick(): void {
    const at = now()
    const read = readAll(at)
    for (const { reading, cpu } of read) {
      const entry = period.get(reading.key)
      if (entry) { entry.reading = reading; entry.cpu += cpu; entry.n++ } else period.set(reading.key, { reading, cpu, n: 1 })
      watchBusy(reading, cpu, at)
    }
    latest = { at, procs: read.map(({ reading, cpu }) => procOf(reading, cpu)).sort((a, b) => b.cpu - a.cpu).slice(0, PERF_EVIDENCE_LIMITS.perf) }
    if (++ticks % Math.round(PERF_EVENT_MS / SAMPLE_MS) === 0) void writePerf(at)
  }

  /** The processes as `app.perf` lists them, busiest first, the smallest folded into `other`
   *  while the line would pass its cap. */
  function fitted(procs: Proc[], counts: PerfCounts): Proc[] {
    const list = [...procs].sort((a, b) => b.cpu - a.cpu)
    const size = () => JSON.stringify({ procs: list, counts }).length + ENVELOPE_BYTES
    let other: Proc | undefined
    while (size() > LINE_CAP) {
      const candidates = list.filter(proc => proc !== other && proc.type !== 'main')
      if (candidates.length < 2 && other) break
      const smallest = candidates.reduce((a, b) => (b.rssMb < a.rssMb ? b : a))
      list.splice(list.indexOf(smallest), 1)
      if (!other) { other = { type: 'other', cpu: 0, rssMb: 0 }; list.push(other) }
      other.cpu = round1(other.cpu + smallest.cpu)
      other.rssMb += smallest.rssMb
    }
    return list
  }

  async function writePerf(at: number): Promise<void> {
    const current = period
    period = new Map()
    const procs = [...current.values()].map(({ reading, cpu, n }) => ({ reading, cpu: cpu / n }))
    let runtimes: ProcessReading[] = []
    try { runtimes = (await options.runtimes?.()) ?? [] } catch { runtimes = [] }
    if (!timer) return
    for (const reading of runtimes) {
      const cpu = cpuOf(reading, at)
      procs.push({ reading, cpu: cpu ?? 0 })
    }
    let counts: PerfCounts
    try { counts = options.counts() } catch { return }
    options.record({ kind: 'app.perf', data: { procs: fitted(procs.map(({ reading, cpu }) => procOf(reading, cpu)), counts), counts } })
    for (const { reading } of procs) lookForGrowth(reading, counts, at)
    for (const key of history.keys()) if (!current.has(key) && !runtimes.some(reading => reading.key === key)) history.delete(key)
  }

  function lookForGrowth(reading: ProcessReading, counts: PerfCounts, at: number): void {
    const samples = history.get(reading.key) ?? []
    samples.push({ at, rssMb: reading.rssMb, ...(typeof reading.heapMb === 'number' ? { heapMb: reading.heapMb } : {}), panels: panelTotal(counts), workspaces: counts.workspaces })
    while (samples.length && samples[0].at < at - GROWTH_SPAN_MS) samples.shift()
    history.set(reading.key, samples)
    const first = samples[0]
    if (!first || at - first.at < GROWTH_SPAN_MS) return
    if (grewAt.has(reading.key) && at - grewAt.get(reading.key)! < GROWTH_RECORD_GAP_MS) return
    if (samples.some(sample => Math.abs(sample.panels - first.panels) > GROWTH_PANELS_LEVEL || sample.workspaces !== first.workspaces)) return
    const last = samples[samples.length - 1]
    const grew = (from: number | undefined, to: number | undefined) =>
      from !== undefined && to !== undefined && to - from >= GROWTH_MB && to >= from * (1 + GROWTH_SHARE)
    const metric = grew(first.heapMb, last.heapMb) ? 'heapMb' : grew(first.rssMb, last.rssMb) ? 'rssMb' : undefined
    if (!metric) return
    grewAt.set(reading.key, at)
    const data = {
      process: reading.type, ...(reading.name ? { name: reading.name.slice(0, 253) } : {}),
      fromMb: Math.round(first[metric]!), toMb: Math.round(last[metric]!), overMin: Math.round((last.at - first.at) / 60_000),
      samples: samples.slice(-WORK_EVIDENCE_LIMITS.samples).map(sample => ({ ago: at - sample.at, mb: Math.round(sample[metric]!) })),
    }
    if (!sampleAllocations(reading, data)) options.record({ kind: 'app.memory.growth', data })
  }

  /** Starts an allocation sample of the growing process, within its limits; whether it started.
   *  The growth is written when it ends, with what it found, or not at all if capture goes off. */
  function sampleAllocations(reading: ProcessReading, data: Record<string, unknown>): boolean {
    const process = reading.profile
    if (!process || !options.allocation || running.has(process)) return false
    const at = now()
    if (sampledAt.has(process) && at - sampledAt.get(process)! < ALLOCATION_PROCESS_GAP_MS) return false
    if (allocationDay.key !== dayOf(at)) allocationDay = { key: dayOf(at), count: 0 }
    if (allocationDay.count >= ALLOCATIONS_PER_DAY) return false
    const target = options.allocation(process)
    if (!target) return false
    const entry: { target: AllocationTarget; timer?: ReturnType<typeof setTimeout>; cancelled: boolean } = { target, cancelled: false }
    running.set(process, entry)
    sampledAt.set(process, at)
    allocationDay.count++
    const fail = () => { running.delete(process); if (!entry.cancelled) options.record({ kind: 'app.memory.growth', data }) }
    target.start(ALLOCATION_INTERVAL_BYTES).then(() => {
      if (entry.cancelled) return
      entry.timer = setTimeout(() => { void finish(process, entry, data).catch(fail) }, options.allocationMs ?? ALLOCATION_MS)
      ;(entry.timer as { unref?: () => void }).unref?.()
    }, () => { target.cancel(); fail() })
    return true
  }

  async function finish(process: string, entry: { target: AllocationTarget; cancelled: boolean }, data: Record<string, unknown>): Promise<void> {
    const { profile, types } = await entry.target.stop()
    running.delete(process)
    if (entry.cancelled || !timer) return
    const sites = allocationSites(profile, entry.target.appOrigin)
    const resolved = await resolve(sites)
    if (entry.cancelled || !timer) return
    const top = sites.map(({ url: _url, bytes: _bytes, col, ...site }, i) => {
      const original = resolved[i]
      return original ? { ...site, file: original.source, line: original.line } : { ...site, ...(col !== undefined ? { col } : {}) }
    })
    const held = (Array.isArray(types) ? types : []).slice(0, WORK_EVIDENCE_LIMITS.types).map(type => ({
      name: String(type.name).slice(0, 80), ...(Number.isSafeInteger(type.count) ? { count: type.count } : {}), ...(typeof type.mb === 'number' ? { mb: round1(type.mb) } : {}),
    }))
    options.record({ kind: 'app.memory.growth', data: { ...data, allocation: { top, types: held } } })
  }

  async function resolve(sites: Array<{ url: string; line: number; col?: number }>) {
    const resolved: Array<{ source: string; line: number } | undefined> = sites.map(() => undefined)
    if (!options.resolver) return resolved
    const byUrl = new Map<string, number[]>()
    sites.forEach((site, i) => { if (site.url.startsWith('file:') && site.line > 0) byUrl.set(site.url, [...(byUrl.get(site.url) ?? []), i]) })
    for (const [url, indexes] of byUrl) {
      const found = await options.resolver.positions(url, indexes.map(i => ({ line: sites[i].line, col: sites[i].col ?? 1 }))).catch(() => undefined)
      indexes.forEach((index, i) => { resolved[index] = found?.[i] })
    }
    return resolved
  }

  return {
    /** Capture is on: processes are read every 10 seconds from now. */
    start(): void {
      if (timer) return
      readAll(now())
      timer = setInterval(tick, SAMPLE_MS)
      ;(timer as { unref?: () => void }).unref?.()
    },
    /** Capture is off: the timer stops, running samples are cancelled and everything kept goes. */
    stop(): void {
      if (timer) clearInterval(timer)
      timer = undefined
      for (const entry of running.values()) {
        entry.cancelled = true
        if (entry.timer) clearTimeout(entry.timer)
        try { entry.target.cancel() } catch { /* already gone */ }
      }
      running.clear()
      ticks = 0; previous.clear(); period = new Map(); latest = undefined; busy.clear(); busyAt.length = 0
      history.clear(); grewAt.clear()
    },
    /** The latest reading of each process, busiest first, with its age (a flag's evidence). */
    recent(at = now()): Array<{ ago: number } & Proc> {
      return latest ? latest.procs.map(proc => ({ ago: Math.max(0, at - latest!.at), ...proc })) : []
    },
    get running(): number { return running.size },
  }
}
export type ProcessSamples = ReturnType<typeof createProcessSamples>
