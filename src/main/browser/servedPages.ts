// =============================================================================
// Pages made for joined screens (Always-On Server REQ-023, REQ-024; Spec §7.5;
// the Phase A trial's adjust item 4): park the WebContentsView in a hidden
// host between native presentations. Only the controlling server window
// borrows it. A view in no window gives no pictures and takes no keys
// (the trial's side check), so the host is a real window that stays hidden.
//
// The page uses the server's own store for the panel's jar (its sign-ins,
// REQ-023 AC3), the same session a window of this app gives the panel, and the
// guest set-up every browser view gets (webSecurity.ts).
// =============================================================================

import { armRestore, cancelRestore, pendingRetry } from './restoreRecovery'
import { BrowserWindow, session, WebContentsView } from 'electron'
import { partitionFor } from '../../shared/browserPartition'
import type { BrowserJar } from '../../shared/types'
import { configureBrowserGuestSession, getBrowserGuestPreloadPath, installBrowserGuestContents } from '../webSecurity'
import { watchDownloadsForSession } from '../ipc/browserControl'
import { MessageError } from '../../shared/i18n/messageError'
import type { ServedCommand, ServedInput, ServedPage, ServedPageEvent, ServedPageRequest, ServedPages, ServedPageState } from './serverBrowser'
import type { ScreencastTarget } from './screencast'
import { associateJournalContents } from '../journal/crashCapture'
import { trackBrowserJournal } from '../journal/browserEvents'
import { browserPageEvidence, recordJournalEvent } from '../journal/captureRuntime'
import { workspaceUsingRoot } from '../workspaceManager'
import { setPageHostWindow } from './pageHostWindow'

let host: BrowserWindow | null = null

/** Kept in main only. The join channel never exposes an Electron view. */
interface HostedSurface {
  view: WebContentsView
  present(owner: BrowserWindow | null, openTab?: (url: string) => boolean): void
}
const surfaces = new Map<number, HostedSurface>()
export function hostedSurface(page: ServedPage): HostedSurface | undefined {
  return page.contentsId === undefined ? undefined : surfaces.get(page.contentsId)
}

let adoptLocal: ((request: ServedPageRequest) => WebContentsView | undefined) | undefined
export function setLocalPageProvider(provider: NonNullable<typeof adoptLocal>): void {
  adoptLocal = provider
}

/** E2E only: makes page creation fail, as on a server with no display (Build Spec C-17 "can't run"). */
const IS_E2E = process.env.CATE_E2E === '1'
function e2eCantRun(): boolean {
  if (!IS_E2E) return false
  return ((globalThis as { __cateE2E?: { servedPagesCantRun?: boolean } }).__cateE2E?.servedPagesCantRun) === true
}

/** E2E only: each page by panel, so a test reads the page itself (`__cateE2E.servedPageEval`). */
function e2ePages(): Map<string, Electron.WebContents> {
  const bridge = ((globalThis as { __cateE2E?: Record<string, unknown> }).__cateE2E ??= {})
  if (!bridge.servedPages) {
    const pages = new Map<string, Electron.WebContents>()
    bridge.servedPages = pages
    bridge.servedPageEval = (panelId: string, code: string) => {
      const contents = pages.get(panelId)
      return contents && !contents.isDestroyed() ? contents.executeJavaScript(code) : Promise.resolve(undefined)
    }
  }
  return bridge.servedPages as Map<string, Electron.WebContents>
}

function hostWindow(): BrowserWindow {
  if (host && !host.isDestroyed()) return host
  // Never shown: a page here is seen only as pictures on joined screens.
  const window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    useContentSize: true,
    skipTaskbar: true,
    focusable: false,
    webPreferences: { backgroundThrottling: false },
  })
  window.on('closed', () => { if (host === window) { host = null; setPageHostWindow(null) } })
  host = window
  setPageHostWindow(window)
  // A web contents with nothing loaded never answers the DevTools protocol, and
  // the agent's browser (agent-browser, connected to this app) would wait on it.
  void window.loadURL('about:blank').catch(() => {})
  return window
}

/** The host window (tests and the server's own windows, which keep it hidden). */
/** A served page's guest messages (its preload's `BROWSER_VIEW_GUEST_MESSAGE`), by web contents id. */
const guestMessages = new Map<number, (channel: string, payload: unknown) => void>()

/** A guest message from web contents `senderId`: handled when it is a page run here (true). A
 *  password field taking focus becomes the page's `password-focus` event, which the screens showing
 *  it turn into the sign-in list (Remote Works Like Local REQ-038 AC2). */
export function servedGuestMessage(senderId: number, channel: string, payload: unknown): boolean {
  const handler = guestMessages.get(senderId)
  if (!handler) return false
  handler(channel, payload)
  return true
}

export function servedPagesHost(): BrowserWindow | null {
  return host && !host.isDestroyed() ? host : null
}

function stateOf(contents: Electron.WebContents): ServedPageState {
  return {
    url: contents.getURL(),
    title: contents.getTitle(),
    loading: contents.isLoading(),
    canGoBack: contents.navigationHistory.canGoBack(),
    canGoForward: contents.navigationHistory.canGoForward(),
  }
}

async function makePage(request: ServedPageRequest): Promise<ServedPage> {
  if (e2eCantRun()) throw new MessageError({ key: 'main:serve.browserCantRun' }, 'cant-run')
  const window = hostWindow()
  const partition = partitionFor(undefined, request.jar as BrowserJar)
  const targetSession = session.fromPartition(partition)
  configureBrowserGuestSession(targetSession)
  watchDownloadsForSession(targetSession)
  const existing = adoptLocal?.(request)
  const view = existing ?? new WebContentsView({
    webPreferences: {
      session: targetSession,
      preload: getBrowserGuestPreloadPath(),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
    },
  })
  view.setBackgroundColor('#ffffff')
  const contents = view.webContents
  let attached: BrowserWindow | null = null
  let openTab: ((url: string) => boolean) | undefined
  if (!existing) installBrowserGuestContents(contents, () => (attached ?? window).webContents, url => openTab?.(url) ?? false)
  else contents.setBackgroundThrottling(false)
  const journalScope = () => ({ ws: workspaceUsingRoot(request.folder)?.id, panel: request.panelId })
  associateJournalContents(contents, journalScope)
  if (!existing) trackBrowserJournal(contents, journalScope, recordJournalEvent)
  window.contentView.addChildView(view)
  view.setVisible(true)
  const size = { width: Math.max(1, Math.round(request.width)), height: Math.max(1, Math.round(request.height)) }
  view.setBounds({ x: 0, y: 0, ...size })

  // The panel's page, as a window would load it first (a page is there before the
  // debugger is asked anything: a web contents with nothing loaded doesn't answer it).
  if (!existing && request.restoring) armRestore(contents, request.url, data =>
    recordJournalEvent({ ...journalScope(), kind: 'browser.restore', data }))
  if (!existing) void contents.loadURL(request.url || 'about:blank').catch(() => { /* its failure is a did-fail-load event */ })
  const dbg = contents.debugger
  // A local panel's page brought here may hold the journal's debugger (REQ-070): it lets go.
  browserPageEvidence.releaseDebugger(contents)
  try { dbg.attach('1.3') } catch { /* attached already (the agent's tools) */ }
  // Keys reach a page in a window that is never focused (the trial's item 4).
  void dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
  const resetZoom = () => {
    if (!attached && !contents.isDestroyed() && contents.getZoomFactor() !== 1) contents.setZoomFactor(1)
  }
  resetZoom()
  contents.on('did-navigate', resetZoom)
  surfaces.set(contents.id, {
    view,
    present(owner, backgroundTab) {
      if (contents.isDestroyed() || owner === attached) return
      const previous = attached ?? window
      if (!previous.isDestroyed()) previous.contentView.removeChildView(view)
      attached = owner
      openTab = backgroundTab
      view.setVisible(false)
      const parent = owner ?? window
      if (parent.isDestroyed()) return
      parent.contentView.addChildView(view)
      void dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: !owner }).catch(() => {})
      if (!owner) {
        resetZoom()
        view.setBounds({ x: 0, y: 0, ...size })
        view.setVisible(true)
      }
    },
  })
  const listeners = new Set<(event: ServedPageEvent) => void>()
  const emit = (event: ServedPageEvent) => { for (const listener of listeners) listener(event) }
  contents.on('did-navigate', (_e, url) => emit({ type: 'did-navigate', url, state: stateOf(contents) }))
  contents.on('did-navigate-in-page', (_e, url, isMainFrame) => { if (isMainFrame) emit({ type: 'did-navigate-in-page', url, state: stateOf(contents) }) })
  contents.on('page-title-updated', (_e, title) => emit({ type: 'page-title-updated', title, state: stateOf(contents) }))
  contents.on('did-start-loading', () => emit({ type: 'did-start-loading', state: stateOf(contents) }))
  contents.on('did-stop-loading', () => emit({ type: 'did-stop-loading', state: stateOf(contents) }))
  contents.on('dom-ready', () => emit({ type: 'dom-ready' }))
  contents.on('did-fail-load', (_e, errorCode, errorDescription, url, isMainFrame) => emit({ type: 'did-fail-load', retryAttempt: isMainFrame ? pendingRetry(contents) : undefined, errorCode, errorDescription, url, isMainFrame }))
  contents.on('page-favicon-updated', (_e, favicons) => emit({ type: 'page-favicon-updated', favicons }))
  contents.on('render-process-gone', (_e, details) => emit({ type: 'render-process-gone', reason: details.reason }))
  contents.once('destroyed', () => { surfaces.delete(contentsId); guestMessages.delete(contentsId); emit({ type: 'destroyed' }) })
  const contentsId = contents.id
  guestMessages.set(contentsId, (channel, payload) => {
    if (channel === 'cate-browser-password-focus') emit({ type: 'password-focus', payload })
  })

  if (IS_E2E) e2ePages().set(request.panelId, contents)
  const target: ScreencastTarget = {
    send: (method, params) => contents.isDestroyed() ? Promise.resolve(null) : dbg.sendCommand(method, params ?? {}),
    onFrame(listener) {
      const onMessage = (_event: unknown, method: string, params: { data: string; sessionId: number }) => {
        if (method === 'Page.screencastFrame') listener(params)
      }
      dbg.on('message', onMessage)
      return () => dbg.removeListener('message', onMessage)
    },
  }
  const send = (method: string, params: Record<string, unknown>) => dbg.sendCommand(method, params).then(() => {})
  let closed = false

  return {
    target,
    contentsId: contents.id,
    get closed() { return closed || contents.isDestroyed() },
    state: () => stateOf(contents),
    onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    async command(command: ServedCommand) {
      if (command.op !== 'getState') cancelRestore(contents)
      switch (command.op) {
        case 'loadURL':
          try { await contents.loadURL(command.url) } catch (error) {
            const failure = error as { code?: string; errno?: number } | null
            if (failure?.code === 'ERR_ABORTED' || failure?.errno === -3 || contents.isDestroyed()) return null
            throw error
          }
          return stateOf(contents)
        case 'reload': contents.reload(); return null
        case 'goBack': if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); return null
        case 'goForward': if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward(); return null
        case 'stop': contents.stop(); return null
        case 'getState': return stateOf(contents)
      }
      return null
    },
    async input(event: ServedInput) {
      switch (event.type) {
        case 'mouse': {
          const type = event.action === 'down' ? 'mousePressed' : event.action === 'up' ? 'mouseReleased' : 'mouseMoved'
          await send('Input.dispatchMouseEvent', { type, x: event.x, y: event.y, button: event.button ?? (event.action === 'move' ? 'none' : 'left'), clickCount: event.clickCount ?? (event.action === 'move' ? 0 : 1), modifiers: event.modifiers ?? 0 })
          return
        }
        case 'wheel':
          await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: event.x, y: event.y, deltaX: event.deltaX, deltaY: event.deltaY, modifiers: event.modifiers ?? 0 })
          return
        case 'key': {
          const type = event.action === 'up' ? 'keyUp' : event.text ? 'keyDown' : 'rawKeyDown'
          await send('Input.dispatchKeyEvent', { type, key: event.key, code: event.code, ...(event.text && event.action !== 'up' ? { text: event.text } : {}), windowsVirtualKeyCode: event.keyCode ?? 0, modifiers: event.modifiers ?? 0 })
          return
        }
        case 'text':
          await send('Input.insertText', { text: event.text })
      }
    },
    setSize(width, height) {
      const next = { x: 0, y: 0, width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) }
      size.width = next.width
      size.height = next.height
      if (!attached && !contents.isDestroyed()) view.setBounds(next)
    },
    async selection() {
      if (contents.isDestroyed()) return ''
      const value = await contents.executeJavaScript('String((document.getSelection && document.getSelection()) || "")').catch(() => '')
      return typeof value === 'string' ? value : ''
    },
    close() {
      closed = true
      cancelRestore(contents)
      listeners.clear()
      try { (attached ?? window).contentView.removeChildView(view) } catch { /* host closing */ }
      if (!contents.isDestroyed()) contents.close()
    },
  }
}

export const electronServedPages: ServedPages = { open: makePage }
