import type { JournalInput } from './envelope'
import { PANEL_TYPES } from './kinds'
import type { RawFrame, RawFrameScript } from './lagCapture'
import { WINDOW_ENTRIES_PER_WINDOW, type WindowTotal } from './workCounters'

import { isChatReport, type ChatReport } from '../../shared/optimizationCapture'

type JournalReport =
  | { kind: 'chat'; workspaceId: string; report: ChatReport }
  | { kind: 'renderer-error'; event: JournalInput }
  | { kind: 'panel-load'; workspaceId: string; panelId: string; at: number; report: Record<string, unknown> }
  | { kind: 'slow-frames'; frames: RawFrame[] }
  | { kind: 'work-counts'; counts: WindowTotal[]; heapMb?: number }

/** The most frames one batch carries, and scripts one frame names (REQ-072). */
const FRAMES_PER_BATCH = 20
const SCRIPTS_PER_FRAME = 5
const PANEL_TYPE_NAMES = new Set(PANEL_TYPES.split('|'))
const time = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 8.64e15

function frameScript(value: unknown): RawFrameScript | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { url, fn, char, ms } = value as Record<string, unknown>
  if (typeof url !== 'string' || typeof fn !== 'string' || !time(ms)) return undefined
  return { url: url.slice(0, 2048), fn: fn.slice(0, 200), ...(Number.isSafeInteger(char) && (char as number) >= 0 ? { char: char as number } : {}), ms }
}

/** A window's long frames, in the shape its reporter sends and no other (slowFrameReporter.ts). */
function slowFrames(value: unknown): RawFrame[] {
  if (!Array.isArray(value)) return []
  const frames: RawFrame[] = []
  for (const item of value) {
    if (frames.length >= FRAMES_PER_BATCH) break
    if (!item || typeof item !== 'object') continue
    const { at, ms, layoutMs, scripts, panels } = item as Record<string, unknown>
    if (!time(at) || !time(ms)) continue
    const named = (Array.isArray(scripts) ? scripts : []).map(frameScript).filter((script): script is RawFrameScript => !!script).slice(0, SCRIPTS_PER_FRAME)
    const types = panels && typeof panels === 'object' && !Array.isArray(panels)
      ? Object.fromEntries(Object.entries(panels).filter(([type, count]) => PANEL_TYPE_NAMES.has(type) && Number.isSafeInteger(count) && (count as number) >= 1 && (count as number) < 1000))
      : {}
    frames.push({ at, ms, ...(time(layoutMs) ? { layoutMs } : {}), scripts: named, ...(Object.keys(types).length ? { panels: types as Record<string, number> } : {}) })
  }
  return frames
}

/** A component's or store's name as a window counts it: a code name, never a path. */
const COUNTED_NAME = /^[A-Za-z0-9_.:$-]{1,80}$/

/** A window's 10-second totals of renders and store updates (workCounts.ts), bounded. */
function windowTotals(value: unknown[]): WindowTotal[] {
  const totals: WindowTotal[] = []
  for (const item of value) {
    if (totals.length >= WINDOW_ENTRIES_PER_WINDOW) break
    if (!item || typeof item !== 'object') continue
    const { what, name, count } = item as Record<string, unknown>
    if ((what !== 'render' && what !== 'store') || typeof name !== 'string' || !COUNTED_NAME.test(name) ||
        !Number.isSafeInteger(count) || (count as number) < 1) continue
    totals.push({ what, name, count: count as number })
  }
  return totals
}

export function journalReport(packet: unknown): JournalReport | undefined {
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) return
  const input = packet as Record<string, unknown>
  const { kind, at } = input
  if (typeof at !== 'number' || !Number.isFinite(at) || Math.abs(at) > 8.64e15) return
  if (kind === 'chat' && typeof input.workspaceId === 'string' && isChatReport(input.report)) {
    return { kind, workspaceId: input.workspaceId, report: input.report }
  }
  if (kind === 'renderer-error' && typeof input.message === 'string') {
    return { kind, event: { kind: 'app.unhandled', srcTs: new Date(at).toISOString(), data: {
      where: 'renderer', message: input.message.slice(0, 4096),
      stack: typeof input.stack === 'string' ? input.stack.slice(0, 8192) : undefined,
    } } }
  }
  if (kind === 'slow-frames') {
    const frames = slowFrames(input.frames)
    return frames.length ? { kind, frames } : undefined
  }
  if (kind === 'work-counts' && Array.isArray(input.counts)) {
    const { heapMb } = input
    return { kind, counts: windowTotals(input.counts), ...(typeof heapMb === 'number' && Number.isFinite(heapMb) && heapMb >= 0 && heapMb < 1e6 ? { heapMb } : {}) }
  }
  if (kind === 'panel-load' && typeof input.workspaceId === 'string' && typeof input.panelId === 'string' &&
      input.report && typeof input.report === 'object' && !Array.isArray(input.report)) {
    const report = input.report as Record<string, unknown>
    if (report.kind === 'guest-attached' || report.kind === 'load-ok' || report.kind === 'load-fail' || report.kind === 'render-error') {
      return { kind, workspaceId: input.workspaceId, panelId: input.panelId, at, report }
    }
  }
}
