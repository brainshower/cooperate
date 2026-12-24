// =============================================================================
// Tooltip — lightweight hover label rendered via a portal (reliable in Electron
// where native `title` tooltips are flaky). Positions a small chip just below
// the wrapped element. Theme-safe (uses surface/border/text tokens).
// =============================================================================

import React, { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { platformKeyLabel, detectShortcutPlatform, type ShortcutAction } from '../../shared/shortcutPlatform'
import { useResolvedShortcuts } from '../stores/shortcutStore'
import { useHostWindow } from '../lib/hostWindow'

interface TooltipProps {
  label: React.ReactNode
  action?: ShortcutAction
  shortcut?: string
  placement?: 'top' | 'bottom' | 'right' | 'left'
  align?: 'center' | 'end'
  /** Wrap long labels at 360px instead of keeping them on one line. */
  wrap?: boolean
  /** Distance from the trigger for side placements, in px. */
  gap?: number
  children: React.ReactNode
}

function ShortcutHint({ action, shortcut }: Pick<TooltipProps, 'action' | 'shortcut'>) {
  const shortcuts = useResolvedShortcuts()
  const key = action ? platformKeyLabel(shortcuts[action], detectShortcutPlatform()) : shortcut
  return key ? <span data-testid="tooltip-key" className="ml-[10px] whitespace-nowrap text-secondary">{key}</span> : null
}

export const Tooltip: React.FC<TooltipProps> = ({ label, action, shortcut, placement = 'bottom', align = 'center', wrap = false, gap = 6, children }) => {
  const { doc } = useHostWindow()
  const [pos, setPos] = useState<{ top: number; left: number; coversBrowser: boolean } | null>(null)
  const tooltipId = useId()
  const target = useRef<HTMLElement | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const show = (e: React.MouseEvent | React.FocusEvent): void => {
    if (!label) return
    // The wrapper is `display: contents` (no layout box), so its own rect is all
    // zeros and would pin the chip to the top-left corner. Measure the wrapped
    // child element instead, which carries the real geometry.
    const host = e.currentTarget as HTMLElement
    const el = (e.type === 'focus' ? e.target as HTMLElement : host.firstElementChild as HTMLElement | null) ?? host
    target.current = el
    if (timer.current) clearTimeout(timer.current)
    const r = el.getBoundingClientRect()
    const left =
      placement === 'right' ? r.right + gap : placement === 'left' ? r.left - gap : align === 'end' ? r.right : r.left + r.width / 2
    const top =
      placement === 'top'
        ? r.top - 4
        : placement === 'right' || placement === 'left'
          ? r.top + r.height / 2
          : r.bottom + 4
    const coversBrowser = host.closest('[data-toolbar-layout="rail"]') !== null
    timer.current = setTimeout(() => setPos({ top, left, coversBrowser }), 250)
  }
  const hide = (): void => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    setPos(null)
  }

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  useEffect(() => {
    const el = target.current
    if (!pos || !el) return
    const previous = el.getAttribute('aria-describedby')
    el.setAttribute('aria-describedby', [previous, tooltipId].filter(Boolean).join(' '))
    return () => {
      if (previous === null) el.removeAttribute('aria-describedby')
      else el.setAttribute('aria-describedby', previous)
    }
  }, [pos, tooltipId])

  return (
    <span className="contents" onMouseEnter={show} onMouseLeave={hide} onMouseDown={hide} onFocus={show} onBlur={hide}>
      {children}
      {pos &&
        createPortal(
          <div
            id={tooltipId}
            role="tooltip"
            data-testid="tooltip"
            data-tooltip
            data-browser-occluder={pos.coversBrowser ? '' : undefined}
            className={`fixed z-[100020] pointer-events-none px-1.5 py-0.5 rounded bg-surface-2 border border-subtle text-[11px] text-primary ${wrap ? 'max-w-[360px] whitespace-normal' : 'whitespace-nowrap'} shadow-lg`}
            style={{
              top: pos.top,
              left: pos.left,
              transform:
                placement === 'top'
                  ? align === 'end' ? 'translate(-100%, -100%)' : 'translate(-50%, -100%)'
                  : placement === 'right'
                    ? 'translateY(-50%)'
                    : placement === 'left'
                      ? 'translate(-100%, -50%)'
                      : align === 'end' ? 'translateX(-100%)' : 'translateX(-50%)',
            }}
          >
            {label}
            {(action || shortcut) && <ShortcutHint action={action} shortcut={shortcut} />}
          </div>,
          doc.body,
        )}
    </span>
  )
}
