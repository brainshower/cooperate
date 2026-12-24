// Own the native Navigator window for the entire pop-out session. Each
// following renderer supplies a same-origin child document inside it.
import { app, BrowserWindow, ipcMain, screen, WebContentsView, type BrowserWindowConstructorOptions, type WebContents, type WindowOpenHandlerResponse } from 'electron'
import { t } from '../../shared/i18n'
import {
  DEFAULT_NAVIGATOR_STATE, NAVIGATOR_DEFAULT_SIZE, NAVIGATOR_MIN_SIZE, NAVIGATOR_WINDOW_URL,
  navigatorGeneration, normalizeNavigatorState, restorableBounds, type NavigatorState,
} from '../../shared/navigator'
import {
  NAVIGATOR_HOST, NAVIGATOR_HOST_GET, NAVIGATOR_SET_FOLLOW, NAVIGATOR_SET_POPPED_OUT,
  NAVIGATOR_STATUS, NAVIGATOR_STATUS_GET, NAVIGATOR_VIEW_READY, NAVIGATOR_SELECT_WORKSPACE, WORKSPACE_SELECT,
} from '../../shared/ipc-channels'
import { createJsonStateFile } from '../jsonStateFile'
import {
  getActiveMainWindow, getWindowType, listWindows, onMainWindowFocused, onWindowRegistered,
  registerWindow, sendToWindow, setWindowOwner, windowFromEvent,
} from '../windowRegistry'
import { revealWindow, IS_E2E } from './reveal'
import { NavigatorController, type NavigatorViewRequest } from './navigatorController'
import { adoptPdfPagesWindow, pdfPagesOpenDecision } from './pdfPagesWindow'
import { holdOpenerAwake } from './openerAwake'
import { panelIdFromFrameName } from '../../shared/pdfPages'
import { handleWindowSwitcherInput } from './windowSwitcher'
import { whileRestoring } from './windowRestored'
import { traceWorkspaceWindow } from '../workspaceWindowTrace'

type OpenDetails = { url: string; frameName: string }
// Electron passes the newly created child WebContents to createWindow, but its
// generated constructor types omit that property.
type ChildWindowOptions = BrowserWindowConstructorOptions & { webContents?: WebContents }

export function navigatorOpenGeneration(openerType: string | undefined, details: OpenDetails): number | undefined {
  return openerType === 'main' && details.url === 'about:blank' ? navigatorGeneration(details.frameName) : undefined
}

export function navigatorWindowOptions(isMac: boolean): BrowserWindowConstructorOptions {
  return {
    ...NAVIGATOR_DEFAULT_SIZE,
    show: false,
    title: t('workspace:sidebar.nav.navigatorTitle'),
    minWidth: NAVIGATOR_MIN_SIZE.width,
    minHeight: NAVIGATOR_MIN_SIZE.height,
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 12, y: 11 } : undefined,
  }
}

interface HostedView {
  view: WebContentsView
  contents: WebContents
  releaseOpener: () => void
}

let controller: NavigatorController | undefined
let nativeWindow: BrowserWindow | undefined
let revealed = false
let displayedGeneration: number | undefined
const views = new Map<number, HostedView>()

/** Let trusted app renderers open only their requested sidebar and PDF page windows. */
export function installAppWindowOpenHandler(contents: WebContents): void {
  contents.setWindowOpenHandler((details): WindowOpenHandlerResponse => {
    const opener = BrowserWindow.fromWebContents(contents)
    const openerType = opener ? getWindowType(opener.id) : undefined
    if (panelIdFromFrameName(details.frameName)) return pdfPagesOpenDecision(openerType, details, process.platform === 'darwin')
    const generation = navigatorOpenGeneration(openerType, details)
    if (!opener || opener.webContents !== contents || generation === undefined
      || !controller?.isPending(opener.id, generation) || views.has(generation)) return { action: 'deny' }
    return {
      action: 'allow',
      outlivesOpener: false,
      createWindow: options => createNavigatorView(opener, generation, options),
    }
  })
  contents.on('did-create-window', (child, details) => {
    if (!panelIdFromFrameName(details.frameName)) return
    const opener = BrowserWindow.fromWebContents(contents)
    if (opener) adoptPdfPagesWindow(child, opener, details.frameName)
    else child.destroy()
  })
}

function displays() {
  return screen.getAllDisplays().map(({ id, workArea }) => ({ id, workArea }))
}

function resizeView(win: BrowserWindow, view: WebContentsView): void {
  const [width, height] = win.getContentSize()
  view.setBounds({ x: 0, y: 0, width, height })
}

function getOrCreateNavigatorWindow(): BrowserWindow {
  if (nativeWindow) return nativeWindow
  const state = controller?.getState()
  const bounds = state && restorableBounds(state, displays())
  const win = new BrowserWindow({ ...navigatorWindowOptions(process.platform === 'darwin'), ...bounds })
  nativeWindow = win
  revealed = false
  registerWindow(win, 'navigator')
  void win.loadURL(NAVIGATOR_WINDOW_URL).catch(() => {})
  let boundsTimer: ReturnType<typeof setTimeout> | undefined
  const saveBounds = () => {
    clearTimeout(boundsTimer)
    // A display removal can move the window before the display-removed event.
    // Keep the last saved display until that event has had a chance to dock it.
    boundsTimer = setTimeout(() => {
      const bounds = win.getBounds()
      controller?.boundsChanged(bounds, screen.getDisplayMatching(bounds).id)
    }, 300)
  }
  win.on('move', saveBounds)
  win.on('resize', () => {
    for (const { view } of views.values()) resizeView(win, view)
    saveBounds()
  })
  win.once('closed', () => {
    clearTimeout(boundsTimer)
    nativeWindow = undefined
    for (const generation of views.keys()) discardView(generation)
    controller?.windowClosed()
  })
  return win
}

function createNavigatorView(opener: BrowserWindow, generation: number, options: ChildWindowOptions): WebContents {
  const view = new WebContentsView({ webContents: options.webContents, webPreferences: options.webPreferences })
  const contents = view.webContents
  if (!controller?.isPending(opener.id, generation) || views.has(generation)) {
    queueMicrotask(() => { if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false }) })
    return contents
  }
  const win = getOrCreateNavigatorWindow()
  view.setVisible(false)
  win.contentView.addChildView(view)
  resizeView(win, view)
  views.set(generation, { view, contents, releaseOpener: holdOpenerAwake(opener) })
  contents.on('before-input-event', (event, input) => {
    if (displayedGeneration === generation) handleWindowSwitcherInput(event, input, contents)
  })
  contents.once('destroyed', () => {
    if (!views.has(generation)) return
    discardView(generation)
    controller?.viewClosed({ windowId: opener.id, generation })
  })
  return contents
}

function presentView({ windowId, generation }: NavigatorViewRequest): boolean {
  const win = nativeWindow
  const entry = views.get(generation)
  if (!win || !entry || entry.contents.isDestroyed()) return false
  displayedGeneration = generation
  setWindowOwner(win.id, windowId)
  entry.view.setVisible(true)
  if (!revealed) {
    revealed = true
    revealWindow(win, { focus: true })
  }
  return true
}

function discardView(generation: number): void {
  const entry = views.get(generation)
  if (!entry) return
  views.delete(generation)
  if (displayedGeneration === generation) {
    displayedGeneration = undefined
    if (nativeWindow) setWindowOwner(nativeWindow.id, null)
  }
  if (nativeWindow && !nativeWindow.isDestroyed()) nativeWindow.contentView.removeChildView(entry.view)
  if (!entry.contents.isDestroyed()) entry.contents.close({ waitForBeforeUnload: false })
  entry.releaseOpener()
}

function mainWindowIds(): number[] {
  return listWindows().filter(win => getWindowType(win.id) === 'main').map(win => win.id)
}

export function installNavigator(dir?: string): NavigatorController {
  const file = createJsonStateFile<NavigatorState>({
    filename: 'navigator.json',
    dir,
    defaults: { ...DEFAULT_NAVIGATOR_STATE },
    normalize: raw => normalizeNavigatorState(raw),
  })
  const nav = new NavigatorController({
    load: () => file.load(),
    save: (state, now) => { if (now) { try { file.setSync(state) } catch { file.set(state) } } else file.set(state) },
    displays,
    activeMainWindow: () => getActiveMainWindow()?.id,
    mainWindows: mainWindowIds,
    sendHost: (windowId, message) => sendToWindow(windowId, NAVIGATOR_HOST, message),
    broadcastStatus: status => {
      for (const id of mainWindowIds()) sendToWindow(id, NAVIGATOR_STATUS, status)
    },
    presentView,
    discardView: ({ generation }) => discardView(generation),
    closeWindow: () => nativeWindow?.destroy(),
  })
  controller = nav
  if (IS_E2E) (globalThis as { __cateNavigator?: NavigatorController }).__cateNavigator = nav

  onMainWindowFocused(() => nav.mainWindowFocused())
  onWindowRegistered((win, type) => {
    if (type !== 'main') return
    win.on('closed', () => nav.mainWindowClosed(win.id))
    nav.mainWindowsChanged()
  })
  screen.on('display-removed', (_event, display) => nav.displayRemoved(display.id))
  app.on('before-quit', () => { nav.quit(); file.flushPendingWritesSync() })

  ipcMain.handle(NAVIGATOR_HOST_GET, event => {
    const win = windowFromEvent(event)
    return win && getWindowType(win.id) === 'main' ? nav.hostMessageFor(win.id) : null
  })
  ipcMain.on(NAVIGATOR_VIEW_READY, (event, generation: unknown, ready: unknown) => {
    const win = windowFromEvent(event)
    if (!win || event.senderFrame !== win.webContents.mainFrame || typeof generation !== 'number' || typeof ready !== 'boolean') return
    nav.viewReady(win.id, generation, ready)
  })
  ipcMain.handle(NAVIGATOR_STATUS_GET, () => nav.status())
  ipcMain.handle(NAVIGATOR_SELECT_WORKSPACE, async (event, workspaceId: unknown) => {
    const source = windowFromEvent(event)
    if (typeof workspaceId !== 'string' || !source || getWindowType(source.id) !== 'main' ||
      event.senderFrame !== source.webContents.mainFrame) return
    const { poppedOut, follow } = nav.status()
    if (!poppedOut) return
    // The old view stays visible while Follow moves the Navigator to the next
    // main window. A click during that handoff belongs to the new destination.
    const target = follow ? getActiveMainWindow() : source
    if (!target) return
    const targetWindowId = target.id
    traceWorkspaceWindow('navigator-select', { windowId: source.id, targetWindowId, workspaceId })
    await whileRestoring(target.webContents.id)
    sendToWindow(targetWindowId, WORKSPACE_SELECT, workspaceId)
  })
  ipcMain.handle(NAVIGATOR_SET_POPPED_OUT, (_event, poppedOut: unknown) => { nav.setPoppedOut(poppedOut === true) })
  ipcMain.handle(NAVIGATOR_SET_FOLLOW, (_event, follow: unknown) => { nav.setFollow(follow === true) })
  return nav
}
