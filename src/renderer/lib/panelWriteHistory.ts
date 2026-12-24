export function recordHumanPanelWrite(workspaceId: string, panelId: string, action: string): void {
  window.electronAPI?.panelHumanWrite?.(workspaceId, panelId, action)
}
