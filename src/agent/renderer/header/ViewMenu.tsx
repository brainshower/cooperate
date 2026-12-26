import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { SlidersHorizontal } from '@phosphor-icons/react'
import type { ChatView } from '../../../shared/types'
import { useT } from '../../../renderer/i18n'
import { readingColumn, widthChoices } from '../readingColumn'
import { FOCUS_RING } from './focusRing'

export interface ViewProps {
  available: number
  fontSize: number
  view: ChatView
  onChange: (view: ChatView) => void
}

export function ViewMenu({ available, fontSize, view, onChange }: ViewProps) {
  const t = useT()
  const button = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const { offered } = readingColumn(available, fontSize, view.width)
  const help = !offered.includes('medium') ? t('agent:view.noMedium') : !offered.includes('wide') ? t('agent:view.noWide') : t('agent:view.widthHelp')

  useLayoutEffect(() => {
    const anchor = button.current
    const menu = dialog.current
    if (!open || !anchor || !menu) return
    function place() {
      if (!anchor || !menu) return
      const rect = anchor.getBoundingClientRect()
      menu.style.left = Math.max(8, Math.min(rect.right, innerWidth - 8) - menu.offsetWidth) + 'px'
      menu.style.top = Math.max(8, Math.min(rect.bottom + 8, innerHeight - menu.offsetHeight - 8)) + 'px'
    }
    function close() {
      setOpen(false)
      anchor?.focus()
    }
    function outside(event: PointerEvent) {
      if (!menu?.contains(event.target as Node) && !anchor?.contains(event.target as Node)) close()
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    place()
    menu.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    observer?.observe(menu)
    window.addEventListener('resize', place)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [open])

  function group<K extends keyof ChatView>(field: K, label: string, description: string, values: readonly ChatView[K][], enabled: readonly ChatView[K][]) {
    const tab = enabled.includes(view[field]) ? view[field] : enabled[0]
    return <div className="flex flex-col gap-2">
      <span className="text-primary font-medium text-[13.5px]">{label}</span>
      <span>{description}</span>
      <div role="radiogroup" aria-label={label} className="flex bg-surface-0 gap-0.5 p-0.5 rounded-[9px]">
        {values.map(value => {
          const checked = view[field] === value
          const disabled = !enabled.includes(value)
          return <button type="button" key={value} data-testid={value === 'full' ? 'agent-width-full' : undefined} role="radio" aria-checked={checked} aria-disabled={disabled}
            disabled={disabled} tabIndex={tab === value ? 0 : -1}
            className={`${FOCUS_RING} h-[30px] flex-1 text-[13px] rounded-[7px] disabled:opacity-[.45] disabled:cursor-default ${checked ? 'bg-surface-5 text-primary' : 'text-muted'}`}
            onClick={() => onChange({ ...view, [field]: value })}
            onKeyDown={event => {
              const delta = ['ArrowDown','ArrowRight'].includes(event.key) ? 1 : ['ArrowUp','ArrowLeft'].includes(event.key) ? -1 : 0
              if (!delta) return
              event.preventDefault()
              event.stopPropagation()
              const next = (enabled.indexOf(value) + delta + enabled.length) % enabled.length
              const target = event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>('button:enabled')[next]
              target.focus()
              target.click()
            }}>{field === 'details' ? t(`agent:view.details.${value as ChatView['details']}`) : t(`agent:view.width.${value as ChatView['width']}`)}</button>
        })}
      </div>
    </div>
  }
  const detailChoices = group('details', t('agent:view.detailsLabel'), t('agent:view.detailsHelp'), ['hidden','shown'], ['hidden','shown'])
  const widthGroup = group('width', t('agent:view.widthLabel'), help, widthChoices, offered)
  return <>
    <button ref={button} type="button" data-testid="agent-view-button" aria-label={t('agent:view.button')} aria-expanded={open} aria-haspopup="dialog"
      className={`${FOCUS_RING} grid size-[22px] place-items-center rounded-[7px] text-secondary hover:bg-hover-strong aria-expanded:bg-hover-strong aria-expanded:text-primary`}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          setOpen(!open)
        }
      }} onClick={() => setOpen(!open)}><SlidersHorizontal size={13} /></button>
    {open && createPortal(<div ref={dialog} role="dialog" aria-label={t('agent:view.title')}
      className="fixed z-[10000] flex flex-col gap-[18px] w-[336px] max-w-[calc(100vw-16px)] max-h-[calc(100vh-16px)] overflow-auto p-4 rounded-xl bg-surface-2 border border-strong text-muted text-[12.5px] leading-[1.45]"
      style={{boxShadow:'0 16px 40px var(--shadow-node)'}}>
      {detailChoices}
      {widthGroup}
      <div className="border-t border-subtle pt-3">{t('agent:view.footer')}</div>
    </div>, document.body)}
  </>
}
