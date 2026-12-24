import { resolvePanelLocation } from './canvasAccess'
import { peekCanvasStoreForPanel } from '../../stores/canvasStore'

/** Center a rendered item, enlarging it enough to read while retaining context. */
export function frameShownItem(workspaceId: string, panelId: string, element: HTMLElement): void {
  frameShownRect(workspaceId, panelId, element, element.getBoundingClientRect())
}

/** `bounds` is in this renderer's viewport pixels, after the guest has scrolled. */
export function frameShownRect(workspaceId: string, panelId: string, element: HTMLElement, bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>): void {
  const location = resolvePanelLocation(workspaceId, panelId)
  if (location?.kind !== 'canvas') return
  const canvas = element.closest<HTMLElement>('[data-canvas-container]')
  const store = peekCanvasStoreForPanel(location.canvasPanelId)?.getState()
  if (!canvas || !store || canvas.dataset.canvasPanelId !== location.canvasPanelId) return
  const view = canvas.getBoundingClientRect()
  const current = store.zoomLevel
  if (!bounds.width || !bounds.height || !view.width || !view.height || !current) return
  const width = bounds.width / current, height = bounds.height / current
  const zoom = Math.max(current, Math.min(1.25, view.width * 0.4 / width, view.height * 0.4 / height))
  const centerX = (bounds.left + bounds.width / 2 - view.left - store.viewportOffset.x) / current
  const centerY = (bounds.top + bounds.height / 2 - view.top - store.viewportOffset.y) / current
  store.setZoomAndOffset(zoom, { x: view.width / 2 - centerX * zoom, y: view.height / 2 - centerY * zoom })
}

/** Repeatable temporary attention marker; never modifies saved item data. */
export function pulseShownItem(element: HTMLElement): void {
  element.removeAttribute('data-show-target-pulse')
  // Restart the CSS animation even when the same item is requested twice.
  void element.offsetWidth
  element.setAttribute('data-show-target-pulse', '')
  const token = Symbol()
  pulseTokens.set(element, token)
  setTimeout(() => { if (pulseTokens.get(element) === token) { element.removeAttribute('data-show-target-pulse'); pulseTokens.delete(element) } }, 6000)
}
const pulseTokens = new WeakMap<HTMLElement, symbol>()
