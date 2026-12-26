// =============================================================================
// What a new main window opens (Remote Works Like Local REQ-025, REQ-026): the
// "open workspaces" request makes the window, and the window's renderer reads
// its plan when it starts (WORKSPACE_WINDOW_SESSION).
// =============================================================================

import type { SessionSnapshot } from '../shared/types'
import type { WindowPlan } from '../shared/workspaceChooser'

const plans = new Map<number, WindowPlan>()

export function setWindowPlan(windowId: number, plan: WindowPlan): void {
  plans.set(windowId, plan)
}

/** The window's plan, once. */
export function takeWindowPlan(windowId: number): WindowPlan | undefined {
  const plan = plans.get(windowId)
  plans.delete(windowId)
  return plan
}

const snapshots = new Map<number, SessionSnapshot>()
export function setViewSnapshot(windowId: number, snapshot: SessionSnapshot): void {
  snapshots.set(windowId, snapshot)
}
export function takeViewSnapshot(windowId: number): SessionSnapshot | undefined {
  const value = snapshots.get(windowId)
  snapshots.delete(windowId)
  return value
}

// Electron keeps a closing BrowserWindow registered until the asynchronous
// closed event. It already flushed its session and cannot host the picker.
const retiring = new Set<number>()
export function retireView(id: number): void { retiring.add(id) }
export function retiringView(id: number): boolean { return retiring.has(id) }
export function forgetView(id: number): void {
  retiring.delete(id)
  snapshots.delete(id)
  plans.delete(id)
}

// Installed by the application after the window factory and IPC handlers exist.
let closeView: (windowId: number) => boolean = () => false
export function setViewCloseHandler(handler: typeof closeView): void { closeView = handler }
export function requestViewClose(windowId: number): boolean { return closeView(windowId) }
