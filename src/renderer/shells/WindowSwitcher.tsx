import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppWindow } from '@phosphor-icons/react'
import type { WindowSwitcherView } from '../../shared/windowSwitcher'
import { useT } from '../i18n'
import './windowSwitcher.css'

export function WindowSwitcher() {
  const [view, setView] = useState<WindowSwitcherView | null>(null)
  useEffect(() => window.electronAPI?.onWindowSwitcherView?.(setView), [])
  return view ? createPortal(<SwitcherCard key={view.sessionId} view={view} />, document.body) : null
}

function SwitcherCard({ view }: { view: WindowSwitcherView }) {
  const t = useT()
  const card = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const hints = useRef<HTMLElement>(null)
  const highlighted = useRef<HTMLButtonElement>(null)
  const titleId = `workspace-window-switcher-${view.sessionId}`
  const rowId = (id: number) => `${titleId}-${id}`
  const windows = [...new Set(view.rows.map(row => row.windowId))]
  const groupLabel = (id: number) => windows.indexOf(id) === 0
    ? t('common:windowSwitcher.here')
    : t('common:windowSwitcher.number', { number: windows.indexOf(id) + 1 })
  const choose = (id: number | null) => window.electronAPI.windowSwitcherChoice(view.sessionId, id)

  useLayoutEffect(() => {
    const element = list.current
    const previous = document.activeElement
    element?.focus({ preventScroll: true })
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected
        && (document.activeElement === element || document.activeElement === document.body)) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [])

  useLayoutEffect(() => {
    const panel = card.current
    const footer = hints.current
    if (!panel || !footer) return
    const place = () => {
      panel.style.top = ''
      if (!view.showHints) return
      footer.hidden = true
      const top = panel.getBoundingClientRect().top
      footer.hidden = false
      panel.style.top = `${top - panel.getBoundingClientRect().top}px`
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [view.showHints, view.rows.length])

  useLayoutEffect(() => {
    const region = list.current
    if (!region) return
    const keepHighlightVisible = () => {
      const bounds = region.getBoundingClientRect()
      const row = highlighted.current?.getBoundingClientRect()
      if (!row) return
      if (row.top < bounds.top) region.scrollTop += row.top - bounds.top
      else if (row.bottom > bounds.bottom) region.scrollTop += row.bottom - bounds.bottom
    }
    keepHighlightVisible()
    const observer = new ResizeObserver(keepHighlightVisible)
    observer.observe(region)
    return () => observer.disconnect()
  }, [view.highlightedId, view.showHints])

  return (
    <div
      className="workspace-window-switcher"
      data-testid="workspace-window-switcher"
      data-browser-occluder
      onContextMenu={event => event.preventDefault()}
      onMouseDown={event => event.preventDefault()}
      onClick={event => { if (event.target === event.currentTarget) choose(null) }}
      onMouseUp={event => { if (event.ctrlKey && event.target === event.currentTarget) choose(null) }}
    >
      <section ref={card} className="workspace-window-switcher-card" role="dialog" aria-labelledby={titleId}>
        <h2 id={titleId}>{t('common:windowSwitcher.title')}</h2>
        <div
          ref={list}
          className="workspace-window-switcher-list"
          role="listbox"
          tabIndex={-1}
          aria-labelledby={titleId}
          aria-activedescendant={rowId(view.highlightedId)}
        >
          {view.rows.map((row, index) => (
            <Fragment key={row.id}>
              {row.windowId !== undefined && view.rows[index - 1]?.windowId !== row.windowId && (
                <div className="px-[10px] py-[6px] text-[12px] font-semibold text-muted">
                  {groupLabel(row.windowId)}
                </div>
              )}
              <button
                id={rowId(row.id)}
                ref={row.id === view.highlightedId ? highlighted : undefined}
                type="button"
                role="option"
                aria-selected={row.id === view.highlightedId}
                tabIndex={-1}
                onClick={() => choose(row.id)}
                onMouseUp={event => { if (event.ctrlKey) choose(row.id) }}
              >
                {row.windowId !== undefined && <span className="sr-only">{groupLabel(row.windowId)}</span>}
                <AppWindow size="1em" aria-hidden="true" />
                <span>{row.name}</span>
                <span className="workspace-window-switcher-detail">
                  {[
                    row.folder,
                    row.number === undefined ? undefined : t('common:windowSwitcher.number', { number: row.number }),
                    row.id === view.currentId ? t('common:windowSwitcher.current') : undefined,
                  ].filter(Boolean).join(' · ')}
                </span>
              </button>
            </Fragment>
          ))}
        </div>
        <footer ref={hints} hidden={!view.showHints}>
          <span><kbd>{t('common:windowSwitcher.enter')}</kbd> {t('common:windowSwitcher.select')}</span>
          <span><kbd>{t('common:windowSwitcher.escape')}</kbd> {t('common:actions.cancel')}</span>
        </footer>
      </section>
    </div>
  )
}
