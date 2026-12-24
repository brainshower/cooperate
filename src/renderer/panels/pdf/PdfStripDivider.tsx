// PDF Thumbnails REQ-005: the divider between the strip and the page. Dragging
// sets the strip width live; the keyboard steps it; double-click resets it.
// The width is committed (saved) only when a drag ends or a key changes it.
import React, { useEffect, useRef, useState } from 'react'
import { useT } from '../../i18n'
import { pinDocumentCursor } from '../../lib/dom/pinDocumentCursor'
import { STRIP_DEFAULT_WIDTH, STRIP_KEY_STEP, STRIP_MIN_WIDTH } from './stripLayout'

export interface PdfStripDividerProps {
  /** The strip width drawn now. */
  width: number
  max: number
  /** A live change during a drag. */
  onChange: (width: number) => void
  /** A finished change: the drag ended, a key or a double-click changed it. */
  onCommit: (width: number) => void
}

const clamp = (value: number, max: number) => Math.round(Math.min(max, Math.max(STRIP_MIN_WIDTH, value)))

export function PdfStripDivider({ width, max, onChange, onCommit }: PdfStripDividerProps) {
  const t = useT()
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number; scale: number; last: number; unpin: () => void } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [hover, setHover] = useState(false)
  const [focused, setFocused] = useState(false)
  // Unmounted mid-drag (the panel closed): give the page its cursor back.
  useEffect(() => () => { drag.current?.unpin() }, [])
  // Build Spec C-5 (G-2): hover, drag and keyboard focus look the same.
  const active = dragging || hover || focused

  const end = (event: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.pointerId !== event.pointerId) return
    drag.current = null
    setDragging(false)
    d.unpin()
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    onCommit(d.last)
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('panels:document.pdf.resizeThumbnails')}
      aria-valuenow={width}
      aria-valuemin={STRIP_MIN_WIDTH}
      aria-valuemax={max}
      tabIndex={0}
      data-pdf-strip-divider
      data-active={active || undefined}
      className="relative z-10 w-px shrink-0 cursor-col-resize self-stretch outline-none"
      style={{ background: active ? 'transparent' : 'var(--border-subtle)' }}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onPointerDown={event => {
        if (event.button !== 0) return
        // REQ-005 failure mode: never let the press start a text selection, a canvas pan or a node drag.
        event.preventDefault()
        event.stopPropagation()
        event.currentTarget.setPointerCapture?.(event.pointerId)
        // The panel may sit on a zoomed canvas: convert screen px to the panel's own px.
        const strip = event.currentTarget.previousElementSibling as HTMLElement | null
        const rect = strip?.getBoundingClientRect()
        const scale = strip && rect && strip.offsetWidth > 0 && rect.width > 0 ? rect.width / strip.offsetWidth : 1
        // The cursor stays col-resize everywhere for the whole drag, also past a limit and over a
        // canvas node's own cursor (Design Gaps DGAP-005), as the dock resize handle does.
        drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width, scale, last: width, unpin: pinDocumentCursor('col-resize', 'pdf-strip-divider') }
        setDragging(true)
      }}
      onPointerMove={event => {
        const d = drag.current
        if (!d || d.pointerId !== event.pointerId) return
        event.stopPropagation()
        const next = clamp(d.startWidth + (event.clientX - d.startX) / d.scale, max)
        if (next !== d.last) { d.last = next; onChange(next) }
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={event => { event.stopPropagation(); onCommit(clamp(STRIP_DEFAULT_WIDTH, max)) }}
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        const next = event.key === 'ArrowLeft' ? width - STRIP_KEY_STEP
          : event.key === 'ArrowRight' ? width + STRIP_KEY_STEP
            : event.key === 'Home' ? STRIP_MIN_WIDTH
              : event.key === 'End' ? max : null
        if (next === null) return
        event.preventDefault()
        event.stopPropagation()
        onCommit(clamp(next, max))
      }}
    >
      {/* The visible line on hover, drag and focus: 2px of accent, centred on the hairline. */}
      {active && <span aria-hidden className="pointer-events-none absolute inset-y-0 -left-[0.5px] w-[2px]" style={{ background: 'var(--focus-blue)' }} />}
      {/* REQ-005 AC1: an 8px hit area centred on the line, overlapping its neighbours. */}
      <span aria-hidden className="absolute inset-y-0 -left-[3.5px] w-2 cursor-col-resize" />
    </div>
  )
}
