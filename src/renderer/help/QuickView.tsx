import { DotsSixVertical, Question, X } from '@phosphor-icons/react'
import { Fragment, forwardRef, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { useDockStoreContext } from '../stores/DockStoreContext'
import { visitDockTree } from '../stores/dockTreeUtils'
import { detectShortcutPlatform, type PanelState } from '../../shared/types'
import { shortcutKeysLabel } from '../../shared/i18n/labels'
import { useT } from '../i18n'
import { runAction } from '../lib/runAction'
import { zoomToLastCanvasPointer } from '../lib/canvas/zoomToPointer'
import { useOptionalCanvasStoreApi } from '../stores/CanvasStoreContext'
import { useSettingsStore } from '../stores/settingsStore'
import { useResolvedShortcuts } from '../stores/shortcutStore'
import { useUIStore } from '../stores/uiStore'
import { Keycap } from './Keycap'
import { groups, visibleRows, type HelpAction } from './quickViewRows'

type Point = { left: number; top: number }
type Preferences = { group: string; frame?: Point }
const storageKey = 'cooperate.quickView'
const focusRing = 'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--border-focus)]'

function readPreferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
    const frame = saved?.frame
    return {
      group: groups.find(item => item.id === saved?.group)?.id ?? 'startHere',
      frame: Number.isFinite(frame?.left) && Number.isFinite(frame?.top) ? { left: frame.left, top: frame.top } : undefined,
    }
  } catch { return { group: 'startHere' } }
}

function floatingFrame(position?: Point) {
  const width = Math.min(600, window.innerWidth)
  const height = Math.min(640, window.innerHeight)
  const area = position ? undefined : document.querySelector('[data-canvas-area]')?.getBoundingClientRect()
  return {
    width, height,
    left: Math.max(0, Math.min(window.innerWidth - width, position?.left ?? (area?.right || window.innerWidth) - 32 - width)),
    top: Math.max(0, Math.min(window.innerHeight - height, position?.top ?? (area?.bottom || window.innerHeight) - 76 - height)),
  }
}

// The workspace may have other canvases in a detached window or behind a tab.
export function WindowQuickView({ panels }: { panels?: Record<string, PanelState> }) {
  const visible = useDockStoreContext(state => Object.values(state.zones).some(zone =>
    zone.visible && visitDockTree(zone.layout, node => node.type === 'tabs' && panels?.[node.panelIds[node.activeIndex]]?.type === 'canvas')))
  return <QuickView pane={!visible} />
}

export function QuickView({ pane = false }: { pane?: boolean }) {
  const open = useUIStore(state => state.showShortcutHelp)
  return open ? <ShortcutCard pane={pane} /> : null
}

function ShortcutCard({ pane }: { pane: boolean }) {
  const t = useT()
  const shortcuts = useResolvedShortcuts()
  const capture = useSettingsStore(state => state.optimizationCapture.enabled)
  const canvas = useOptionalCanvasStoreApi()
  const [preferences, setPreferences] = useState(readPreferences)
  const [frame, setFrame] = useState(() => floatingFrame(preferences.frame))
  const [drag, setDrag] = useState<Point>()
  const card = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const footerButton = useRef<HTMLButtonElement>(null)
  const groupButtons = useRef<(HTMLButtonElement | null)[]>([])
  const rowButtons = useRef<(HTMLButtonElement | null)[]>([])
  const [rowIndex, setRowIndex] = useState(0)
  const groupIndex = groups.findIndex(item => item.id === preferences.group)
  const rows = visibleRows(groups[groupIndex].rows, detectShortcutPlatform(), shortcuts, capture)
  const close = () => useUIStore.getState().setShowShortcutHelp(false)
  const title = t('dialogs:shortcutHelp.title')

  function remember(change: Partial<Preferences>) {
    const next = { ...readPreferences(), ...change }
    setPreferences(current => ({ ...current, ...change }))
    try { localStorage.setItem(storageKey, JSON.stringify(next)) } catch { /* In-memory only when storage is disabled. */ }
  }
  function choose(index: number) {
    remember({ group: groups[index].id })
    setRowIndex(0)
    groupButtons.current[index]?.focus()
  }
  function invoke(action: HelpAction) {
    switch (action) {
      case 'shortcutHelp': return card.current?.focus()
      case 'globalSettings': return useUIStore.getState().openSettings()
      case 'fullScreen': return void window.electronAPI.windowToggleFullscreen()
      case 'closeWindow': return void window.electronAPI.windowClose()
      case 'zoomToPointer': return void zoomToLastCanvasPointer()
      default: void runAction(action, canvas ?? undefined, { source: 'palette' })
    }
  }
  useLayoutEffect(() => { card.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    if (pane) return
    const resize = () => setFrame(floatingFrame(preferences.frame))
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [pane, preferences.frame])

  function startDrag(event: PointerEvent) {
    if (pane || event.button !== 0 || closeButton.current?.contains(event.target as Node)) return
    event.preventDefault()
    card.current?.focus()
    setDrag({ left: event.clientX - frame.left, top: event.clientY - frame.top })
  }
  useEffect(() => {
    if (!drag) return
    const move = (event: globalThis.PointerEvent) => setFrame(floatingFrame({
      left: event.clientX - drag.left, top: event.clientY - drag.top,
    }))
    const stop = () => setDrag(undefined)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
  }, [drag])
  const wasDragging = useRef(false)
  useEffect(() => {
    if (wasDragging.current && !drag) remember({ frame: { left: frame.left, top: frame.top } })
    wasDragging.current = !!drag
  }, [drag, frame, preferences])

  function navigate(event: KeyboardEvent) {
    const target = event.target as HTMLButtonElement
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'Escape') {
      event.stopPropagation()
      event.preventDefault()
      close()
    } else if (event.key === 'Tab') {
      const stops = [groupButtons.current[groupIndex], rowButtons.current[Math.min(rowIndex,rows.length - 1)], footerButton.current, closeButton.current].filter(Boolean)
      const index = stops.indexOf(target)
      const next = index < 0 ? (event.shiftKey ? stops.length - 1 : 0) : index + (event.shiftKey ? -1 : 1)
      if (stops[next]) {
        event.preventDefault()
        stops[next]?.focus()
      }
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      if (groupButtons.current.includes(target)) choose((groupIndex + step + groups.length) % groups.length)
      else if (rows.length) rowButtons.current[(rowButtons.current.indexOf(target) + step + rows.length) % rows.length]?.focus()
    }
  }

  const content = <section ref={card} tabIndex={-1} aria-label={title} data-testid="quick-view" data-browser-occluder data-window-chrome
    data-mode={pane ? 'pane' : 'floating'} onKeyDown={navigate}
    onPointerDown={event => { if (!(event.target as Element).closest('button')) card.current?.focus() }}
    className={`pointer-events-auto flex flex-col overflow-hidden bg-surface-1 border-[var(--help-fill)] outline-none ${pane ? 'border-l' : 'absolute rounded-xl border'}`}
    style={pane ? { width: 480, flexShrink: 0 } : { ...frame, boxShadow: '0 24px 60px var(--shadow-node)' }}>
    <header data-testid="quick-view-header" onPointerDown={startDrag}
      className={`flex shrink-0 items-center gap-2.5 bg-[var(--help-fill)] text-[var(--help-on-fill)] p-3 pl-4 select-none ${pane ? '' : drag ? 'cursor-grabbing' : 'cursor-grab'}`}>
      {!pane && <DotsSixVertical data-testid="quick-view-grip" size={14} className="opacity-[0.55]" weight="bold" />}
      <Question size={18} data-testid="help-icon" />
      <h2 className="text-sm font-semibold">{title}</h2>
      {shortcuts.shortcutHelp.key && <Keycap onFill>{shortcutKeysLabel(shortcuts.shortcutHelp)}</Keycap>}
      <button ref={closeButton} data-testid="quick-view-close" aria-label={t('dialogs:quickView.closeHelp')}
        onClick={close} className={`ml-auto flex size-7 items-center justify-center rounded-md cursor-pointer hover:bg-white/[0.16] ${focusRing}`}><X size={16} /></button>
    </header>
    <div className="flex min-h-0 flex-1 text-[13px] leading-[18px]">
      <nav aria-label={t('dialogs:quickView.groups')} className="flex shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-subtle p-2" style={{ width: pane ? 150 : 176 }}>
        {groups.map(({ id }, index) => <button key={id} ref={element => { groupButtons.current[index] = element }}
          data-testid="quick-view-group" aria-pressed={groupIndex === index} tabIndex={index === groupIndex ? 0 : -1}
          className={`w-full shrink-0 rounded-md py-[7px] px-2.5 text-left ${focusRing} ${index === groupIndex
            ? 'font-semibold bg-[var(--help-selected)] text-[var(--help-accent)]' : 'text-muted hover:bg-hover hover:text-primary focus-visible:bg-hover focus-visible:text-primary'}`}
          onClick={() => choose(index)}>{t(`dialogs:quickView.${id}`)}</button>)}
      </nav>
      <div data-testid="quick-view-rows" key={preferences.group} className="flex-1 min-w-0 overflow-y-auto py-1.5">
        {rows.map((row, index) => <ShortcutRow key={row.id} row={row} invoke={invoke}
          ref={element => { rowButtons.current[index] = element }}
          onFocus={() => setRowIndex(index)} tabIndex={Math.min(rowIndex, rows.length - 1) === index ? 0 : -1} />)}
      </div>
    </div>
    <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-subtle px-4 py-[11px] text-xs">
      <span className="flex items-center gap-2 text-muted">{t('dialogs:quickView.other')}{shortcuts.commandPalette.key && <Keycap>{shortcutKeysLabel(shortcuts.commandPalette)}</Keycap>}</span>
      <button ref={footerButton} className={`text-[var(--help-accent)] hover:text-[var(--help-accent-hover)] ${focusRing}`}
        onClick={() => useUIStore.getState().openSettings({ screen: 'global', section: 'keyboard-shortcuts' })}>{t('dialogs:quickView.change')}</button>
    </footer>
  </section>
  return pane ? content : createPortal(<div data-testid="quick-view-layer" className="pointer-events-none fixed inset-0 z-40">{content}</div>, document.body)
}

interface ShortcutRowProps {
  row: ReturnType<typeof visibleRows>[number]
  invoke: (action: HelpAction) => void
  tabIndex: number
  onFocus?: () => void
}

export const ShortcutRow = forwardRef<HTMLButtonElement, ShortcutRowProps>(function ShortcutRow(
  { row: { id, keys, action }, invoke, tabIndex, onFocus }, ref,
) {
  const t = useT()
  return <button ref={ref} data-testid="quick-view-row" aria-disabled={!action}
    onClick={action ? () => invoke(action) : undefined} onFocus={onFocus} tabIndex={tabIndex}
    className={`flex w-full items-center justify-between gap-4 px-4 py-2 text-left text-secondary ${focusRing} ${action
      ? 'cursor-pointer hover:bg-hover hover:text-primary focus-visible:bg-hover focus-visible:text-primary' : 'cursor-default'}`}>
    <span data-testid="quick-view-label">{t(`dialogs:quickView.${id}`)}</span>
    <span className="flex max-w-[60%] shrink-0 flex-wrap items-center justify-end gap-1.5">
      {keys.map((label,i) => <Fragment key={label}>{i > 0 && <span className="text-xs text-muted">/</span>}<Keycap>{label}</Keycap></Fragment>)}
    </span>
  </button>
})
