// =============================================================================
// clickBehind — what a click on the canvas behind the switcher card means
// (Phase 13 REQ-021.5–7, Build Spec C-1). Pure over the elements under the
// pointer and the current items, so it is table-tested.
//
//   a dock tab title     → commit to that tab's item
//   a window body        → commit to the window's most-recently-used item
//                          (its first item in the current list order)
//   a window with no items (outline-only, readout) → close and activate it,
//                          no zoom
//   empty canvas         → nothing; the switcher stays open
// =============================================================================

import type { SwitcherItem } from '../../lib/canvas/switcherItems'

export type ClickBehindResolution =
  | { kind: 'commit'; index: number }
  | { kind: 'activate'; nodeId: string }
  | { kind: 'none' }

/** `elements` is document.elementsFromPoint order (topmost first), excluding
 *  the overlay's own elements. */
export function resolveClickBehind(elements: ReadonlyArray<Element>, items: ReadonlyArray<SwitcherItem>): ClickBehindResolution {
  let nodeId: string | null = null
  let tabPanelId: string | null = null
  for (const element of elements) {
    if (!tabPanelId) {
      const tab = element.closest('[data-dock-panel-id], [data-tab-panel-id]')
      if (tab) tabPanelId = tab.getAttribute('data-dock-panel-id') ?? tab.getAttribute('data-tab-panel-id')
    }
    const node = element.closest('[data-node-id]')
    if (node) { nodeId = node.getAttribute('data-node-id'); break }
  }
  if (!nodeId) return { kind: 'none' }
  if (tabPanelId) {
    const index = items.findIndex((item) => item.nodeId === nodeId && item.panelId === tabPanelId)
    if (index >= 0) return { kind: 'commit', index }
  }
  const first = items.findIndex((item) => item.nodeId === nodeId)
  if (first >= 0) return { kind: 'commit', index: first }
  return { kind: 'activate', nodeId }
}
