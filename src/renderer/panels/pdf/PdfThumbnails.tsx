// PDF Thumbnails REQ-002–REQ-004 (and REQ-011 in the page window): the list of
// page thumbnails. One component for the docked strip and every page-window
// layout; only size and arrangement differ (Build Spec B.6 item 1, C-3, C-4).
import React, { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type * as pdfjsLib from 'pdfjs-dist'
import { WarningCircle } from '@phosphor-icons/react'
import { useT } from '../../i18n'
import { cardSize, cardSizeForHeight, stepSelection, stripSpacing, STRIP_DEFAULT_WIDTH, type StripSpacing, tallestCardRatio, type ThumbnailsLayout } from './stripLayout'

/** The page window's number chip: the strip's default size (Build Spec C-4). */
const WINDOW_CHIP = { height: 16, font: 10.5, inset: 5 }
import { createThumbnailQueue, type RenderFn, type ThumbnailQueue } from './thumbnailRenderQueue'
import './pdfThumbnails.css'

/** The mouse still this long, then moving over the list, means "where am I?": the page on show orbits. */
export const ORBIT_IDLE_MS = 1200

/** How cards are sized: a landscape card width (vertical, grid), or a row height (horizontal). */
export type CardBox = { kind: 'width'; value: number } | { kind: 'height'; value: number }

export interface PdfThumbnailsProps {
  pdf: pdfjsLib.PDFDocumentProxy
  numPages: number
  /** The page on show. */
  currentPage: number
  onShowPage: (page: number) => void
  layout: ThumbnailsLayout
  /** The size cards are laid out at now (follows a drag live). */
  box: CardBox
  /** The size cards are drawn at: the box once it has settled (REQ-005 AC5). */
  renderBox: CardBox
  /** Grid columns, for the keyboard (REQ-011 AC6). */
  columns?: number
  /** 'strip' in the PDF panel, 'window' in the page window. */
  variant: 'strip' | 'window'
  /**
   * INV-04: the owner of the document registers a canceller here, and calls it before it destroys
   * the document (a reload), so no render outlives it. Returns the unregister function.
   */
  registerCanceller?: (cancel: () => void) => () => void
  /** The docked strip's spacing at its live width (stripSpacing); the window keeps its own fixed spacing. */
  spacing?: StripSpacing
  /** REQ-012 AC7: told the tallest card's height per unit of width once the page sizes are known. */
  onTallestRatio?: (ratio: number) => void
  className?: string
  style?: React.CSSProperties
}

type PageSize = { w: number; h: number }

function sizeFor(page: PageSize, box: CardBox) {
  return box.kind === 'width' ? cardSize(page.w, page.h, box.value) : cardSizeForHeight(page.w, page.h, box.value)
}

function cancelled(): Error {
  return Object.assign(new Error('Rendering cancelled'), { name: 'RenderingCancelledException' })
}

/** Each page's size at scale 1. Every page starts at page 1's shape; the rest arrive in the background. */
function usePageSizes(pdf: pdfjsLib.PDFDocumentProxy, numPages: number): PageSize[] {
  const [sizes, setSizes] = useState<PageSize[]>(() => Array.from({ length: numPages }, () => ({ w: 16, h: 9 })))
  useEffect(() => {
    let stop = false
    const found: PageSize[] = Array.from({ length: numPages }, () => ({ w: 16, h: 9 }))
    void (async () => {
      for (let n = 1; n <= numPages && !stop; n++) {
        try {
          const vp = (await pdf.getPage(n)).getViewport({ scale: 1 })
          found[n - 1] = { w: vp.width, h: vp.height }
          if (n === 1) for (let i = 1; i < numPages; i++) found[i] = { ...found[0] }
        } catch { /* keep the guess; the page's render reports the failure */ }
        if (stop) return
        if (n === 1 || n % 25 === 0 || n === numPages) setSizes([...found])
      }
    })()
    return () => { stop = true }
  }, [pdf, numPages])
  return sizes.length === numPages ? sizes : Array.from({ length: numPages }, (_, i) => sizes[i] ?? sizes[0] ?? { w: 16, h: 9 })
}

export function PdfThumbnails({ pdf, numPages, currentPage, onShowPage, layout, box, renderBox, columns = 1, variant, registerCanceller, spacing, onTallestRatio, className = '', style }: PdfThumbnailsProps) {
  const t = useT()
  const listRef = useRef<HTMLDivElement>(null)
  const idPrefix = useId()
  const sizes = usePageSizes(pdf, numPages)
  const tallest = useMemo(() => tallestCardRatio(sizes), [sizes])
  useEffect(() => { onTallestRatio?.(tallest) }, [tallest, onTallestRatio])
  const [selected, setSelected] = useState(currentPage)
  const [focused, setFocused] = useState(false)
  const [hovered, setHovered] = useState<number | null>(null)
  // The orbit's run: 0 for none; each new run takes a new number, so the animation restarts.
  const [orbit, setOrbit] = useState(0)
  const lastMove = useRef<number | null>(null)
  const endOrbit = useCallback(() => setOrbit(0), [])
  const onPointerMove = (event: React.PointerEvent) => {
    if (event.pointerType === 'touch') return
    const now = performance.now()
    if (lastMove.current === null || now - lastMove.current > ORBIT_IDLE_MS) setOrbit(n => n + 1)
    lastMove.current = now
  }

  // REQ-004: one queue per document; a new document (reload) or an unmount cancels everything (AC6, INV-04).
  const queue = useMemo<ThumbnailQueue<HTMLCanvasElement>>(() => {
    const render: RenderFn<HTMLCanvasElement> = (pageNo, width) => {
      let task: pdfjsLib.RenderTask | null = null
      let stop = false
      const promise = pdf.getPage(pageNo).then(page => {
        if (stop) throw cancelled()
        const base = page.getViewport({ scale: 1 })
        const dpr = window.devicePixelRatio || 1
        const viewport = page.getViewport({ scale: (width * dpr) / base.width })
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.floor(viewport.width))
        canvas.height = Math.max(1, Math.floor(viewport.height))
        task = page.render({ canvasContext: canvas.getContext('2d')!, viewport, canvas })
        return task.promise.then(() => canvas)
      })
      return { promise, cancel: () => { stop = true; task?.cancel() } }
    }
    return createThumbnailQueue(render)
  }, [pdf])
  useEffect(() => () => queue.dispose(), [queue])
  useEffect(() => registerCanceller?.(() => queue.dispose()), [queue, registerCanceller])
  const idle = useSyncExternalStore(queue.subscribeIdle, () => queue.idle)

  // REQ-004 AC1: render only what is within one list-length of view.
  const visible = useRef(new Set<number>())
  const [visibleTick, setVisibleTick] = useState(0)
  useEffect(() => {
    const list = listRef.current
    const Observer = list?.ownerDocument.defaultView?.IntersectionObserver
    if (!list || !Observer) return
    const observer = new Observer(entries => {
      for (const entry of entries) {
        const page = Number((entry.target as HTMLElement).dataset.page)
        if (entry.isIntersecting) visible.current.add(page)
        else visible.current.delete(page)
      }
      setVisibleTick(n => n + 1)
    }, { root: list, rootMargin: layout === 'horizontal' ? '0px 100%' : '100% 0px' })
    for (const el of list.querySelectorAll<HTMLElement>('[data-page]')) observer.observe(el)
    return () => observer.disconnect()
  }, [layout, numPages])
  useEffect(() => {
    const pages = [...visible.current].filter(p => p >= 1 && p <= numPages).sort((a, b) => a - b)
    if (!pages.length) return
    const centre = pages[Math.floor(pages.length / 2)]
    queue.want(pages.map(page => ({ page, width: sizeFor(sizes[page - 1], renderBox).width })), centre)
  }, [queue, visibleTick, sizes, renderBox, numPages])

  // REQ-011 AC3: in the horizontal layout the vertical wheel scrolls the row sideways.
  useEffect(() => {
    const list = listRef.current
    if (!list || layout !== 'horizontal') return
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
      event.preventDefault()
      list.scrollLeft += event.deltaY
    }
    list.addEventListener('wheel', onWheel, { passive: false })
    return () => list.removeEventListener('wheel', onWheel)
  }, [layout])

  // REQ-002 AC6, REQ-003 AC6: scroll an item fully into view, nearest edge, no animation.
  // Done by hand: scrollIntoView would also scroll the canvas and panel around the list.
  const reveal = useCallback((page: number) => {
    const list = listRef.current
    const item = list?.querySelector<HTMLElement>(`[data-page="${page}"]`)
    if (!list || !item) return
    if (layout === 'horizontal') {
      const left = item.offsetLeft, right = left + item.offsetWidth
      if (left < list.scrollLeft) list.scrollLeft = left
      else if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth
    } else {
      const top = item.offsetTop, bottom = top + item.offsetHeight
      if (top < list.scrollTop) list.scrollTop = top
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
    }
  }, [layout])

  // REQ-003 AC5: the selection follows the page on show; REQ-002 AC6: it is revealed on every page change.
  // REQ-007 AC3: a reload (a new document) also reveals the kept page, even when the page number didn't change.
  useLayoutEffect(() => {
    setSelected(currentPage)
    reveal(currentPage)
  }, [currentPage, reveal, layout, pdf])
  // A new page on show ends a running orbit: it belonged to the page the eye was looking for.
  useEffect(() => { setOrbit(0) }, [currentPage])

  const onKeyDown = (event: React.KeyboardEvent) => {
    // REQ-003 AC9: modified keys are not the list's.
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      onShowPage(selected)
      return
    }
    const next = stepSelection(selected, event.key, numPages, layout, columns)
    if (next === null) return
    // REQ-003 AC8: a key the list handles never reaches the viewer.
    event.preventDefault()
    event.stopPropagation()
    setSelected(next)
    reveal(next)
    if (next !== selected) onShowPage(next)
  }

  // The app's scrollbar takes room from the list (8px, always shown). Reserve it, and take it out of the
  // padding on that side, so the items keep the design's size and their left padding (Build Spec B.4).
  const [scrollbar, setScrollbar] = useState(0)
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const measure = () => {
      const size = layout === 'horizontal' ? list.offsetHeight - list.clientHeight : list.offsetWidth - list.clientWidth
      setScrollbar(Math.max(0, size))
    }
    measure()
    const Observer = list.ownerDocument.defaultView?.ResizeObserver
    if (!Observer) return
    const observer = new Observer(measure)
    observer.observe(list)
    return () => observer.disconnect()
  }, [layout])

  // Stable props, so an item re-renders only when its own state changes (Gaps GAP-014).
  const pick = useCallback((page: number) => { setSelected(page); onShowPage(page) }, [onShowPage])

  const showSelection = focused
  const flow = layout === 'horizontal' ? 'flex flex-row items-center overflow-x-auto overflow-y-hidden'
    // content-start: rows keep their own height; a grid shorter than the window would otherwise stretch them apart.
    : layout === 'grid' ? 'grid content-start items-start overflow-y-auto'
      : 'flex flex-col items-center overflow-y-auto'
  // Matt, 2026-11-18: in the docked strip the gaps and paddings follow its width (stripSpacing).
  const strip = variant === 'strip' ? (spacing ?? stripSpacing(STRIP_DEFAULT_WIDTH)) : null
  const side = strip ? strip.side : 14
  const gap = strip ? strip.gap : 10
  const itemPad = strip ? strip.item : 6
  const chip = strip ? strip.chip : WINDOW_CHIP
  const padding = strip
    ? `${strip.top}px ${Math.max(0, side - scrollbar)}px ${strip.bottom}px ${side}px`
    : layout === 'horizontal' ? `${side}px ${side}px ${Math.max(0, side - scrollbar)}px` : `${side}px ${Math.max(0, side - scrollbar)}px ${side}px ${side}px`

  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label={t('panels:document.pdf.thumbnails')}
      aria-orientation={layout === 'horizontal' ? 'horizontal' : 'vertical'}
      aria-activedescendant={`${idPrefix}-p${selected}`}
      tabIndex={0}
      data-pdf-thumbnails={variant}
      data-layout={layout}
      data-idle={idle}
      onKeyDown={onKeyDown}
      onFocus={event => {
        // REQ-003 AC5: arriving from outside starts the selection on the page on show.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSelected(currentPage)
        setFocused(true)
      }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false) }}
      onPointerMove={onPointerMove}
      onPointerLeave={() => { setHovered(null); lastMove.current = null }}
      className={`relative min-h-0 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-blue ${flow} ${className}`}
      // Grid: columns as wide as the card the slider asks for, centred in the window (REQ-011 AC4).
      style={{ padding, gap, scrollbarGutter: 'stable', ...(layout === 'grid' ? { gridTemplateColumns: `repeat(${Math.max(1, columns)}, ${box.value + 2 * itemPad}px)`, justifyContent: 'center' } : null), ...style }}
    >
      {sizes.map((size, i) => {
        const page = i + 1
        const card = sizeFor(size, box)
        return (
          <ThumbnailItem
            key={page}
            id={`${idPrefix}-p${page}`}
            page={page}
            label={t('panels:document.pdf.thumbnailPage', { page })}
            cardWidth={card.width}
            cardHeight={card.height}
            itemPad={itemPad}
            chipHeight={chip.height}
            chipFont={chip.font}
            chipInset={chip.inset}
            queue={queue}
            current={page === currentPage}
            selected={showSelection && page === selected}
            hovered={hovered === page}
            orbit={page === currentPage ? orbit : 0}
            onOrbitEnd={endOrbit}
            onHover={setHovered}
            onPick={pick}
            listRef={listRef}
          />
        )
      })}
    </div>
  )
}

interface ItemProps {
  id: string
  page: number
  label: string
  cardWidth: number
  cardHeight: number
  itemPad: number
  chipHeight: number
  chipFont: number
  chipInset: number
  queue: ThumbnailQueue<HTMLCanvasElement>
  current: boolean
  selected: boolean
  hovered: boolean
  orbit: number
  onOrbitEnd: () => void
  onHover: (page: number | null) => void
  onPick: (page: number) => void
  listRef: React.RefObject<HTMLDivElement | null>
}

const ThumbnailItem = memo(function ThumbnailItem({ id, page, label, cardWidth, cardHeight, itemPad, chipHeight, chipFont, chipInset, queue, current, selected, hovered, orbit, onOrbitEnd, onHover, onPick, listRef }: ItemProps) {
  const subscribe = useCallback((listener: () => void) => queue.subscribe(page, listener), [queue, page])
  const entry = useSyncExternalStore(subscribe, () => queue.get(page))
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawn = entry?.status === 'drawn' ? entry.result : null

  // REQ-004 AC4: copy the drawn bitmap in; CSS scales it while a new size settles (REQ-005 AC4).
  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !drawn) return
    canvas.width = drawn.width
    canvas.height = drawn.height
    canvas.getContext('2d')?.drawImage(drawn, 0, 0)
  }, [drawn])

  // The page on show sits on an accent mat, so it can be found at a glance; then the
  // selection tile, else the hover tile (Build Spec C-4, ruled OQ-3).
  const tile = current
    ? { background: 'color-mix(in srgb, var(--focus-blue) 28%, transparent)', boxShadow: 'inset 0 0 0 2px var(--focus-blue)' }
    : selected
      ? { background: 'var(--surface-hover-strong)', boxShadow: 'inset 0 0 0 1px var(--border-strong)' }
      : hovered ? { background: 'var(--surface-hover)' } : undefined

  return (
    <button
      type="button"
      id={id}
      role="option"
      tabIndex={-1}
      aria-label={label}
      aria-selected={selected}
      aria-current={current ? 'page' : undefined}
      data-page={page}
      data-state={entry ? entry.status : 'pending'}
      data-selected={selected || undefined}
      data-hovered={(hovered && !selected) || undefined}
      // Keep focus on the list, so the keyboard keeps working after a click.
      onMouseDown={event => { event.preventDefault(); listRef.current?.focus({ preventScroll: true }) }}
      onClick={() => onPick(page)}
      onPointerEnter={() => onHover(page)}
      onPointerLeave={() => onHover(null)}
      className="relative flex shrink-0 flex-col items-center rounded-[8px] outline-none"
      style={{ padding: itemPad, ...tile }}
    >
      <span
        className="relative block overflow-hidden rounded-[3px]"
        style={{
          width: cardWidth,
          height: cardHeight,
          background: drawn ? '#ffffff' : 'var(--surface-3)',
          boxShadow: current ? '0 0 0 2px var(--focus-blue)' : '0 0 0 1px var(--border-strong)',
        }}
      >
        {drawn && <canvas ref={canvasRef} aria-hidden className="block" style={{ width: '100%', height: '100%' }} />}
        {entry?.status === 'failed' && (
          <span aria-hidden data-thumbnail-failed className="absolute inset-0 flex items-center justify-center" style={{ color: 'var(--text-secondary)' }}>
            <WarningCircle size={18} />
          </span>
        )}
        {/* An opaque chip keeps the number legible over the page artwork. */}
        <span
          data-thumbnail-number
          className="absolute inline-flex items-center justify-center rounded-[4px] font-semibold tabular-nums"
          style={{
            right: chipInset, bottom: chipInset, height: chipHeight, minWidth: chipHeight + 2, padding: `0 ${chipHeight >= 16 ? 5 : 4}px`,
            fontSize: chipFont, lineHeight: `${chipHeight}px`, boxShadow: '0 0 0 1px var(--border-strong)',
            ...(current ? { background: 'var(--link)', color: 'var(--text-inverse)' } : { background: 'var(--surface-2)', color: 'var(--text-primary)' }),
          }}
        >
          {page}
        </span>
      </span>
      {orbit > 0 && <OrbitRing key={orbit} onEnd={onOrbitEnd} />}
    </button>
  )
})

/** One run of the orbit around the page on show's tile (pdfThumbnails.css). */
function OrbitRing({ onEnd }: { onEnd: () => void }) {
  const ref = useRef<HTMLSpanElement>(null)
  // A DOM listener: the animation's end is the ring's own, and needs no React event mapping.
  useEffect(() => {
    const ring = ref.current
    if (!ring) return
    ring.addEventListener('animationend', onEnd)
    return () => ring.removeEventListener('animationend', onEnd)
  }, [onEnd])
  return <span ref={ref} aria-hidden data-thumbnail-orbit className="pdf-thumbnail-orbit" />
}
