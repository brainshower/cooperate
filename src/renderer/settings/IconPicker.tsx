import { Tooltip } from '../ui/Tooltip'
// The icon of an extension being edited in Settings → Extensions (Extensions
// REQ-050.8, Build Spec C-19): a button showing the icon, which opens a picker
// of the icon library with a filter by name (a short everyday set until
// something is typed; ruling, Matt, 2026-11-12). Choosing an icon closes the picker
// and hands the name to the form; Escape or a click outside closes it with no
// change. Nothing is saved here.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useHostWindow } from '../lib/hostWindow'
import { ExtensionIcon, extensionIconNames, phosphorIconByName } from '../extensions/extensionIcon'
import { useT } from '../i18n'
import { SUGGESTED_ICONS } from './suggestedIcons'

const WIDTH = 413
/** Five rows of cells and the gaps between them. */
const GRID_MAX_HEIGHT = 252
/** Padding, the filter field, the gap under it, the grid and the border. */
const HEIGHT = 14 + 32 + 12 + GRID_MAX_HEIGHT + 14 + 2
const FALLBACK_ICON = 'puzzle-piece'
/** The most matches drawn for one filter; typing more narrows them. */
export const ICON_MATCH_LIMIT = 120

/** "note-pencil" as a person reads it: "Note pencil". */
export function iconLabel(name: string): string {
  const words = name.replace(/-/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The library's names that hold every word of the filter. */
export function filterIconNames(names: string[], filter: string): string[] {
  const words = filter.toLowerCase().split(/[\s-]+/).filter(Boolean)
  return words.length ? names.filter(name => words.every(word => name.includes(word))) : names
}

/** What the picker shows: before anything is typed, the current icon and the short everyday set
 *  (the picker opens at once); with a filter, the first matches from the whole library. */
export function pickerIconNames(library: string[], filter: string, current: string): string[] {
  if (filter.trim()) return filterIconNames(library, filter).slice(0, ICON_MATCH_LIMIT)
  const known = new Set(library)
  return [current, ...SUGGESTED_ICONS.filter(name => name !== current)].filter(name => known.has(name))
}

export function IconPickerButton({ value, onChange }: { value: string | null; onChange: (icon: string) => void }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const close = (refocus: boolean) => { setOpen(false); if (refocus) trigger.current?.focus() }
  return <>
    <button ref={trigger} type="button" data-icon-picker-button aria-label={t('settings:extensions.edit.changeIcon')} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => setOpen(!open)}
      className="grid h-[36px] w-[36px] shrink-0 cursor-pointer place-items-center rounded-[8px] border border-focus-blue bg-surface-3 p-0 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]">
      <ExtensionIcon name={value} size={20} />
    </button>
    {open && <IconPicker anchor={trigger} value={value} onChoose={icon => { onChange(icon); close(true) }} onClose={close} />}
  </>
}

function IconPicker({ anchor, value, onChoose, onClose }: {
  anchor: React.RefObject<HTMLButtonElement>
  value: string | null
  onChoose: (icon: string) => void
  /** `refocus`: put the focus back on the icon button (Escape), or leave it where the user clicked. */
  onClose: (refocus: boolean) => void
}) {
  const t = useT()
  const { win, doc } = useHostWindow()
  const [filter, setFilter] = useState('')
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  const popover = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  // An extension with no icon, or one the library doesn't have, is drawn as the puzzle piece: that is its current icon.
  const current = value && phosphorIconByName(value) ? value : FALLBACK_ICON
  const names = useMemo(() => pickerIconNames(extensionIconNames(), filter, current), [filter, current])

  useLayoutEffect(() => {
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect()
      if (!rect) return
      const below = rect.bottom + 6
      const above = rect.top - 6 - HEIGHT
      setPosition({
        left: Math.max(8, Math.min(rect.left, win.innerWidth - WIDTH - 8)),
        top: below + HEIGHT <= win.innerHeight - 8 ? below : above >= 8 ? above : Math.max(8, win.innerHeight - HEIGHT - 8),
      })
    }
    place()
    win.addEventListener('resize', place)
    // Scrolling the grid itself must not move the picker.
    const scrolled = (event: Event) => { if (!popover.current?.contains(event.target as Node)) place() }
    win.addEventListener('scroll', scrolled, true)
    return () => { win.removeEventListener('resize', place); win.removeEventListener('scroll', scrolled, true) }
  }, [anchor, win])

  // Once it is placed (a hidden field takes no focus): the filter is ready to type in, and the current icon is in view.
  const placed = position !== null
  useEffect(() => {
    if (!placed) return
    field.current?.focus()
    popover.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView?.({ block: 'center' })
  }, [placed])

  useEffect(() => {
    const outside = (event: MouseEvent) => {
      const target = event.target as Node
      if (!popover.current?.contains(target) && !anchor.current?.contains(target)) closeRef.current(false)
    }
    // Before the Settings dialog's own Escape, which would close Settings.
    const keys = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      closeRef.current(true)
    }
    doc.addEventListener('mousedown', outside, true)
    win.addEventListener('keydown', keys, true)
    return () => { doc.removeEventListener('mousedown', outside, true); win.removeEventListener('keydown', keys, true) }
  }, [anchor, win, doc])

  return createPortal(
    <div ref={popover} role="dialog" data-icon-picker aria-label={t('settings:extensions.edit.chooseIcon')}
      style={{ left: position?.left ?? 0, top: position?.top ?? 0, width: WIDTH, visibility: position ? undefined : 'hidden' }}
      className="fixed z-[100020] box-border flex flex-col gap-[12px] rounded-[12px] border border-strong bg-surface-1 p-[14px] shadow-[0_18px_44px_var(--shadow-node)]">
      <input ref={field} type="text" data-icon-picker-filter value={filter} onChange={event => setFilter(event.target.value)}
        aria-label={t('settings:extensions.edit.searchIcons')} placeholder={t('settings:extensions.edit.searchIcons')} spellCheck={false} autoComplete="off"
        className="box-border h-[32px] w-full shrink-0 rounded-[7px] border border-strong bg-surface-0 px-[10px] text-[12.5px] text-primary outline-none placeholder:text-[var(--text-muted)] focus:border-focus-blue" />
      {names.length > 0
        ? <div data-icon-picker-grid className="grid grid-cols-6 gap-[8px] overflow-y-auto" style={{ maxHeight: GRID_MAX_HEIGHT, scrollbarWidth: 'none' }}>
          {names.map(name => {
            const chosen = name === current
            const label = iconLabel(name)
            return <Tooltip key={name} label={label}><button  type="button" data-icon-name={name} aria-label={label}  aria-pressed={chosen} onClick={() => onChoose(name)}
              className={`grid h-[44px] cursor-pointer place-items-center rounded-[8px] border bg-surface-0 p-0 hover:bg-surface-2 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--border-focus)] ${chosen ? 'border-focus-blue' : 'border-subtle text-secondary'}`}>
              <IconGlyph name={name} chosen={chosen} />
            </button></Tooltip>
          })}
        </div>
        : <p data-icon-picker-empty className="m-0 text-[12px] leading-[18px] text-[var(--text-muted)]">{t('settings:extensions.edit.noIcons')}</p>}
    </div>,
    doc.body,
  )
}

function IconGlyph({ name, chosen }: { name: string; chosen: boolean }) {
  if (chosen) return <ExtensionIcon name={name} size={20} />
  const Glyph = phosphorIconByName(name)
  return Glyph ? <Glyph size={20} aria-hidden /> : null
}
