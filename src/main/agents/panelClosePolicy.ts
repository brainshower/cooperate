/** One close policy for tool and CLI callers; human UI confirmation remains separate. */
export interface ClosePanelSnapshot {
  panelId: string
  name?: string
  parentCanvasId?: string
  sourceEditorPanelId?: string
  ownerId?: string
  otherLock: boolean
  hostActorIds: string[]
  chatCount: number
  runningActorIds: string[]
  targetedBy: string[]
}
export interface CloseSnapshot {
  callerId: string
  callerPanelId?: string
  panels: ClosePanelSnapshot[]
}
export interface CloseDenial {
  ok: false
  error: string
  code: string
  message: string
  panelId: string
  actorId?: string
}
export function panelCloseDenial(snapshot: CloseSnapshot, panelId: string, terminating = new Set<string>()): CloseDenial | undefined {
  const affected = new Set([panelId])
  for (let size = -1; size !== affected.size;) {
    size = affected.size
    for (const panel of snapshot.panels) if ((panel.parentCanvasId && affected.has(panel.parentCanvasId)) || (panel.sourceEditorPanelId && affected.has(panel.sourceEditorPanelId))) affected.add(panel.panelId)
  }
  const deny = (code: string, message: string, id = panelId, actorId?: string): CloseDenial => ({ ok: false, error: code, code, message, panelId: id, ...(actorId ? { actorId } : {}) })
  if (snapshot.callerPanelId && affected.has(snapshot.callerPanelId)
    || snapshot.panels.some(panel => affected.has(panel.panelId) && panel.hostActorIds.includes(snapshot.callerId))) {
    return deny('self-close', 'An agent cannot close its own host or a container holding it.')
  }
  for (const id of affected) {
    const panel = snapshot.panels.find(panel => panel.panelId === id)
    if (!panel) return deny('no-such-panel', 'Panel not found.', id)
    if (panel.ownerId !== snapshot.callerId) return deny('panel-not-owned', 'Claim this panel before closing it; another owner must approve a transfer.', id)
    if (panel.otherLock || panel.chatCount > 1 || panel.hostActorIds.length > 1
      || panel.targetedBy.some(actor => actor !== snapshot.callerId && !panel.hostActorIds.includes(actor))) {
      return deny('panel-shared', 'Another participant uses this panel.', id)
    }
    const running = panel.runningActorIds.find(actor => !terminating.has(actor))
    if (running) return deny('agent-running', 'The hosted agent is still running. Use terminate_agent with closePanel: true to deliberately stop and close it.', id, running)
  }
}
