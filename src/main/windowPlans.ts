// =============================================================================
// What a new main window opens (Remote Works Like Local REQ-025, REQ-026): the
// "open workspaces" request makes the window, and the window's renderer reads
// its plan when it starts (WORKSPACE_WINDOW_SESSION).
// =============================================================================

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
