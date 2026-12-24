// =============================================================================
// Which of the server app's windows is drawing the agent's work now (Always-On
// Server REQ-020 AC4; Spec §7.4). The agent's commands reach a window by the
// forward path (cateApiHandlers' forwardToOwner); that window then sends what it
// drew as a layout change tagged as the agent's. Main takes the tag only from a
// window it forwarded an agent command to a moment ago, so a person's change in
// a window not in control is never passed off as the agent's.
// Plain node: the clock is injectable for tests.
// =============================================================================

/** How long after its last forwarded command a window's change may still be the agent's. */
export const AGENT_DRAWING_MS = 5_000

const lastForward = new Map<number, number>()
const open = new Map<number, number>()

/** A command of the agent was forwarded to the window `webContentsId`. */
export function agentCommandForwarded(webContentsId: number, now = Date.now()): () => void {
  lastForward.set(webContentsId, now)
  open.set(webContentsId, (open.get(webContentsId) ?? 0) + 1)
  let done = false
  return () => {
    if (done) return
    done = true
    lastForward.set(webContentsId, Date.now())
    const left = (open.get(webContentsId) ?? 1) - 1
    if (left > 0) open.set(webContentsId, left)
    else open.delete(webContentsId)
  }
}

/** Main told the window `webContentsId` to open what the agent opened (an artifact, a board or a
 *  map: `cooperate artifact open`, `board open`, `map open`, from any terminal or chat). That
 *  message has no reply, so what the window draws in the next few seconds is the agent's work, as
 *  for a forwarded command (REQ-020 AC4): it reaches the shared layout while a joined screen is in
 *  control, and every screen of the folder shows it. */
export function agentOpenSent(webContentsId: number): void {
  agentCommandForwarded(webContentsId)()
}

/** The window is drawing a command of the agent, or did within the last few seconds. */
export function drawingAgentWork(webContentsId: number, now = Date.now()): boolean {
  if (open.has(webContentsId)) return true
  const at = lastForward.get(webContentsId)
  return at !== undefined && now - at <= AGENT_DRAWING_MS
}

/**
 * Whose change a window of this app sends (REQ-020 AC2, AC4): the agent's work
 * it drew (`by: 'agent'`, taken only from a window main forwarded an agent
 * command to a moment ago) goes whoever is in control, as `agent:window:<view>`;
 * a person's (`window:<view>`) goes only while this app's windows are in control
 * of the folder; the window's own layout when it became a view (`by: 'first'`)
 * goes once. Null: refused.
 */
export function windowChangeOrigin(viewId: string, by: unknown, webContentsId: number, inControl: boolean, now = Date.now(), folder = ''): string | null {
  if (by === 'agent' && drawingAgentWork(webContentsId, now)) return `agent:window:${viewId}`
  // The window's layout as it was when it became a view (what it showed of the
  // folder before any screen joined): once per view, whoever is in control.
  // Per view and folder: one window shows several workspaces, and shows one again after closing it.
  const firstKey = `${viewId}\u0000${folder}`
  if (by === 'first' && !firstGiven.has(firstKey)) {
    firstGiven.add(firstKey)
    return `window:${viewId}`
  }
  return inControl ? `window:${viewId}` : null
}
const firstGiven = new Set<string>()

/** Tests: forget every window. */
export function resetAgentDrawingForTests(): void {
  lastForward.clear()
  open.clear()
  firstGiven.clear()
}
