// The app's side of process sampling (REQ-074): what Electron reports of each process, the panels
// its pages show, the heaps the windows report, and the samplers of main and a window.
import { app, BrowserWindow, webContents, type WebContents } from 'electron'
import type { getWindowPanels } from '../windowPanels'
import { mainAllocationTarget, windowAllocationTarget } from './allocationTargets'
import { journalContentsPanel } from './contentsPanels'
import type { ProfiledContents } from './cpuProfiles'
import { perfCounts, processReadings, type ContentsLike } from './processReadings'
import type { AllocationTarget, PerfCounts, ProcessReading } from './processSamples'

const MB = 1024 * 1024
/** Each window's JavaScript heap in MB, as it last reported it (workCounts.ts). */
const windowHeaps = new Map<number, number>()
/** The panels and workspaces, named by the main entry: their modules register window and IPC
 *  handlers when loaded, so the journal doesn't load them. */
let panelsNow: typeof getWindowPanels = () => []
let workspacesNow = (): number => 0

export function provideOpenItems(panels: typeof getWindowPanels, workspaces: () => number): void {
  panelsNow = panels
  workspacesNow = workspaces
}

export function noteWindowHeap(windowId: number, heapMb: number | undefined): void {
  if (typeof heapMb === 'number') windowHeaps.set(windowId, heapMb)
}

function contentsOf(contents: WebContents): ContentsLike | undefined {
  try {
    if (contents.isDestroyed()) return undefined
    const pid = contents.getOSProcessId()
    const window = BrowserWindow.fromWebContents(contents)
    if (window && contents.getType() === 'window') return { pid, kind: 'window', windowId: window.id, url: '' }
    const scope = journalContentsPanel(contents)
    const panel = scope ? panelsNow().find(row => row.panelId === scope.panel && (scope.ws === undefined || row.workspaceId === scope.ws)) : undefined
    return panel ? { pid, kind: 'guest', url: contents.getURL(), panel: { type: panel.type, ...(panel.extensionId ? { extensionId: panel.extensionId } : {}) } } : { pid, kind: 'other', url: '' }
  } catch { return undefined }
}

export function readProcesses(): ProcessReading[] {
  const windows = new Set(BrowserWindow.getAllWindows().map(window => window.id))
  for (const id of windowHeaps.keys()) if (!windows.has(id)) windowHeaps.delete(id)
  const contents = webContents.getAllWebContents().flatMap(entry => contentsOf(entry) ?? [])
  return processReadings(app.getAppMetrics(), contents, { main: Math.round(process.memoryUsage().heapUsed / MB), windows: windowHeaps })
}

export function readPerfCounts(): PerfCounts {
  return perfCounts(BrowserWindow.getAllWindows().length, panelsNow(), workspacesNow())
}

/** The allocation sampler of `main` or `window:<BrowserWindow id>`, or undefined. */
export function allocationTargetOf(process: string): AllocationTarget | undefined {
  if (process === 'main') return mainAllocationTarget()
  if (!process.startsWith('window:')) return undefined
  const window = BrowserWindow.fromId(Number(process.slice(7)))
  return window && !window.isDestroyed() ? windowAllocationTarget(window.webContents as unknown as ProfiledContents) : undefined
}
