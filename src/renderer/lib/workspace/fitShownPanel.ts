import { resolvePanelLocation } from './canvasAccess'
import { peekCanvasStoreForPanel } from '../../stores/canvasStore'
import { focusFraming } from '../../stores/canvas/focusFraming'

/** Fit an oversized canvas window into view for an explicit show request. */
export function fitShownPanel(workspaceId: string, panelId: string): void {
  const location = resolvePanelLocation(workspaceId, panelId)
  if (location?.kind !== 'canvas') return
  const store = peekCanvasStoreForPanel(location.canvasPanelId)?.getState()
  if (!store || !store.containerSize.width || !store.containerSize.height) return
  const nodeId = store.nodeForPanel(panelId)
  const node = nodeId ? store.nodes[nodeId] : undefined
  if (!node) return
  const frame = focusFraming({ origin: node.origin, size: node.size }, store.containerSize)
  if (frame.zoom < store.zoomLevel) store.setZoomAndOffset(frame.zoom, frame.offset)
}
