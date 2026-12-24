import type { CanvasNodeState, DetachedDockWindowSnapshot, DockLayoutNode, PanelState, SessionSnapshot } from '../../../shared/types'
import { removePanelFromTree } from '../../stores/dockTreeUtils'

// Older workspaces saved each outline as a panel. Its placement can be
// anywhere, including a separate canvas node or another dock zone.
export function migrateEditorOutlines<T extends SessionSnapshot | DetachedDockWindowSnapshot>(snapshot: T, otherPanels: PanelState[] = []): T {
  const outlines = Object.values(snapshot.panels ?? {}).filter(panel => panel.type === 'outline')
  const bindings = new Set([...outlines, ...otherPanels].flatMap(panel =>
    panel.type === 'outline' && panel.sourceEditorPanelId ? [panel.sourceEditorPanelId] : []))
  if (!outlines.length && ![...bindings].some(id => snapshot.panels?.[id])) return snapshot

  const result = structuredClone(snapshot)
  const panels = result.panels!
  for (const id of bindings) {
    const editor = panels[id]
    if (editor?.type === 'editor') editor.outlineOpen = true
  }
  for (const outline of outlines) delete panels[outline.id]
  function clean(layout: DockLayoutNode | null) {
    for (const outline of outlines) {
      if (layout) layout = removePanelFromTree(layout, outline.id)
    }
    return layout
  }
  function cleanNodes(nodes: Record<string, CanvasNodeState>) {
    for (const [id, node] of Object.entries(nodes)) {
      const layout = clean(node.dockLayout)
      if (layout) node.dockLayout = layout
      else delete nodes[id]
    }
  }
  if (result.dockState) {
    for (const zone of Object.values(result.dockState.zones)) {
      if (!zone.layout) continue
      zone.layout = clean(zone.layout)
      if (!zone.layout && zone.position !== 'center') zone.visible = false
    }
  }
  if ('canvasStates' in result) {
    for (const canvas of Object.values(result.canvasStates ?? {})) cleanNodes(canvas.nodes)
  } else {
    for (const canvas of Object.values(result.canvases ?? {})) cleanNodes(canvas.canvasNodes)
  }
  return result
}
