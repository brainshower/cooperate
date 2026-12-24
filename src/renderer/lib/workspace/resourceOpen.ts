// A reused resource stays where it is; only its existing tab gets attention.
export function pulseResourcePanel(panelId: string): void {
  // Preview/outline updates can remount the tab. Wait for React to commit the
  // new layout before looking up the element that should carry the pulse.
  setTimeout(() => {
    for (const element of document.querySelectorAll<HTMLElement>('[data-dock-panel-id]')) {
      if (element.dataset.dockPanelId !== panelId) continue
      element.animate?.([
        { boxShadow: 'inset 0 0 0 0 transparent' },
        { boxShadow: 'inset 0 0 0 2px var(--color-focus, #82aaff)', backgroundColor: 'rgba(130, 170, 255, 0.28)' },
        { boxShadow: 'inset 0 0 0 0 transparent' },
      ], { duration: 1800, iterations: 2 })
    }
  }, 100)
}

type PageListener = (page: number) => void
const pageListeners = new Map<string, PageListener>()
const pendingPages = new Map<string, number>()
export function requestDocumentPage(panelId: string, page: number): void {
  const listener = pageListeners.get(panelId)
  if (listener) listener(page)
  else pendingPages.set(panelId, page)
}
export function subscribeDocumentPage(panelId: string, listener: PageListener): () => void {
  pageListeners.set(panelId, listener)
  const page = pendingPages.get(panelId)
  if (page !== undefined) { pendingPages.delete(panelId); listener(page) }
  return () => { if (pageListeners.get(panelId) === listener) pageListeners.delete(panelId) }
}
