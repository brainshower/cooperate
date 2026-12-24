export type BrowserZoomAction = 'zoomIn' | 'zoomOut' | 'zoomReset'
const handlers = new Map<string, (action: BrowserZoomAction) => void>()

export function registerBrowserZoom(panelId: string, handler: (action: BrowserZoomAction) => void): () => void {
  handlers.set(panelId, handler)
  return () => { if (handlers.get(panelId) === handler) handlers.delete(panelId) }
}

export function zoomBrowser(panelId: string, action: BrowserZoomAction): boolean {
  const handler = handlers.get(panelId)
  if (!handler) return false
  handler(action)
  return true
}
