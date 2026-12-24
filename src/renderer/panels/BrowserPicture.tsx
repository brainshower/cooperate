import { useCallback, useEffect, useRef, useState } from 'react'
import { CircleNotch } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { SecondaryButton } from '../settings/SettingsComponents'
import { fitPicture, toPagePoint } from '../../shared/pictureFit'
import { takeRestore } from '../lib/browser/restoredTab'
import { ServedBrowserView, type ServedPictureEvent } from '../lib/browser/servedBrowserView'
import { refuseWhileWatching, watchingWorkspace, WHEEL_GESTURE_GAP_MS } from '../lib/workspace/workspaceControl'
import { flushLiveLayouts } from '../lib/workspace/liveLayout'
import { views } from '../lib/workspace/liveLayoutState'
import { useAppStore } from '../stores/appStore'
import { WebviewErrorOverlay } from './WebviewErrorOverlay'

// A joined workspace's browser panel, shown as the server's pictures (Always-On
// Server REQ-023, REQ-024; Build Spec C-17). The page runs on the server; this
// window draws each picture once decoded, acknowledges it then (so the server
// paces to this screen), and sends clicks, keys, text, scrolling and copy
// requests back. States: Live, First picture (spinner, words after 1 s),
// Stalled (5 s with neither a picture nor the server's answer after this
// screen's input, or the page stopped: the last picture dimmed, Try Again), Can't run (the server can't
// make pages). A slower link shows only a softer picture: no badge. The agent's
// cursor (`overlay`) is laid over the picture where it is drawn, at its scale.

/** E2E only (`__cateE2E.holdBrowserReopen`): a rejoin doesn't open the panels again, so a
 *  stalled panel can be seen and Try Again shown to recover it (T-E-23.3.14). */
let reopenHeld = false
export function holdRejoinReopen(hold: boolean): void { reopenHeld = hold }

/** Words under the spinner after this long (C-17 First picture). */
export const WAITING_WORDS_MS = 1_000
/** No picture and no answer from the server this long after this screen's input: stalled (D-B5). */
export const STALL_MS = 5_000
// How long the wheel is quiet before the next wheel event is a new gesture (Fixes REQ-013
// AC5, Spec §7.7): one value for the picture and the server window's native page.
export { WHEEL_GESTURE_GAP_MS }

/** Pointer moves sent at most this often while no button is down. */
const HOVER_MS = 50

type PictureState = 'waiting' | 'live' | 'stalled' | 'cantRun'

const MODIFIERS = (event: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) =>
  (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0)
const BUTTONS = ['left', 'middle', 'right'] as const

export function BrowserPicture({
  initialTab,
  panelId,
  workspaceId,
  jar,
  src,
  active,
  hidden,
  server,
  inControl,
  onElement,
  overlay,
}: {
  panelId: string
  workspaceId: string
  jar: string
  initialTab?: import('../../shared/types').BrowserTab
  /** The page to open when the server has none for this panel yet. */
  src: string
  active: boolean
  hidden: boolean
  /** The server's name (C-17 can't-run words); null on the server's own window, which is "this computer". */
  server: string | null
  inControl?: boolean
  onElement(element: ServedBrowserView | null): void
  /** Drawn over the picture, in page pixels × `scale` (the agent's cursor, C-17). */
  overlay?: (scale: number) => React.ReactNode
}) {
  const t = useT()
  const boxRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const viewRef = useRef<ServedBrowserView | null>(null)
  const pageRef = useRef({ width: 0, height: 0 })
  const [state, setState] = useState<PictureState>('waiting')
  const [hasPicture, setHasPicture] = useState(false)
  const hasPictureRef = useRef(false)
  hasPictureRef.current = hasPicture
  const [waitingWords, setWaitingWords] = useState(false)
  const [attempt, setAttempt] = useState(0)
  // Re-placed when the panel or the page changes size.
  const [, setFitKey] = useState('')
  const refit = useCallback(() => {
    const element = boxRef.current
    setFitKey(`${element?.clientWidth ?? 0}x${element?.clientHeight ?? 0}:${pageRef.current.width}x${pageRef.current.height}`)
  }, [])
  const stallTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const visible = active && !hidden
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const onElementRef = useRef(onElement)
  onElementRef.current = onElement
  const tabRef = useRef(initialTab)
  const srcRef = useRef(src)
  srcRef.current = src

  const box = () => {
    const element = boxRef.current
    return { width: element?.clientWidth ?? 0, height: element?.clientHeight ?? 0 }
  }
  const layout = useCallback(() => {
    const view = viewRef.current
    if (!view) return
    const size = box()
    void view.call('layout', { width: size.width, height: size.height, scale: window.devicePixelRatio || 1, visible: visibleRef.current && size.width > 1 && size.height > 1 })
  }, [])

  // A rejoin makes this screen a new one to the server, which no longer sends it this panel's
  // pictures: open again, keeping the picture shown until the next one (Always-On Server Fixes REQ-010 AC1).
  // Opening an open page joins it; it is never reloaded or navigated (AC5).
  // Every status is seen (a subscription, not a render), so a quick drop and rejoin isn't missed.
  useEffect(() => {
    const phaseOf = (state: ReturnType<typeof useAppStore.getState>) => state.workspaces.find(workspace => workspace.id === workspaceId)?.runtime?.phase
    let last = phaseOf(useAppStore.getState())
    return useAppStore.subscribe(state => {
      const phase = phaseOf(state)
      const before = last
      last = phase
      if (phase !== 'connected' || before === undefined || before === 'connected' || reopenHeld) return
      setState(hasPictureRef.current ? 'live' : 'waiting')
      setAttempt(n => n + 1)
    })
  }, [workspaceId])

  // The page on the server: opened (or joined) when the panel shows, let go when it goes.
  useEffect(() => {
    let cancelled = false
    // The first frame can arrive before the debounced layout send. Publish the
    // new panel first so an immediate reconnect finds it in the server layout.
    const layoutView = views.get(workspaceId)
    if (attempt === 0 && layoutView && !layoutView.base.panels?.[panelId] && !watchingWorkspace(workspaceId)) {
      flushLiveLayouts()
    }
    const view = new ServedBrowserView(panelId, workspaceId)
    viewRef.current = view
    let decoding: Promise<void> = Promise.resolve()
    view.onPicture((picture: ServedPictureEvent) => {
      // One at a time, in order: each is acknowledged once it is drawn here.
      decoding = decoding.then(async () => {
        if (cancelled) return
        try {
          const bitmap = await createImageBitmap(new Blob([picture.bytes as BlobPart], { type: 'image/jpeg' }))
          const canvas = canvasRef.current
          if (canvas && !cancelled) {
            if (canvas.width !== bitmap.width) canvas.width = bitmap.width
            if (canvas.height !== bitmap.height) canvas.height = bitmap.height
            canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
          }
          bitmap.close?.()
        } catch { /* a picture that can't be decoded is skipped; the next replaces it */ }
        if (cancelled) return
        pageRef.current = { width: picture.width, height: picture.height }
        refit()
        if (stallTimer.current) { clearTimeout(stallTimer.current); stallTimer.current = null }
        setHasPicture(true)
        setState(current => (current === 'cantRun' ? current : 'live'))
        void view.call('ack', picture.seq)
      })
    })
    view.onStopped(() => { if (!cancelled) setState('stalled') })
    onElementRef.current(view)
    const size = box()
    void view.open({ ...(takeRestore(tabRef.current, srcRef.current) && { restoring: true }), url: srcRef.current, jar, width: size.width || 800, height: size.height || 600, scale: window.devicePixelRatio || 1, visible: visibleRef.current }).then(answer => {
      if (cancelled) return
      if (!answer.ok && answer.code === 'cant-run') setState('cantRun')
    })
    return () => {
      cancelled = true
      if (stallTimer.current) { clearTimeout(stallTimer.current); stallTimer.current = null }
      onElementRef.current(null)
      view.dispose()
      if (viewRef.current === view) viewRef.current = null
    }
  }, [panelId, workspaceId, jar, attempt, refit])

  // The panel's size and whether it shows (REQ-024 AC3: hidden gets nothing).
  useEffect(() => {
    layout()
    const element = boxRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    let timer: ReturnType<typeof setTimeout> | null = null
    const observer = new ResizeObserver(() => {
      refit()
      if (timer) clearTimeout(timer)
      timer = setTimeout(layout, 100)
    })
    observer.observe(element)
    return () => { observer.disconnect(); if (timer) clearTimeout(timer) }
  }, [layout, visible, attempt, refit, inControl])

  // First picture: the spinner, and its words after 1 s.
  useEffect(() => {
    if (state !== 'waiting' || hasPicture) { setWaitingWords(false); return }
    const timer = setTimeout(() => setWaitingWords(true), WAITING_WORDS_MS)
    return () => clearTimeout(timer)
  }, [state, hasPicture])

  /** This screen's input went: no picture within 5 s means the page stalled here. */
  const expectPicture = () => {
    if (stallTimer.current) clearTimeout(stallTimer.current)
    stallTimer.current = setTimeout(() => {
      stallTimer.current = null
      setState(current => (current === 'live' || current === 'waiting' ? 'stalled' : current))
    }, STALL_MS)
  }
  /** The latest input sent: only the server's answer to it stops the stall clock. */
  const inputSeq = useRef(0)

  const send = (input: Record<string, unknown>) => {
    const view = viewRef.current
    if (!view) return
    const seq = ++inputSeq.current
    expectPicture()
    // The server answers once the page has the input. A page that doesn't repaint
    // for it (a click on blank space) sends no picture, so the answer counts too:
    // only no picture and no answer within 5 s is a stall (D-B5, amended).
    void view.call('input', input).then(answer => {
      if (!answer.ok || seq !== inputSeq.current || viewRef.current !== view) return
      if (stallTimer.current) { clearTimeout(stallTimer.current); stallTimer.current = null }
    })
  }
  const pagePoint = (event: { clientX: number; clientY: number }) => {
    const element = boxRef.current
    if (!element) return null
    const rect = element.getBoundingClientRect()
    // The box may be scaled (a canvas zoom): its layout size is the panel's.
    const zoom = element.clientWidth > 0 ? rect.width / element.clientWidth : 1
    return toPagePoint({ x: (event.clientX - rect.left) / zoom, y: (event.clientY - rect.top) / zoom }, { box: box(), page: pageRef.current })
  }
  const lastHover = useRef(0)
  const onPointer = (action: 'down' | 'up' | 'move') => (event: React.PointerEvent) => {
    if (state === 'cantRun') return
    if (action === 'move' && event.buttons === 0) {
      const now = performance.now()
      if (now - lastHover.current < HOVER_MS) return
      lastHover.current = now
    }
    if (action === 'down') boxRef.current?.focus({ preventScroll: true })
    const point = pagePoint(event)
    if (!point) return
    const button = action === 'move' ? (event.buttons & 1 ? 'left' : 'none') : BUTTONS[event.button] ?? 'left'
    const input = { type: 'mouse', action, x: point.x, y: point.y, button, clickCount: action === 'move' ? 0 : Math.max(1, event.detail || 1), modifiers: MODIFIERS(event) }
    if (action === 'move') { void viewRef.current?.call('input', input); return }
    send(input)
  }
  const lastRefusedWheel = useRef(-Infinity)
  const onWheel = (event: WheelEvent) => {
    // Zooming the canvas (Cmd/Ctrl + wheel) stays the canvas's.
    if (event.metaKey || event.ctrlKey) return
    // The page scrolls, not the canvas under it.
    event.stopPropagation()
    event.preventDefault()
    // The page is the workspace's, not this screen's view: scrolling it is a change
    // (Fixes REQ-013 AC5, provisional, Spec §9 item 1). A trackpad gesture is many
    // wheel events: it is one refusal, and flashes the strip once, until the wheel
    // has been quiet for WHEEL_GESTURE_GAP_MS.
    if (watchingWorkspace(workspaceId)) {
      const now = performance.now()
      const newGesture = now - lastRefusedWheel.current > WHEEL_GESTURE_GAP_MS
      lastRefusedWheel.current = now
      if (newGesture) refuseWhileWatching(workspaceId)
      return
    }
    const point = pagePoint(event)
    if (!point) return
    send({ type: 'wheel', x: point.x, y: point.y, deltaX: event.deltaX, deltaY: event.deltaY, modifiers: MODIFIERS(event) })
  }
  const onWheelRef = useRef(onWheel)
  onWheelRef.current = onWheel
  // A native listener on the panel itself: the canvas's own wheel handling sits above it.
  useEffect(() => {
    const element = boxRef.current
    if (!element) return
    const listener = (event: WheelEvent) => onWheelRef.current(event)
    element.addEventListener('wheel', listener, { passive: false })
    return () => element.removeEventListener('wheel', listener)
  }, [])
  const onKey = (action: 'down' | 'up') => (event: React.KeyboardEvent) => {
    const command = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    // Copy and paste go through this computer's clipboard (Spec §7.5).
    if (command && key === 'v') return
    if (command && key === 'c') {
      if (action === 'down') {
        event.preventDefault()
        void viewRef.current?.readSelection().then(text => { if (text) void navigator.clipboard?.writeText(text) })
      }
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const text = action === 'down' && event.key.length === 1 && !command ? event.key : event.key === 'Enter' && action === 'down' ? '\r' : undefined
    send({ type: 'key', action, key: event.key, code: event.code, keyCode: event.keyCode, modifiers: MODIFIERS(event), ...(text ? { text } : {}) })
  }
  const onPaste = (event: React.ClipboardEvent) => {
    const text = event.clipboardData.getData('text/plain')
    event.preventDefault()
    if (text) send({ type: 'text', text })
  }

  const tryAgain = () => {
    if (state === 'cantRun') { setState('waiting'); setAttempt(n => n + 1); return }
    setState(hasPicture ? 'live' : 'waiting')
    expectPicture()
    // The server may not know this screen (a rejoin it missed): then open the panel again (REQ-010 AC2, AC3).
    const view = viewRef.current
    if (!view) { setAttempt(n => n + 1); return }
    void view.call('refresh').then(answer => {
      if (!answer.ok && (answer.code === 'not-open' || answer.code === 'gone' || answer.code === 'closed')) setAttempt(n => n + 1)
    })
  }

  const fit = fitPicture({ box: box(), page: pageRef.current.width ? pageRef.current : box() })
  return (
    <div
      ref={boxRef}
      data-browser-picture-box
      tabIndex={0}
      className={`${active ? 'relative' : 'absolute inset-0 invisible pointer-events-none'} h-full w-full overflow-hidden bg-surface-0 outline-none`}
      onPointerDown={onPointer('down')}
      onPointerUp={onPointer('up')}
      onPointerMove={onPointer('move')}
      onKeyDown={onKey('down')}
      onKeyUp={onKey('up')}
      onPaste={onPaste}
      onContextMenu={event => event.preventDefault()}
    >
      <canvas
        ref={canvasRef}
        data-browser-picture
        aria-hidden
        className="absolute"
        style={{ left: fit.left, top: fit.top, width: fit.width, height: fit.height, visibility: hasPicture ? 'visible' : 'hidden' }}
      />
      {overlay && (
        <div data-picture-overlay className="absolute pointer-events-none" style={{ left: fit.left, top: fit.top, width: fit.width, height: fit.height }}>
          {overlay(fit.scale)}
        </div>
      )}
      {state === 'waiting' && !hasPicture && (
        <div data-picture-waiting className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 pointer-events-none">
          <CircleNotch size={16} className="animate-spin text-muted" />
          {waitingWords && <span className="text-xs text-muted">{t('panels:browser.picture.waiting')}</span>}
        </div>
      )}
      {state === 'stalled' && (
        <div data-picture-stalled className="absolute inset-0 flex items-center justify-center p-4" style={{ background: 'color-mix(in srgb, var(--surface-0) 55%, transparent)' }}>
          <div className="flex items-center gap-3 rounded-lg border border-subtle bg-surface-2 px-3 py-2 text-sm text-primary shadow-2xl">
            <span>{t('panels:browser.picture.stalled')}</span>
            <SecondaryButton size="small" onClick={tryAgain}>{t('panels:browser.loadError.retry')}</SecondaryButton>
          </div>
        </div>
      )}
      {state === 'cantRun' && (
        <div data-browser-cant-run>
          <WebviewErrorOverlay
            title={server === null ? t('panels:browser.picture.cantRunTitleHere') : t('panels:browser.picture.cantRunTitle', { server })}
            description={server === null ? t('panels:browser.picture.cantRunBodyHere') : t('panels:browser.picture.cantRunBody', { server })}
            buttonLabel={t('panels:browser.loadError.retry')}
            onRetry={tryAgain}
          />
        </div>
      )}
    </div>
  )
}
