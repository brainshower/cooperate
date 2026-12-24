import type { Rect } from '../../../shared/types'
import { rectsOverlap } from '../../canvas/layoutEngine'
import type { CanvasStore } from '../../stores/canvasStore'
import { boundsOf, focusFraming } from '../../stores/canvas/focusFraming'

export function frameCanvasNodeIfOutsideView(canvas: CanvasStore, nodeId: string, originPanelId?: string): void {
  const node = canvas.nodes[nodeId]
  const { containerSize, zoomLevel, viewToCanvas } = canvas
  if (!node || containerSize.width <= 0 || containerSize.height <= 0) return
  const start = viewToCanvas({ x: 0, y: 0 })
  const end = viewToCanvas({ x: containerSize.width, y: containerSize.height })
  if (node.origin.x >= start.x && node.origin.y >= start.y &&
    node.origin.x + node.size.width <= end.x && node.origin.y + node.size.height <= end.y) return

  const viewport: Rect = { origin: start, size: { width: end.x - start.x, height: end.y - start.y } }
  const sourceId = originPanelId ? canvas.nodeForPanel(originPanelId) : null
  const source = sourceId && canvas.nodes[sourceId]
  const visible = Object.values(canvas.nodes).filter(other => other.id !== nodeId && rectsOverlap(other, viewport))
  const distance = (other: Rect) => Math.hypot(other.origin.x - node.origin.x, other.origin.y - node.origin.y)
  const neighbor = source && source.id !== nodeId
    ? source
    : visible.reduce<Rect | null>((nearest, other) => !nearest || distance(other) < distance(nearest) ? other : nearest, null)
  const frame = neighbor ? boundsOf([node, neighbor])! : node
  const view = focusFraming(frame, containerSize)
  const target = frame.size.width * view.zoom > containerSize.width || frame.size.height * view.zoom > containerSize.height
    ? node
    : frame
  const zoom = Math.min(zoomLevel, focusFraming(target, containerSize).zoom)
  canvas.animateCameraTo({
    zoom,
    offset: {
      x: containerSize.width / 2 - (target.origin.x + target.size.width / 2) * zoom,
      y: containerSize.height / 2 - (target.origin.y + target.size.height / 2) * zoom,
    },
  })
}
