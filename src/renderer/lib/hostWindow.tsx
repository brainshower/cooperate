// The window a piece of UI is drawn in. Usually the app window itself, but the
// Navigator renders the sidebar into its own child window from this one, so
// popovers, menus and window listeners there must use that window instead.
import { createContext, useContext } from 'react'

export interface HostWindow { win: Window; doc: Document }

export const HostWindowContext = createContext<HostWindow | null>(null)

const APP_WINDOW: HostWindow | null = typeof window === 'undefined' ? null : { win: window, doc: document }

export function useHostWindow(): HostWindow {
  return useContext(HostWindowContext) ?? APP_WINDOW!
}

/** Native menus must be attached to the window containing their controls. */
export function showHostContextMenu(win: Window, items: import('../../shared/electron-api').NativeContextMenuItem[]): Promise<string | null> {
  return win === window
    ? window.electronAPI.showContextMenu(items)
    : window.electronAPI.showContextMenu(items, 'navigator')
}
