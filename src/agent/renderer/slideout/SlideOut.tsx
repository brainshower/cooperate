// Build Spec C-11 — the slide-out shell (REQ-031). Opened only from the header's
// button (INV-08); docked at ≥640px, overlaid below; one remembered width; the
// motion of Cate's other drawers (width 200ms ease-in-out, content opacity
// 200ms), with no animation while its edge is dragged.
//
// Voice Build Spec C-24 adds a third placement, the flyout: the same shell,
// fixed against the sidebar's canvas-side edge, over the canvas and never
// over the sidebar (Voice REQ-041). The Voice view alone uses it.

import { useEffect, useRef, useState } from 'react'
import { X } from '@phosphor-icons/react'
import DockResizeHandle from '../../../renderer/docking/DockResizeHandle'
import { FOCUS_RING } from '../header/focusRing'
import { flyoutBox, flyoutWidth, type AnchorRect, type FlyoutSide } from './flyoutPlacement'
import { SLIDEOUT_DEFAULT_WIDTH, slideOutWidth, useSlideOutPrefs } from './slideOutPrefs'
import { t as translate } from '../../../shared/i18n'
import { useT } from '../../../renderer/i18n'

/** What the slide-out says while it has no section to show. */
export const slideOutEmptyText = (): string => translate('overview:slideout.empty')
export const SLIDEOUT_MOTION_MS = 200
const MOTION = `width ${SLIDEOUT_MOTION_MS}ms ease-in-out`
/** Above canvas nodes and the window's own chrome strips; below modals (50), tooltips (100) and menus. */
export const FLYOUT_Z_INDEX = 45

export interface FlyoutPlacement {
  side: FlyoutSide
  anchor: AnchorRect
  /** The Voice view's host element: Esc pressed inside it, inside the flyout, or on nothing editable closes the flyout. */
  host: HTMLElement | null
}

/** Surfaces that keep every Escape they receive, whatever they hold: a
 *  terminal's hidden textarea (xterm), Monaco's, an open menu, listbox, dialog
 *  or select (GAP-033), or the trigger of an open popup (GAP-038) — not any
 *  expanded toggle, such as a map node's caret (GAP-041). */
const ESCAPE_OWNERS = '.xterm, .monaco-editor, [role="menu"], [role="listbox"], [role="dialog"], [aria-haspopup][aria-expanded="true"], select'
const TEXT_SURFACE = 'input, textarea, select, [contenteditable="true"]'

/** Whether the focused element keeps an Escape for itself over the flyout: one
 *  of the owning surfaces above, a text field with something in it to revert,
 *  or a composition under way. Anything else — a map, the canvas, an empty
 *  field — lets the flyout, the topmost layer, close (GAP-032). */
function ownsEscape(event: KeyboardEvent): boolean {
  const target = event.target
  if (!(target instanceof Element)) return false
  if (target.closest(ESCAPE_OWNERS)) return true
  if (event.isComposing) return true
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return target.value !== ''
  const editable = target.closest('[contenteditable="true"]')
  return !!editable && (editable.textContent ?? '') !== ''
}

/** A panel key scope (a map, a board) prevents and stops every Escape it sees,
 *  even with nothing left to close (`panelKeyHandler`), so a bubbling listener
 *  never hears one. With focus on the panel itself or a node face — not on a
 *  text field or popup inside it — the flyout takes the Escape ahead of it, on
 *  the capture phase (GAP-032). Nothing else is taken early (GAP-033). */
function inPanelKeyScope(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('[data-panel-key-scope]') && !target.closest(TEXT_SURFACE) && !target.closest(ESCAPE_OWNERS)
}

export function SlideOut({ open, onClose, hostWidth, overlay, empty, flyout, children }: {
  open: boolean
  onClose: () => void
  hostWidth: number
  overlay: boolean
  empty: boolean
  /** Set by the Voice view only: the flyout placement (C-24). */
  flyout?: FlyoutPlacement
  children: React.ReactNode
}) {
  const t = useT()
  const ref = useRef<HTMLElement>(null)
  const stored = useSlideOutPrefs(state => state.width)
  const setWidth = useSlideOutPrefs(state => state.setWidth)
  const width = flyout ? flyoutWidth(stored) : slideOutWidth(stored, hostWidth, !overlay)
  const [mounted, setMounted] = useState(open)
  const [shown, setShown] = useState(false)
  const [dragging, setDragging] = useState(false)
  const widthRef = useRef(width)
  widthRef.current = width

  useEffect(() => {
    if (open) {
      setMounted(true)
      // Mount at width 0, then grow on the next frame so the width animates.
      const frame = requestAnimationFrame(() => setShown(true))
      return () => cancelAnimationFrame(frame)
    }
    setShown(false)
    const timer = setTimeout(() => setMounted(false), SLIDEOUT_MOTION_MS)
    return () => clearTimeout(timer)
  }, [open])

  // Overlay only: Esc closes (REQ-031 AC6). Docked closes by its button or ×.
  // The flyout closes on an Escape from the Voice view, from itself, or from
  // anything that did not take it; a running recording owns the first Esc
  // (Voice REQ-041 c5) — its controller listens on the window's capture phase
  // and stops the event before either document-level listener sees it.
  const flyoutHost = flyout?.host ?? null
  const flyoutOn = !!flyout
  useEffect(() => {
    if (!open || (!overlay && !flyoutOn)) return
    if (flyoutOn) {
      // Capture, for a panel key scope alone: a map or board consumes every
      // Escape, so the flyout, the top layer, takes one from it first (GAP-032).
      const onScopedKey = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.defaultPrevented || !inPanelKeyScope(event.target)) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
      // Bubble, for everything else: whatever has focus handles its Escape
      // first — the goal editor, a composer popup, a terminal, Monaco — and the
      // flyout closes only on one nobody took, leaving it for window-level
      // listeners after it (GAP-033).
      const onFlyoutKey = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.defaultPrevented || !(event.target instanceof Node)) return
        const inside = flyoutHost?.contains(event.target) || ref.current?.contains(event.target)
        if (!inside && ownsEscape(event)) return
        onClose()
      }
      document.addEventListener('keydown', onScopedKey, true)
      document.addEventListener('keydown', onFlyoutKey)
      return () => {
        document.removeEventListener('keydown', onScopedKey, true)
        document.removeEventListener('keydown', onFlyoutKey)
      }
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !(event.target instanceof Node)) return
      const host = ref.current?.closest('[data-cate-agent-host]')
      if (host?.contains(event.target)) onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, overlay, flyoutOn, flyoutHost, onClose])

  useEffect(() => {
    if (!dragging) return
    const stop = () => setDragging(false)
    document.addEventListener('mouseup', stop)
    window.addEventListener('blur', stop)
    return () => { document.removeEventListener('mouseup', stop); window.removeEventListener('blur', stop) }
  }, [dragging])

  if (!mounted) return null
  const side: FlyoutSide | null = flyout?.side ?? null
  // The canvas-side edge carries the rule, the shadow and the resize handle:
  // the left edge of a docked, overlaid or left-opening shell, the right edge
  // of one that opens to the right of a left sidebar.
  const edge: 'left' | 'right' = side === 'right' ? 'right' : 'left'
  const box = flyout ? flyoutBox(flyout.anchor, flyout.side, { width: window.innerWidth, height: window.innerHeight }) : null
  const shadow = overlay && shown ? '-16px 0 36px rgba(0,0,0,.45)' : flyout && shown ? `${edge === 'left' ? '-16px' : '16px'} 0 36px rgba(0,0,0,.45)` : undefined
  const grow = (delta: number) => setWidth(edge === 'left' ? widthRef.current - delta : widthRef.current + delta)
  return (
    <aside
      ref={ref}
      data-slideout={flyout ? 'flyout' : overlay ? 'overlay' : 'docked'}
      data-testid={flyout ? 'slideout-flyout' : overlay ? 'slideout-overlay' : 'slideout-docked'}
      data-slideout-open={shown ? 'true' : 'false'}
      data-flyout-side={side ?? undefined}
      aria-label={t('overview:slideout.title')}
      className="flex-shrink-0 overflow-visible"
      style={{
        position: flyout ? 'fixed' : overlay ? 'absolute' : 'relative',
        ...(flyout ? box : overlay ? { top: 0, right: 0, bottom: 0 } : {}),
        zIndex: flyout ? FLYOUT_Z_INDEX : overlay ? 20 : undefined, width: shown ? width : 0, transition: dragging ? 'none' : MOTION,
        // The flyout is a portal at the document root: it takes the panel's
        // text colour itself, so both hosts draw the sections alike.
        background: 'var(--surface-0)', color: 'var(--text-primary)',
        borderLeft: shown && edge === 'left' ? '1px solid var(--border-subtle)' : undefined,
        borderRight: shown && edge === 'right' ? '1px solid var(--border-subtle)' : undefined,
        boxShadow: shadow,
      }}
    >
      <div
        className="pi-slideout-handle"
        data-dragging={dragging ? 'true' : undefined}
        style={{ position: 'absolute', [edge]: -3, top: 0, bottom: 0, width: 5, zIndex: 1, display: shown ? undefined : 'none' }}
        onMouseDownCapture={() => setDragging(true)}
      >
        <DockResizeHandle
          direction="horizontal"
          onResize={grow}
          onDoubleClick={() => setWidth(SLIDEOUT_DEFAULT_WIDTH)}
        />
      </div>
      {/* The shell is border-box with its 1px canvas-side rule: the content
          column is the rest, so nothing runs past the rule (DGAP-018). */}
      <div className={`flex flex-col overflow-hidden ${flyout ? '' : 'h-full'}`} style={{ width: shown ? width - 1 : width, maxHeight: box?.maxHeight, opacity: shown ? 1 : 0, pointerEvents: shown ? undefined : 'none', transition: `opacity ${SLIDEOUT_MOTION_MS}ms` }}>
        <div className="flex flex-shrink-0 items-center" style={{ gap: 6, padding: '8px 10px', borderBottom: '1px solid var(--border-subtle)', fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.6, color: 'var(--text-muted)' }}>
          <span>{t('overview:slideout.title')}</span>
          <button type="button" aria-label={t('overview:slideout.close')} className={`ml-auto flex items-center rounded hover:text-primary ${FOCUS_RING}`} onClick={onClose}>
            <X size={13} />
          </button>
        </div>
        <div data-slideout-body className="min-h-0 flex-1 overflow-y-auto">
          {empty
            ? <div data-slideout-empty style={{ padding: '26px 18px', textAlign: 'center', fontSize: 12, lineHeight: 1.55, color: 'var(--text-muted)' }} data-testid="slideout-empty">{t('overview:slideout.empty')}</div>
            : children}
        </div>
      </div>
    </aside>
  )
}
