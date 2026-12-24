import { ipcMain, screen } from 'electron'
import { windowFromEvent, closeWindowsForWorkspace, getMainWindowForWorkspace, getWindowWorkspaceId, sendToWindow } from '../windowRegistry'
import type { WorkspaceSearchPinMainRequest, WorkspaceSearchPinRequest } from '../../shared/workspaceSearch'
import { getWorkspaceInfo } from '../workspaceManager'
import { isLocatorUnderRoot } from '../../shared/runtimeLocator'
import { anyWindowFullscreen } from '../windows/fullscreen'
import { moveZoomPointer } from '../canvas/zoomPointer'
import { setWindowSwitcherLabel } from '../windows/windowSwitcher'
import {
  WINDOW_SET_TITLE,
  WINDOW_MINIMIZE,
  WINDOW_TOGGLE_MAXIMIZE,
  BROWSER_SHORTCUT,
  WINDOW_TOGGLE_FULLSCREEN,
  WINDOW_FORCE_RELOAD,
  WINDOW_CLOSE,
  WINDOW_IS_MAXIMIZED,
  WINDOW_CURSOR_POSITION,
  WINDOW_MOVE_ZOOM_POINTER,
  WINDOW_FULLSCREEN_STATE,
  WINDOW_CLOSE_FOR_WORKSPACE,
  RUN_ACTION_IN_MAIN,
  MENU_TRIGGER_ACTION,
  FILE_REVEAL_IN_MAIN,
  FILE_REVEAL_FROM_DOCK,
  WORKSPACE_SEARCH_PIN_TO_MAIN,
  WORKSPACE_SEARCH_PIN_FROM_DOCK,
} from '../../shared/ipc-channels'

/** The fields of a pin request main forwards from a dock window to the main
 *  window. The submitted session — mode and filters — travels with the query
 *  and results, so a text-mode search pinned from a dock window renders and
 *  reports text mode (REQ-020 AC2/AC3, GAP-029). Only the known fields are
 *  copied, and only when the renderer sent them. */
const PIN_REQUEST_FIELDS = ['results', 'mode', 'includes', 'excludes', 'isRegex', 'matchCase', 'wholeWord', 'respectIgnore', 'kinds', 'extensions', 'includeArchived'] as const

export function forwardedPinRequest(workspaceId: string, request: WorkspaceSearchPinRequest): WorkspaceSearchPinMainRequest {
  const forwarded: Partial<WorkspaceSearchPinRequest> = {}
  for (const field of PIN_REQUEST_FIELDS) {
    const value = request[field]
    if (value !== undefined) Object.assign(forwarded, { [field]: value })
  }
  return { workspaceId, query: request.query, ...forwarded }
}

export function registerWindowControlHandlers(): void {
  // Renderer-driven title sync — used so each native macOS tab shows the
  // active workspace name instead of the generic app title.
  ipcMain.handle(WINDOW_SET_TITLE, async (event, title: string, workspace?: unknown) => {
    const win = windowFromEvent(event)
    if (!win) return
    if (typeof title === 'string' && title.length > 0) {
      win.setTitle(title)
      if (event.senderFrame === event.sender.mainFrame) setWindowSwitcherLabel(win.id, workspace)
    }
  })

  // Custom window controls (frameless Windows/Linux chrome). Per-window: resolve
  // the calling window from the IPC sender so a panel/dock window controls itself.
  ipcMain.handle(WINDOW_MINIMIZE, (event) => {
    windowFromEvent(event)?.minimize()
  })
  ipcMain.handle(WINDOW_TOGGLE_MAXIMIZE, (event) => {
    const win = windowFromEvent(event)
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.handle(WINDOW_TOGGLE_FULLSCREEN, (event) => {
    const win = windowFromEvent(event)
    if (win?.webContents === event.sender) win.setFullScreen(!win.isFullScreen())
  })
  ipcMain.handle(WINDOW_FORCE_RELOAD, (event) => {
    if (windowFromEvent(event)?.webContents === event.sender) event.sender.reloadIgnoringCache()
  })
  ipcMain.handle(BROWSER_SHORTCUT, (event, action: string) => {
    if (windowFromEvent(event)?.webContents !== event.sender) return
    if (['reload','reloadHard','back','forward','focusUrl'].includes(action)) event.sender.send(BROWSER_SHORTCUT, action)
  })
  ipcMain.handle(WINDOW_CLOSE, (event) => {
    windowFromEvent(event)?.close()
  })
  ipcMain.handle(WINDOW_CURSOR_POSITION, (event) => {
    const win = windowFromEvent(event)
    if (!win || win.webContents !== event.sender) return null
    const bounds = win.getContentBounds()
    const cursor = screen.getCursorScreenPoint()
    const x = cursor.x - bounds.x
    const y = cursor.y - bounds.y
    if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) return null
    const scale = win.webContents.getZoomFactor()
    return { x: x / scale, y: y / scale }
  })
  ipcMain.handle(WINDOW_MOVE_ZOOM_POINTER, (event, previous: unknown, next: unknown) => {
    const win = windowFromEvent(event)
    if (!win || win.webContents !== event.sender || event.senderFrame !== win.webContents.mainFrame) return null
    return moveZoomPointer(win, previous, next)
  })

  // Close every detached (dock) window belonging to a workspace — used by the
  // renderer when a workspace is reloaded so its detached windows are discarded.
  ipcMain.handle(WINDOW_CLOSE_FOR_WORKSPACE, async (_e, workspaceId: string) => {
    closeWindowsForWorkspace(workspaceId)
  })

  // Forward a workspace-level action invoked from a detached window to the main
  // window, which owns the real workspace + session. Without this, "reload
  // workspace" run from a detached window operates on that window's stub store
  // and destroys the window instead of reloading the project.
  ipcMain.handle(RUN_ACTION_IN_MAIN, async (event, action: string) => {
    const source = windowFromEvent(event)
    const main = getMainWindowForWorkspace(source && getWindowWorkspaceId(source.id))
    if (main) sendToWindow(main.id, MENU_TRIGGER_ACTION, action)
  })
  ipcMain.handle(WORKSPACE_SEARCH_PIN_TO_MAIN, async (event, request: WorkspaceSearchPinRequest) => {
    const source = windowFromEvent(event)
    const workspaceId = source ? getWindowWorkspaceId(source.id) : undefined
    const main = getMainWindowForWorkspace(workspaceId)
    if (!workspaceId || !main) return
    sendToWindow(main.id, WORKSPACE_SEARCH_PIN_FROM_DOCK, forwardedPinRequest(workspaceId, request))
  })
  ipcMain.handle(FILE_REVEAL_IN_MAIN, (event, locator: string) => {
    const source = windowFromEvent(event)
    const workspaceId = source && getWindowWorkspaceId(source.id)
    const main = getMainWindowForWorkspace(workspaceId)
    if (!workspaceId || !main || typeof locator !== 'string') return
    if (!isLocatorUnderRoot(locator, getWorkspaceInfo(workspaceId)?.rootPath)) return
    if (main.isMinimized()) main.restore()
    main.focus()
    sendToWindow(main.id, FILE_REVEAL_FROM_DOCK, workspaceId, locator)
  })
  ipcMain.on(WINDOW_IS_MAXIMIZED, (event) => {
    event.returnValue = windowFromEvent(event)?.isMaximized() ?? false
  })

  // Synchronous fullscreen getter — renderers hit this on every drag
  // mousemove to decide whether to enter dock-drag / cross-window mode.
  // sendSync is fine at ~60 Hz and guarantees no stale state.
  ipcMain.on(WINDOW_FULLSCREEN_STATE, (event) => {
    event.returnValue = anyWindowFullscreen()
  })
}
