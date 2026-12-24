import { englishT } from '../../shared/i18n'
import { BrowserWindow, ipcMain } from 'electron'
import { validPanelRevealTarget } from '../../shared/panelRevealTarget'
import {
  sendToWindow,
  setDockWindowState,
  listDockWindows,
  windowFromEvent,
} from '../windowRegistry'
import { revealWindowPanel, closeWindowPanel, reloadWindowPanel, getWindowPanels } from '../windowPanels'
import { getInterruptStore } from '../interrupts/ipcInterrupts'
import { collectTopLevelPanelIds } from '../windows/dockState'
import { revealWindow } from '../windows/reveal'
import type {
  CateWindowParams,
  DetachedDockWindowSnapshot,
  DockWindowInitPayload,
  DockWindowSyncState,
} from '../../shared/types'
import {
  DOCK_WINDOW_INIT,
  DOCK_WINDOW_SYNC_STATE,
  DOCK_WINDOWS_LIST,
  DOCK_WINDOW_RESTORE,
  FOCUS_WINDOW_PANEL,
  CLOSE_WINDOW_PANEL,
  RELOAD_WINDOW_PANEL,
  NOTIFY_ACTION,
} from '../../shared/ipc-channels'
import { windowLoading } from '../windowLoading'

interface DockWindowDeps {
  createWindow: (params?: CateWindowParams) => BrowserWindow
}

export function registerDockWindowHandlers({ createWindow }: DockWindowDeps): void {
  // Dock window state sync (renderer -> main for session persistence)
  ipcMain.handle(DOCK_WINDOW_SYNC_STATE, async (event, state: unknown) => {
    const win = windowFromEvent(event)
    if (!win) return
    setDockWindowState(win.id, state as DockWindowSyncState)
  })

  // List all dock windows with state and bounds
  ipcMain.handle(DOCK_WINDOWS_LIST, async () => {
    return listDockWindows()
  })

  // Reveal a panel that lives in another window: find its owner, focus that
  // window, and ask it to bring the panel forward within itself.
  ipcMain.handle(FOCUS_WINDOW_PANEL, async (_event, panelId: string, interruptId?: unknown, chatId?: unknown, target?: unknown) => {
    if (chatId !== undefined && typeof chatId !== 'string') throw new Error(englishT('main:dockReveal.invalidChat'))
    if (target !== undefined && !validPanelRevealTarget(target)) throw new Error(englishT('main:dockReveal.invalidPanel'))
    let action: { type: 'revealInterrupt'; interruptId: string } | undefined
    if (interruptId !== undefined) {
      if (typeof interruptId !== 'string') throw new Error(englishT('main:dockReveal.invalidInterrupt'))
      const record = getInterruptStore().get(interruptId)
      const target = record?.surfaceId ?? record?.askerPanelId
      const owner = getWindowPanels().find(panel => panel.panelId === panelId)
      if (!record || record.state !== 'pending' || target !== panelId
        || owner?.workspaceId !== record.workspaceId) throw new Error(englishT('main:dockReveal.invalidInterrupt'))
      action = { type: 'revealInterrupt', interruptId }
    }
    const owner = getWindowPanels().find(panel => panel.panelId === panelId)
    const revealed = revealWindowPanel(panelId, chatId as string | undefined, target as import('../../shared/panelRevealTarget').PanelRevealTarget | undefined)
    if (revealed && owner && action) sendToWindow(owner.ownerWindowId, NOTIFY_ACTION, action)
    return revealed
  })

  // Close a panel that lives in another window: route the request to its owner,
  // which runs its own dirty/running confirmation gates before closing.
  ipcMain.handle(CLOSE_WINDOW_PANEL, async (_event, panelId: string) => {
    closeWindowPanel(panelId)
  })

  ipcMain.handle(RELOAD_WINDOW_PANEL, async (_event, panelId: string) => {
    reloadWindowPanel(panelId)
  })

  // Session restore of a detached dock window — rebuilds the FULL window (every
  // top-level tab + their terminal-replay / canvas-children hydration) from its
  // persisted snapshot, rather than synthesizing a single tab via DRAG_DETACH.
  // PTYs are dead on restore (terminals replay scrollback), so no terminal
  // buffering is needed and bounds come straight from the snapshot.
  ipcMain.handle(DOCK_WINDOW_RESTORE, async (
    _event,
    payload: DetachedDockWindowSnapshot & { initPayload: DockWindowInitPayload },
  ) => {
    const { initPayload, bounds, workspaceId } = payload
    const topLevelIds = collectTopLevelPanelIds(initPayload.dockState)
    const firstId = topLevelIds[0]
    if (!firstId) return null
    const firstPanel = initPayload.panels[firstId]
    if (!firstPanel) return null

    const newWin = createWindow({
      type: 'dock',
      workspaceId: workspaceId || undefined,
    })

    windowLoading.opening(newWin.webContents)
    if (bounds) newWin.setBounds(bounds)
    // Autosave can run before the restored renderer sends its first snapshot.
    setDockWindowState(newWin.id, {
      dockState: payload.dockState,
      panels: initPayload.panels,
      terminalCwds: payload.terminalCwds,
      canvasStates: payload.canvasStates,
    })

    newWin.webContents.once('did-finish-load', () => {
      sendToWindow(newWin.id, DOCK_WINDOW_INIT, initPayload)
      revealWindow(newWin, { focus: false })
    })

    return newWin.id
  })
}
