// =============================================================================
// A panel's own menu, shown by its tab. A panel that acts on a thing of its own
// (an artifact, an extension's item) reports that thing's actions here. The
// tab strip shows them behind a ⋯ button while the panel is the active tab,
// and puts them first in the tab's right-click menu. The panel needs no header
// row of its own just to hold one button, so its title reads once, on its tab.
//
// Panels report; the host decides where the menu goes. Keyed by panel id, so
// a tab that isn't active (but still mounted) offers its items too.
// =============================================================================

import { useEffect, useRef } from 'react'
import { create } from 'zustand'
import type { NativeContextMenuItem } from '../../shared/electron-api'

export interface PanelMenu {
  /** The items, built when the menu opens. [] hides the ⋯ button's menu. The
   *  tab uses an item with id `rename` as its own Rename, so the tab menu
   *  shows only one. */
  items(): NativeContextMenuItem[]
  /** Runs the item picked. */
  run(id: string): void | Promise<void>
}

interface PanelMenuStore {
  menus: Record<string, PanelMenu>
}

export const usePanelMenus = create<PanelMenuStore>(() => ({ menus: {} }))

export function panelMenu(panelId: string): PanelMenu | undefined {
  return usePanelMenus.getState().menus[panelId]
}

/** True while the panel offers a menu. */
export function useHasPanelMenu(panelId: string | undefined): boolean {
  return usePanelMenus(state => !!panelId && !!state.menus[panelId])
}

/** Offers `menu` for the panel while it is not null. The latest `menu` is the
 *  one used, so it may close over the panel's current state. */
export function usePanelMenu(panelId: string, menu: PanelMenu | null): void {
  const latest = useRef(menu)
  latest.current = menu
  const offered = !!menu
  useEffect(() => {
    if (!offered) return
    const handle: PanelMenu = {
      items: () => latest.current?.items() ?? [],
      run: id => latest.current?.run(id),
    }
    usePanelMenus.setState(state => ({ menus: { ...state.menus, [panelId]: handle } }))
    return () => usePanelMenus.setState(state => {
      if (state.menus[panelId] !== handle) return state
      const { [panelId]: _gone, ...rest } = state.menus
      return { menus: rest }
    })
  }, [panelId, offered])
}

/** Shows the panel's menu and runs what is picked. Resolves once that is done. */
export async function showPanelMenu(panelId: string): Promise<void> {
  const menu = panelMenu(panelId)
  const items = menu?.items() ?? []
  if (!menu || !items.length || !window.electronAPI) return
  const chosen = await window.electronAPI.showContextMenu(items)
  if (chosen) await menu.run(chosen)
}

const PREFIX = 'panel:'

/** The panel's items for the tab's right-click menu, their ids prefixed so
 *  they can't clash with the tab's own. */
export function panelMenuItemsForTab(panelId: string): NativeContextMenuItem[] {
  const prefix = (item: NativeContextMenuItem): NativeContextMenuItem =>
    item.id ? { ...item, id: PREFIX + item.id } : item
  return (panelMenu(panelId)?.items() ?? []).map(prefix)
}

/** The panel item a tab-menu id names, or null for one of the tab's own. */
export function panelItemFromTab(id: string): string | null {
  return id.startsWith(PREFIX) ? id.slice(PREFIX.length) : null
}
