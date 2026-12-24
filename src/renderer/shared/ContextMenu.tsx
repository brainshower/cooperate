import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useHostWindow } from '../lib/hostWindow'

export interface ContextMenuProps {
  horizontalBounds?: { left: number; right: number }
  wrapItems?: boolean
  anchorRight?: number; zIndex?: number; x: number; y: number; minWidth?: number; label: string; children: ReactNode; submenuHeader?: ReactNode; onClose?: () => void
}
export default function ContextMenu({ x, y, anchorRight, horizontalBounds, wrapItems, zIndex, minWidth = 196, label, children, submenuHeader, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null)
  const { win, doc } = useHostWindow()
  const [position, setPosition] = useState({ left: x, top: y })
  const leftEdge = Math.max(0, horizontalBounds?.left ?? 0)
  const rightEdge = Math.min(win.innerWidth, horizontalBounds?.right ?? win.innerWidth)
  const maxWidth = horizontalBounds ? Math.max(0, rightEdge - leftEdge) : undefined
  const minimum = Math.max(180, minWidth)
  useLayoutEffect(() => {
    const bounds = ref.current?.getBoundingClientRect()
    const left = anchorRight === undefined ? x : anchorRight - (bounds?.width ?? 0)
    if (bounds) setPosition({ left: Math.max(leftEdge, Math.min(left, rightEdge - bounds.width)), top: Math.max(0, Math.min(y, win.innerHeight - bounds.height)) })
  }, [x, y, anchorRight, children, win, leftEdge, rightEdge])
  useEffect(() => {
    const dismiss = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) onClose?.() }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose?.() } }
    doc.addEventListener('mousedown', dismiss, true); win.addEventListener('keydown', key, true)
    return () => { doc.removeEventListener('mousedown', dismiss, true); win.removeEventListener('keydown', key, true) }
  }, [onClose, doc, win])
  return createPortal(<div ref={ref} role="menu" aria-label={label} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} className={`fixed z-50 flex flex-col gap-px rounded-[8px] border border-strong bg-surface-2 p-[5px] text-primary [&_button]:flex [&_button]:items-center [&_button]:justify-between [&_button]:rounded-[5px] [&_button]:px-[10px] [&_button]:text-left [&_button]:text-[13px] [&_button:hover]:bg-surface-4 [&_button:focus-visible]:bg-surface-4 [&_button:disabled]:opacity-50 [&_kbd]:text-[11px] [&_kbd]:tabular-nums [&_kbd]:tracking-[0.02em] [&_kbd]:text-muted ${wrapItems
    ? '[&_button]:min-h-[28px] [&_button]:py-1 [&_button]:whitespace-normal [&_button]:leading-[1.35] [&_button]:[overflow-wrap:anywhere]'
    : '[&_button]:h-[28px]'}`} style={{ ...position, zIndex, width: horizontalBounds ? 'max-content' : undefined, maxWidth, minWidth: Math.min(minimum, maxWidth ?? minimum), boxShadow: '0 8px 22px var(--shadow-node)' }}>{submenuHeader}{children}</div>, doc.fullscreenElement ?? doc.body)
}
