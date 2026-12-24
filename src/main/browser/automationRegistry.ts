// =============================================================================
// automationRegistry — which guest WebContents the agent browser is driving
// right now, by id. A leaf module (no Electron, no services) so both the
// browser-control IPC (which opens and closes automation windows) and the
// guest focus hooks in webSecurity.ts / browserViews.ts (which must not let
// an automated click adopt the active panel, GAP-026) can read it without an
// import cycle.
// =============================================================================

const activeAutomation = new Map<number, number>()

export function beginAgentBrowserAutomation(webContentsId: number): void {
  activeAutomation.set(webContentsId, (activeAutomation.get(webContentsId) ?? 0) + 1)
}

export function endAgentBrowserAutomation(webContentsId: number): void {
  const remaining = (activeAutomation.get(webContentsId) ?? 1) - 1
  if (remaining > 0) activeAutomation.set(webContentsId, remaining)
  else activeAutomation.delete(webContentsId)
}

export function isAgentBrowserAutomationActive(webContentsId: number): boolean {
  return (activeAutomation.get(webContentsId) ?? 0) > 0
}
