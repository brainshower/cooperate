import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, vi, it } from 'vitest'
import type { WorkspaceSearchHit, WorkspaceSearchResult } from '../../shared/workspaceSearch'
import { SearchOverlay } from './SearchOverlay'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let prior: HTMLButtonElement
let onClose: ReturnType<typeof vi.fn>
let onPin: ReturnType<typeof vi.fn>
let onOpenHit: ReturnType<typeof vi.fn>

const hit: WorkspaceSearchHit = {
  path: '/workspace/plan.pdf',
  section: 'p3',
  sectionLabel: 'p. 3',
  score: 0.72,
  snippet: 'Renewal plan',
}
const results: WorkspaceSearchResult = {
  hits: [hit],
  stats: { indexed: 1, total: 1, failed: 0, failures: [] },
}

function renderOverlay(initial: { query?: string; results?: WorkspaceSearchResult; width: number } = { width: 644 }): void {
  act(() => {
    root.render(
      <SearchOverlay
        workspaceId="workspace-1"
        invocation={{ id: 1, query: initial.query ?? '', results: initial.results, width: initial.width, height: 532 }}
        onClose={onClose}
        onPin={onPin}
        onOpenHit={onOpenHit}
      />,
    )
  })
}

function renderInvocation(id: number, restoreFocus: HTMLElement): void {
  act(() => {
    root.render(
      <SearchOverlay
        key={id}
        workspaceId="workspace-1"
        invocation={{ id, query: `query-${id}`, width: 644, height: 532, restoreFocus }}
        onClose={onClose}
        onPin={onPin}
        onOpenHit={onOpenHit}
      />,
    )
  })
}

function overlay(): HTMLElement {
  const found = document.body.querySelector<HTMLElement>('[data-testid="workspace-search-overlay"]')
  if (!found) throw new Error('Workspace search overlay was not portaled')
  return found
}

function key(target: Element, keyValue: string, options: KeyboardEventInit = {}): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: keyValue, bubbles: true, cancelable: true, ...options }))
  })
}

beforeEach(() => {
  host = document.createElement('div')
  prior = document.createElement('button')
  prior.textContent = 'Prior surface'
  document.body.append(prior, host)
  prior.focus()
  root = createRoot(host)
  onClose = vi.fn()
  onPin = vi.fn()
  onOpenHit = vi.fn()
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      workspaceSearch: vi.fn().mockResolvedValue(results),
      workspaceSearchStatus: vi.fn().mockResolvedValue(results.stats),
    },
  })
})

afterEach(() => {
  act(() => root.unmount())
  prior.remove()
  host.remove()
})

describe(SearchOverlay, () => {
  it('portals a centered, tokenized card at the captured width over the exact scrim', () => {
    renderOverlay({ width: 644 })

    expect(overlay().style.backgroundColor).toBe('rgba(0, 0, 0, 0.45)')
    expect(overlay().className).toContain('justify-center')
    const card = overlay().querySelector<HTMLElement>('[data-testid="workspace-search-overlay-card"]')!
    expect(card.style.width).toBe('644px')
    expect(card.className).toContain('bg-surface-1')
    expect(card.className).toContain('border-[var(--border-strong)]')
  })

  it('keeps invocation width and uses a viewport-bounded height cap', () => {
    renderOverlay({ width: 644 })
    const card = overlay().querySelector<HTMLElement>('[data-testid="workspace-search-overlay-card"]')!
    expect(card.style.height).toBe('')
    expect(card.style.maxHeight).toBe('min(680px, 76vh)')
    act(() => {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 300 })
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 500 })
      window.dispatchEvent(new Event('resize'))
    })
    expect(card.style.height).toBe('')
    expect(card.style.maxHeight).toBe('min(680px, 76vh)')
    expect(card.style.width).toBe('644px')
    expect(card.style.maxWidth).toBe('')
  })

  it('captures focus before mount and restores it after Escape dismissal unmounts the portal', () => {
    renderOverlay()
    expect(document.activeElement).toBe(overlay().querySelector('input[aria-label="Search query"]'))

    key(overlay(), 'Escape')
    expect(onClose).toHaveBeenCalledTimes(1)
    act(() => root.unmount())
    root = createRoot(host)

    expect(document.activeElement).toBe(prior)
  })

  it('restores the original surface after an open invocation is replaced before dismissal', () => {
    renderInvocation(1, prior)
    const firstInput = overlay().querySelector<HTMLInputElement>('input[aria-label="Search query"]')!
    expect(document.activeElement).toBe(firstInput)

    renderInvocation(2, prior)
    const secondInput = overlay().querySelector<HTMLInputElement>('input[aria-label="Search query"]')!
    expect(secondInput).not.toBe(firstInput)
    expect(document.activeElement).toBe(secondInput)

    act(() => root.unmount())
    root = createRoot(host)
    expect(document.activeElement).toBe(prior)
  })

  it('dismisses only a click on the backdrop, not a click inside the card', () => {
    renderOverlay()
    const card = overlay().querySelector<HTMLElement>('[data-testid="workspace-search-overlay-card"]')!

    act(() => card.click())
    expect(onClose).not.toHaveBeenCalled()
    act(() => overlay().click())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('traps forward and reverse Tab at the overlay focus boundaries', () => {
    renderOverlay()
    const focusable = Array.from(overlay().querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex="0"]'))
    const first = focusable[0]
    const last = focusable.at(-1)!

    last.focus()
    key(last, 'Tab')
    expect(document.activeElement).toBe(first)

    first.focus()
    key(first, 'Tab', { shiftKey: true })
    expect(document.activeElement).toBe(last)
  })

  it('typing is submit-only: no request until Enter in the query field', async () => {
    renderOverlay({ query: 'old', width: 644 })
    const query = overlay().querySelector<HTMLInputElement>('input[aria-label="Search query"]')!
    const search = window.electronAPI.workspaceSearch as ReturnType<typeof vi.fn>

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(query, 'new')
      query.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(search).not.toHaveBeenCalled()

    await act(async () => {
      query.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(search).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledWith('workspace-1', expect.objectContaining({ query: 'new' }), expect.any(String))
  })

  it('Enter on the focused results region opens the selected hit while Shift preserves the surface', () => {
    renderOverlay({ query: 'renewal', results, width: 644 })
    const resultRegion = overlay().querySelector<HTMLElement>('[data-testid="search-results"]')!

    resultRegion.focus()
    key(resultRegion, 'Enter', { shiftKey: true })

    expect(onOpenHit).toHaveBeenCalledWith(hit, expect.objectContaining({ preserveSurface: true }))
  })
})
