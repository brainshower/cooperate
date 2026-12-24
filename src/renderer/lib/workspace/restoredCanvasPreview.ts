import { collectPanelIds } from '../../../shared/collectPanelIds'
import type { CanvasNodeState, PanelState } from '../../../shared/types'

/** Apply the reading default only to editor panels actually placed on a canvas. */
export function previewRestoredCanvasPanels(
  panels: Record<string, PanelState>,
  canvases: Iterable<Record<string, CanvasNodeState>>,
): Record<string, PanelState> {
  const ids = new Set<string>()
  for (const nodes of canvases) {
    for (const node of Object.values(nodes)) collectPanelIds(node.dockLayout, ids)
  }
  const restored = { ...panels }
  for (const id of ids) {
    const panel = restored[id]
    if (panel?.type === 'editor' && panel.filePath && /\.mdx?$/i.test(panel.filePath)) {
      restored[id] = { ...panel, markdownPreview: true }
    }
  }
  return restored
}
