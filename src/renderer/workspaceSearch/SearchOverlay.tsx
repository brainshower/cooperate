import React, { useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { WorkspaceSearchHit } from '../../shared/workspaceSearch'
import type { WorkspaceSearchInvocation } from '../stores/uiStore'
import { SearchSurface, type SearchOpenModifiers, type SearchSurfaceOpenArgs } from './SearchSurface'
import { useT } from '../i18n'

interface SearchOverlayProps {
  workspaceId: string
  invocation: WorkspaceSearchInvocation
  onClose: () => void
  onPin: (initial: SearchSurfaceOpenArgs) => void
  onOpenHit: (hit: WorkspaceSearchHit, modifiers: SearchOpenModifiers) => void
}

const FOCUSABLE = [
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[href]',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

export function SearchOverlay({
  workspaceId,
  invocation,
  onClose,
  onPin,
  onOpenHit,
}: SearchOverlayProps): React.JSX.Element {
  const t = useT()
  const overlayRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(
    invocation.restoreFocus !== undefined
      ? invocation.restoreFocus
      : typeof document === 'undefined'
      ? null
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null,
  )

  useLayoutEffect(() => {
    overlayRef.current?.querySelector<HTMLInputElement>('input[data-search-query]')?.focus()
  }, [])

  useEffect(() => {
    const previous = previousFocusRef.current
    const ownOverlay = overlayRef.current
    return () => {
      const replacement = document.querySelector('[data-testid="workspace-search-overlay"]')
      if (replacement && replacement !== ownOverlay) return
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key !== 'Tab') return

    const focusable = Array.from(overlayRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
    if (focusable.length === 0) {
      event.preventDefault()
      return
    }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const initial: SearchSurfaceOpenArgs = {
    workspaceId,
    query: invocation.query,
    ...(invocation.results !== undefined ? { results: invocation.results } : {}),
    ...(invocation.run ? { run: true } : {}),
  }

  return createPortal(
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-label={t('workspace:search.overlay.label')}
      data-testid="workspace-search-overlay"
      className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.45)' }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      onKeyDown={handleKeyDown}
    >
      <div
        data-testid="workspace-search-overlay-card"
        className="flex min-h-0 flex-col shrink-0 overflow-hidden rounded-[14px] border border-[var(--border-strong)] bg-surface-1 shadow-[0_30px_70px_rgba(0,0,0,0.6)]"
        style={{ width: `${invocation.width}px`, maxHeight: 'min(680px, 76vh)' }}
        onClick={(event) => event.stopPropagation()}
      >
        <SearchSurface
          host="overlay"
          initial={initial}
          onClose={onClose}
          onPin={onPin}
          onOpenHit={onOpenHit}
        />
      </div>
    </div>,
    document.body,
  )
}
