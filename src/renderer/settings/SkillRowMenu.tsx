import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
export function SkillRowMenu({
  anchor,
  close,
  children,
}: {
  anchor: HTMLElement
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ top: 0, left: 0 })
  useLayoutEffect(() => {
    const a = anchor.getBoundingClientRect()
    const m = ref.current!.getBoundingClientRect()
    setPosition({
      top:
        a.bottom + 4 + m.height > window.innerHeight
          ? Math.max(4, a.top - m.height - 4)
          : a.bottom + 4,
      left: Math.max(
        4,
        Math.min(a.right - m.width, window.innerWidth - m.width - 4),
      ),
    })
  }, [anchor, children])
  useEffect(() => {
    const pointer = (event: PointerEvent) => {
      if (
        !ref.current?.contains(event.target as Node) &&
        !anchor.contains(event.target as Node)
      )
        close()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        close()
        anchor.focus()
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        event.stopImmediatePropagation()
        const items = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        const next = index < 0 ? (event.key === 'ArrowDown' ? 0 : items.length - 1) : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
        items[next]?.focus()
      }
    }
    document.addEventListener('pointerdown', pointer)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', pointer)
      document.removeEventListener('keydown', key, true)
    }
  }, [anchor, close])
  return createPortal(
    <div
      ref={ref}
      className="skill-menu"
      style={position}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  )
}
