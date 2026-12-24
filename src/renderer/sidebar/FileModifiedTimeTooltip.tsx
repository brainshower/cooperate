import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useHostWindow } from '../lib/hostWindow'

interface TooltipPosition {
  label: string
  right: number
  top: number
  above: boolean
}

/** The portal keeps the timestamp readable when its row is against a scrolling edge. */
export function FileModifiedTimeTooltip({ row }: { row: HTMLElement | null }) {
  const { win, doc } = useHostWindow()
  const [position, setPosition] = useState<TooltipPosition | null>(null)

  useLayoutEffect(() => {
    if (!row) {
      setPosition(null)
      return
    }

    const section = row.closest('[data-nav-section-body]')
    const update = () => {
      const time = row.querySelector('[data-file-modified-time]')
      const label = row.getAttribute('aria-description')
      if (!row.isConnected || !time || !label || win.getComputedStyle(time).display !== 'none') {
        setPosition(null)
        return
      }

      const { top, right, bottom } = row.getBoundingClientRect()
      const bounds = section?.getBoundingClientRect()
      if (bounds && (bottom <= bounds.top || top >= bounds.bottom)) {
        setPosition(null)
        return
      }
      const above = bottom + 32 > win.innerHeight
      setPosition({
        label,
        right: Math.max(8, win.innerWidth - right),
        top: above ? top - 4 : bottom + 4,
        above,
      })
    }
    update()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    resize?.observe(row)
    const description = new MutationObserver(update)
    description.observe(row, { attributeFilter: ['aria-description'] })
    win.addEventListener('scroll', update, true)
    win.addEventListener('resize', update)
    return () => {
      resize?.disconnect()
      description.disconnect()
      win.removeEventListener('scroll', update, true)
      win.removeEventListener('resize', update)
    }
  }, [row, win])

  if (!row || !position) return null

  return createPortal(
    <div
      role="tooltip"
      className="fixed pointer-events-none z-[100020] rounded bg-surface-2 border border-subtle px-1.5 py-0.5 text-[11px] text-primary shadow-lg"
      style={{
        right: position.right,
        top: position.top,
        transform: position.above ? 'translateY(-100%)' : undefined,
      }}
    >
      {position.label}
    </div>,
    doc.body,
  )
}
