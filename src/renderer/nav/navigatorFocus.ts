// Focus after pop-out and dock-back returns to the item that had it
// (Navigation Consolidation, Accessibility). An item is named by the data
// attribute that identifies it, so it can be found again in the other copy of
// the sidebar. Pop out and Dock back stand for each other.
const ITEM_ATTRIBUTES = [
  'data-chat-row', 'data-filepath', 'data-window-row', 'data-nav-section-toggle', 'data-nav-search',
  'data-nav-workspace-id', 'data-nav-workspaces-toggle', 'data-nav-open-workspace',
  'data-nav-new-chat', 'data-nav-sections-menu', 'data-nav-settings-menu',
] as const
const SWAPS: Record<string, string> = {
  'data-nav-pop-out': 'data-nav-dock-back',
  'data-nav-dock-back': 'data-nav-pop-out',
  'data-nav-strip-dock-back': 'data-nav-pop-out',
}

const quote = (value: string) => value.replace(/["\\]/g, '\\$&')

/** A selector that finds `focused` (or the sidebar item it's inside) in the
 *  other copy of the sidebar, or null when it isn't a sidebar item. */
export function sidebarFocusSelector(focused: Element | null | undefined): string | null {
  if (!focused) return null
  for (const [from, to] of Object.entries(SWAPS)) if (focused.closest(`[${from}]`)) return `[${to}]`
  for (const attr of ITEM_ATTRIBUTES) {
    const item = focused.closest(`[${attr}]`)
    if (!item) continue
    const value = item.getAttribute(attr)
    return value ? `[${attr}="${quote(value)}"]` : `[${attr}]`
  }
  return null
}
