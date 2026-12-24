// PDF Thumbnails Phase B (REQ-009–REQ-014): a PDF panel's page window. The
// panel's renderer opens a same-origin child window (lib/childWindow, as the
// Navigator does) and draws the page thumbnails into it with a portal, in
// vertical, horizontal or grid layout. A page chosen there is a plain state
// change in the panel (REQ-013): no IPC, and the main window is never focused.
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PortalEventBoundary } from '../../lib/portalEventBoundary'
import type * as pdfjsLib from 'pdfjs-dist'
import { ArrowsIn, Columns, Rows, Square, SquaresFour } from '@phosphor-icons/react'
import { useT } from '../../i18n'
import { HostWindowContext, type HostWindow } from '../../lib/hostWindow'
import { childWindowFeatures, openChildWindow, type OpenedChildWindow } from '../../lib/childWindow'
import { forwardShortcutKeys } from '../../nav/navigatorKeys'
import { IS_MAC } from '../../lib/platform'
import { MAC_CHROME_HEIGHT, TRAFFIC_LIGHTS_WIDTH } from '../../shells/MacWindowChrome'
import { Tooltip } from '../../ui/Tooltip'
import { HEADER_FOCUS_RING } from '../MediaHeaderControls'
import { pdfPagesFrameName, PDF_PAGES_DEFAULT_SIZE } from '../../../shared/pdfPages'
import { PdfThumbnails } from './PdfThumbnails'
import { clampGridSize, fitAllGridSize, GRID_SIZE_MAX, GRID_SIZE_MIN, GRID_SIZE_STEP, stepGridSize, windowCardBox, type PagesWindowState, type ThumbnailsLayout } from './stripLayout'
import { createSettleTimer } from './thumbnailRenderQueue'

/** What the PDF viewer shares with the page window while it has a document. */
export interface PagesSource {
  pdf: pdfjsLib.PDFDocumentProxy
  numPages: number
  currentPage: number
  showPage: (page: number) => void
  /** INV-04: the viewer cancels the window's renders too before it destroys a document. */
  registerCanceller: (cancel: () => void) => () => void
}

export interface PdfPagesWindowHandle {
  /** REQ-009 AC2, AC7: open the window now (in the click); false if it couldn't open. */
  popOut: () => boolean
}

export interface PdfPagesWindowHostProps {
  panelId: string
  /** The PDF's file name, for the title "{{name}} · Pages". */
  fileName: string
  /** pdfThumbnails === 'popped'. */
  popped: boolean
  /** The viewer's document and page; null while it has none (loading, failed). */
  source: PagesSource | null
  state: PagesWindowState
  onState: (patch: Partial<PagesWindowState>) => void
  /** The window closed (by the user, or it couldn't reopen): dock back. */
  onDockBack: () => void
}

const LAYOUTS: Array<{ value: ThumbnailsLayout; key: 'layoutVertical' | 'layoutHorizontal' | 'layoutGrid'; Icon: typeof Rows }> = [
  { value: 'vertical', key: 'layoutVertical', Icon: Rows },
  { value: 'horizontal', key: 'layoutHorizontal', Icon: Columns },
  { value: 'grid', key: 'layoutGrid', Icon: SquaresFour },
]

export const PdfPagesWindowHost = forwardRef<PdfPagesWindowHandle, PdfPagesWindowHostProps>(function PdfPagesWindowHost(
  { panelId, fileName, popped, source, state, onState, onDockBack }, ref,
) {
  const t = useT()
  const [opened, setOpened] = useState<OpenedChildWindow | null>(null)
  const openedRef = useRef<OpenedChildWindow | null>(null)
  openedRef.current = opened
  const title = t('panels:document.pdf.pagesWindowTitle', { name: fileName })
  const titleRef = useRef(title)
  titleRef.current = title
  const latest = useRef({ state, onState, onDockBack, popped })
  latest.current = { state, onState, onDockBack, popped }
  // The grid size the window shows now: Fit all pages' size while it is on (REQ-012 AC6).
  const sizeInUse = useRef<number | null>(null)
  // REQ-012 AC3, AC8: ⌘+ / ⌘− step the size in grid, from the size in use, and turn Fit all pages off.
  const stepSize = useCallback((step: 1 | -1) => {
    const s = latest.current.state
    if (s.layout !== 'grid') return
    const from = s.auto && sizeInUse.current != null ? clampGridSize(sizeInUse.current) : s.size
    const size = stepGridSize({ layout: s.layout, size: from }, step)
    if (size !== s.size || s.auto) latest.current.onState({ size, auto: false })
  }, [])

  // REQ-014 AC5: saved bounds are used only when today's displays still show them.
  const restorable = useRef<{ x: number; y: number; width: number; height: number } | null>(null)
  const boundsKey = state.bounds ? `${state.bounds.x},${state.bounds.y},${state.bounds.width},${state.bounds.height},${state.displayId ?? ''}` : ''
  useEffect(() => {
    restorable.current = null
    const saved = latest.current.state
    if (!saved.bounds) return
    let stale = false
    void Promise.resolve(window.electronAPI?.pdfPagesRestorable?.({ bounds: saved.bounds, displayId: saved.displayId }))
      .then(bounds => { if (!stale) restorable.current = bounds ?? null })
      .catch(() => {})
    return () => { stale = true }
  }, [boundsKey])

  const open = useCallback((bounds: { x: number; y: number; width: number; height: number } | null): OpenedChildWindow | null => {
    const child = openChildWindow(pdfPagesFrameName(panelId), childWindowFeatures(bounds ?? undefined, PDF_PAGES_DEFAULT_SIZE), titleRef.current, 'data-pdf-pages-root')
    if (child) setOpened(child)
    return child
  }, [panelId])

  useImperativeHandle(ref, () => ({
    popOut: () => !!(openedRef.current ?? open(restorable.current)),
  }), [open])

  // REQ-014 AC5: a panel restored popped out reopens its window (at saved bounds when usable); if it can't, it docks.
  useEffect(() => {
    if (!popped || openedRef.current) return
    let stale = false
    const saved = latest.current.state
    void (saved.bounds
      ? Promise.resolve(window.electronAPI?.pdfPagesRestorable?.({ bounds: saved.bounds, displayId: saved.displayId })).catch(() => null)
      : Promise.resolve(null)
    ).then(bounds => {
      if (stale || openedRef.current || !latest.current.popped) return
      if (!open(bounds ?? null)) latest.current.onDockBack()
    })
    return () => { stale = true }
  }, [popped, open])

  // Windows this host closed itself whose closed message from main hasn't come yet. Their messages
  // are not the user closing the current window; any other closed message is.
  const closingOwn = useRef(0)
  // No longer popped (another route): the window closes. Unmounted (the panel closed): it closes too (REQ-014 AC4).
  useEffect(() => {
    if (!popped && opened) {
      if (!opened.win.closed) closingOwn.current += 1
      opened.dispose()
      setOpened(null)
    }
  }, [popped, opened])
  useEffect(() => () => { openedRef.current?.dispose() }, [])

  // The window's title follows the file's name.
  useEffect(() => { if (opened && !opened.win.closed) opened.win.document.title = title }, [opened, title])

  // Messages from main about this panel's window.
  useEffect(() => {
    const api = window.electronAPI
    if (!api?.onPdfPagesClosed) return
    const offClosed = api.onPdfPagesClosed(message => {
      if (message.panelId !== panelId) return
      // About a window this host closed itself (a newer one may be open by now). Not `win.closed`:
      // the message can arrive before this renderer sees the window as closed.
      if (closingOwn.current > 0) { closingOwn.current -= 1; return }
      // The user closed it: stop mirroring styles into it (Gaps GAP-027).
      openedRef.current?.dispose()
      setOpened(null)
      // REQ-014 AC6: quitting is not docking back.
      if (!message.quitting && latest.current.popped) latest.current.onDockBack()
    })
    const offBounds = api.onPdfPagesBounds?.(message => {
      if (message.panelId === panelId) latest.current.onState({ bounds: message.bounds, displayId: message.displayId })
    })
    const offZoom = api.onPdfPagesZoom?.(message => {
      if (message.panelId === panelId) stepSize(message.step)
    })
    return () => { offClosed(); offBounds?.(); offZoom?.() }
  }, [panelId, stepSize])

  // REQ-010 AC7: shortcuts the window doesn't handle go to the panel's window. ⌘+ / ⌘− are the
  // window's own (REQ-012 AC4): handled here first, never forwarded.
  useEffect(() => {
    if (!opened) return
    const win = opened.win
    const onZoomKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return
      const step = event.key === '=' || event.key === '+' ? 1 : event.key === '-' || event.key === '_' ? -1 : 0
      if (!step) return
      event.preventDefault()
      event.stopPropagation()
      stepSize(step as 1 | -1)
    }
    win.addEventListener('keydown', onZoomKey, true)
    const stopForward = forwardShortcutKeys(win, document)
    return () => { win.removeEventListener('keydown', onZoomKey, true); stopForward() }
  }, [opened, stepSize])

  const hostWindow = useMemo<HostWindow | null>(() => (opened ? { win: opened.win, doc: opened.win.document } : null), [opened])
  if (!opened || !hostWindow || !popped) return null
  return createPortal(
    <HostWindowContext.Provider value={hostWindow}>
      {/* The window's clicks must not reach the main canvas's handlers through the React tree. */}
      <PortalEventBoundary>
        <PagesWindow source={source} state={state} onState={onState} title={title} win={opened.win} sizeInUse={sizeInUse} />
      </PortalEventBoundary>
    </HostWindowContext.Provider>,
    opened.root,
  )
})

function PagesWindow({ source, state, onState, title, win, sizeInUse }: { source: PagesSource | null; state: PagesWindowState; onState: (patch: Partial<PagesWindowState>) => void; title: string; win: Window; sizeInUse: React.MutableRefObject<number | null> }) {
  const t = useT()
  const bodyRef = useRef<HTMLDivElement>(null)
  const [body, setBody] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const el = bodyRef.current
    const Observer = (win as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver
    if (!el) return
    const measure = () => setBody({ width: el.clientWidth, height: el.clientHeight })
    measure()
    if (!Observer) return
    const observer = new Observer(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [win])

  // REQ-012 AC6–AC7: with Fit all pages on, the size follows the window so every page shows.
  const [tallest, setTallest] = useState(9 / 16)
  const size = state.auto && source ? fitAllGridSize(body.width, body.height, source.numPages, tallest) : state.size
  sizeInUse.current = size

  // REQ-012 AC2: the grid re-lays at once; thumbnails re-render once the size settles.
  const box = windowCardBox(state.layout, body.width, body.height, size)
  const [settled, setSettled] = useState(box)
  const latestBox = useRef(box)
  latestBox.current = box
  const timer = useMemo(() => createSettleTimer(() => setSettled(latestBox.current), 150), [])
  useEffect(() => { timer.poke() }, [box.kind, box.value, timer])
  useEffect(() => () => timer.cancel(), [timer])
  const renderBox = settled.kind === box.kind ? settled : box

  // Keys work as soon as the window opens: the list takes focus.
  const focusedOnce = useRef(false)
  useEffect(() => {
    if (focusedOnce.current || !source) return
    const list = bodyRef.current?.querySelector<HTMLElement>('[role="listbox"]')
    if (list) { focusedOnce.current = true; list.focus({ preventScroll: true }) }
  }, [source])

  return (
    <div className="flex h-full w-full flex-col" style={{ background: 'var(--surface-0)' }} data-pdf-pages-window>
      <div
        className="flex shrink-0 items-center gap-[12px] px-[12px] text-[11.5px]"
        style={{ height: MAC_CHROME_HEIGHT, background: 'var(--titlebar-bg)', borderBottom: '1px solid var(--border-subtle)', WebkitAppRegion: 'drag' } as React.CSSProperties}
        data-pdf-pages-toolbar
      >
        {/* The bar's padding (12) and its gap (12) are part of the 78px traffic-light space (Design Gaps DGAP-006). */}
        {IS_MAC && <span aria-hidden data-traffic-light-inset style={{ width: TRAFFIC_LIGHTS_WIDTH - 24, flexShrink: 0 }} />}
        <div role="group" aria-label={t('panels:document.pdf.layout')} className="inline-flex h-[22px] shrink-0 items-center gap-[2px] rounded-[6px] border border-subtle bg-surface-2 p-[2px]" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          {LAYOUTS.map(({ value, key, Icon }) => (
            <Tooltip key={value} label={t(`panels:document.pdf.${key}`)}>
              <button
                type="button"
                aria-label={t(`panels:document.pdf.${key}`)}
                aria-pressed={state.layout === value}
                onClick={() => onState({ layout: value })}
                className={`inline-flex h-[16px] items-center rounded-[4px] px-[6px] ${state.layout === value ? 'bg-surface-4 text-primary' : 'text-muted'} ${HEADER_FOCUS_RING}`}
              ><Icon size={13} /></button>
            </Tooltip>
          ))}
        </div>
        <span className="min-w-0 flex-1 truncate text-center" style={{ color: 'var(--text-secondary)' }} data-pdf-pages-title>{IS_MAC ? title : ''}</span>
        {state.layout === 'grid' && <SizeControl size={clampGridSize(size)} onSize={next => onState({ size: next, auto: false })} />}
        {state.layout === 'grid' && (
          <div className="inline-flex h-[22px] shrink-0 items-center rounded-[6px] border border-subtle bg-surface-2 p-[2px]" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
            <Tooltip label={t('panels:document.pdf.fitAllPages')}>
              <button
                type="button"
                aria-label={t('panels:document.pdf.fitAllPages')}
                aria-pressed={!!state.auto}
                data-pdf-pages-fit-all
                onClick={() => onState({ auto: !state.auto })}
                className={`inline-flex h-[16px] items-center rounded-[4px] px-[6px] ${state.auto ? 'bg-surface-4 text-primary' : 'text-muted'} ${HEADER_FOCUS_RING}`}
              ><ArrowsIn size={13} /></button>
            </Tooltip>
          </div>
        )}
      </div>
      <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col" data-pdf-pages-body>
        {source && (
          <PdfThumbnails
            pdf={source.pdf}
            numPages={source.numPages}
            currentPage={source.currentPage}
            onShowPage={source.showPage}
            layout={state.layout}
            variant="window"
            box={{ kind: box.kind, value: box.value }}
            renderBox={{ kind: renderBox.kind, value: renderBox.value }}
            columns={box.columns}
            registerCanceller={source.registerCanceller}
            onTallestRatio={setTallest}
            className="flex-1"
          />
        )}
      </div>
    </div>
  )
}

/** Build Spec C-9: the grid size slider between a small and a large square. */
function SizeControl({ size, onSize }: { size: number; onSize: (size: number) => void }) {
  const t = useT()
  const fill = ((size - GRID_SIZE_MIN) / (GRID_SIZE_MAX - GRID_SIZE_MIN)) * 100
  return (
    <div className="inline-flex shrink-0 items-center gap-[7px]" style={{ color: 'var(--text-muted)', WebkitAppRegion: 'no-drag' } as React.CSSProperties} data-pdf-pages-size>
      <Square size={11} aria-hidden />
      <input
        type="range"
        aria-label={t('panels:document.pdf.thumbnailSize')}
        min={GRID_SIZE_MIN}
        max={GRID_SIZE_MAX}
        step={GRID_SIZE_STEP}
        value={size}
        onChange={event => onSize(clampGridSize(Number(event.currentTarget.value)))}
        className="pdf-pages-size-slider"
        style={{ '--fill': `${fill}%` } as React.CSSProperties}
      />
      <Square size={15} aria-hidden />
    </div>
  )
}
