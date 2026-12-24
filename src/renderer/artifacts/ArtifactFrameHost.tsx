// The frame box (Build Spec C-3): an isolated <webview> in the artifact
// session, edge to edge below the header. The viewer passes the ready
// version's text and the theme in; the frame reports ready / error / data /
// link back (Requirements §7.4). The preload also forwards canvas pinch input.
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import {
  ARTIFACT_FRAME_CHANNEL, ARTIFACT_FRAME_PARTITION, ARTIFACT_FRAME_URL, parseFrameMessage,
  type ArtifactFrameTheme, type ArtifactKind, type FrameToViewer, type ViewerToFrame,
} from '../../shared/artifacts'
import { t } from '../../shared/i18n'
import { bindWebviewWheel } from '../canvas/webviewWheel'
import { bindWebviewWatching } from '../canvas/webviewWatching'
import log from '../lib/logger'
import { createPanelLoadReport } from '../lib/loading/panelLoadReport'
import { trackLoad } from '../lib/loading/loadQueue'

export interface FrameHostProps {
  kind: ArtifactKind
  text: string
  /** Identifies the ready version; a new one is sent into the running frame. */
  hash: string
  theme: ArtifactFrameTheme
  /** Start from this data instead of the file's data block: the user's unsent
   *  changes, when a viewer that went away comes back (REQ-030). */
  restore?: { value: unknown }
  onMessage: (message: FrameToViewer) => void
  onGuestFocus?: () => void
  nodeId?: string
  workspaceId?: string
  panelId?: string
}
export interface FrameHostHandle { reload(): void }

type WebviewElement = HTMLElement & {
  send(channel: string, ...args: unknown[]): void
  reload(): void
  getWebContentsId(): number
}

/** How long a frame may take to answer `ready` or `error` after it was sent
 *  the artifact, before the viewer calls it a failed load (REQ-006.2). */
export const FRAME_LOAD_TIMEOUT_MS = 5_000

export const ArtifactFrameHost = forwardRef<FrameHostHandle, FrameHostProps>(function ArtifactFrameHost({ kind, text, hash, theme, restore, onMessage, onGuestFocus, nodeId, workspaceId, panelId }, ref) {
  const [loadReport] = useState(() => createPanelLoadReport(workspaceId, panelId))
  const webview = useRef<WebviewElement | null>(null)
  const ready = useRef(false)
  /** The frame failed to load or its process died: a new version needs a fresh page, not a message. */
  const dead = useRef(false)
  const latest = useRef({ kind, text, theme, restore, onMessage })
  latest.current = { kind, text, theme, restore, onMessage }
  const post = (message: ViewerToFrame) => { try { webview.current?.send(ARTIFACT_FRAME_CHANNEL, message) } catch { /* guest gone */ } }
  const waiting = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** When the artifact now on its way was asked for, for the log. */
  const asked = useRef<number | null>(performance.now())
  const loadEnded = useRef<(() => void) | null>(null)
  const answered = () => { if (waiting.current) clearTimeout(waiting.current); waiting.current = null }
  const failed = (message: string, code: string) => {
    loadReport.failed(code)
    answered()
    loadEnded.current?.()
    latest.current.onMessage({ type: 'error', kind: 'load', message })
  }
  /** A page that never reached dom-ready cannot be sent anything: like a failed
   *  load, the next version needs a fresh page. One that only never answered is alive. */
  const timedOut = () => { log.warn(`[artifact load] no answer in ${FRAME_LOAD_TIMEOUT_MS / 1000} s`); if (!ready.current) dead.current = true; failed(t('panels:artifact.broken.loadTimedOut', { seconds: FRAME_LOAD_TIMEOUT_MS / 1000 }), 'timeout') }
  /** Wait for the frame page itself; a page that never gets as far as dom-ready
   *  and reports no failed load would otherwise leave the viewer pending. */
  const awaitPage = () => { answered(); waiting.current = setTimeout(timedOut, FRAME_LOAD_TIMEOUT_MS) }
  const reloadPage = () => { loadReport.begin(); asked.current = performance.now(); ready.current = false; dead.current = false; awaitPage(); webview.current?.reload() }
  /** Send the artifact in, and expect an answer: a frame page that loaded
   *  without its scripts never says anything. */
  const postSource = () => {
    const { restore: restored } = latest.current
    post({ type: 'source', kind: latest.current.kind, text: latest.current.text, ...(restored ? { data: restored.value } : {}) })
    answered()
    waiting.current = setTimeout(timedOut, FRAME_LOAD_TIMEOUT_MS)
  }

  // reloadPage reads only refs, so the first one serves for the frame's life.
  useImperativeHandle(ref, () => ({ reload: reloadPage }), []) // eslint-disable-line react-hooks/exhaustive-deps

  // A placement change can move the frame between the canvas and a dock.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (webview.current) return bindWebviewWheel(webview.current) }, [nodeId])
  // A watching screen's frame takes no input (Always-On Server Fixes REQ-012).
  useEffect(() => { if (webview.current) return bindWebviewWatching(webview.current) }, [])

  useEffect(() => {
    const element = webview.current
    if (!element) return
    loadReport.begin()
    loadEnded.current = trackLoad()
    awaitPage()
    const onReady = () => {
      loadReport.attached(element)
      ready.current = true
      post({ type: 'theme', theme: latest.current.theme })
      postSource()
    }
    const onIpc = (event: Event) => {
      const { channel, args } = event as Event & { channel: string; args: unknown[] }
      if (channel !== ARTIFACT_FRAME_CHANNEL) return
      const message = parseFrameMessage(args?.[0])
      if (!message) return
      if (message.type === 'ready' && asked.current !== null) {
        log.info(`[artifact load] ready in ${((performance.now() - asked.current) / 1000).toFixed(1)} s`)
        asked.current = null
      }
      if (message.type === 'ready') loadReport.ready()
      if (message.type === 'error') {
        if (message.kind === 'render') loadReport.renderError(message.message)
        loadReport.failed(`artifact-${message.kind}`)
      }
      if (message.type === 'ready' || message.type === 'error') { answered(); loadEnded.current?.() }
      latest.current.onMessage(message)
    }
    // The frame page itself did not load (REQ-006.2). -3 is an aborted load (a reload), not a failure.
    const onFailLoad = (event: Event) => {
      const { errorCode, errorDescription, isMainFrame } = event as Event & { errorCode: number; errorDescription?: string; isMainFrame?: boolean }
      if (isMainFrame === false || errorCode === -3) return
      ready.current = false
      dead.current = true
      failed(t('panels:artifact.broken.loadFailed', { reason: errorDescription || String(errorCode) }), `chromium-${Math.abs(errorCode)}`)
    }
    // The frame's process died (out of memory, a crash): the artifact is gone.
    const onGone = (event: Event) => {
      const reason = (event as Event & { details?: { reason?: string } }).details?.reason
      if (reason === 'clean-exit') return
      ready.current = false
      dead.current = true
      failed(t('panels:artifact.broken.crashed', { reason: reason || 'crashed' }), 'crashed')
    }
    const listeners: Array<[string, (event: Event) => void]> = [['dom-ready', onReady], ['ipc-message', onIpc], ['did-fail-load', onFailLoad], ['render-process-gone', onGone]]
    for (const [name, listener] of listeners) element.addEventListener(name, listener)
    return () => { answered(); loadEnded.current?.(); for (const [name, listener] of listeners) element.removeEventListener(name, listener) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ⌘⇧⏎ pressed inside the frame never reaches this document, so main reports
  // it and it is replayed here, on the frame's element: the viewer's pending
  // strip hears it as if it was pressed in the viewer (REQ-029.3/.4).
  useEffect(() => window.electronAPI?.onArtifactSendKey?.(({ webContentsId }) => {
    const element = webview.current
    let own = false
    try { own = !!element && element.getWebContentsId() === webContentsId } catch { /* not attached yet */ }
    if (own) element!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))
  }), [])

  // A pointer press inside the guest can bypass the host panel's focus handler.
  useEffect(() => window.electronAPI?.onContextGuestFocus?.(({ webContentsId }) => {
    const element = webview.current
    if (!element) return
    let own: boolean
    try { own = element.getWebContentsId() === webContentsId } catch { return /* guest not attached */ }
    if (own) onGuestFocus?.()
  }), [onGuestFocus])

  // A press that began in the artifact and is released over this page never
  // reaches the frame, which would go on dragging with no button down. Tell it.
  useEffect(() => {
    const onRelease = () => { if (ready.current) post({ type: 'pointer:released' }) }
    window.addEventListener('pointerup', onRelease, true)
    return () => window.removeEventListener('pointerup', onRelease, true)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // A new ready version replaces the artifact in place (REQ-005.2, REQ-009.3).
  // A frame that failed to load or died gets a fresh page, which is sent the
  // new version when it is ready: the version Ask the agent to fix asked for.
  const firstHash = useRef(true)
  useEffect(() => {
    if (firstHash.current) { firstHash.current = false; return }
    if (ready.current) { loadReport.begin(); asked.current = performance.now(); postSource() }
    else if (dead.current) reloadPage()
  }, [hash]) // eslint-disable-line react-hooks/exhaustive-deps
  // Theme switches re-colour in place, without a reload (REQ-004.2).
  useEffect(() => { if (ready.current) post({ type: 'theme', theme }) }, [theme])

  return <webview
    ref={webview as never}
    src={ARTIFACT_FRAME_URL}
    partition={ARTIFACT_FRAME_PARTITION}
    data-artifact-frame
    data-artifact-frame-version={hash}
    className="h-full w-full bg-[var(--surface-0)]"
  />
})
