// Draws the sidebar in the Navigator window while this main window hosts it.
// Main decides which main window hosts; closing the window docks it back.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { HostWindowContext, type HostWindow } from '../lib/hostWindow'
import { useT } from '../i18n'
import { NavSidebar } from './NavSidebar'
import { openNavigatorWindow, type OpenedNavigator } from './navigatorWindow'
import { useNavigatorStore } from './navigatorStore'
import { forwardShortcutKeys } from './navigatorKeys'

/** `ready`: the main window has finished starting; the Navigator opens after it. */
export function NavigatorHost({ ready = true }: { ready?: boolean }) {
  const t = useT()
  const host = useNavigatorStore(s => s.host)
  const generation = ready ? host?.generation : undefined
  const title = useRef('')
  title.current = t('workspace:sidebar.nav.navigatorTitle')
  const [opened, setOpened] = useState<{ generation: number; nav: OpenedNavigator; context: HostWindow } | null>(null)

  useEffect(() => { return useNavigatorStore.getState().init() }, [])

  useEffect(() => {
    if (generation === undefined) return
    const nav = openNavigatorWindow(generation, title.current)
    if (!nav) { window.electronAPI.navigatorViewReady(generation, false); return }
    setOpened({ generation, nav, context: { win: nav.win, doc: nav.win.document } })
    const stopKeys = forwardShortcutKeys(nav.win, document)
    return () => {
      stopKeys()
      nav.dispose()
      setOpened(null)
    }
  }, [generation])

  useLayoutEffect(() => {
    if (opened && opened.generation === generation) window.electronAPI.navigatorViewReady(opened.generation, true)
  }, [opened, generation])

  if (!opened) return null
  return createPortal(
    <HostWindowContext.Provider value={opened.context}>
      <NavSidebar mode="navigator" />
    </HostWindowContext.Provider>,
    opened.nav.root,
  )
}
