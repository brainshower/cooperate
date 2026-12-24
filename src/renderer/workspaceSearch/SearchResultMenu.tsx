// =============================================================================
// SearchResultMenu — right-click menu of a workspace-search result row (C-11).
// =============================================================================
import React, { useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { AppWindow, ArrowSquareOut, Copy, Plus, TreeStructure } from '@phosphor-icons/react'
import { useT } from '../i18n'

export interface SearchResultMenuProps {
  /** Cursor position in the viewport. */
  x: number
  y: number
  onOpenOnCanvas: () => void
  onOpenInNewTab: () => void
  /** The secondary actions are left out when absent: a board or map result
   *  has no "Open externally", and none of them when it lives in `.cooperate/`. */
  onReveal?: () => void
  onOpenExternally?: () => void
  onCopyPath?: () => void
  onClose: () => void
}

export function SearchResultMenu({ x, y, onOpenOnCanvas, onOpenInNewTab, onReveal, onOpenExternally, onCopyPath, onClose }: SearchResultMenuProps): React.JSX.Element {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)

  // Focus moves into the menu so Escape is its own: the overlay beneath would
  // otherwise take the key and dismiss the whole search.
  useLayoutEffect(() => {
    const menu = ref.current
    if (!menu) return
    const box = menu.getBoundingClientRect()
    menu.style.left = `${Math.max(0, Math.min(x, window.innerWidth - box.width - 4))}px`
    menu.style.top = `${Math.max(0, Math.min(y, window.innerHeight - box.height - 4))}px`
    menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true })
  }, [x, y])

  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [onClose])

  const run = (action: () => void) => () => { onClose(); action() }

  // A pinned panel sits inside the canvas transform, so the menu is portalled.
  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={t('workspace:search.menu.label')}
      data-testid="search-result-menu"
      className="ws-menu"
      style={{ left: x, top: y }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') onClose()
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')]
          const next = items.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)
          items[(next + items.length) % items.length]?.focus()
        }
      }}
    >
      <button type="button" role="menuitem" className="ws-menu-item" data-default onClick={run(onOpenOnCanvas)}>
        <AppWindow size={14} aria-hidden="true" /> {t('workspace:search.menu.openOnCanvas')} <span className="ws-menu-hint">{t('workspace:search.menu.openOnCanvasHint')}</span>
      </button>
      <button type="button" role="menuitem" className="ws-menu-item" onClick={run(onOpenInNewTab)}>
        <Plus size={14} aria-hidden="true" /> {t('workspace:search.menu.openInNewTab')}
      </button>
      {(onReveal || onOpenExternally || onCopyPath) && <div role="separator" className="ws-menu-divider" />}
      {onReveal && <button type="button" role="menuitem" className="ws-menu-item" data-secondary onClick={run(onReveal)}>
        <TreeStructure size={14} aria-hidden="true" /> {t('workspace:search.menu.reveal')}
      </button>}
      {onOpenExternally && <button type="button" role="menuitem" className="ws-menu-item" data-secondary onClick={run(onOpenExternally)}>
        <ArrowSquareOut size={14} aria-hidden="true" /> {t('workspace:search.menu.openExternally')}
      </button>}
      {onCopyPath && <button type="button" role="menuitem" className="ws-menu-item" data-secondary onClick={run(onCopyPath)}>
        <Copy size={14} aria-hidden="true" /> {t('workspace:search.menu.copyPath')}
      </button>}
    </div>,
    document.body,
  )
}
