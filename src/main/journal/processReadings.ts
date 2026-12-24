// The processes as sampled for `app.perf` (REQ-074 AC1), named by what they are: the main process,
// CoOperate's windows, an extension's page by the extension's id, a browser panel's page by its host
// only (never its path or query), the GPU and utility processes, and any other. CPU is read as
// cumulative CPU time where Electron reports it; memory is the resident set. A heap is known for the
// main process and for a window that reports its own (workCounts.ts).
import { PANEL_TYPES } from './kinds'
import type { PerfCounts, ProcessReading, ProcessType } from './processSamples'

/** Electron's ProcessMetric, as read here. `cumulativeCPUUsage`: seconds; `workingSetSize`: KB. */
export interface MetricLike { pid: number; type: string; cpu: { percentCPUUsage: number; cumulativeCPUUsage?: number }; memory: { workingSetSize: number } }
/** A web contents by its process: one of CoOperate's windows, a guest page with the panel it shows, or other. */
export interface ContentsLike { pid: number; kind: 'window' | 'guest' | 'other'; windowId?: number; url: string; panel?: { type: string; extensionId?: string } }
export interface PanelLike { type: string; agentState?: string; codingAgentStatus?: string }

const PANEL_TYPE_NAMES = new Set(PANEL_TYPES.split('|'))
const RUNNING_AGENT = new Set(['starting', 'working'])
const EXTENSION_ID = /^[A-Za-z0-9_.@-]{1,120}$/

function hostOf(url: string): string | undefined {
  try { return new URL(url).hostname || undefined } catch { return undefined }
}

function named(contents: ContentsLike | undefined): { type: ProcessType; name?: string } {
  if (!contents) return { type: 'other' }
  if (contents.kind === 'window') return { type: 'window' }
  if (contents.kind !== 'guest') return { type: 'other' }
  const panel = contents.panel?.type
  if (panel === 'extension' || panel === 'artifact') {
    const id = contents.panel?.extensionId
    return { type: 'extension', ...(id && EXTENSION_ID.test(id) ? { name: id } : {}) }
  }
  if (panel === 'browser') { const host = hostOf(contents.url); return { type: 'page', ...(host ? { name: host } : {}) } }
  return { type: 'other' }
}

export function processReadings(metrics: MetricLike[], contents: ContentsLike[], heaps: { main: number; windows: Map<number, number> }): ProcessReading[] {
  const byPid = new Map<number, ContentsLike>()
  for (const entry of contents) if (!byPid.has(entry.pid)) byPid.set(entry.pid, entry)
  return metrics.map(metric => {
    const shown = byPid.get(metric.pid)
    const { type, name } = metric.type === 'Browser' ? { type: 'main' as const } : metric.type === 'GPU' ? { type: 'gpu' as const }
      : metric.type === 'Utility' ? { type: 'utility' as const } : metric.type === 'Tab' ? named(shown) : { type: 'other' as const }
    const cumulative = metric.cpu?.cumulativeCPUUsage
    const heap = type === 'main' ? heaps.main : type === 'window' && shown?.windowId !== undefined ? heaps.windows.get(shown.windowId) : undefined
    const profile = type === 'main' ? 'main' : type === 'window' && shown?.windowId !== undefined ? `window:${shown.windowId}` : undefined
    return {
      key: `${type}:${metric.pid}`, type, ...(name ? { name } : {}),
      ...(typeof cumulative === 'number' ? { cpuSeconds: cumulative } : { cpu: metric.cpu?.percentCPUUsage ?? 0 }),
      rssMb: Math.round((metric.memory?.workingSetSize ?? 0) / 1024),
      ...(typeof heap === 'number' ? { heapMb: heap } : {}), ...(profile ? { profile } : {}),
    }
  })
}

/** Counts of what is open: windows, panels by type, terminals, chats, agents running and workspaces. */
export function perfCounts(windows: number, panels: PanelLike[], workspaces: number): PerfCounts {
  const byType: Record<string, number> = {}
  for (const panel of panels) if (PANEL_TYPE_NAMES.has(panel.type)) byType[panel.type] = (byType[panel.type] ?? 0) + 1
  return {
    windows, panels: byType, terminals: byType.terminal ?? 0, chats: byType.cateAgent ?? 0,
    agents: panels.filter(panel => panel.agentState === 'running' || RUNNING_AGENT.has(panel.codingAgentStatus ?? '')).length,
    workspaces,
  }
}
