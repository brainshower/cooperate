// =============================================================================
// The chooser's one menu (Build Spec C-32): a portal at the document root over
// every modal, opened from a trigger. Its items are 30 px at 13.5 px; the
// current one is checked and opens highlighted; ↑ / ↓ move, Return or Space
// choose, Esc or a click outside closes it and puts focus back on the trigger.
// =============================================================================

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check } from '@phosphor-icons/react'

export interface ChooserMenuItem {
  key: string
  label: ReactNode
  current?: boolean
  danger?: boolean
  /** A rule above it (C-32's separator). */
  separatorBefore?: boolean
  /** A 14 px slot before the label: an icon, or empty to line the labels up. */
  icon?: ReactNode | null
  onChoose: () => void
}

export function ChooserMenu({
  use,
  anchor,
  items,
  width,
  align = 'left',
  offset = 5,
  dx = 0,
  below: belowOf,
  onClose,
}: {
  use: string
  anchor: HTMLElement
  items: ChooserMenuItem[]
  width: number
  align?: 'left' | 'right'
  /** Its gap below (or above) the trigger, or below `below` when given. */
  offset?: number
  /** Moves it sideways from its aligned place (C-32's placement table). */
  dx?: number
  /** It opens under this element rather than under the trigger (C-44: under the heading row). */
  below?: HTMLElement | null
  onClose: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [highlight, setHighlight] = useState(() => Math.max(0, items.findIndex(item => item.current)))
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const hasCheck = items.some(item => item.current !== undefined)

  useLayoutEffect(() => {
    const rect = anchor.getBoundingClientRect()
    const rows = (belowOf ?? anchor).getBoundingClientRect()
    const height = menuRef.current?.offsetHeight ?? items.length * 30 + 10
    const below = rows.bottom + offset
    // Flipped above its trigger when there is no room below.
    const top = below + height > window.innerHeight - 8 && rows.top - offset - height > 8 ? rows.top - offset - height : below
    const left = (align === 'right' ? rect.right - width + 2 : rect.left) + dx
    setPlace({ left: Math.max(8, Math.min(left, window.innerWidth - width - 8)), top })
  }, [anchor, belowOf, align, offset, dx, width, items.length])

  useEffect(() => {
    menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]')[highlight]?.focus({ preventScroll: true })
  }, [highlight, place])

  useEffect(() => {
    const away = (event: MouseEvent) => {
      if (menuRef.current?.contains(event.target as Node) || anchor.contains(event.target as Node)) return
      onClose()
    }
    document.addEventListener('mousedown', away, true)
    return () => document.removeEventListener('mousedown', away, true)
  }, [anchor, onClose])

  const close = () => {
    onClose()
    anchor.focus({ preventScroll: true })
  }
  const choose = (item: ChooserMenuItem) => {
    onClose()
    anchor.focus({ preventScroll: true })
    item.onChoose()
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      data-chooser-menu={use} data-testid={`chooser-popup-${use}`}
      className="fixed z-[100020] rounded-[9px] border border-strong bg-surface-2 p-[5px] text-primary shadow-[0_14px_34px_var(--shadow-node)]"
      style={{ width, left: place?.left ?? -9999, top: place?.top ?? -9999 }}
      // A portal still passes React events to its trigger's row and list: they stop here.
      onClick={event => event.stopPropagation()}
      onKeyDown={event => {
        event.stopPropagation()
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const step = event.key === 'ArrowDown' ? 1 : -1
          setHighlight(index => (index + step + items.length) % items.length)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          close()
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          event.stopPropagation()
          const item = items[highlight]
          if (item) choose(item)
        } else if (event.key === 'Tab') {
          event.preventDefault()
        }
      }}
    >
      {items.map((item, index) => (
        <Fragment key={item.key}>
        {item.separatorBefore && <div role="separator" className="mx-[4px] my-[5px] h-px bg-[var(--border-subtle)]" />}
        <div
          data-testid={use === 'where' ? 'chooser-where-item' : 'chooser-menu-item'}
          role={hasCheck ? 'menuitemradio' : 'menuitem'}
          {...(hasCheck ? { 'aria-checked': !!item.current } : {})}
          tabIndex={index === highlight ? 0 : -1}
          className={`flex h-[30px] cursor-default items-center gap-[9px] rounded-[8px] px-[10px] py-[7px] text-[13.5px] outline-none ${index === highlight ? 'bg-surface-3' : ''} ${item.danger ? 'text-status-failed' : 'text-primary'}`}
          onMouseEnter={() => setHighlight(index)}
          onClick={() => choose(item)}
        >
          {item.icon !== undefined && <span className="grid w-[14px] flex-none place-items-center">{item.icon}</span>}
          <span className="min-w-0 truncate">{item.label}</span>
          {item.current && <Check size={13} className="ml-auto flex-none text-primary" data-chooser-menu-check />}
        </div>
        </Fragment>
      ))}
    </div>,
    document.body,
  )
}
