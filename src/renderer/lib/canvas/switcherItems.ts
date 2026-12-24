// =============================================================================
// switcherItems — the Ctrl+Tab switcher's item model (Phase 13 REQ-015,
// REQ-016, Requirements §7.1).
//
// An item is one tab on the canvas in view: a panel in a window's live dock
// layout (a dock tab or a split pane). Outline
// and pinned Context Capture panels are never items; their windows still draw
// on the map. The builder is pure so ordering is table-tested; the display
// data per item lives in switcherRows.ts.
// =============================================================================

import type { CanvasNodeId, CanvasNodeState, DockLayoutNode, PanelState } from '../../../shared/types'

/** Keyed by panel identity so tab movement keeps its place in the MRU. */
export type SwitcherItemKey = string

export interface SwitcherItem {
  key: SwitcherItemKey
  kind: 'panel'
  panelId: string
  nodeId: CanvasNodeId
  stackId: string
  indexInStack: number
}

export const panelItemKey = (panelId: string): SwitcherItemKey => `p:${panelId}`

const NEVER_ITEMS = new Set<PanelState['type']>(['outline', 'contextReadout'])

/** Items of one window in strip order: depth-first over the layout, `panelIds`
 *  order within a stack. */
function windowItems(
  node: CanvasNodeState,
  layout: DockLayoutNode | null,
  panels: Record<string, PanelState>,
): SwitcherItem[] {
  const out: SwitcherItem[] = []
  const walk = (tree: DockLayoutNode | null): void => {
    if (!tree) return
    if (tree.type === 'split') {
      for (const child of tree.children) walk(child)
      return
    }
    tree.panelIds.forEach((panelId, indexInStack) => {
      const panel = panels[panelId]
      if (!panel || NEVER_ITEMS.has(panel.type)) return
      const base = { panelId, nodeId: node.id, stackId: tree.id, indexInStack }
      out.push({ ...base, key: panelItemKey(panelId), kind: 'panel' })
    })
  }
  walk(layout)
  return out
}

export interface BuildSwitcherItemsInput {
  /** The windows of the canvas in view; zOrder orders the unvisited tail. */
  nodes: Record<CanvasNodeId, CanvasNodeState>
  /** The LIVE dock layout of a window (getNodeDockLayout), never node.dockLayout. */
  liveLayout: (nodeId: CanvasNodeId) => DockLayoutNode | null
  panels: Record<string, PanelState>
  /** The canvas's MRU keys, most recent first. */
  mru: SwitcherItemKey[]
}

/** Pure: the switcher's list for one canvas, in REQ-016 order — MRU items
 *  first (most recent first), then every other item by window zOrder
 *  descending and strip order within the window. */
export function buildSwitcherItems(input: BuildSwitcherItemsInput): SwitcherItem[] {
  const byKey = new Map<SwitcherItemKey, SwitcherItem>()
  const windows = Object.values(input.nodes).sort((a, b) => b.zOrder - a.zOrder)
  const unvisited: SwitcherItem[] = []
  for (const node of windows) {
    for (const item of windowItems(node, input.liveLayout(node.id), input.panels)) {
      if (byKey.has(item.key)) continue
      byKey.set(item.key, item)
      unvisited.push(item)
    }
  }
  const visited: SwitcherItem[] = []
  const visitedKeys = new Set<SwitcherItemKey>()
  for (const key of input.mru) {
    const item = byKey.get(key)
    if (!item || visitedKeys.has(key)) continue
    visitedKeys.add(key)
    visited.push(item)
  }
  return [...visited, ...unvisited.filter((item) => !visitedKeys.has(item.key))]
}
