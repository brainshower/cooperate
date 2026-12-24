// PDF Thumbnails (Phase B): a PDF panel's page window. The panel's own renderer
// opens it as a same-origin child (window.open of about:blank, frame name
// `cate-pdf-pages:<panelId>`) and draws into it, as the Navigator is drawn
// (REQ-010). Main only allows it (INV-08), gives it its chrome, tracks it as an
// owned window, tells its opener where it moved and when it closed (REQ-014),
// and routes ⌘+ / ⌘− pressed in it to it instead of the main window (REQ-012).
import { ipcMain, screen, type BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'
import { PDF_PAGES_BOUNDS, PDF_PAGES_CLOSED, PDF_PAGES_RESTORABLE, PDF_PAGES_ZOOM } from '../../shared/ipc-channels'
import { panelIdFromFrameName, PDF_PAGES_MIN_SIZE, type PdfPagesBoundsMessage, type PdfPagesClosedMessage, type PdfPagesZoomMessage } from '../../shared/pdfPages'
import { restorableBounds } from '../../shared/navigator'
import { getWindowType, registerWindow, sendToWindow, setWindowOwner } from '../windowRegistry'
import { revealWindow, IS_E2E } from './reveal'
import { holdOpenerAwake } from './openerAwake'

type OpenDetails = { url: string; frameName: string }
export type PdfPagesOpenDecision = { action: 'deny' } | { action: 'allow'; outlivesOpener: false; overrideBrowserWindowOptions: BrowserWindowConstructorOptions }

/** INV-08: only a main or dock window, only about:blank, only a `cate-pdf-pages:<panelId>` frame. */
export function pdfPagesOpenDecision(openerType: string | undefined, details: OpenDetails, isMac: boolean): PdfPagesOpenDecision {
  if ((openerType !== 'main' && openerType !== 'dock') || details.url !== 'about:blank' || !panelIdFromFrameName(details.frameName)) return { action: 'deny' }
  return {
    action: 'allow',
    // Drawn by its opener, so it can't outlive it (REQ-014 AC4).
    outlivesOpener: false,
    overrideBrowserWindowOptions: {
      show: false,
      minWidth: PDF_PAGES_MIN_SIZE.width,
      minHeight: PDF_PAGES_MIN_SIZE.height,
      // The Navigator's chrome (REQ-010 AC2, Build Spec G-3): the app's own title bar with the
      // traffic lights on macOS; the native frame elsewhere.
      titleBarStyle: isMac ? 'hiddenInset' : 'default',
      trafficLightPosition: isMac ? { x: 12, y: 11 } : undefined,
      ...(IS_E2E ? { paintWhenInitiallyHidden: true } : {}),
    },
  }
}

export interface PdfPagesTrackerDeps {
  send: (openerId: number, channel: string, payload: unknown) => void
  displayIdFor: (bounds: PdfPagesBoundsMessage['bounds']) => number
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (timer: unknown) => void
  /** The app is on its way out: this quit attempt passed its gates (a cancelled quit is not). */
  isQuitting: () => boolean
}

/** The bookkeeping behind every open page window, apart from Electron, so it can be tested. */
export class PdfPagesTracker {
  private windows = new Map<number, { panelId: string; openerId: number; timer: unknown }>()

  constructor(private deps: PdfPagesTrackerDeps) {}

  created(windowId: number, openerId: number, panelId: string): void {
    this.windows.set(windowId, { panelId, openerId, timer: null })
  }

  /** REQ-014 AC2: debounced 300 ms, then the opener is told where the window is. */
  moved(windowId: number, bounds: () => PdfPagesBoundsMessage['bounds'] | null): void {
    const entry = this.windows.get(windowId)
    if (!entry) return
    if (entry.timer) this.deps.clearTimer(entry.timer)
    entry.timer = this.deps.setTimer(() => {
      entry.timer = null
      const now = bounds()
      if (!now || !this.windows.has(windowId)) return
      const message: PdfPagesBoundsMessage = { panelId: entry.panelId, bounds: now, displayId: this.deps.displayIdFor(now) }
      this.deps.send(entry.openerId, PDF_PAGES_BOUNDS, message)
    }, 300)
  }

  /** REQ-014 AC3, AC6: the opener docks back, unless the app is quitting. */
  closed(windowId: number): void {
    const entry = this.windows.get(windowId)
    if (!entry) return
    if (entry.timer) this.deps.clearTimer(entry.timer)
    this.windows.delete(windowId)
    // Decided now, not latched at before-quit: a quit the user cancels must not stop a later close docking back.
    const message: PdfPagesClosedMessage = { panelId: entry.panelId, quitting: this.deps.isQuitting() }
    this.deps.send(entry.openerId, PDF_PAGES_CLOSED, message)
  }

  /** REQ-012 AC4: ⌘+ / ⌘− in a focused page window step its grid size. True when it was a page window. */
  zoom(windowId: number, step: 1 | -1): boolean {
    const entry = this.windows.get(windowId)
    if (!entry) return false
    const message: PdfPagesZoomMessage = { panelId: entry.panelId, step }
    this.deps.send(entry.openerId, PDF_PAGES_ZOOM, message)
    return true
  }

  isPagesWindow(windowId: number): boolean { return this.windows.has(windowId) }
}

let tracker: PdfPagesTracker | null = null

/** Called from the app-window open handler for a child it allowed with a page-window frame name. */
export function adoptPdfPagesWindow(child: BrowserWindow, opener: BrowserWindow, frameName: string): void {
  const panelId = panelIdFromFrameName(frameName)
  if (!panelId || !tracker) { child.destroy(); return }
  const id = child.id
  registerWindow(child, 'pdf-pages')
  setWindowOwner(id, opener.id)
  const release = holdOpenerAwake(opener)
  child.once('ready-to-show', () => revealWindow(child, { focus: true }))
  tracker.created(id, opener.id, panelId)
  const track = () => tracker?.moved(id, () => (child.isDestroyed() ? null : child.getBounds()))
  child.on('move', track)
  child.on('resize', track)
  child.on('closed', () => {
    release()
    tracker?.closed(id)
  })
}

/** ⌘+ / ⌘− from the menu: a focused page window takes them as a grid-size step. */
export function routePdfPagesZoom(focused: BrowserWindow | undefined, action: string): boolean {
  if (!focused || !tracker || getWindowType(focused.id) !== 'pdf-pages') return false
  if (action === 'zoomIn') return tracker.zoom(focused.id, 1)
  if (action === 'zoomOut') return tracker.zoom(focused.id, -1)
  // ⌘0 has no meaning in the page window; it must not reach the main window's canvas either.
  return action === 'zoomReset'
}

/** Install once, after app ready. `isQuitting`: this quit attempt passed its gates (lifecycle/quitConfirm). */
export function installPdfPagesWindows(isQuitting: () => boolean = () => false): PdfPagesTracker {
  tracker = new PdfPagesTracker({
    send: (openerId, channel, payload) => sendToWindow(openerId, channel, payload),
    displayIdFor: bounds => screen.getDisplayMatching(bounds).id,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
    isQuitting,
  })
  // REQ-014 AC5: saved bounds are reused only when their display is there and most of the window is on screen.
  ipcMain.handle(PDF_PAGES_RESTORABLE, (_event, saved: unknown) => {
    const s = saved && typeof saved === 'object' ? saved as { bounds?: unknown; displayId?: unknown } : {}
    const b = s.bounds as { x?: unknown; y?: unknown; width?: unknown; height?: unknown } | undefined
    if (!b || ![b.x, b.y, b.width, b.height].every(v => typeof v === 'number' && Number.isFinite(v))) return null
    const bounds = { x: b.x as number, y: b.y as number, width: b.width as number, height: b.height as number }
    const displays = screen.getAllDisplays().map(d => ({ id: d.id, workArea: d.workArea }))
    return restorableBounds({ poppedOut: true, follow: false, bounds, ...(typeof s.displayId === 'number' ? { displayId: s.displayId } : {}) }, displays)
  })
  return tracker
}
