// =============================================================================
// Panels this window moved into one of this app's dock windows (Always-On Server
// REQ-022 AC3: dock windows are the screen's own, and a panel in one stays in the
// workspace's layout). Noted when the panel leaves this window, before its new
// window has reported it; liveLayout.ts holds its removal until that window lets
// it go. No dependencies, so the removal path can note without importing the
// live layout.
// =============================================================================

/** `workspaceId\0panelId` → whether its new window has reported it yet. */
const moved = new Map<string, { seen: boolean }>()

const key = (workspaceId: string, panelId: string) => `${workspaceId}\0${panelId}`

export function noteMovedOut(workspaceId: string, panelIds: Iterable<string>): void {
  for (const panelId of panelIds) moved.set(key(workspaceId, panelId), { seen: false })
}

export function movedOut(workspaceId: string, panelId: string): { seen: boolean } | undefined {
  return moved.get(key(workspaceId, panelId))
}

export function forgetMovedOut(workspaceId: string, panelId: string): void {
  moved.delete(key(workspaceId, panelId))
}

/** Tests: forget every note. */
export function resetMovedOutForTests(): void {
  moved.clear()
}
