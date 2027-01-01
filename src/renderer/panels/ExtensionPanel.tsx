// =============================================================================
// ExtensionPanel — an extension's panel: the app's frame (ExtensionFrame: the
// header, the ⋯ menu, the read-only band, the states) around the extension's
// own page in an isolated <webview>.
//
// The webview is modeled on BrowserPanel's (ref typing, dom-ready, stable src,
// keyed remount) with no browser chrome. On mount it asks the main process for
// the proxied URL + preload script that serve this extension's panel. The
// session partition is keyed to the extension id so each extension gets its
// own persistent storage, stable across restarts. What the page logs, a failed
// load, a crash and a hang go to the extension's log; a page that fails to
// load, dies, or (for an extension the agent built) does not say it is ready
// in time is replaced by the broken state. One that is only late goes on
// loading behind it, and is shown once it says it is ready. A page that failed is
// loaded once more by itself before the state shows; otherwise only Reload — the
// user's, or the agent's `extension reload` — loads new code (INV-12).
// =============================================================================

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { portalRegistry } from '../lib/portalRegistry'
import { bindWebviewWheel } from '../canvas/webviewWheel'
import { bindWebviewWatching } from '../canvas/webviewWatching'
import { useExtensionsStore, ensureExtensionsStarted, useWorkspaceExtensions } from '../stores/extensionsStore'
import { CATE_HOST_EVENT, CATE_PANEL_APPLY_UPDATE, CATE_PANEL_CONTENT_SIZE, CATE_PANEL_DEFER_UPDATE, CATE_PANEL_READY, CATE_PANEL_UPDATE_RESULT, CATE_POINTER_RELEASED } from '../../shared/ipc-channels'
import { PANEL_READY_TIMEOUT_MS, type ExtensionLogEntry, type ExtensionView } from '../../shared/extensionData'
import { registerExtensionReloadGuest, replyToExtensionReload } from '../extensions/extensionPanelReload'
import { interactingResourcePanel, offerPanelAction, registerPanelActionPreparation } from '../shared/PanelUpdateNotice'
import type { CateDroppedFile } from '../../shared/extension-host-api'
import type { ExtensionPanelProps } from './types'
import { hasCateFileDrag, readCateFilePaths } from '../drag/fileDragPayload'
import { pathDisplayName } from '../lib/fs/displayPath'
import { adoptGuestFocus } from '../context/guestFocus'
import { useT } from '../i18n'
import { failureText } from '../shared/operationError'
import { panelFile } from '../../shared/extensionPanelFile'
import { subscribeTheme } from '../lib/themeManager'
import { showTransientNotice } from '../ui/transientNoticeStore'
import { noticeText } from '../ui/noticeText'
import { ExtensionFrame } from '../extensions/ExtensionFrame'
import { BrokenState } from '../extensions/ExtensionStates'
import type { ExtensionLoadProgress } from '../../shared/extensionLoadProgress'
import { LoadingState, type LoadingDetails } from '../extensions/LoadingState'
import { SLOW_AFTER_MS, STATUS_AFTER_MS, useLoadStatus } from '../shared/useLoadStatus'
import { useReloadOnce } from '../shared/useReloadOnce'
import { guestScrollbarCss, refreshScrollbarCss, sendPanelTheme } from '../extensions/extensionTheme'
import { createPanelLoadReport } from '../lib/loading/panelLoadReport'
import { useTrackedLoad } from '../lib/loading/loadQueue'
import { isPanelContentSize, setPanelContentSize } from '../extensions/panelContentSize'
import { askAgentToFixExtension, fixAlreadyAsked, forgetExtensionFix, useExtensionFixRequests } from '../extensions/askAgentToFixExtension'

// Kept as this module's export too: the rules are part of what the panel injects.
export { guestScrollbarCss }

// Cap forwarded file content so a huge drop can't choke the IPC bridge / guest.
const MAX_DROP_BYTES = 32 * 1024 * 1024

// -----------------------------------------------------------------------------
// Type declarations for Electron's <webview> element (mirrors BrowserPanel).
// -----------------------------------------------------------------------------

interface WebviewElement extends HTMLElement {
  reload(): void
  getWebContentsId(): number
  send(channel: string, ...args: unknown[]): void
  insertCSS(css: string): Promise<string>
  removeInsertedCSS?(key: string): Promise<void>
  addEventListener(type: string, listener: (event: any) => void): void
  removeEventListener(type: string, listener: (event: any) => void): void
}

// -----------------------------------------------------------------------------
// File-drop forwarding. A Cate file-explorer drag is an in-renderer DnD the
// isolated guest <webview> can never see, AND an HTML overlay can't reliably sit
// above a webview to catch it. So when the extension declares `files.drop` we
// catch the drop at the WINDOW capture phase, hit-test it against this panel's
// rect, read the file host-side (the user's drag authorises it — the guest never
// touches the filesystem), and push the content to the guest on the same
// `cate:event` channel its preload already listens on. OS-file drops are NOT
// handled here: they reach the guest's own DOM natively, so the extension reads
// them itself (file.text()) without any host involvement.
// -----------------------------------------------------------------------------

/** True when the manifest's declared scopes grant file drops. */
function grantsFileDrop(scopes: string[] | undefined): boolean {
  return !!scopes && scopes.some((s) => s === 'files' || s === 'files.drop')
}

/** Clamp `text` so its UTF-8 encoding fits in MAX_DROP_BYTES. The cap is a BYTE
 *  budget, not a code-unit count: multi-byte chars (CJK = 3 bytes, many emoji =
 *  4) mean a string well under `text.length === MAX_DROP_BYTES` can still encode
 *  to 2-4x the budget, so measuring `text.length` under-counts and lets oversized
 *  payloads through webview.send. Measure real bytes, and when truncating, cut on
 *  a UTF-8 sequence boundary so we never split a multi-byte char.
 *  Exported for unit testing. */
export function clampText(text: string): { text: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(text)
  if (bytes.length <= MAX_DROP_BYTES) return { text, truncated: false }
  // Back the cut off any trailing UTF-8 continuation byte (0b10xxxxxx) so we land
  // on a character boundary, then decode the fitting prefix back to a string.
  let end = MAX_DROP_BYTES
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), truncated: true }
}

/** Resolve a drop event into the files to hand the guest. OS drops carry File
 *  objects we read in-renderer (any path, no workspace restriction); Cate
 *  file-explorer drops carry in-workspace paths read over IPC.
 *  Exported for unit testing. */
export async function readDroppedFiles(
  dt: DataTransfer,
  workspaceId: string,
): Promise<CateDroppedFile[]> {
  const out: CateDroppedFile[] = []

  // 1. OS files: content is already in the renderer — read it directly so paths
  //    outside the workspace (e.g. ~/.claude/projects) work without a grant.
  for (const file of Array.from(dt.files ?? [])) {
    try {
      const raw = await file.text()
      const { text, truncated } = clampText(raw)
      let filePath: string | null = null
      try { filePath = window.electronAPI.getPathForFile(file) || null } catch { filePath = null }
      out.push({ name: file.name, path: filePath, text, size: file.size, truncated })
    } catch { /* unreadable file — skip */ }
  }
  if (out.length > 0) return out

  // 2. Cate file-explorer drag: a path (or JSON array of paths) we read via IPC.
  const paths = readCateFilePaths(dt)
  for (const p of paths) {
    try {
      const raw = await window.electronAPI.fsReadFile(p, workspaceId)
      const { text, truncated } = clampText(raw)
      out.push({ name: pathDisplayName(p) || p, path: p, text, truncated })
    } catch { /* denied / unreadable — skip */ }
  }
  return out
}

type LoadState =
  | { phase: 'loading' }
  | { phase: 'ready'; url: string; preloadPath: string }
  /** `lost`: the link's failure, not the extension's. */
  | { phase: 'broken'; message: string; lost?: boolean }

/** How Chromium starts the message of an error nothing caught. */
// eslint-disable-next-line i18next/no-literal-string -- matched, never shown
const UNCAUGHT = 'Uncaught'

type LogLevel = Extract<ExtensionLogEntry['level'], 'warning' | 'error' | 'load' | 'crash' | 'unresponsive'>

/** A `console-message` level as the log names it; null for the levels not kept.
 *  Chromium reports a number (2 warning, 3 error), newer Electron a word. */
export function consoleLogLevel(level: unknown): 'warning' | 'error' | null {
  if (level === 2 || level === 'warning') return 'warning'
  if (level === 3 || level === 'error') return 'error'
  return null
}

// -----------------------------------------------------------------------------
// Component
// -----------------------------------------------------------------------------

export default function ExtensionPanel(props: ExtensionPanelProps) {
  const { panelId, workspaceId, extensionId, extensionItemId } = props
  return <ExtensionFrame workspaceId={workspaceId} panelId={panelId} extensionId={extensionId} itemId={extensionItemId}>
    {content => <ExtensionGuest {...props} reloads={content.reloads} name={content.name} view={content.view} label={content.label} server={content.server} waitedSince={content.since} details={content.details} />}
  </ExtensionFrame>
}

/** The extension's own page, below the frame's header: its webview, or the
 *  broken state when the page didn't load. */
function ExtensionGuest({
  panelId,
  workspaceId,
  nodeId,
  extensionId,
  extensionPanelId,
  reloads,
  name,
  view,
  label,
  server,
  waitedSince,
  details,
}: ExtensionPanelProps & { reloads: number; name: string; view: ExtensionView | undefined; label: string; server: string | undefined; waitedSince: number | null; details: LoadingDetails }) {
  const t = useT()
  // Read through a ref where a new `t` must not start a load: only Reload does.
  const loadReport = useMemo(() => createPanelLoadReport(workspaceId, panelId), [workspaceId, panelId])
  const tRef = useRef(t)
  tRef.current = t
  const webviewRef = useRef<WebviewElement | null>(null)
  const [state, setState] = useState<LoadState>({ phase: 'loading' })
  const stateRef = useRef(state)
  stateRef.current = state
  /** Why the page is taken as not loaded while it goes on loading behind the broken state: it did not
   *  say it is ready in time. Null once it does, and while nothing is wrong. */
  const [late, setLate] = useState<string | null>(null)
  /** The extension is at fault for what is shown, not the link: Reload starts its program again. */
  const faultRef = useRef(false)
  const [reloading, setReloading] = useState(false)
  /** When the load in progress began, the frame's wait for it included. */
  const [since, setSince] = useState(() => waitedSince ?? Date.now())
  // Goes up each time a load starts: the ready bound counts from it.
  const [loadCount, setLoadCount] = useState(0)
  /** The page said it is on screen (`cate.panel.ready()`), for the load in progress. */
  const readyRef = useRef(false)
  const pendingReload = useRef<{
    requestId: string
    stage: 'preparing' | 'address' | 'navigating' | 'committed'
    timer?: ReturnType<typeof setTimeout>
  } | null>(null)
  const finishReload = useCallback((status: 'ready' | 'failed' | 'deferred' | 'held', error?: string) => {
    const request = pendingReload.current
    if (!request) return
    clearTimeout(request.timer)
    pendingReload.current = null
    replyToExtensionReload(status === 'failed'
      ? { requestId: request.requestId, panelId, status, error: error || tRef.current('extensions:states.broken.noPage') }
      : { requestId: request.requestId, panelId, status })
  }, [panelId])
  /** The first console error since the page last started loading. */
  const firstErrorRef = useRef<string | null>(null)
  /** The uncaught error that kept the page from getting ready, while it is loaded again by itself: the same one again won't go away by waiting. */
  const sameErrorRef = useRef<string | null>(null)
  /** Only the newest request for the page's URL may change what is shown. */
  const turnRef = useRef(0)
  /** This mount of the panel: main keeps its hold on the program by it, so a remount whose new
   *  mount opens before this one's close lands keeps the program (GAP-062). */
  const mountIdRef = useRef(`m${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`)
  /** The key of the scrollbar rules injected into the page now on screen. */
  const scrollbarKey = useRef<string | null>(null)

  // Ensure the extension registry is loaded so the manifest (and its scopes) is
  // available even when this panel was opened without going through the toolbar.
  useEffect(() => { ensureExtensionsStarted() }, [])

  // The wrapper element, used to hit-test window-level drops against this panel.
  const rootRef = useRef<HTMLDivElement | null>(null)

  // Does this extension accept file drops? (manifest `files.drop` scope). When it
  // does, the wrapper is a [data-filedrop] target (so the shared indicator shows)
  // and a window-capture listener forwards in-app drops to the guest.
  // A joined workspace's extension is the server's: its scopes are the server's manifest's (REQ-030).
  const where = useWorkspaceExtensions(workspaceId)
  const servedScopes = where.kind === 'served' ? where.served.find(served => served.id === extensionId)?.cateApi : undefined
  const ownDrops = useExtensionsStore((s) =>
    grantsFileDrop(s.entries.find((e) => e.manifest.id === extensionId)?.manifest.cateApi),
  )
  const acceptsDrops = where.kind === 'local' ? ownDrops : grantsFileDrop(servedScopes)

  const log = useCallback((level: LogLevel, message: string, file?: string, line?: number): void => {
    if (!extensionId) return
    try {
      window.electronAPI.extensionPanelLog?.({ extensionId, workspaceId, panelId, level, message, ...(file ? { file } : {}), ...(typeof line === 'number' ? { line } : {}) })
    } catch { /* the log is best effort */ }
  }, [extensionId, workspaceId, panelId])

  const breakWith = useCallback((message: string, lost = false): void => {
    const stage = pendingReload.current?.stage
    if (stage === 'navigating' || stage === 'committed') finishReload('failed', message)
    setState({ phase: 'broken', message, lost })
  }, [finishReload])

  // workspaceId comes from the panel props (renderPanelComponent passes the
  // owning window's workspace). It is NOT read from window.location.search —
  // the main window has no workspaceId query param, so that yielded '' and every
  // reverse-API call (and the server's CATE_API session) resolved no workspace.

  /** Ask main for the page's URL + preload and show it. For a server-backed
   *  extension this also spawns + awaits the server. `inPlace` is a reload: the
   *  webview stays where it is and loads the installed code again (REQ-019). `follow`: the
   *  program behind it restarted or was given up on (GAP-057): no restart is asked for. `itself`: nobody
   *  asked for it, the page failed: the program, which other windows share, is left alone. */
  const load = useCallback(async (inPlace: boolean, { preserveFocus, follow, itself }: { preserveFocus?: boolean; follow?: boolean; itself?: boolean } = {}): Promise<void> => {
    if (!extensionId) return
    if (nodeId) setPanelContentSize(panelId, null)
    const turn = ++turnRef.current
    const before = stateRef.current
    setReloading(inPlace)
    // Compared from the new load on: until then the page that failed may go on throwing it.
    const failedWith = itself && !readyRef.current && firstErrorRef.current?.startsWith(UNCAUGHT) ? firstErrorRef.current : null
    sameErrorRef.current = null
    if (inPlace) {
      setSince(Date.now())
      // Asking again is allowed once the extension was reloaded.
      if (!itself) forgetExtensionFix(extensionId)
      // A crashed server gets a fresh crash budget, as Retry gave it.
      if (!faultRef.current) setLate(null)
      else if (!follow && !itself) await window.electronAPI.extensionServerRestart({ extensionId, workspaceId }).catch(() => undefined)
    } else { setState({ phase: 'loading' }); setLate(null) }
    let next: LoadState
    try {
      const res = await window.electronAPI.extensionProxyUrl({ extensionId, workspaceId, panelId, mountId: mountIdRef.current })
      next = res && 'url' in res ? { phase: 'ready', url: res.url, preloadPath: res.preloadPath }
        : res && 'error' in res ? { phase: 'broken', message: failureText({ ...res, message: res.error }, res.error) }
          : { phase: 'broken', message: tRef.current('panels:extension.notFound') }
      // Not on a joined server's list (or removed there) by the time it was opened: the frame reads
      // the server's list again and shows that state in place of this one.
      if (!res) void useExtensionsStore.getState().refreshServed(workspaceId)
    } catch {
      next = { phase: 'broken', message: tRef.current('extensions:states.broken.noPage') }
    }
    if (turn !== turnRef.current) return
    if (preserveFocus && interactingResourcePanel(extensionId) === panelId) {
      setReloading(false)
      finishReload('held')
      return
    }
    readyRef.current = false
    firstErrorRef.current = null
    sameErrorRef.current = failedWith
    setState(next)
    setLate(null)
    setReloading(false)
    if (next.phase === 'broken') finishReload('failed', next.message)
    else if (pendingReload.current) {
      pendingReload.current.stage = 'address'
      replyToExtensionReload({ requestId: pendingReload.current.requestId, panelId, status: 'address' })
    }
    setLoadCount(count => count + 1)
    // The same address shows the same page until it is asked for again.
    if (inPlace && next.phase === 'ready' && before.phase === 'ready' && before.url === next.url) {
      try { webviewRef.current?.reload() } catch { /* not attached yet: it loads by itself */ }
    }
  }, [extensionId, workspaceId, panelId, nodeId, finishReload])

  // First load; again when the slot is reused for another extension or panel.
  useEffect(() => {
    if (!pendingReload.current) void load(false)
    // A counter, not a node: the answer to a load this effect started must find it moved on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => { turnRef.current++ }
  }, [load, extensionPanelId])

  const reload = useCallback((requestId?: string, preserveFocus?: boolean, follow?: boolean) => {
    if (requestId) {
      if (pendingReload.current?.requestId === requestId) return
      finishReload('failed', tRef.current('extensions:dataRefusals.reloadSuperseded'))
      pendingReload.current = { requestId, stage: 'preparing' }
      replyToExtensionReload({ requestId, panelId, status: 'accepted' })
    } else if (pendingReload.current) return
    void load(true, { preserveFocus, follow })
  }, [finishReload, load, panelId])

  // Reload: the user's (the ⋯ menu) and the agent's (`extension reload`).
  // Besides one that failed (useReloadOnce), nothing else reloads a panel: source files changing do not (INV-12).
  const firstReloads = useRef(reloads)
  useEffect(() => {
    if (reloads === firstReloads.current) return
    firstReloads.current = reloads
    reload()
  }, [reloads, reload])
  useLayoutEffect(() => {
    if (!extensionId) return
    const unregister = registerExtensionReloadGuest(panelId, extensionId, reload)
    return () => {
      unregister()
      finishReload('deferred')
    }
  }, [extensionId, extensionPanelId, panelId, reload, finishReload])

  // On unmount, tell main this server-backed panel closed so it can start the
  // grace timer (and stop the server when the last panel leaves). Harmless for
  // frontend-only extensions (main ignores unknown sessions).
  useEffect(() => {
    const mountId = mountIdRef.current
    return () => {
      if (!extensionId) return
      try { window.electronAPI.extensionPanelClosed({ extensionId, workspaceId, panelId, mountId }) } catch { /* ignore */ }
    }
  }, [extensionId, workspaceId, panelId])

  // An extension the agent built says when its first render is on screen; one
  // that hasn't within the bound didn't load (REQ-018.1). Extensions from
  // before that never say so, and are not held to it.
  const mustSayReady = view?.origin === 'agent'
  const mustSayReadyRef = useRef(mustSayReady)
  mustSayReadyRef.current = mustSayReady
  const ready = state.phase === 'ready'
  /** The page's address: what a logged file is named against. */
  const pageUrl = state.phase === 'ready' ? state.url : null
  /** The load that was already given up on. */
  const expiredRef = useRef(-1)
  const expireReady = useCallback(() => {
    if (readyRef.current || expiredRef.current === turnRef.current) return
    expiredRef.current = turnRef.current
    loadReport.failed('timeout')
    if (nodeId) setPanelContentSize(panelId, null)
    const message = tRef.current('extensions:states.broken.notReady', { seconds: PANEL_READY_TIMEOUT_MS / 1000 })
    log('load', message)
    const shown = firstErrorRef.current ?? message
    finishReload('failed', shown)
    setLate(shown)
  }, [nodeId, panelId, log, finishReload, loadReport])
  useEffect(() => {
    if (!ready || !mustSayReady || readyRef.current || pendingReload.current) return
    const turn = turnRef.current
    const timer = setTimeout(() => {
      if (turn === turnRef.current) expireReady()
    }, PANEL_READY_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [ready, mustSayReady, loadCount, expireReady])

  // What a joined page has received for the load in progress; an earlier load's count isn't its own.
  const askProgress = useCallback(async () => {
    let pageId: number | undefined
    try { pageId = webviewRef.current?.getWebContentsId() } catch { /* not attached yet */ }
    const received = pageId === undefined ? null : await window.electronAPI.extensionLoadProgress({ pageId })
    return received && received.startedAt >= since ? received : null
  }, [since])
  /** What the link lost that the page can't do without: its code, and the data it needs to say it is ready. */
  const lostFiles = useCallback((received: ExtensionLoadProgress | null): string | null => {
    const names = received?.files.filter(file => file.state === 'failed' && (file.kind === 'code' || (mustSayReadyRef.current && file.kind === 'data'))).map(file => file.name) ?? []
    return server !== undefined && names.length > 0 ? tRef.current('extensions:states.loading.lostFiles', { server, files: names.join(', ') }) : null
  }, [server])
  /** Run `next` with what the link lost of the load in progress, if anything; at once on this computer. */
  const withLostFiles = useCallback((next: (lost: string | null) => void): void => {
    if (server === undefined) { next(null); return }
    const turn = turnRef.current
    void askProgress().catch(() => null).then(received => { if (turn === turnRef.current) next(lostFiles(received)) })
  }, [server, askProgress, lostFiles])
  // Read through a ref: a new load must not take the page's listeners down.
  const withLostFilesRef = useRef(withLostFiles)
  withLostFilesRef.current = withLostFiles

  /** The page is on its way up: it has neither said it is ready, finished loading (one that never says), nor failed. */
  const [shown, setShown] = useState(false)
  /** A page that never says it is ready can be used from here on, though it may still load pictures. */
  const [usable, setUsable] = useState(false)
  useEffect(() => { setShown(false); setUsable(false) }, [loadCount])
  useTrackedLoad(state.phase === 'loading' || (ready && !shown && late === null))

  // Only the server's pages, and those that say when they are ready, are covered until they can be used.
  const onItsWay = state.phase === 'loading' || (ready && (mustSayReady ? !shown : server !== undefined && !usable))
  const { elapsed, progress } = useLoadStatus(onItsWay, since, server !== undefined && ready && !reloading ? askProgress : undefined)
  /** A joined page the link failed: files it lost, or data the server never answered. Not the extension's fault. */
  const lost = state.phase === 'broken' ? (state.lost ? state.message : null)
    : lostFiles(progress) ?? (server !== undefined && !!progress && progress.callsFailed > 0 && elapsed >= SLOW_AFTER_MS ? t('extensions:states.loading.lostData', { server }) : null)
  /** A joined page that is late may only be on a slow link. It didn't load when it threw, or when it
   *  has all it asked for and still isn't ready (it may name a file it never asks for). */
  const lateIsBroken = server === undefined || !!firstErrorRef.current?.startsWith(UNCAUGHT)
    || (!!progress && progress.done > 0 && !progress.files.some(file => file.state === 'loading') && progress.callsOpen === 0 && progress.quietMs >= PANEL_READY_TIMEOUT_MS)

  // A press that began in the panel and is released over this page never reaches
  // the panel, which would go on dragging with no button down. Tell it; its
  // preload ends the press it has not seen released, if there is one.
  useEffect(() => {
    const onRelease = (): void => { try { webviewRef.current?.send(CATE_POINTER_RELEASED) } catch { /* guest not attached */ } }
    window.addEventListener('pointerup', onRelease, true)
    return () => window.removeEventListener('pointerup', onRelease, true)
  }, [])

  // In-app (Cate file-explorer) drags are an HTML5 DnD the isolated guest
  // <webview> can't see — and while the cursor is over the webview it captures
  // the drag, so neither the host's drop handler nor the shared drop indicator
  // ever fire over the panel. Fix: while a Cate drag is in flight, make the
  // webview transparent to hit-testing (pointer-events:none) so dragover/drop
  // fall through to the host DOM. The shared tracker can then find this panel's
  // [data-filedrop] wrapper (indicator shows), and we hit-test the drop against
  // it, read the file host-side, and push it to the guest on the `cate:event`
  // channel its preload listens on. OS-file drags (types are just 'Files') are
  // left alone — the guest handles those natively via its own DOM.
  useEffect(() => {
    if (!acceptsDrops || !ready || late !== null) return

    const setPassthrough = (on: boolean): void => {
      const webview = webviewRef.current
      if (webview) webview.style.pointerEvents = on ? 'none' : ''
    }

    const onDragOver = (e: DragEvent): void => {
      if (hasCateFileDrag(e.dataTransfer)) setPassthrough(true)
    }
    const onDragLeave = (e: DragEvent): void => {
      // relatedTarget null === cursor left the window entirely.
      if (!e.relatedTarget) setPassthrough(false)
    }
    const onDragEnd = (): void => setPassthrough(false)
    const onWindowDrop = (e: DragEvent): void => {
      setPassthrough(false)
      const dt = e.dataTransfer
      const root = rootRef.current
      const webview = webviewRef.current
      if (!dt || !root || !webview || !hasCateFileDrag(dt)) return
      const r = root.getBoundingClientRect()
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return
      // The drop is over this panel: claim it so the canvas/dock doesn't also open
      // the file, then forward the content to the guest.
      e.preventDefault()
      e.stopPropagation()
      void readDroppedFiles(dt, workspaceId).then((files) => {
        if (files.length === 0) return
        try {
          webview.send(CATE_HOST_EVENT, { panelId, topic: 'files.drop', payload: { files } })
        } catch { /* guest gone */ }
      })
    }

    window.addEventListener('dragover', onDragOver, true)
    window.addEventListener('dragleave', onDragLeave, true)
    window.addEventListener('dragend', onDragEnd, true)
    window.addEventListener('drop', onWindowDrop, true)
    return () => {
      window.removeEventListener('dragover', onDragOver, true)
      window.removeEventListener('dragleave', onDragLeave, true)
      window.removeEventListener('dragend', onDragEnd, true)
      window.removeEventListener('drop', onWindowDrop, true)
      setPassthrough(false)
    }
  }, [acceptsDrops, ready, late, workspaceId, panelId])

  // The guest's life: register it with the portal registry once it's up
  // (mirrors BrowserPanel), record what it logs and how it fails (REQ-027.1),
  // and hear it say it is ready.
  useLayoutEffect(() => {
    if (!ready || !pageUrl) return
    const webview = webviewRef.current
    if (!webview) return
    loadReport.begin()
    const unbindWheel = bindWebviewWheel(webview)
    const unbindWatching = bindWebviewWatching(webview, workspaceId)
    let dataUpdate: { id: number; withdraw: () => void } | undefined
    let applyingUpdate: { id: number; finish: (applied: boolean) => void } | undefined
    let requestId = 0
    const askGuestToApply = (updateId?: number) => new Promise<void>((resolve, reject) => {
      const id = ++requestId
      const finish = (applied: boolean) => {
        clearTimeout(timer)
        applyingUpdate = undefined
        if (applied) resolve()
        else reject(new Error())
      }
      const timer = setTimeout(() => finish(false), PANEL_READY_TIMEOUT_MS)
      applyingUpdate = { id, finish }
      try { webview.send(CATE_PANEL_APPLY_UPDATE, id, updateId) } catch { finish(false) }
    })
    const unregisterPrepare = registerPanelActionPreparation(panelId, () => askGuestToApply())
    const clearDataUpdate = (): void => {
      dataUpdate?.withdraw()
      dataUpdate = undefined
    }
    const clearContentSize = (): void => { if (nodeId) setPanelContentSize(panelId, null) }
    const onStartNavigation = (event: { isMainFrame: boolean; isInPlace: boolean }): void => {
      if (!event.isMainFrame || event.isInPlace) return
      loadReport.begin()
      clearContentSize()
      clearDataUpdate()
      applyingUpdate?.finish(false)
      const request = pendingReload.current
      if (request?.stage === 'address') {
        firstErrorRef.current = null
        request.stage = 'navigating'
        request.timer = setTimeout(expireReady, PANEL_READY_TIMEOUT_MS)
        replyToExtensionReload({ requestId: request.requestId, panelId, status: 'navigating' })
      }
    }
    const onStopLoading = (): void => {
      if (mustSayReadyRef.current) return
      loadReport.ready()
      setShown(true)
      if (pendingReload.current?.stage === 'committed') finishReload('ready')
    }
    const onDomReady = (): void => {
      loadReport.attached(webview)
      if (!mustSayReadyRef.current) withLostFilesRef.current(lost => lost ? breakWith(lost, true) : setUsable(true))
      try { portalRegistry.register(panelId, webview as any) } catch { /* ignore */ }
      // A new page has none of the rules injected into the one before it.
      scrollbarKey.current = null
      void refreshScrollbarCss(webview, null).then((key) => { scrollbarKey.current = key })
    }
    const onConsole = (event: { level?: unknown; message?: string; line?: number; sourceId?: string }): void => {
      const level = consoleLogLevel(event.level)
      if (level) log(level, String(event.message ?? ''), panelFile(event.sourceId, pageUrl), event.line)
      if (level === 'error' && !firstErrorRef.current && event.message) firstErrorRef.current = String(event.message)
      if (level === 'error' && mustSayReadyRef.current && sameErrorRef.current !== null && firstErrorRef.current === sameErrorRef.current) expireReady()
    }
    // -3 is an aborted load (a reload, a redirect), not a failure.
    const onFailLoad = (event: { errorCode?: number; errorDescription?: string; validatedURL?: string; isMainFrame?: boolean }): void => {
      if (event.errorCode === -3) return
      const reason = event.errorDescription || String(event.errorCode ?? '')
      log('load', reason, panelFile(event.validatedURL, pageUrl))
      if (event.isMainFrame !== false) {
        loadReport.failed(event.errorCode === undefined ? 'load-failed' : `chromium-${Math.abs(event.errorCode)}`)
        clearContentSize()
        withLostFilesRef.current(lost => breakWith(lost ?? tRef.current('extensions:states.broken.loadFailed', { reason }), lost !== null))
      }
    }
    // The page was answered with an error (its entry file is missing): no load fails, but nothing loaded.
    const onNavigate = (event: { httpResponseCode?: number; url?: string }): void => {
      if (pendingReload.current?.stage === 'navigating') pendingReload.current.stage = 'committed'
      const code = event.httpResponseCode
      if (typeof code !== 'number' || code < 400) return
      // eslint-disable-next-line i18next/no-literal-string -- protocol status, not prose
      const reason = `HTTP ${code}`
      log('load', reason, panelFile(event.url, pageUrl))
      loadReport.failed(`http-${code}`)
      clearContentSize()
      withLostFilesRef.current(lost => breakWith(lost ?? tRef.current('extensions:states.broken.loadFailed', { reason }), lost !== null))
    }
    const onGone = (event: { details?: { reason?: string } }): void => {
      clearContentSize()
      const reason = event.details?.reason
      if (reason === 'clean-exit') return
      // eslint-disable-next-line i18next/no-literal-string -- Chromium's reason word
      const why = reason || 'crashed'
      log('crash', why)
      breakWith(tRef.current('extensions:states.broken.crashed', { reason: why }))
    }
    // eslint-disable-next-line i18next/no-literal-string -- log entry, read by the agent
    const onUnresponsive = (): void => { log('unresponsive', 'The panel stopped responding') }
    const onIpc = (event: { channel?: string; args?: unknown[] }): void => {
      if (event.channel === 'cate:sourcePanelInteraction') webview.dispatchEvent(new Event('source-panel-interaction', { bubbles: true }))
      if (event.channel === CATE_PANEL_DEFER_UPDATE) {
        const [id, available] = event.args ?? []
        if (typeof id === 'number' && available === true) {
          clearDataUpdate()
          const withdraw = offerPanelAction(panelId, 'data', async () => { await askGuestToApply(id); return true })
          dataUpdate = { id, withdraw }
        } else if (dataUpdate && dataUpdate.id === id) clearDataUpdate()
      }
      if (event.channel === CATE_PANEL_UPDATE_RESULT) {
        const [id, applied] = event.args ?? []
        if (applyingUpdate && applyingUpdate.id === id) applyingUpdate.finish(applied === true)
      }
      if (event.channel === CATE_PANEL_READY) {
        if (pendingReload.current && pendingReload.current.stage !== 'committed') return
        readyRef.current = true
        loadReport.ready()
        setShown(true)
        setLate(null)
        const error = firstErrorRef.current
        finishReload(error ? 'failed' : 'ready', error ?? undefined)
      }
      if (nodeId && event.channel === CATE_PANEL_CONTENT_SIZE) {
        const size = event.args?.[0]
        if (size === null || isPanelContentSize(size)) setPanelContentSize(panelId, size)
      }
    }
    // Context Service [ASSUMPTION-01] fallback (REQ-019 AC2): a click into the
    // guest focuses the <webview> element without any canvas pointer-down, so
    // adopt the focus as this panel becoming the active panel.
    const onGuestFocus = (): void => { adoptGuestFocus(workspaceId, panelId, nodeId) }
    const listeners: Array<[string, (event: any) => void]> = [
      ['dom-ready', onDomReady], ['console-message', onConsole], ['did-fail-load', onFailLoad], ['did-navigate', onNavigate],
      ['did-start-navigation', onStartNavigation],
      ['render-process-gone', onGone], ['unresponsive', onUnresponsive], ['ipc-message', onIpc], ['did-stop-loading', onStopLoading], ['focus', onGuestFocus],
    ]
    for (const [type, listener] of listeners) webview.addEventListener(type, listener)
    // Main forwards the guest webContents' own focus event, which also covers
    // focus that never passed through the host DOM.
    const unsubscribeGuestFocus = window.electronAPI.onContextGuestFocus?.(({ webContentsId }) => {
      try { if (webview.getWebContentsId() === webContentsId) onGuestFocus() } catch { /* guest not attached yet */ }
    }) ?? (() => {})
    return () => {
      unregisterPrepare()
      clearDataUpdate()
      applyingUpdate?.finish(false)
      clearContentSize()
      unbindWheel()
      unbindWatching()
      try { portalRegistry.unregister(panelId) } catch { /* ignore */ }
      for (const [type, listener] of listeners) webview.removeEventListener(type, listener)
      unsubscribeGuestFocus()
    }
  }, [ready, pageUrl, panelId, workspaceId, nodeId, log, breakWith, finishReload, expireReady, loadReport])

  // A theme switch re-colours the open page in place (REQ-020): the page gets
  // the new theme as an event, and the scrollbar rules are replaced. No reload.
  useEffect(() => subscribeTheme((theme) => {
    const webview = webviewRef.current
    if (!webview || stateRef.current.phase !== 'ready') return
    if (!sendPanelTheme(webview, panelId, theme)) return
    const previous = scrollbarKey.current
    scrollbarKey.current = null
    void refreshScrollbarCss(webview, previous).then((key) => { scrollbarKey.current = key })
  }), [panelId])

  const version = view?.version ?? 0
  const fixDisabled = useExtensionFixRequests((requests) => !extensionId || fixAlreadyAsked(requests, extensionId, version))

  const error = state.phase === 'broken' ? state.message : lost ?? (lateIsBroken && late !== null ? firstErrorRef.current ?? late : null)
  faultRef.current = error !== null && lost === null
  // No page yet has said whether it works: a new one is asked for before the user is.
  const { hidden, again } = useReloadOnce({ failure: error, working: ready && shown && !reloading, reload: () => load(true, { itself: true }) })
  const status = <LoadingState name={label} server={server} step={state.phase !== 'ready' || reloading ? 'open' : 'files'} elapsed={elapsed} progress={progress} again={again} details={details} reloading={reloading} onReload={() => { void load(true) }} />
  if (state.phase === 'loading' || (state.phase === 'broken' && hidden)) return <div data-extension-loading className="h-full w-full bg-surface-0">{status}</div>

  let broken: ReactNode = null
  if (error !== null && !hidden) {
    const onFix = (): void => {
      if (!extensionId) return
      void askAgentToFixExtension({ extensionId, version, error, workspaceId, name, buildChat: view?.buildChat ?? null, originPanelId: panelId }).then((sent) => {
        // Nothing was sent and nothing is on its way: say so (a second press while one is going says nothing).
        if (sent || fixAlreadyAsked(useExtensionFixRequests.getState(), extensionId, version)) return
        const lead = t('extensions:menu.failed.fixLead')
        const what = t('extensions:menu.failed.fixFailed')
        showTransientNotice({ state: 'error', lead, what, text: noticeText(lead, what) })
      })
    }
    broken = <BrokenState error={error} fixDisabled={fixDisabled} onFix={lost ? undefined : onFix} lost={lost && server ? t('extensions:states.loading.lost', { name: label, server }) : undefined} reloading={reloading} onReload={() => { void load(true) }} />
  }
  if (state.phase === 'broken') return broken

  // src follows the address main gave: the same address is never navigated
  // again by a re-render, and Reload reloads it in place. Keyed by panelId +
  // extensionId so a reused slot pointed at a different extension remounts with
  // a fresh webContents. Security-conscious attributes match BrowserPanel: no
  // nodeintegration; per-extension persistent partition. data-filedrop on the
  // wrapper (not an overlay) lets the shared drag tracker find this target; the
  // drop effect above toggles the webview to pointer-events:none during a Cate
  // drag so hit-testing reaches the wrapper.
  const fileDropProps = acceptsDrops && late === null ? { 'data-filedrop': 'extension', 'data-filedrop-id': panelId } : {}
  return (
    <div
      ref={rootRef}
      className="relative h-full w-full bg-surface-0"
      {...fileDropProps}
    >
      <webview
        data-extension-panel-id={panelId}
        data-extension-loading={!shown || reloading ? true : undefined}
        key={`${panelId}:${extensionId}`}
        ref={webviewRef as any}
        src={state.url}
        preload={`file://${state.preloadPath}`}
        className="h-full w-full bg-[var(--surface-0)]"
        partition={`persist:ext-${extensionId}`}
        {...(late === null ? {} : { inert: '' })} data-testid="extension-webview"
      />
      {/* Over the page, not instead of it: hiding the page would stop it from finishing. */}
      {broken ? <div className="absolute inset-0">{broken}</div> : (elapsed >= STATUS_AFTER_MS || again) && onItsWay && <div className="absolute inset-0">{status}</div>}
    </div>
  )
}
