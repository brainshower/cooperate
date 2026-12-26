import { armRestore, cancelRestore, pendingRetry } from '../browser/restoreRecovery'
import { recordJournalEvent } from '../journal/captureRuntime'
import { associateJournalContents } from '../journal/crashCapture'
import { trackBrowserJournal } from '../journal/browserEvents'
import { BrowserPageSearchCache } from '../browser/pageSearch'
import { waitForPageLoad } from '../browser/pageLoadWait'
import { PAGE_LOAD_WAIT_MS } from '../../shared/browserPageSearch'
import { getWindowPanels, subscribeWindowPanelRemoved, subscribeWindowReport } from '../windowPanels'
import { onWorkspaceClosed } from '../workspaceClosed'
import { getTakeOver } from '../agents/takeOver'
import { BrowserWindow, ipcMain, session, WebContentsView } from 'electron'
import type { Rectangle, WebContents } from 'electron'
import {
  BROWSER_VIEW_BOUNDS,
  BROWSER_VIEW_COMMAND,
  BROWSER_VIEW_CREATE,
  BROWSER_VIEW_DESTROY,
  BROWSER_VIEW_EVENT,
  BROWSER_VIEW_GUEST_MESSAGE,
} from '../../shared/ipc-channels'
import type {
  BrowserViewCreateRequest,
  BrowserViewCommand,
  BrowserViewEvent,
  BrowserViewLayout,
  BrowserViewState,
} from '../../shared/electron-api'
import { wrapHandler } from './handlerError'
import { browserRouteNeedsServerUpdate, browserStoreFor } from '../browserRoute'
import { joinedServeFor } from '../serve/joinedServer'
import { hostedBrowsers } from '../browser/hostedBrowsers'
import type { ServedPage } from '../browser/serverBrowser'
import { workspaceControl } from '../workspaceModel/appControl'
import { SERVER_SCREEN } from '../workspaceModel/control'
import { folderKey } from '../workspaceModel/terminals'
import { hostedFolderOf, hostedHere } from '../serve/serverWindowBrowsers'
import { remoteFaviconDataUrl } from '../browser/remoteFavicon'
import { servedGuestMessage, hostedSurface, setLocalPageProvider, servedPagesHost } from '../browser/servedPages'
import { isRemoteBrowserPartition } from '../../shared/browserPartition'
import log from '../logger'
import {
  configureBrowserGuestSession,
  getBrowserGuestPreloadPath,
  installBrowserGuestContents,
} from '../webSecurity'
import { isAgentBrowserAutomationActive, watchDownloadsForSession } from './browserControl'
import { forgetBrowserFocus, recoverBrowserAutomationFocus, rememberBrowserFocus, trackBrowserFocus } from '../browser/automationFocus'
import { recordOwnedHumanPanelWriteByPanel } from './panelWriteHistory'
import { englishText, type MessageRef } from '../../shared/i18n'
import { MessageError } from '../../shared/i18n/messageError'
import {
  registerBrowserViewOwner,
  unregisterBrowserViewOwner,
} from '../browser/browserViewOwnership'

interface Entry {
  hosted?: { page: ServedPage; folder: string }
  jar: string
  unbind?: () => void
  owner: BrowserWindow
  panelId: string
  view: WebContentsView
  bounds: Rectangle | null
  zoomFactor: number
  navigationGeneration: number
  visible: boolean
  lastCaptureWarningAt: number | null
  suppressedCaptureFailures: number
  findRequest?: { id: number; token: number }
  /** A remote workspace's store (routed through its server, INV-03), or null. */
  remotePartition: string | null
  /** The workspace the panel was in when its page was made. */
  workspaceId: string | undefined
  /** Order of the create request, so a later page for the panel replaces an earlier one. */
  createdSeq: number
}

// Preview capture is optional. Diagnose surface failures without turning them
// into IPC errors, or querying a WebContents that closed during the capture.
function captureState(entry: Entry) {
  const contents = entry.view.webContents
  const destroyed = contents.isDestroyed()
  let loading: boolean | null = null
  if (!destroyed) {
    try { loading = contents.isLoading() } catch { /* guest closing */ }
  }
  return {
    visible: entry.visible,
    bounds: entry.bounds ? { ...entry.bounds } : null,
    zoomFactor: entry.zoomFactor,
    loading,
    destroyed,
    navigationGeneration: entry.navigationGeneration,
  }
}

const pageSearchCache = new BrowserPageSearchCache()
function invalidatePageSearch(entry: Entry): void {
  entry.navigationGeneration++
  pageSearchCache.invalidate(entry.owner.id, entry.panelId)
}
const entries = new Map<string, Entry>()
const entriesByWebContents = new Map<number, Entry>()
const watchedOwners = new WeakSet<BrowserWindow>()

function key(owner: BrowserWindow, panelId: string, webContentsId: number): string {
  return `${owner.id}:${panelId}:${webContentsId}`
}

function ownerFromSender(sender: Electron.WebContents): BrowserWindow | null {
  const owner = BrowserWindow.fromWebContents(sender)
  return owner && !owner.isDestroyed() ? owner : null
}

function stateOf(entry: Entry): BrowserViewState {
  const contents = entry.view.webContents
  return {
    webContentsId: contents.id,
    ...(entry.hosted ? { attachmentId: entry.createdSeq } : {}),
    url: contents.getURL(),
    title: contents.getTitle(),
    loading: contents.isLoading(),
    canGoBack: contents.navigationHistory.canGoBack(),
    canGoForward: contents.navigationHistory.canGoForward(),
  }
}

function send(entry: Entry, event: Omit<BrowserViewEvent, 'panelId' | 'webContentsId'>): void {
  if (entry.owner.isDestroyed() || entry.owner.webContents.isDestroyed()) return
  entry.owner.webContents.send(BROWSER_VIEW_EVENT, {
    panelId: entry.panelId,
    webContentsId: entry.view.webContents.id,
    ...event,
  })
}

function destroyEntry(entry: Entry, adopting = false): void {
  if (entriesByWebContents.get(entry.view.webContents.id) !== entry) return
  entry.unbind?.()
  invalidatePageSearch(entry)
  forgetBrowserFocus(entry.owner, entry.view.webContents)
  entries.delete(key(entry.owner, entry.panelId, entry.view.webContents.id))
  entriesByWebContents.delete(entry.view.webContents.id)
  unregisterBrowserViewOwner(entry.view.webContents.id)
  if (entry.hosted) {
    hostedSurface(entry.hosted.page)?.present(null)
    return
  }
  try { entry.owner.contentView.removeChildView(entry.view) } catch { /* owner closing */ }
  if (!adopting && !entry.view.webContents.isDestroyed()) {
    cancelRestore(entry.view.webContents)
    entry.view.webContents.close()
  }
}

function destroyEntriesForOwner(owner: BrowserWindow): void {
  for (const entry of [...entries.values()]) {
    if (entry.owner === owner) destroyEntry(entry)
  }
}

/** Main lets go of pages itself (phase 23 REQ-015 AC4), not only when a
 *  renderer asks: a panel has one page per window, and a closed panel or
 *  workspace has none. */
function destroyEntriesForPanel(panelId: string, ownerWindowId: number): void {
  for (const entry of [...entries.values()]) {
    if (entry.panelId === panelId && entry.owner.id === ownerWindowId) destroyEntry(entry)
  }
}

function destroyEntriesForWorkspace(workspaceId: string): void {
  const reported = getWindowPanels()
  for (const entry of [...entries.values()]) {
    const now = reported.find(panel => panel.panelId === entry.panelId && panel.ownerWindowId === entry.owner.id)?.workspaceId
    if ((now ?? entry.workspaceId) === workspaceId) destroyEntry(entry)
  }
}

/** A new page for a panel replaces the window's earlier ones for it, so
 *  switching workspaces away and back can't pile pages up (BUG-12). A page
 *  requested after this one is left alone: this one is the stale one. */
function supersedeEarlierEntries(entry: Entry): void {
  for (const other of [...entries.values()]) {
    if (other !== entry && other.owner === entry.owner && other.panelId === entry.panelId && other.createdSeq < entry.createdSeq) {
      destroyEntry(other)
    }
  }
}

let createSeq = 0

function watchOwner(owner: BrowserWindow): void {
  if (watchedOwners.has(owner)) return
  watchedOwners.add(owner)
  trackBrowserFocus(owner)
  owner.on('blur', () => forgetBrowserFocus(owner))
  owner.webContents.on('focus', () => rememberBrowserFocus(owner, owner.webContents))
  owner.once('closed', () => {
    forgetBrowserFocus(owner)
    destroyEntriesForOwner(owner)
  })
  owner.webContents.on('did-start-navigation', (_event, _url, isSameDocument, isMainFrame) => {
    if (isMainFrame && !isSameDocument) destroyEntriesForOwner(owner)
  })
  owner.webContents.on('render-process-gone', () => destroyEntriesForOwner(owner))
  owner.webContents.once('destroyed', () => destroyEntriesForOwner(owner))
}

/** The panel's own message for a refused take-over; the event carries its
 *  English as detail and `reason` tells the panel which message to show. */
const TAKE_OVER_REFUSED: MessageRef = { key: 'panels:browser.writeError.fallback' }

async function takeOverGuest(entry: Entry): Promise<void> {
  if (isAgentBrowserAutomationActive(entry.view.webContents.id)) return
  const panel = getWindowPanels().find(panel => panel.panelId === entry.panelId && panel.ownerWindowId === entry.owner.id)
  // The window report's owner is only a projection and can lag the lock.
  if (!panel) return
  const result = (await getTakeOver()).takeOver(panel.workspaceId, panel.panelId, `human:window:${entry.owner.id}`)
  if (!result.ok) throw new MessageError(TAKE_OVER_REFUSED, 'take-over-refused')
}

/** Until a real page is ready the view stays clear, so a loading page shows
 *  the panel's own surface rather than a white flash in a dark theme. */
export const BROWSER_VIEW_LOADING_BASE = '#00000000'
/** Chromium's default page base. A page that paints no background of its own
 *  must not show the renderer's frame through it: in dark themes that frame
 *  leaves black text on black (GAP-043 / DGAP-008). */
export const BROWSER_VIEW_PAGE_BASE = '#ffffff'

function bindEvents(entry: Entry): void {
  const contents = entry.view.webContents
  // A hosted guest outlives each attachment. Remove only this attachment's listeners.
  const cleanups: Array<() => void> = []
  const emitter: NodeJS.EventEmitter = contents
  const on = ((name: string, listener: (...args: any[]) => void) => {
    emitter.on(name, listener)
    cleanups.push(() => emitter.removeListener?.(name, listener))
    return contents
  }) as WebContents['on']
  entry.unbind = () => { for (const cleanup of cleanups) cleanup() }
  on('focus', () => recoverBrowserAutomationFocus(entry.owner, contents))
  on('found-in-page', (_event, result) => {
    if (result.requestId !== entry.findRequest?.id) return
    send(entry, { type: 'found-in-page', findResult: { token: entry.findRequest.token, matches: result.matches, activeMatchOrdinal: result.activeMatchOrdinal } })
  })
  let opaque = false
  if (!entry.hosted) {
    const { workspaceId: ws, panelId: panel, owner: { id: windowId } } = entry
    associateJournalContents(contents, () => ({ ws, panel, windowId }))
    trackBrowserJournal(contents, () => ({ ws, panel }), recordJournalEvent)
  }
  on('did-start-navigation', (_event, _url, _isSameDocument, isMainFrame) => {
    if (isMainFrame) invalidatePageSearch(entry)
  })
  on('did-navigate-in-page', (_event, _url, isMainFrame) => {
    if (isMainFrame) invalidatePageSearch(entry)
  })
  on('destroyed', () => {
    invalidatePageSearch(entry)
    forgetBrowserFocus(entry.owner, contents)
    entries.delete(key(entry.owner, entry.panelId, contents.id))
    entriesByWebContents.delete(contents.id)
    unregisterBrowserViewOwner(contents.id)
  })
  on('dom-ready', () => {
    invalidatePageSearch(entry)
    // The start page is about:blank under the panel's own UI (the view is
    // hidden there); every other page gets the opaque base once, at its first
    // DOM-ready, and keeps it across later navigations like any browser.
    if (!opaque && !contents.isDestroyed() && contents.getURL() !== 'about:blank') {
      opaque = true
      entry.view.setBackgroundColor(BROWSER_VIEW_PAGE_BASE)
    }
    send(entry, { type: 'dom-ready' })
  })
  on('did-navigate', (_event, url) => {
    if (entry.bounds && contents.getZoomFactor() !== entry.zoomFactor) contents.setZoomFactor(entry.zoomFactor)
    invalidatePageSearch(entry)
    send(entry, { type: 'did-navigate', url, state: stateOf(entry) })
  })
  on('did-navigate-in-page', (_event, url, isMainFrame) => {
    // Electron reports this for every frame; an embedded one's URL is not the page's.
    if (isMainFrame) send(entry, { type: 'did-navigate-in-page', url, state: stateOf(entry) })
  })
  on('page-favicon-updated', (_event, favicons) => {
    if (!entry.remotePartition) {
      send(entry, { type: 'page-favicon-updated', favicons })
      return
    }
    // A remote page's icon is fetched through the panel's own store, never by
    // the app window from this computer (INV-03); none when that fails.
    const pageUrl = contents.getURL()
    void remoteFaviconDataUrl((url, init) => contents.session.fetch(url, init), favicons[0]).then((icon) => {
      if (contents.isDestroyed() || contents.getURL() !== pageUrl) return
      send(entry, { type: 'page-favicon-updated', favicons: icon ? [icon] : [] })
    })
  })
  on('page-title-updated', (_event, title) => send(entry, { type: 'page-title-updated', title, state: stateOf(entry) }))
  on('did-fail-load', (_event, errorCode, errorDescription, url, isMainFrame) => {
    // A remote panel's route refused because the server program lacks the
    // route feature: the panel says the server needs an update (REQ-020 AC4).
    const serverNeedsUpdate = entry.remotePartition !== null && browserRouteNeedsServerUpdate(entry.remotePartition)
    if (serverNeedsUpdate && isMainFrame) cancelRestore(contents)
    send(entry, {
      type: 'did-fail-load', errorCode, errorDescription, url, isMainFrame,
      retryAttempt: isMainFrame ? pendingRetry(contents) : undefined,
      ...(serverNeedsUpdate ? { serverNeedsUpdate } : {}),
    })
  })
  on('did-start-loading', () => send(entry, { type: 'did-start-loading', state: stateOf(entry) }))
  on('did-stop-loading', () => send(entry, { type: 'did-stop-loading', state: stateOf(entry) }))
  on('render-process-gone', (_event, details) => {
    send(entry, { type: 'render-process-gone', reason: details.reason })
  })

  on('before-mouse-event', (event, input) => {
    // Context Service [ASSUMPTION-01] fallback (REQ-015 AC4): a native view
    // consumes the pointer, so the canvas never sees the click. Forward the
    // press so the owning renderer makes this panel the active one. (The
    // guest's own `focus` event also fires on load, which would steal focus
    // from agent-created panels — a press is the user's act.)
    if (input.type === 'mouseDown' && !isAgentBrowserAutomationActive(contents.id)) {
      rememberBrowserFocus(entry.owner, contents)
      send(entry, { type: 'focus' })
    }
    const modifiers = input.modifiers ?? []
    const canvasZoom = input.type === 'mouseWheel'
      && modifiers.some((modifier) => (
        modifier === 'control'
        || modifier === 'ctrl'
        || modifier === 'meta'
        || modifier === 'command'
        || modifier === 'cmd'
      ))
    if (!canvasZoom || !entry.bounds || entry.owner.webContents.isDestroyed()) return
    event.preventDefault()
    entry.owner.webContents.sendInputEvent({
      ...input,
      x: entry.bounds.x + input.x,
      y: entry.bounds.y + input.y,
    })
  })
}

function applyLayout(entry: Entry, layout: BrowserViewLayout): void {
  const rendererWidth = Math.max(1, layout.rendererSize.width)
  const rendererHeight = Math.max(1, layout.rendererSize.height)
  const contentBounds = entry.owner.getContentBounds()
  const scaleX = contentBounds.width / rendererWidth
  const scaleY = contentBounds.height / rendererHeight
  const next = {
    x: Math.round(layout.rect.x * scaleX),
    y: Math.round(layout.rect.y * scaleY),
    width: Math.max(1, Math.round(layout.rect.width * scaleX)),
    height: Math.max(1, Math.round(layout.rect.height * scaleY)),
  }
  if (!entry.bounds
    || entry.bounds.x !== next.x
    || entry.bounds.y !== next.y
    || entry.bounds.width !== next.width
    || entry.bounds.height !== next.height) {
    entry.view.setBounds(next)
    entry.bounds = next
    if (entry.hosted) {
      hostedBrowsers.nativeSize(entry.hosted.folder, entry.panelId, entry.hosted.page, next.width, next.height, layout.deviceScale ?? 1)
    }
  }
  if (entry.zoomFactor !== layout.zoomFactor || (entry.hosted && entry.view.webContents.getZoomFactor() !== layout.zoomFactor)) {
    entry.view.webContents.setZoomFactor(layout.zoomFactor)
    entry.zoomFactor = layout.zoomFactor
  }
  const visible = layout.visible && next.width > 1 && next.height > 1
  if (entry.visible && !visible) forgetBrowserFocus(entry.owner, entry.view.webContents)
  entry.view.setVisible(visible)
  entry.visible = visible
}

// The one expression main ever evaluates in a guest frame for the Context
// Service: the frame's own DOM selection as text. It is fixed here, never
// page- or caller-supplied (REQ-039 AC8), and it reads nothing but the
// selection (REQ-015 AC5).
const GUEST_SELECTION_EXPRESSION = 'String((document.getSelection && document.getSelection()) || "")'

/**
 * The first non-empty trimmed selection across the guest's frames in document
 * order, or null when no frame carries one. Read only when a capture asks
 * (INV-14): nothing here listens, caches or polls. A frame that cannot be
 * reached is skipped; a destroyed guest is null (REQ-039 AC5, AC6).
 */
export async function readGuestSelection(contents: WebContents): Promise<string | null> {
  if (contents.isDestroyed()) return null
  // AC5's "first in document order" tiebreak relies on Electron's framesInSubtree being a pre-order traversal (main frame first); the guarantee is Electron's, not this function's.
  for (const frame of contents.mainFrame.framesInSubtree) {
    let value: unknown
    try {
      value = await frame.executeJavaScript(GUEST_SELECTION_EXPRESSION)
    } catch {
      continue
    }
    const text = typeof value === 'string' ? value.trim() : ''
    if (text) return text
  }
  return null
}

export function registerBrowserViewHandlers(): void {
  // First join: promote a local guest before its renderer unmounts. Later
  // changes of control only borrow and return that same WebContentsView.
  setLocalPageProvider(request => {
    const entry = [...entries.values()].find(item => !item.hosted && item.panelId === request.panelId
      && item.workspaceId && hostedFolderOf(item.workspaceId) === request.folder)
    if (!entry || entry.view.webContents.isDestroyed()) return
    destroyEntry(entry, true)
    return entry.view
  })
  workspaceControl.subscribe(folder => {
    if (workspaceControl.allows(folder, SERVER_SCREEN)) return
    for (const entry of [...entries.values()]) {
      const root = entry.workspaceId && hostedFolderOf(entry.workspaceId)
      if (!root || folderKey(root) !== folderKey(folder)) continue
      if (entry.hosted) destroyEntry(entry)
      else if (!entry.view.webContents.isDestroyed()) {
        void hostedBrowsers.hosted({ folder: root, panelId: entry.panelId, jar: entry.jar,
          url: entry.view.webContents.getURL(), width: entry.bounds?.width ?? 1280, height: entry.bounds?.height ?? 800 })
          .catch(error => log.warn('[browser] could not host a local page: %O', error))
      }
    }
  })
  subscribeWindowPanelRemoved(panel => destroyEntriesForPanel(panel.panelId, panel.ownerWindowId))
  // A window's report lists all its panels: a page it holds for a panel not in
  // it is for a panel closed there, even one closed before any report named it.
  // (A report is sent before the page for a panel it lacks can be asked for.)
  subscribeWindowReport((windowId, panelIds) => {
    for (const entry of [...entries.values()]) {
      if (entry.owner.id === windowId && !panelIds.has(entry.panelId)) destroyEntry(entry)
    }
  })
  onWorkspaceClosed(destroyEntriesForWorkspace)

  ipcMain.handle(BROWSER_VIEW_CREATE, wrapHandler(`[${BROWSER_VIEW_CREATE}]`, async (event, request: BrowserViewCreateRequest) => {
    const seq = ++createSeq
    const owner = ownerFromSender(event.sender)
    if (!owner || !request.panelId || !request.partition) return null
    // Main picks the store (and, for a remote workspace, the route through its
    // server) from the panel's workspace, never from the renderer alone (INV-04).
    // The request names the workspace the panel is in now (a moved panel); the
    // window report, when it has the panel, can't be argued out of a remote one.
    const reported = getWindowPanels().find(panel => panel.panelId === request.panelId && panel.ownerWindowId === owner.id)
    // A joined workspace's browser runs on the server and is shown as pictures
    // (Always-On Server REQ-023 AC6, INV-05): never a page here, never the route.
    if ([request.workspaceId, reported?.workspaceId].some(id => !!id && joinedServeFor(id) !== null)) return null
    const workspaceId = request.workspaceId ?? reported?.workspaceId
    const hostedId = [reported?.workspaceId, request.workspaceId].find(id => id && hostedHere(id, request.panelId))
    let hosted: Entry['hosted']
    let view: WebContentsView
    let partition = request.partition
    if (hostedId) {
      const folder = hostedFolderOf(hostedId)
      if (!folder || hostedId !== workspaceId || request.hostedUrl === undefined || !workspaceControl.allows(folder, SERVER_SCREEN)) return null
      const page = await hostedBrowsers.hosted({ folder, panelId: request.panelId, jar: request.jar ?? 'authenticated',
        url: request.hostedUrl, ...(request.restoring && { restoring: true }), width: 1280, height: 800 })
      const surface = hostedSurface(page)
      if (!surface || owner.isDestroyed() || event.sender.isDestroyed() || page.closed || !workspaceControl.allows(folder, SERVER_SCREEN)) return null
      view = surface.view
      const previous = entriesByWebContents.get(view.webContents.id)
      if (previous && previous.createdSeq > seq) return null
      if (previous) destroyEntry(previous)
      hosted = { page, folder }
    } else {
      if (request.hostedUrl !== undefined) return null
      const store = await browserStoreFor({
        workspaceIds: [request.workspaceId, reported?.workspaceId],
        partition: request.partition,
        jar: request.jar,
      })
      if (!store || owner.isDestroyed()) return null
      // A page requested after this one, made while this one waited, wins: one page per panel (BUG-12).
      if ([...entries.values()].some(other => other.owner === owner && other.panelId === request.panelId && other.createdSeq > seq)) return null
      partition = store
      const targetSession = session.fromPartition(partition)
      configureBrowserGuestSession(targetSession)
      watchDownloadsForSession(targetSession)
      view = new WebContentsView({
        webPreferences: {
          session: targetSession,
          preload: getBrowserGuestPreloadPath(),
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
        },
      })
      view.setBackgroundColor(BROWSER_VIEW_LOADING_BASE)
      view.setVisible(false)
    }
    const entry: Entry = {
      owner, hosted, jar: request.jar ?? 'authenticated', panelId: request.panelId, view,
      bounds: null, zoomFactor: hosted ? view.webContents.getZoomFactor() : 1,
      navigationGeneration: 0, visible: false,
      lastCaptureWarningAt: null, suppressedCaptureFailures: 0,
      remotePartition: isRemoteBrowserPartition(partition) ? partition : null,
      workspaceId: request.workspaceId ?? reported?.workspaceId,
      createdSeq: seq,
    }
    entries.set(key(owner, request.panelId, view.webContents.id), entry)
    entriesByWebContents.set(view.webContents.id, entry)
    registerBrowserViewOwner(view.webContents.id, owner)
    const contentsId = view.webContents.id
    const openTab = (url: string) => {
      const active = entriesByWebContents.get(contentsId)
      if (!active?.visible || isAgentBrowserAutomationActive(contentsId)) return false
      send(active, { type: 'open-background-tab', url })
      return true
    }
    if (hosted) hostedSurface(hosted.page)?.present(owner, openTab)
    else {
      installBrowserGuestContents(view.webContents, () => (entriesByWebContents.get(contentsId)?.owner ?? servedPagesHost() ?? owner).webContents, openTab)
      owner.contentView.addChildView(view)
    }
    bindEvents(entry)
    watchOwner(owner)
    supersedeEarlierEntries(entry)
    return stateOf(entry)
  }))

  ipcMain.handle(BROWSER_VIEW_DESTROY, wrapHandler(`[${BROWSER_VIEW_DESTROY}]`, async (event, panelId: string, webContentsId: number, attachmentId?: number) => {
    const owner = ownerFromSender(event.sender)
    const entry = owner ? entries.get(key(owner, panelId, webContentsId)) : undefined
    // An earlier mount can finish disposing after this guest has been borrowed again.
    if (entry && (!entry.hosted || attachmentId === entry.createdSeq)) destroyEntry(entry)
  }))

  ipcMain.on(BROWSER_VIEW_BOUNDS, (event, panelId: string, webContentsId: number, layout: BrowserViewLayout) => {
    const owner = ownerFromSender(event.sender)
    const entry = owner ? entries.get(key(owner, panelId, webContentsId)) : undefined
    if (entry?.view.webContents.id === webContentsId) applyLayout(entry, layout)
  })

  ipcMain.handle(BROWSER_VIEW_COMMAND, wrapHandler(`[${BROWSER_VIEW_COMMAND}]`, async (event, panelId: string, webContentsId: number, command: BrowserViewCommand) => {
    const owner = ownerFromSender(event.sender)
    const entry = owner ? entries.get(key(owner, panelId, webContentsId)) : undefined
    if (!entry || entry.view.webContents.isDestroyed()) return null
    const contents = entry.view.webContents
    if (['loadURL', 'reload', 'reloadIgnoringCache', 'goBack', 'goForward'].includes(command.op)) cancelRestore(contents)
    switch (command.op) {
      case 'findInPage': {
        if (!command.text) return null
        const id = contents.findInPage(command.text, { forward: command.forward, findNext: command.findNext })
        entry.findRequest = { id, token: command.token }
        return null
      }
      case 'stopFindInPage':
        entry.findRequest = undefined
        contents.stopFindInPage('clearSelection')
        return null
      case 'pageSearch': {
        if (event.sender !== owner?.webContents) return null
        const context = { ownerId: entry.owner.id, panelId, guestId: contents.id, generation: entry.navigationGeneration, url: contents.getURL() }
        try {
          const action = command.action
          switch (action.type) {
            case 'begin':
              if (contents.isLoading()) return { error: 'page-loading' }
              return pageSearchCache.begin(context, action.refresh)
            case 'commit': pageSearchCache.commit(context, action.snapshot, action.extraction); return { ok: true }
            case 'query': return pageSearchCache.search(context, action.snapshot, action.query, action.limit)
            case 'read': return pageSearchCache.read(context, action.section)
            case 'invalidate': invalidatePageSearch(entry); return { ok: true }
            case 'settle': return waitForPageLoad(contents, Math.min(Math.max(0, Number(action.waitMs) || 0), PAGE_LOAD_WAIT_MS))
          }
        } catch (error) { return { error: error instanceof Error ? error.message : 'page-search-unavailable' } }
        return { error: 'invalid-page-search-action' }
      }
      case 'loadURL': {
        if (command.restoring && !entry.hosted) armRestore(contents, command.url, data =>
          recordJournalEvent({ ws: entry.workspaceId, panel: panelId, kind: 'browser.restore', data }))
        try {
          await contents.loadURL(command.url)
        } catch (error) {
          // Closing the view or replacing a navigation cancels the pending load.
          const failure = error as { code?: string; errno?: number } | null
          if (failure?.code === 'ERR_ABORTED' || failure?.errno === -3) return null
          // A view destroyed mid-load (its workspace switched away while the start
          // page was loading) makes Electron reject with ERR_FAILED (-2) instead:
          // nothing failed, there is just no page any more.
          if (contents.isDestroyed()) return null
          throw error
        }
        return contents.isDestroyed() ? null : stateOf(entry)
      }
      case 'reload': invalidatePageSearch(entry); contents.reload(); return null
      case 'reloadIgnoringCache': invalidatePageSearch(entry); contents.reloadIgnoringCache(); return null
      case 'goBack': if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); return null
      case 'goForward': if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward(); return null
      case 'focus':
        if (!entry.owner.isFocused()) return null
        rememberBrowserFocus(entry.owner, contents)
        contents.focus()
        return null
      case 'executeJavaScript': return contents.executeJavaScript(command.code)
      case 'readSelection': return readGuestSelection(contents)
      case 'sendInputEvent': contents.sendInputEvent(command.event); return null
      case 'capturePage': {
        const startedAt = performance.now()
        const start = captureState(entry)
        let image: Electron.NativeImage
        try {
          image = await contents.capturePage()
        } catch (error) {
          const completedAt = performance.now()
          // A panel that isn't on screen has no surface to capture, so its failure is expected.
          if (!start.visible || !entry.visible) return null
          // A visible panel warns once, until a capture of it succeeds.
          if (entry.lastCaptureWarningAt === null) {
            log.warn('[browserView:capturePage] Preview capture failed', {
              error: error instanceof Error ? error.message : String(error),
              panelId,
              guestId: webContentsId,
              elapsedMs: completedAt - startedAt,
              start,
              completion: captureState(entry),
              suppressedFailures: entry.suppressedCaptureFailures,
            })
            entry.lastCaptureWarningAt = completedAt
            entry.suppressedCaptureFailures = 0
          } else {
            entry.suppressedCaptureFailures++
          }
          return null
        }
        entry.lastCaptureWarningAt = null
        // This capture is only a transient canvas-motion preview. JPEG avoids
        // the much heavier PNG data URL encode while preserving enough detail
        // for the few frames where the native surface is hidden.
        return image.isEmpty()
          ? null
          : `data:image/jpeg;base64,${image.toJPEG(72).toString('base64')}`
      }
      case 'getState': return stateOf(entry)
      case 'setWatching':
        contents.send('cooperate:watching', command.state)
        return null
    }
  }))

  ipcMain.on(BROWSER_VIEW_GUEST_MESSAGE, (event, channel: string, payload: unknown) => {
    const entry = entriesByWebContents.get(event.sender.id)
    if (!entry) { servedGuestMessage(event.sender.id, channel, payload); return }
    if (channel === 'cate-browser-password-focus') {
      send(entry, { type: 'password-focus', payload })
      return
    }
    if (channel === 'cooperate:refused-input') {
      send(entry, { type: 'refused-input' })
      return
    }
    if (channel !== 'cate-browser-human-write' || isAgentBrowserAutomationActive(event.sender.id)) return
    const action = (payload as { action?: unknown } | null)?.action
    if (action === 'type' || action === 'change' || action === 'submit' || action === 'navigate') {
      void takeOverGuest(entry).then(() => {
        recordOwnedHumanPanelWriteByPanel(entry.owner.id, entry.panelId, action === 'change' || action === 'submit' ? 'type' : action)
      }).catch(error => {
        const refused = !(error instanceof Error) || error instanceof MessageError
        send(entry, {
          type: 'human-write-error',
          errorDescription: error instanceof Error ? error.message : englishText(TAKE_OVER_REFUSED),
          ...(refused ? { reason: 'take-over-refused' } : {}),
        })
      })
    }
  })
}
