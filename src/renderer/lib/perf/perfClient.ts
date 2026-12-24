// =============================================================================
// perfClient — renderer-side profiling, active only under CATE_PERF=1.
//
// Provides:
//   - useRenderCount(name): counts component renders so the HUD can show
//     renders/sec during a pan, zoom, or agent stream (the cleanest before/after
//     signal for the memoization fixes in the perf audit).
//   - a long-task PerformanceObserver: any main-thread task >50ms is a dropped
//     frame; we tally count + worst duration per second.
//   - a rAF FPS meter.
//
// All counters are cheap integer bumps and are no-ops when disabled. The HUD
// (PerfHud.tsx) reads the rolling state via the getters below.
// =============================================================================

import { useEffect } from 'react'
import { percentile, median } from '../../../../scripts/perf/perfStats.mjs'
import { countRender } from './workCounts'

export const PERF_ENABLED = Boolean(
  typeof window !== 'undefined' &&
    (window as unknown as { electronAPI?: { isPerf?: boolean } }).electronAPI?.isPerf,
)

// --- Render counts -----------------------------------------------------------
// Cumulative per-name counters; the HUD diffs against its own previous read to
// derive renders/sec, so we never reset here.
const renderCounts = new Map<string, number>()

function bumpRender(name: string): void {
  renderCounts.set(name, (renderCounts.get(name) ?? 0) + 1)
}

export function getRenderCounts(): Map<string, number> {
  return renderCounts
}

/**
 * Bump a named counter from a NON-component hot path (a store selector, an
 * event handler) that can't use the useRenderCount hook. Feeds the same map
 * the HUD and __catePerf.renderCounts() read, so instrumented paths show up
 * as "<name>/s" alongside component render rates. A no-op (single bool check)
 * when CATE_PERF is off, so it's safe to leave on a per-frame path.
 */
export function perfCount(name: string, n = 1): void {
  if (!PERF_ENABLED) return
  renderCounts.set(name, (renderCounts.get(name) ?? 0) + n)
}

/**
 * Count every commit of the calling component: for the CATE_PERF HUD, and, while
 * optimization capture records, for the journal's storms of repeated work
 * (workCounts.ts, REQ-073). Each is one boolean check when off. The empty-less
 * effect runs after every render, so it captures re-renders, not just mounts.
 */
export function useRenderCount(name: string): void {
  useEffect(() => {
    if (PERF_ENABLED) bumpRender(name)
    countRender(name)
  })
}

// --- Long tasks --------------------------------------------------------------
let longTaskCount = 0
let longTaskMaxMs = 0
let longTaskObserver: PerformanceObserver | null = null

export function getLongTasks(): { count: number; maxMs: number } {
  return { count: longTaskCount, maxMs: longTaskMaxMs }
}

// --- FPS ---------------------------------------------------------------------
let fps = 0
let frameCount = 0
let lastFpsAt = 0

export function getFps(): number {
  return fps
}

function frameTick(now: number): void {
  if (!PERF_ENABLED) return
  sampleFrame(performance.now())
  frameCount++
  if (lastFpsAt === 0) lastFpsAt = now
  const elapsed = now - lastFpsAt
  if (elapsed >= 1000) {
    fps = Math.round((frameCount * 1000) / elapsed)
    frameCount = 0
    lastFpsAt = now
  }
  requestAnimationFrame(frameTick)
}

let started = false

declare global {
  interface Window {
    /** Exposed only under CATE_PERF=1 — read by the e2e perf-stress harness. */
    __catePerf?: {
      fps(): number
      longTasks(): { count: number; maxMs: number }
      renderCounts(): Record<string, number>
      resetWindow(): void
      beginWindow: typeof beginWindow
      endWindow: typeof endWindow
      finishWindow: typeof finishWindow
      territoryBackend(): TerritoryBackend
      glContexts(): number
    }
  }
}

/** Wire up the renderer observers. Safe to call once per window; no-op when disabled. */
export function initPerfClient(): void {
  if (!PERF_ENABLED || started) return
  started = true

  for (const type of inputTypes) window.addEventListener(type, recordInput, { capture: true, passive: true })
  try {
    eventObserver = new PerformanceObserver(list => recordBoundaryEntries(list.getEntries()))
    eventObserver.observe({ type: 'event', durationThreshold: 16, buffered: false } as PerformanceObserverInit)
  } catch { /* Continuous events still have dispatch and next-frame timing. */ }

  // Expose a read API for the e2e perf-stress test (page.evaluate reads these).
  window.__catePerf = {
    fps: () => fps,
    longTasks: () => ({ count: longTaskCount, maxMs: longTaskMaxMs }),
    renderCounts: () => Object.fromEntries(renderCounts),
    resetWindow: () => resetPerfWindow(),
    beginWindow,
    endWindow,
    finishWindow,
    territoryBackend: getTerritoryBackend,
    glContexts: () => contextCount,
  }

  try {
    longTaskObserver = new PerformanceObserver((list) => {
      const entries = list.getEntries()
      recordLongTasks(entries)
      for (const entry of entries) {
        longTaskCount++
        if (entry.duration > longTaskMaxMs) longTaskMaxMs = entry.duration
      }
    })
    longTaskObserver.observe({ entryTypes: ['longtask'] })
  } catch {
    // longtask not supported in this Chromium build — skip silently.
  }

  requestAnimationFrame(frameTick)
}

/** Reset the per-second rolling counters. The HUD calls this after each read. */
export function resetPerfWindow(): void {
  if (!PERF_ENABLED) return
  const elapsed = performance.now() - lastFpsAt
  if (lastFpsAt && frameCount > 1 && elapsed > 0) fps = Math.round((frameCount - 1) * 1000 / elapsed)
  frameCount = 0
  lastFpsAt = 0
  longTaskCount = 0
  longTaskMaxMs = 0
}


export interface Dist { count: number; p50: number; p95: number; p99: number; max: number }
export interface PerfWindowSample {
  label: string
  durationMs: number
  refreshPeriodMs: number
  frames: Dist & { dropped: number }
  input: {
    dispatch: Dist
    toFrame: Dist
    gestureBoundary: Dist & { reported: number }
    byType: Partial<Record<InputType, number>>
    clockSkew: boolean
  }
  longTasks: { count: number; maxMs: number }
  counters: Record<string, number>
}
const inputTypes = ['pointerdown', 'pointermove', 'pointerup', 'mousedown', 'mousemove', 'mouseup', 'wheel'] as const
const probeNames = [
  'canvasCullEval', 'canvasCullSort', 'canvasKeepAliveWalk',
  'territoryDraw', 'territoryScissorKpx', 'territoryFullKpx', 'territoryPaint', 'territoryWakeUI',
  'nodeMount', 'nodeUnmount', 'cullPublish', 'nodeIdsSelector', 'dragMouseMove', 'dragPublish',
  'dropZoneRectRead', 'resizeStoreWrite', 'minimapNodeValues', 'panelsRecordIdentityChange',
  'CanvasNode', 'TerminalPanel', 'EditorPanel', 'BrowserPanel', 'CateAgentPanel', 'PanelHost', 'CanvasGrid',
]
type InputType = typeof inputTypes[number]
type TerritoryBackend = 'gl' | 'cpu' | 'none'
interface WindowState {
  label: string; start: number; previousFrame: number | null
  frames: number[]; dispatch: number[]; pending: number[]; toFrame: number[]
  boundaries: { type: string; timestamp: number; duration?: number }[]
  byType: Partial<Record<InputType, number>>; clockSkew: boolean
  longTasks: { count: number; maxMs: number }; baseline: Map<string, number>
  presentationSettled: boolean
}
let active: WindowState | null = null
let eventObserver: PerformanceObserver | null = null
let refreshPeriodMs = 0
let idlePrevious: number | null = null
let idleIntervals: number[] = []
let contextCount = 0
const backends = new Map<object, Exclude<TerritoryBackend, 'none'>>()

export function setTerritoryBackend(owner: object, backend: TerritoryBackend): void {
  if (!PERF_ENABLED) return
  if (backend === 'none') backends.delete(owner)
  else backends.set(owner, backend)
}
/** Current terrace backend as the HUD shows it (REQ-033 c1). */
export function getTerritoryBackend(): TerritoryBackend {
  return [...backends.values()].includes('cpu') ? 'cpu' : backends.size ? 'gl' : 'none'
}
export function perfGLContextCreated(): void { if (!PERF_ENABLED) return; contextCount++ }
export function perfGLContextReleased(): void { if (!PERF_ENABLED) return; contextCount-- }

function distribution(values: number[]): Dist {
  if (!PERF_ENABLED || !values.length) return { count: 0, p50: 0, p95: 0, p99: 0, max: 0 }
  return { count: values.length, p50: percentile(values, 50), p95: percentile(values, 95), p99: percentile(values, 99), max: Math.max(...values) }
}
function recordInput(event: Event): void {
  if (!PERF_ENABLED) return
  idlePrevious = null
  idleIntervals = []
  if (!active) return
  active.presentationSettled = false
  const delay = performance.now() - event.timeStamp
  active.dispatch.push(delay)
  active.clockSkew ||= delay < 0
  active.pending.push(event.timeStamp)
  const type = event.type as InputType
  active.byType[type] = (active.byType[type] ?? 0) + 1
  if (/^(pointer|mouse)(down|up)$/.test(type)) active.boundaries.push({ type, timestamp: event.timeStamp })
}
function sampleFrame(now: number): void {
  if (!PERF_ENABLED) return
  if (active) {
    if (active.previousFrame !== null) active.frames.push(now - active.previousFrame)
    active.previousFrame = now
    for (const timestamp of active.pending) active.toFrame.push(now - timestamp)
    active.pending = []
  }
  if (!refreshPeriodMs && !active && !document.body.classList.contains('canvas-interacting') && !document.body.classList.contains('canvas-zooming')) {
    if (idlePrevious !== null) idleIntervals.push(now - idlePrevious)
    idlePrevious = now
    if (idleIntervals.length >= 60) refreshPeriodMs = median(idleIntervals)
  } else {
    idlePrevious = null
    idleIntervals = []
  }
}
function recordBoundaryEntries(entries: PerformanceEntry[]): void {
  if (!PERF_ENABLED || !active) return
  for (const entry of entries) {
    const event = active.boundaries.find(e => e.type === entry.name && Math.abs(e.timestamp - entry.startTime) < 1 && e.duration === undefined)
    if (event) event.duration = entry.duration
  }
}
function recordLongTasks(entries: PerformanceEntry[]): void {
  if (!PERF_ENABLED || !active) return
  for (const entry of entries) if (entry.startTime >= active.start) {
    active.longTasks.count++
    active.longTasks.maxMs = Math.max(active.longTasks.maxMs, entry.duration)
  }
}
export function beginWindow(label: string): void {
  if (!PERF_ENABLED) return
  // Remove records queued before this window; they must not contaminate it.
  eventObserver?.takeRecords()
  longTaskObserver?.takeRecords()
  active = { label, start: performance.now(), previousFrame: null, frames: [], dispatch: [], pending: [], toFrame: [], boundaries: [], byType: {}, clockSkew: false, longTasks: { count: 0, maxMs: 0 }, baseline: new Map(renderCounts), presentationSettled: false }
}
/** Wait through final input presentation and observer delivery, then close. */
export async function finishWindow(): Promise<PerfWindowSample> {
  if (!PERF_ENABLED) return endWindow()
  const state = active
  // eslint-disable-next-line messages/no-hardcoded-message -- this programmer error reports incorrect use of the performance harness
  if (!state) throw new Error('finishWindow requires beginWindow')
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0))))
  // eslint-disable-next-line messages/no-hardcoded-message -- this programmer error reports incorrect use of the performance harness
  if (active !== state) throw new Error('Measurement window changed during finishWindow')
  state.presentationSettled = true
  return endWindow()
}
export function endWindow(): PerfWindowSample {
  if (!PERF_ENABLED) return undefined as unknown as PerfWindowSample
  // eslint-disable-next-line messages/no-hardcoded-message -- this programmer error reports incorrect use of the performance harness
  if (!active) throw new Error('endWindow requires beginWindow')
  recordBoundaryEntries(eventObserver?.takeRecords() ?? [])
  recordLongTasks(longTaskObserver?.takeRecords() ?? [])
  const state = active
  if (state.pending.length || (!state.presentationSettled && state.boundaries.some(e => e.duration === undefined))) {
    // eslint-disable-next-line messages/no-hardcoded-message -- this programmer error reports incorrect use of the performance harness
    throw new Error('Input presentation is pending; await finishWindow before reading the sample')
  }
  active = null
  return {
    label: state.label, durationMs: performance.now() - state.start, refreshPeriodMs,
    frames: { ...distribution(state.frames), dropped: state.frames.filter(t => t > 1.5 * refreshPeriodMs).length },
    input: { dispatch: distribution(state.dispatch), toFrame: distribution(state.toFrame),
      gestureBoundary: { ...distribution(state.boundaries.map(e => e.duration ?? 16)), reported: state.boundaries.filter(e => e.duration !== undefined).length },
      byType: state.byType, clockSkew: state.clockSkew },
    longTasks: state.longTasks,
    counters: Object.fromEntries([...new Set([...probeNames, ...renderCounts.keys()])].map(key => [key, (renderCounts.get(key) ?? 0) - (state.baseline.get(key) ?? 0)])),
  }
}
