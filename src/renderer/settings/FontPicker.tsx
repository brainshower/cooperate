import { IS_MAC } from '../lib/platform'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CaretDown, Check } from '@phosphor-icons/react'
import { useHostWindow } from '../lib/hostWindow'
import { useT } from '../i18n'
import { TextInput } from './SettingsComponents'

type FontWindow = Window & { queryLocalFonts?: () => Promise<Array<{ family: string }>> }
type FontList = { state: 'loading' | 'failed' } | { state: 'read'; all: string[]; mono: string[] }

/** Glyphs whose widths differ in any proportional or symbol font. */
const MONO_SAMPLES = ['i', 'W', 'm', '.', '0', 'l']

async function readFonts(win: FontWindow, doc: Document): Promise<FontList> {
  let list: string[] | null
  try {
    if (!win.queryLocalFonts) throw new Error('Local font enumeration unavailable')
    list = (await win.queryLocalFonts()).map((font) => font.family)
    // An empty answer means the page wasn't allowed to list fonts, not that none are installed.
    if (!list.length) throw new Error('Local font enumeration returned nothing')
  } catch {
    try {
      list = await win.electronAPI.installedFonts()
    } catch {
      list = null
    }
  }
  if (!list?.length) return { state: 'failed' }
  const all = [...new Set(list)].sort((a, b) => a.localeCompare(b))
  const context = doc.createElement('canvas').getContext('2d')
  const mono = !context
    ? []
    : all.filter((family) => {
        // Several glyph shapes: a symbol font can match on two of them by chance.
        const widths = (fallback: string) => {
          context.font = `16px ${JSON.stringify(family)}, ${fallback}`
          return MONO_SAMPLES.map((glyph) => context.measureText(glyph.repeat(8)).width)
        }
        const mono = widths('monospace'),
          serif = widths('serif')
        // An unresolved family inherits the generic fallback. Comparing both
        // fallbacks distinguishes that from a genuinely monospaced local family.
        return mono.every(
          (width, index) => Math.abs(width - mono[0]) < 0.1 && Math.abs(width - serif[index]) < 0.1
        )
      })
  return { state: 'read', all, mono }
}

export function FontPicker({
  value,
  onChange,
  label,
  children,
}: {
  value: string
  onChange: (font: string) => void
  label?: string
  children?: ReactNode
}) {
  const t = useT()
  const { win, doc } = useHostWindow()
  const [list, setList] = useState<FontList>({ state: 'loading' })
  const [open, setOpen] = useState(false)
  const [other, setOther] = useState(false)
  const [draft, setDraft] = useState(value)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLDivElement>(null)
  const pendingOther = useRef(false)
  const draftRef = useRef(draft)
  const changeRef = useRef(onChange)
  changeRef.current = onChange
  draftRef.current = draft
  const [position, setPosition] = useState({ left: 0, top: 0, maxHeight: 320 })
  const otherLabel = t(
    IS_MAC ? 'settings:appearance.font.otherMac' : 'settings:appearance.font.other'
  )
  const missing = list.state === 'read' && !!value && !list.all.includes(value)
  const selectedLabel = value
    ? missing
      ? t('settings:appearance.font.missing', { name: value })
      : value
    : t('settings:appearance.font.default')
  useEffect(() => {
    let cancelled = false
    void readFonts(win, doc).then((next) => {
      if (!cancelled) setList(next)
    })
    return () => {
      cancelled = true
    }
  }, [win, doc])
  useEffect(() => {
    if (!other) setDraft(value)
  }, [value, other])
  useEffect(() => {
    if (other) field.current?.querySelector<HTMLInputElement>('.settings-font-other')?.focus()
  }, [other])
  useEffect(
    () => () => {
      if (pendingOther.current) changeRef.current(draftRef.current.trim())
    },
    []
  )
  const close = () => {
    setOpen(false)
    trigger.current?.focus()
  }
  useLayoutEffect(() => {
    if (!open) return
    const update = () => {
      const rect = trigger.current!.getBoundingClientRect()
      const below = win.innerHeight - rect.bottom - 12
      const above = rect.top - 12
      const height = Math.min(320, Math.max(below, above))
      setPosition({
        left: Math.max(8, Math.min(rect.right - 240, win.innerWidth - 248)),
        top:
          below >= 267 || below >= above
            ? rect.bottom + 4
            : Math.max(8, rect.top - Math.min(menu.current?.scrollHeight ?? 267, height) - 4),
        maxHeight: height,
      })
    }
    update()
    const items = [...menu.current!.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
    ;(items.find((item) => item.getAttribute('aria-checked') === 'true') ?? items[0])?.focus()
    win.addEventListener('resize', update)
    // Scrolling the menu itself must not move the anchored overlay.
    const scroll = (event: Event) => {
      if (!menu.current?.contains(event.target as Node)) update()
    }
    win.addEventListener('scroll', scroll, true)
    return () => {
      win.removeEventListener('resize', update)
      win.removeEventListener('scroll', scroll, true)
    }
  }, [open, win, list])
  useEffect(() => {
    if (!open) return
    let typed = '',
      lastTyped = 0
    const dismiss = (event: MouseEvent) => {
      if (
        !menu.current?.contains(event.target as Node) &&
        !trigger.current?.contains(event.target as Node)
      )
        setOpen(false)
    }
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        close()
        return
      }
      if (event.key === 'Tab') {
        close()
        return
      }
      const items = [...menu.current!.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
      const index = items.indexOf(doc.activeElement as HTMLButtonElement)
      let next: HTMLButtonElement | undefined
      if (event.key === 'ArrowDown') next = items[(index + 1) % items.length]
      else if (event.key === 'ArrowUp') next = items[(index - 1 + items.length) % items.length]
      else if (event.key === 'Home') next = items[0]
      else if (event.key === 'End') next = items.at(-1)
      else if (
        event.key.length === 1 &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        event.key !== ' '
      ) {
        typed = Date.now() - lastTyped > 700 ? event.key : typed + event.key
        lastTyped = Date.now()
        next = items.find((item) =>
          item.textContent?.trim().toLocaleLowerCase().startsWith(typed.toLocaleLowerCase())
        )
      }
      if (next) {
        event.preventDefault()
        next.focus()
      }
    }
    win.addEventListener('keydown', keys, true)
    doc.addEventListener('mousedown', dismiss)
    return () => {
      win.removeEventListener('keydown', keys, true)
      doc.removeEventListener('mousedown', dismiss)
    }
  }, [open, win, doc])
  const choose = (font: string) => {
    pendingOther.current = false
    setOther(false)
    onChange(font)
    close()
  }
  const option = (font: string, text: string, preview = false) => (
    <button
      key={font}
      type="button"
      role="menuitemradio"
      aria-checked={!other && value === font}
      style={preview ? { fontFamily: JSON.stringify(font) } : undefined}
      onClick={() => choose(font)}
    >
      <span className="min-w-0 truncate">{text}</span>
      {!other && value === font && <Check size={12} className="shrink-0 text-muted" aria-hidden />}
    </button>
  )
  return (
    <div ref={field} className="settings-font-picker flex flex-col items-end">
      <div className="flex items-center gap-2">
        <button
          ref={trigger}
          type="button"
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          className="settings-font-trigger bg-surface-5 border border-subtle rounded-[7px] h-8 text-[13px] text-primary px-[11px] flex items-center justify-between gap-2 cursor-pointer focus:border-focus-blue"
          onClick={() => setOpen(!open)}
        >
          <span>{other ? otherLabel : selectedLabel}</span>
          <CaretDown size={12} aria-hidden className="shrink-0 text-secondary" />
        </button>
        {children}
      </div>
      {other && (
        <TextInput
          ariaLabel={label ? `${label}: ${otherLabel}` : otherLabel}
          layoutClassName="settings-font-other w-[300px] px-[11px] mt-3"
          value={draft}
          onChange={setDraft}
          onBlur={() => {
            pendingOther.current = false
            onChange(draft.trim())
            setOther(false)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
        />
      )}
      {open &&
        createPortal(
          <div
            ref={menu}
            role="menu"
            aria-label={label}
            className="settings-font-menu"
            style={{ left: position.left, top: position.top, maxHeight: position.maxHeight }}
          >
            {option('', t('settings:appearance.font.default'))}
            <div role="separator" />
            {list.state === 'loading' && (
              <button disabled role="menuitem">
                {t('settings:appearance.font.loading')}
              </button>
            )}
            {list.state === 'read' && list.mono.map((font) => option(font, font, true))}
            {!!value &&
              (list.state !== 'read' || !list.mono.includes(value)) &&
              option(value, selectedLabel, true)}
            <div role="separator" />
            <button
              type="button"
              role="menuitemradio"
              aria-checked={other}
              onClick={() => {
                pendingOther.current = true
                setDraft(value)
                setOther(true)
                setOpen(false)
              }}
            >
              {otherLabel}
            </button>
          </div>,
          doc.body
        )}
    </div>
  )
}
