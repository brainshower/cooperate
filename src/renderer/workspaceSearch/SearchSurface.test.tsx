import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi, it } from 'vitest'
import type { WorkspaceSearchHit, WorkspaceSearchResult, WorkspaceSearchStatus } from '../../shared/workspaceSearch'
import { useAppStore } from '../stores/appStore'
import { INDEXING_REFRESH_MS, SearchSurface } from './SearchSurface'
import { rememberOverlayMode } from './model'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.hoisted(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: vi.fn(() => null),
  })
})

class TestResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: TestResizeObserver })

let host: HTMLDivElement
let root: Root
let workspaceSearch: ReturnType<typeof vi.fn>
let workspaceSearchStatus: ReturnType<typeof vi.fn>
const appInitial = useAppStore.getState()

const emptyStatus = (): WorkspaceSearchStatus => ({ indexed: 0, total: 0, failed: 0, failures: [] })

function hit(
  path: string,
  section: string,
  sectionLabel: string,
  score?: number,
  snippet = `Match in ${sectionLabel}`,
): WorkspaceSearchHit {
  return { path, section, sectionLabel, score, snippet, line: Number(section.replace(/\D/g, '')) || 1 }
}

function result(hits: WorkspaceSearchHit[], overrides: Partial<WorkspaceSearchResult> = {}): WorkspaceSearchResult {
  return {
    hits,
    stats: { indexed: hits.length, total: hits.length, failed: 0, failures: [] },
    ...overrides,
  }
}

function renderSurface(
  initial: React.ComponentProps<typeof SearchSurface>['initial'],
  props: Partial<React.ComponentProps<typeof SearchSurface>> = {},
): { onOpenHit: ReturnType<typeof vi.fn>; onPin: ReturnType<typeof vi.fn>; onClose: ReturnType<typeof vi.fn> } {
  const onOpenHit = vi.fn()
  const onPin = vi.fn()
  const onClose = vi.fn()
  act(() => {
    root.render(
      <SearchSurface
        host="overlay"
        initial={initial}
        onClose={onClose}
        onPin={onPin}
        onOpenHit={onOpenHit}
        {...props}
      />,
    )
  })
  return { onOpenHit, onPin, onClose }
}

function button(label: string): HTMLButtonElement {
  const found = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"], summary[aria-label="${label}"]`)
  if (!found) throw new Error(`Missing button: ${label}`)
  return found
}

function input(label: string): HTMLInputElement {
  const found = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
  if (!found) throw new Error(`Missing input: ${label}`)
  return found
}

function changeField(field: HTMLInputElement, value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function pressEnter(field: HTMLElement): Promise<void> {
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  workspaceSearch = vi.fn().mockResolvedValue(result([]))
  workspaceSearchStatus = vi.fn().mockResolvedValue(emptyStatus())
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      workspaceSearch,
      workspaceSearchStatus,
    },
  })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useAppStore.setState(appInitial, true)
})

describe(SearchSurface, () => {
  it('T-U-114 narrow rules all name the pinned panel, and its options tab order is Include, Exclude, Include archived', () => {
    const css = readFileSync(resolve(__dirname, 'workspaceSearch.css'), 'utf8')
    const narrow = css.slice(css.indexOf('@container (width < 558px) {')).split('\n').slice(1).filter(line => line.includes('{'))
    expect(narrow.length).toBeGreaterThan(10)
    expect(narrow.filter(line => !line.trim().startsWith('[data-host="panel"] '))).toStrictEqual([])
    const order = () => [...host.querySelectorAll<HTMLInputElement>('.ws-options input')].map(field => field.getAttribute('aria-label') ?? field.type)
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked' }, { host: 'panel' })
    expect(host.querySelector('[data-testid="workspace-search-surface"]')!.getAttribute('data-host')).toBe('panel')
    act(() => button('Search options').click())
    const [include, exclude, archived] = order()
    expect([include, exclude, archived]).toStrictEqual(['Include patterns', 'Exclude patterns', 'checkbox'])
    act(() => root.unmount()); root = createRoot(host)
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked' }, { host: 'overlay' })
    expect(host.querySelector('[data-testid="workspace-search-surface"]')!.getAttribute('data-host')).toBe('overlay')
    act(() => button('Search options').click())
    expect(order()).toStrictEqual(['checkbox', include, exclude])
  })

  it('(T-U-035 family) pinning after toggling the mode without Enter pins the submitted mode the shown results came from', async () => {
    const hits = [hit('/workspace/a.txt', 'l1', 'line 1', 0.5)]
    workspaceSearch.mockResolvedValue(result(hits))
    const { onPin } = renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'match' })
    await pressEnter(input('Search query'))
    act(() => { button('Text mode').click() })
    expect(button('Text mode').getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Press Enter to search in Text mode')
    act(() => { button('Pin to canvas').click() })
    expect(onPin).toHaveBeenCalledTimes(1)
    expect(onPin.mock.calls[0][0]).toMatchObject({ mode: 'ranked', query: 'match', results: expect.objectContaining({ hits }) })
    // Submitting in the toggled mode, then pinning, pins that mode.
    await pressEnter(input('Search query'))
    act(() => { button('Pin to canvas').click() })
    expect(onPin.mock.calls[1][0]).toMatchObject({ mode: 'text', query: 'match' })
    // With no results yet, the live session (the draft query) is pinned.
    act(() => root.unmount())
    root = createRoot(host)
    const fresh = renderSurface({ workspaceId: 'workspace-1', mode: 'ranked' })
    changeField(input('Search query'), 'draft')
    act(() => { button('Text mode').click() })
    act(() => { button('Pin to canvas').click() })
    expect(fresh.onPin.mock.calls[0][0]).toMatchObject({ mode: 'text', query: 'draft' })
    expect(fresh.onPin.mock.calls[0][0]).not.toHaveProperty('results')
    // The overlay remembers its last mode module-wide; leave the default as found.
    rememberOverlayMode('ranked')
  })

  it('T-U-042 opens in Ranked mode by default', () => {
    renderSurface({ workspaceId: 'workspace-1' })

    expect(host.querySelector('[aria-label="Ranked mode"]')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('T-U-042 mounting and toggling a saved Text panel never changes the overlay default', () => {
    renderSurface({ workspaceId: 'workspace-1', mode: 'text' }, { host: 'panel' })
    act(() => {
      button('Ranked mode').click()
      button('Text mode').click()
    })
    act(() => root.unmount())
    root = createRoot(host)
    renderSurface({ workspaceId: 'workspace-1' })
    expect(button('Ranked mode').getAttribute('aria-pressed')).toBe('true')
  })

  it.each(['ranked', 'text'] as const)('arrows enter %s results from the query, then navigate and open', async (mode) => {
    const hits = [hit('/workspace/a.txt', 'l1', 'line 1', 0.5), hit('/workspace/b.txt', 'l2', 'line 2', 0.4)]
    workspaceSearch.mockResolvedValue(result(hits))
    const { onOpenHit } = renderSurface({ workspaceId: 'workspace-1', mode, query: 'match' })
    await pressEnter(input('Search query'))
    const query = input('Search query')
    act(() => {
      query.focus()
      query.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    const region = host.querySelector<HTMLElement>('[data-testid="search-results"]')!
    expect(document.activeElement).toBe(region)
    act(() => region.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
    await pressEnter(region)
    expect(onOpenHit).toHaveBeenLastCalledWith(hits[1], expect.objectContaining({ preserveSurface: false }))
    // Enter in the query always submits, even if its draft has not changed.
    await pressEnter(query)
    expect(workspaceSearch).toHaveBeenCalledTimes(2)
    expect(onOpenHit).toHaveBeenCalledTimes(1)
  })

  it('arrows from a focused ranked row move selection and focus together', async () => {
    const hits = [hit('/workspace/a.txt', 'l1', 'line 1', 0.5), hit('/workspace/b.txt', 'l2', 'line 2', 0.4)]
    const { onOpenHit } = renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', results: result(hits) })
    const row = host.querySelector<HTMLButtonElement>('[data-testid="search-document"] > button')!
    act(() => {
      row.focus()
      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    const selected = host.querySelector<HTMLElement>('[data-selected="true"]')!
    expect(selected.textContent).toContain('b.txt')
    expect(document.activeElement).toBe(selected)
    // Browser buttons activate natively; dispatch the click after an uncancelled Enter.
    act(() => {
      if (selected.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))) selected.click()
    })
    expect(onOpenHit).toHaveBeenCalledExactlyOnceWith(hits[1], expect.objectContaining({ preserveSurface: false }))
  })

  it.each(['ranked', 'text'] as const)('retains submitted %s anatomy until a new search completes', async (mode) => {
    const hits = [hit('/workspace/a.txt', 'l1', 'line 1', mode === 'ranked' ? 0.5 : undefined)]
    renderSurface({ workspaceId: 'workspace-1', mode, query: 'match', results: result(hits) })
    act(() => button(mode === 'ranked' ? 'Text mode' : 'Ranked mode').click())
    expect(host.querySelectorAll('[data-testid="search-line"]')).toHaveLength(mode === 'text' ? 1 : 0)
    expect(host.querySelectorAll('[data-testid="search-document"]')).toHaveLength(mode === 'ranked' ? 1 : 0)
    expect(workspaceSearch).not.toHaveBeenCalled()
    workspaceSearch.mockResolvedValue(result(hits))
    await pressEnter(input('Search query'))
    expect(host.querySelectorAll('[data-testid="search-line"]')).toHaveLength(mode === 'ranked' ? 1 : 0)
    expect(host.querySelectorAll('[data-testid="search-document"]')).toHaveLength(mode === 'text' ? 1 : 0)
    act(() => button('Ranked mode').click())
  })

  it('Text results keep their shape while a Ranked submission is pending', async () => {
    const hits = [hit('/workspace/a.txt', 'l1', 'line 1')]
    let resolveSearch!: (value: WorkspaceSearchResult) => void
    workspaceSearch.mockReturnValue(new Promise<WorkspaceSearchResult>((resolve) => { resolveSearch = resolve }))
    renderSurface({ workspaceId: 'workspace-1', mode: 'text', query: 'match', results: result(hits) })
    act(() => button('Ranked mode').click())
    await pressEnter(input('Search query'))
    expect(host.querySelectorAll('[data-testid="search-line"]')).toHaveLength(1)
    expect(host.querySelectorAll('[data-testid="search-document"]')).toHaveLength(0)
    await act(async () => resolveSearch(result([hit('/workspace/b.txt', 'l1', 'line 1', 0.5)])))
    expect(host.querySelectorAll('[data-testid="search-line"]')).toHaveLength(0)
    expect(host.querySelectorAll('[data-testid="search-document"]')).toHaveLength(1)
  })

  it('C-4 shows cold-index progress only for the active cold request, and cleans up', async () => {
    let receive: ((event: { requestId: string }) => void) | undefined
    const unsubscribe = vi.fn()
    Object.assign(window.electronAPI, { onWorkspaceSearchIndexing: (callback: typeof receive) => { receive = callback; return unsubscribe } })
    let finish!: (value: WorkspaceSearchResult) => void
    workspaceSearch.mockReturnValue(new Promise(resolve => { finish = resolve }))
    renderSurface({ workspaceId: 'workspace-1', query: 'needle' })
    await pressEnter(input('Search query'))
    expect(host.querySelector('[data-testid="search-cold-index"]')).toBeNull()
    const requestId = workspaceSearch.mock.calls[0][2]
    expect(typeof requestId).toBe('string')
    act(() => receive!({ requestId: 'other-request' }))
    expect(host.querySelector('[data-testid="search-cold-index"]')).toBeNull()
    act(() => receive!({ requestId }))
    expect(host.querySelector('[data-testid="search-cold-index"]')).not.toBeNull()
    await act(async () => finish(result([])))
    expect(host.querySelector('[data-testid="search-cold-index"]')).toBeNull()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    await pressEnter(input('Search query'))
    expect(host.querySelector('[data-testid="search-cold-index"]')).toBeNull()
    await act(async () => finish(result([])))
    expect(unsubscribe).toHaveBeenCalledTimes(2)
  })

  it('C-2/C-3 uses named Phosphor icons rather than text mode/search glyphs', () => {
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked' })
    for (const label of ['Text mode', 'Ranked mode']) {
      expect(button(label).textContent).toBe('')
      expect(button(label).querySelector('svg')?.getAttribute('width')).toBe('16')
    }
    expect(input('Search query').parentElement?.querySelector('svg')?.getAttribute('width')).toBe('11')
  })

  it('C-5 ArrowRight expands the selected document without opening it', () => {
    const { onOpenHit } = renderSurface({ workspaceId: 'workspace-1', mode: 'ranked',
      results: result(Array.from({ length: 5 }, (_, i) => hit('/workspace/report.pdf', `p${i + 1}`, `p. ${i + 1}`, 1 - i / 10))) })
    expect(host.querySelectorAll('[data-testid="search-section-hit"]')).toHaveLength(2)
    act(() => host.querySelector('[data-testid="search-results"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })))
    expect(host.querySelectorAll('[data-testid="search-section-hit"]')).toHaveLength(4)
    expect(onOpenHit).not.toHaveBeenCalled()
  })

  it('C-1 renders tokenized 22px Phosphor details, pin, and close actions', () => {
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked' })

    for (const label of ['Search options', 'Pin to canvas', 'Close search']) {
      const control = button(label)
      expect(control.className).toContain('h-[22px]')
      expect(control.className).toContain('w-[22px]')
      expect(control.className).toContain('text-secondary')
      expect(control.className).toContain('hover:bg-hover')
      expect(control.className).toContain('hover:text-primary')
      expect(control.querySelector('svg')).toBeTruthy()
    }
    expect(button('Search options').textContent).toBe('')
    expect(button('Pin to canvas').textContent).toBe('')
    expect(button('Close search').textContent).toBe('')
  })

  it('T-U-040 toggles modes, limits match flags to Text, and renders literal scores with grouped section hits', () => {
    const grouped = result([
      hit('/workspace/plan.pdf', 'p1', 'p. 1', 0.3712, 'Best match'),
      hit('/workspace/plan.pdf', 'p2', 'p. 2', 0.31),
      hit('/workspace/plan.pdf', 'p3', 'p. 3', 0.22),
      hit('/workspace/plan.pdf', 'p4', 'p. 4', 0.18),
      hit('/workspace/notes.md', 'l9', 'line 9', 0.12),
    ])
    const { onOpenHit } = renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'match', results: grouped })

    expect(host.querySelectorAll('[data-testid="search-document"]')).toHaveLength(2)
    expect(host.textContent).toContain('p. 2')
    expect(host.textContent).toContain('+1 more')
    expect(host.querySelector('[data-testid="score-value"]')?.textContent).toBe('0.37')
    expect(host.querySelector('[data-testid="score-value"]')?.getAttribute('title')).toBe('0.3712')
    expect((host.querySelector('[data-testid="score-bar"]') as HTMLElement).style.width).toBe('37.12%')
    expect(host.querySelector('[data-testid="score-bar"]')?.className).toContain('bg-activity-green')
    expect(host.querySelector('mark')?.className).toContain('bg-surface-6')
    expect(host.querySelector('mark')?.className).toContain('text-primary')
    expect(input('Search query').parentElement?.className).toContain('focus-within:border-[var(--border-focus)]')
    expect(host.querySelector('[aria-label="Match case"]')).toBeNull()

    act(() => button('Text mode').click())
    expect(button('Text mode').getAttribute('aria-pressed')).toBe('true')
    expect(button('Match case')).toBeTruthy()
    expect(button('Whole word')).toBeTruthy()
    expect(button('Regular expression')).toBeTruthy()
    expect(host.querySelector('[data-testid="search-line"]')).toBeNull()
    expect(host.querySelector('[data-testid="score-value"]')?.textContent).toBe('0.37')
    expect(host.textContent).toContain('Press Enter to search in Text mode')

    const results = host.querySelector<HTMLElement>('[data-testid="search-results"]')!
    act(() => {
      results.focus()
      results.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      results.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onOpenHit).toHaveBeenCalledWith(grouped.hits[1], expect.objectContaining({ preserveSurface: false }))
  })

  it('T-U-040 renders Text hits with the existing exact file-to-line tree anatomy and callback opening', () => {
    const exact = result([
      hit('/workspace/src/alpha.ts', 'l4', 'line 4', undefined, 'const needle = true'),
      hit('/workspace/src/alpha.ts', 'l9', 'line 9', undefined, 'return needle'),
      hit('/workspace/notes.md', 'l2', 'line 2', undefined, 'needle note'),
    ])
    const { onOpenHit } = renderSurface({ workspaceId: 'workspace-1', mode: 'text', query: 'needle', results: exact })

    expect(host.querySelectorAll('[data-testid="search-file"]')).toHaveLength(2)
    expect(host.querySelectorAll('[data-testid="search-line"]')).toHaveLength(3)
    expect(host.querySelectorAll('[data-testid="search-document"]')).toHaveLength(0)
    expect(host.querySelector('[data-testid="score-value"]')).toBeNull()
    expect(host.querySelector('[aria-label="Dismiss file"]')).toBeNull()
    expect(host.querySelector('[aria-label="Dismiss match"]')).toBeNull()
    expect(host.querySelector('[data-testid="search-line"] mark')?.textContent).toBe('needle')

    // REQ-024 AC1: a single click selects; the double-click opens.
    const second = host.querySelectorAll<HTMLElement>('[data-testid="search-line"]')[1]
    act(() => second.click())
    expect(second.dataset.selected).toBe('true')
    expect(onOpenHit).not.toHaveBeenCalled()
    act(() => { second.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    expect(onOpenHit).toHaveBeenCalledExactlyOnceWith(exact.hits[1], expect.objectContaining({ preserveSurface: false }))
  })

  it('Text Load more owns keyboard Enter without opening the selected hit', async () => {
    const first = hit('/workspace/alpha.ts', 'l4', 'line 4', undefined, 'needle first')
    const next = hit('/workspace/beta.ts', 'l8', 'line 8', undefined, 'needle second')
    workspaceSearch.mockResolvedValue(result([next]))
    const { onOpenHit } = renderSurface({
      workspaceId: 'workspace-1',
      mode: 'text',
      query: 'needle',
      results: result([first], { cursor: '20' }),
    })

    await act(async () => {
      const loadMore = button('Load more')
      const nativeActivationAllowed = loadMore.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      if (nativeActivationAllowed) loadMore.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(workspaceSearch).toHaveBeenCalledTimes(1)
    expect(onOpenHit).not.toHaveBeenCalled()
    expect(host.querySelectorAll('[data-testid="search-line"]')).toHaveLength(2)
  })

  it('zero-width regex hits remain actionable by pointer and keyboard without a reconstructed highlight', () => {
    const zeroWidth = hit('/workspace/start.ts', 'l1', 'line 1', undefined, 'needle at start')
    const { onOpenHit } = renderSurface({
      workspaceId: 'workspace-1',
      mode: 'text',
      query: '^',
      isRegex: true,
      results: result([zeroWidth]),
    })
    const line = host.querySelector<HTMLElement>('[data-testid="search-line"]')!
    const tree = host.querySelector<HTMLElement>('[data-testid="search-results"]')!

    expect(line.querySelector('mark')).toBeNull()
    act(() => { line.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    act(() => {
      tree.focus()
      tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(onOpenHit).toHaveBeenCalledTimes(2)
    expect(onOpenHit).toHaveBeenNthCalledWith(1, zeroWidth, expect.objectContaining({ preserveSurface: false }))
    expect(onOpenHit).toHaveBeenNthCalledWith(2, zeroWidth, expect.objectContaining({ preserveSurface: false }))
  })

  it('whole-word Text highlighting excludes embedded nonmatches', () => {
    renderSurface({
      workspaceId: 'workspace-1',
      mode: 'text',
      query: 'cat',
      wholeWord: true,
      results: result([hit('/workspace/words.txt', 'l1', 'line 1', undefined, 'concatenate cat catalog')]),
    })

    const marks = host.querySelectorAll('[data-testid="search-line"] mark')
    expect(marks).toHaveLength(1)
    expect(marks[0].textContent).toBe('cat')
  })

  it('unsubmitted Text draft edits do not rewrite highlights from the submitted result request', () => {
    renderSurface({
      workspaceId: 'workspace-1',
      mode: 'text',
      query: 'needle',
      results: result([hit('/workspace/result.ts', 'l2', 'line 2', undefined, 'needle beside draft')]),
    })
    expect(host.querySelector('[data-testid="search-line"] mark')?.textContent).toBe('needle')

    changeField(input('Search query'), 'draft')

    expect(host.querySelectorAll('[data-testid="search-line"] mark')).toHaveLength(1)
    expect(host.querySelector('[data-testid="search-line"] mark')?.textContent).toBe('needle')
  })

  it('T-U-054/REQ-024 AC4: right-click on a ranked row selects it and opens the menu; its two open actions carry the target', () => {
    const hits = [hit('/workspace/a.pdf', 'p2', 'p. 2', 0.5), hit('/workspace/b.txt', 'l1', 'line 1', 0.4)]
    const { onOpenHit } = renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'match', results: result(hits) })
    const menu = (): HTMLElement | null => document.querySelector('[data-testid="search-result-menu"]')
    const item = (label: string): HTMLElement => [...menu()!.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent!.trim().startsWith(label))!
    const rightClick = (el: Element): void => act(() => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 50 })) })

    expect(menu()).toBeNull()
    const row = host.querySelectorAll<HTMLElement>('[data-testid="search-document"] > button')[1]
    rightClick(row)
    expect(row.dataset.selected).toBe('true')
    act(() => item('Open in new tab').click())
    expect(onOpenHit).toHaveBeenLastCalledWith(hits[1], expect.objectContaining({ preserveSurface: false, target: 'tab' }))
    expect(menu()).toBeNull()

    rightClick(host.querySelector('[data-testid="search-document"] > button')!)
    act(() => item('Open on canvas').click())
    expect(onOpenHit).toHaveBeenLastCalledWith(hits[0], expect.objectContaining({ preserveSurface: false, target: 'canvas' }))
    expect(onOpenHit).toHaveBeenCalledTimes(2)
  })

  it('right-click anywhere on the row card — snippet or padding — opens the menu for its first hit; a subhit keeps its own', () => {
    const hits = [
      hit('/workspace/a.pdf', 'p2', 'p. 2', 0.5),
      hit('/workspace/a.pdf', 'p7', 'p. 7', 0.45),
      hit('/workspace/b.txt', 'l1', 'line 1', 0.4),
    ]
    const { onOpenHit } = renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'match', results: result(hits) })
    const menu = (): HTMLElement | null => document.querySelector('[data-testid="search-result-menu"]')
    const open = (label: string): void => act(() => [...menu()!.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent!.trim().startsWith(label))!.click())
    const rightClick = (el: Element): void => act(() => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 50 })) })
    const card = host.querySelectorAll<HTMLElement>('[data-testid="search-document"]')[0]

    // The snippet line — the centre of a single-hit row, where a plain right-click lands.
    rightClick(card.querySelector('.ws-snippet')!)
    expect(menu()).not.toBeNull()
    open('Open in new tab')
    expect(onOpenHit).toHaveBeenLastCalledWith(hits[0], expect.objectContaining({ preserveSurface: false, target: 'tab' }))

    // The row padding: the <article> itself, outside every child line.
    rightClick(card)
    expect(menu()).not.toBeNull()
    open('Open in new tab')
    expect(onOpenHit).toHaveBeenLastCalledWith(hits[0], expect.objectContaining({ preserveSurface: false, target: 'tab' }))

    // A subhit still targets its own section rather than the document's first hit.
    rightClick(card.querySelector('[data-testid="search-section-hit"]')!)
    open('Open in new tab')
    expect(onOpenHit).toHaveBeenLastCalledWith(hits[1], expect.objectContaining({ preserveSurface: false, target: 'tab' }))
    expect(onOpenHit).toHaveBeenCalledTimes(3)
  })

  it('Escape closes the menu and returns focus to the row, so the next right-click opens it again', () => {
    const hits = [hit('/workspace/a.pdf', 'p2', 'p. 2', 0.5)]
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'match', results: result(hits) })
    const menu = (): HTMLElement | null => document.querySelector('[data-testid="search-result-menu"]')
    const card = host.querySelector<HTMLElement>('[data-testid="search-document"]')!
    const headline = card.querySelector<HTMLElement>('.ws-headline')!
    const rightClick = (el: Element): void => act(() => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 50 })) })
    const escape = (): void => act(() => { menu()!.querySelector<HTMLElement>('[role="menuitem"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })

    for (const target of [card.querySelector('.ws-snippet')!, card, headline]) {
      rightClick(target)
      expect(menu()).not.toBeNull()
      escape()
      expect(menu()).toBeNull()
      // Focus is back on the row, not on <body> — a pinned panel keeps canvas focus.
      expect(document.activeElement).toBe(headline)
    }
  })

  it('T-U-054/REQ-024 AC4: a Text-mode line row (C-6) opens the same menu for its own hit', () => {
    const exact = result([
      hit('/workspace/src/alpha.ts', 'l4', 'line 4', undefined, 'const needle = true'),
      hit('/workspace/src/alpha.ts', 'l9', 'line 9', undefined, 'return needle'),
    ])
    const { onOpenHit } = renderSurface({ workspaceId: 'workspace-1', mode: 'text', query: 'needle', results: exact })
    const line = host.querySelectorAll<HTMLElement>('[data-testid="search-line"]')[1]

    act(() => { line.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 60 })) })
    expect(line.dataset.selected).toBe('true')
    const menu = document.querySelector<HTMLElement>('[data-testid="search-result-menu"]')!
    act(() => [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent!.trim().startsWith('Open in new tab'))!.click())
    expect(onOpenHit).toHaveBeenCalledExactlyOnceWith(exact.hits[1], expect.objectContaining({ preserveSurface: false, target: 'tab' }))
    expect(document.querySelector('[data-testid="search-result-menu"]')).toBeNull()
  })

  it('nested result controls keep their own Enter behavior instead of bubbling into numeric selection', async () => {
    const grouped = result([
      hit('/workspace/plan.pdf', 'p1', 'p. 1', 0.37),
      hit('/workspace/plan.pdf', 'p2', 'p. 2', 0.31),
      hit('/workspace/plan.pdf', 'p3', 'p. 3', 0.22),
      hit('/workspace/plan.pdf', 'p4', 'p. 4', 0.18),
      ...Array.from({ length: 19 }, (_, index) => hit(`/workspace/${index}.md`, 'l1', 'line 1', 0.1)),
    ], { cursor: '20' })
    workspaceSearch.mockResolvedValue(result([]))
    const { onOpenHit } = renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'match', results: grouped })
    const documentButton = host.querySelector<HTMLButtonElement>('[data-testid="search-document"] > button')!
    const sectionButton = host.querySelector<HTMLButtonElement>('[data-testid="search-section-hit"]')!
    const moreButton = Array.from(host.querySelectorAll('button')).find((candidate) => candidate.textContent === '+1 more')!
    const loadButton = button('Load more')

    for (const control of [moreButton, loadButton]) {
      const notCancelled = control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      expect(notCancelled).toBe(true)
    }
    expect(onOpenHit).not.toHaveBeenCalled()
    expect(workspaceSearch).not.toHaveBeenCalled()

    // REQ-024 AC1: a click selects and opens nothing; double-click and Enter on the row open it.
    act(() => documentButton.click())
    act(() => sectionButton.click())
    expect(sectionButton.dataset.selected).toBe('true')
    expect(onOpenHit).not.toHaveBeenCalled()
    act(() => { documentButton.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    expect(onOpenHit).toHaveBeenLastCalledWith(grouped.hits[0], expect.objectContaining({ preserveSurface: false }))
    act(() => { sectionButton.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, shiftKey: true })) })
    expect(onOpenHit).toHaveBeenLastCalledWith(grouped.hits[1], expect.objectContaining({ preserveSurface: true }))
    act(() => {
      sectionButton.focus()
      const notCancelled = sectionButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      expect(notCancelled).toBe(false)
    })
    expect(onOpenHit).toHaveBeenLastCalledWith(grouped.hits[1], expect.objectContaining({ preserveSurface: false }))
    expect(onOpenHit).toHaveBeenCalledTimes(3)
    act(() => moreButton.click())
    expect(host.textContent).toContain('p. 4')
    await act(async () => {
      loadButton.click()
      await Promise.resolve()
    })
    expect(workspaceSearch).toHaveBeenCalledTimes(1)
  })

  it('T-U-042 remembers an actual mode toggle when the surface is reopened', () => {
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked' })
    act(() => button('Text mode').click())
    expect(button('Text mode').getAttribute('aria-pressed')).toBe('true')

    act(() => root.unmount())
    root = createRoot(host)
    renderSurface({ workspaceId: 'workspace-1' })
    expect(button('Text mode').getAttribute('aria-pressed')).toBe('true')

    act(() => button('Ranked mode').click())
  })

  it.each([
    ['ranked', 'rank', false],
    ['text', 'regex', true],
  ] as const)('T-U-043 maps edited include/exclude fields on one %s-mode Enter submission', async (mode, requestMode, textFlags) => {
    workspaceSearch.mockResolvedValue(result([hit('/workspace/result.md', 'l4', 'line 4', 0.4)]))
    renderSurface({ workspaceId: 'workspace-1', mode, query: 'old' })

    act(() => button('Search options').click())
    changeField(input('Search query'), 'budget')
    changeField(input('Include patterns'), 'docs/**, notes/**')
    changeField(input('Exclude patterns'), 'archive/**')
    if (textFlags) {
      act(() => {
        button('Match case').click()
        button('Whole word').click()
        button('Regular expression').click()
      })
    }

    expect(workspaceSearch).not.toHaveBeenCalled()
    expect(workspaceSearchStatus).not.toHaveBeenCalled()
    await pressEnter(input('Search query'))

    expect(workspaceSearch).toHaveBeenCalledTimes(1)
    expect(workspaceSearch).toHaveBeenCalledWith('workspace-1', {
      query: 'budget',
      mode: requestMode,
      limit: 20,
      includes: ['docs/**', 'notes/**'],
      excludes: ['archive/**'],
      respectIgnore: true,
      ...(textFlags ? { matchCase: true, wholeWord: true } : {}),
    }, expect.any(String))
    expect(workspaceSearchStatus).not.toHaveBeenCalled()
  })

  it('preserves precomputed results without issuing an initial IPC request', () => {
    renderSurface({
      workspaceId: 'workspace-1',
      mode: 'ranked',
      query: 'ready',
      results: result([hit('/workspace/ready.pdf', 'p3', 'p. 3', 0.51)]),
    })

    expect(host.textContent).toContain('ready.pdf')
    expect(workspaceSearch).not.toHaveBeenCalled()
    expect(workspaceSearchStatus).not.toHaveBeenCalled()
  })

  it('distinguishes first-run, in-flight, and authoritative no-results states', async () => {
    let resolveSearch!: (value: WorkspaceSearchResult) => void
    workspaceSearch.mockReturnValue(new Promise<WorkspaceSearchResult>((resolve) => { resolveSearch = resolve }))
    workspaceSearchStatus.mockResolvedValue({ indexed: 3, total: 3, failed: 0, failures: [] })
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'absent' })

    expect(host.querySelector('[data-search-state="first-run"]')?.textContent).toContain('Search the workspace')
    expect(host.querySelector('[data-search-state="searching"]')).toBeNull()
    expect(host.querySelector('[data-search-state="no-results"]')).toBeNull()

    await act(async () => {
      input('Search query').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    expect(host.querySelector('[data-search-state="searching"]')?.textContent).toContain('Searching')
    expect(host.querySelector('[data-testid="search-state-spinner"]')).toBeTruthy()

    await act(async () => {
      resolveSearch(result([], { stats: { indexed: 3, total: 3, failed: 0, failures: [] } }))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(host.querySelector('[data-search-state="no-results"]')?.textContent).toContain('No matches for')
    expect(host.textContent).toContain('3 of 3 indexed')
    expect(host.querySelector('[data-search-state="first-run"]')).toBeNull()
  })

  it('uses exact shown/total/+remaining copy when all precomputed document groups are loaded', () => {
    const all = Array.from({ length: 25 }, (_, index) => (
      hit(`/workspace/precomputed-${index}.md`, `l${index + 1}`, `line ${index + 1}`, 0.8)
    ))
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', results: result(all) })

    expect(button('Load more').textContent).toBe('Load more · 20 of 25 · +5')
    act(() => button('Load more').click())
    expect(host.querySelectorAll('[data-testid="search-document"]')).toHaveLength(25)
    expect(host.querySelector('[aria-label="Load more"]')).toBeNull()
    expect(workspaceSearch).not.toHaveBeenCalled()
  })

  it('shows truthful cursor copy and a busy spinner without hiding the twenty visible document groups', async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => (
      hit(`/workspace/document-${index}.md`, `l${index + 1}`, `line ${index + 1}`, 0.9 - index / 100)
    ))
    const next = hit('/workspace/document-20.md', 'l21', 'line 21', 0.2)
    let resolvePage!: (value: WorkspaceSearchResult) => void
    workspaceSearch.mockReturnValue(new Promise<WorkspaceSearchResult>((resolve) => { resolvePage = resolve }))
    renderSurface({
      workspaceId: 'workspace-1',
      mode: 'ranked',
      query: 'needle',
      results: result(firstPage, { cursor: '20' }),
    })

    expect(host.querySelectorAll('[data-testid="search-document"]')).toHaveLength(20)
    expect(button('Load more').textContent).toBe('Load more · 20 shown · more')
    await act(async () => {
      button('Load more').click()
      await Promise.resolve()
    })

    expect(button('Load more').textContent).toBe('Loading… · 20 shown')
    expect(host.querySelector('[data-testid="load-more-spinner"]')).toBeTruthy()
    expect(host.querySelectorAll('[data-testid="search-document"]')).toHaveLength(20)
    await act(async () => {
      resolvePage(result([next]))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(workspaceSearch).toHaveBeenCalledWith('workspace-1', expect.objectContaining({ cursor: '20' }))
    expect(host.querySelectorAll('[data-testid="search-document"]')).toHaveLength(21)
    expect(host.textContent).toContain('document-0.md')
    expect(host.textContent).toContain('document-20.md')
  })

  it('shows index counts above visible results and expands failures into the only second scroll region', () => {
    const precomputed = result(
      [hit('/workspace/visible.md', 'l3', 'line 3', 0.4)],
      {
        stats: {
          indexed: 2,
          total: 3,
          failed: 1,
          failures: [{ path: '/workspace/broken.docx', reason: 'corrupt archive' }],
        },
      },
    )
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', results: precomputed })

    expect(host.textContent).toContain('2 of 3 indexed')
    expect(host.textContent).toContain('visible.md')
    expect(host.textContent).not.toContain('broken.docx')
    expect(host.querySelectorAll('[data-scroll-region="true"]')).toHaveLength(1)

    act(() => button('1 unreadable').click())
    const failures = host.querySelector<HTMLElement>('[data-testid="search-failures"]')!
    expect(failures.textContent).toContain('broken.docx')
    expect(failures.textContent).toContain('corrupt archive')
    expect(failures.style.maxHeight).toBe('132px')
    expect(failures.style.scrollbarGutter).toBe('stable')
    expect(failures.closest('details')?.open).toBe(true)
    expect(failures.querySelector('svg')).not.toBeNull()
    expect(button('1 unreadable').textContent).toContain('⚠')
    expect(button('1 unreadable').querySelector('svg')).not.toBeNull()
    expect(host.querySelectorAll('[data-scroll-region="true"]')).toHaveLength(2)
    expect(host.textContent).toContain('visible.md')
  })

  it('uses search response status without a second reconcile request', async () => {
    workspaceSearch.mockResolvedValue(result([hit('/workspace/found.md', 'l8', 'line 8', 0.44)]))
    workspaceSearchStatus.mockRejectedValue(new Error('status offline'))
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'found' })

    await pressEnter(input('Search query'))

    expect(host.textContent).toContain('found.md')
    expect(host.textContent).toContain('1 of 1 indexed')
    expect(workspaceSearch).toHaveBeenCalledTimes(1)
    expect(workspaceSearchStatus).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it('renders a rejected search as an inline error', async () => {
    workspaceSearch.mockRejectedValue(new Error('runtime disconnected'))
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'found' })

    await pressEnter(input('Search query'))

    expect(host.querySelector('[role="alert"]')?.textContent).toContain('runtime disconnected')
  })
})

// Board and Map Search (1-search).
const boardItem = (folder: string) => ({ kind: 'card' as const, container: { kind: 'board' as const, id: 'brd_aaaaaa', name: 'Q4' }, id: 'crd_000001', title: 'Call the vendor', location: 'To-do', archived: false, folder, part: 'title' as const })
const itemHit = (folder = '.cooperate/boards/q4'): WorkspaceSearchHit => ({ path: `/workspace/${folder}/c.card.md`, section: 'title', sectionLabel: 'Title', snippet: 'vendor', score: 1, item: boardItem(folder) })

describe('SearchSurface board and map search', () => {
  it('T-U-022 choosing a kind re-runs the shown search with that kind, and Load more keeps it', async () => {
    workspaceSearch.mockResolvedValue(result([itemHit(), hit('/workspace/a.txt', 'l1', 'line 1', 0.5)], { kindCounts: { file: 1, board: 1, map: 0, chat: 0, artifact: 0 }, cursor: '20' }))
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor' })
    await pressEnter(input('Search query'))
    expect(workspaceSearch.mock.calls[0][1]).not.toHaveProperty('kinds')
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-kind="board"]')!.click(); await Promise.resolve(); await Promise.resolve() })
    expect(workspaceSearch.mock.calls[1][1]).toMatchObject({ query: 'vendor', kinds: ['board'] })
    expect(host.querySelector('[data-kind="board"]')?.getAttribute('aria-checked')).toBe('true')
    await act(async () => { host.querySelector<HTMLButtonElement>('.ws-load-more')!.click(); await Promise.resolve(); await Promise.resolve() })
    expect(workspaceSearch.mock.calls.at(-1)![1]).toMatchObject({ kinds: ['board'], cursor: '20' })
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-kind="all"]')!.click(); await Promise.resolve(); await Promise.resolve() })
    expect(workspaceSearch.mock.calls.at(-1)![1]).not.toHaveProperty('kinds')
  })

  it('T-U-023 Include archived is sent with the search and kept when pinning', async () => {
    const { onPin } = renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor' })
    act(() => { button('Search options').click() })
    const archived = [...host.querySelectorAll<HTMLLabelElement>('label')].find(label => label.textContent === 'Include archived')!.querySelector('input')!
    act(() => { archived.click() })
    await pressEnter(input('Search query'))
    expect(workspaceSearch.mock.calls[0][1]).toMatchObject({ includeArchived: true })
    act(() => { button('Pin to canvas').click() })
    expect(onPin.mock.calls[0][0]).toMatchObject({ includeArchived: true })
  })

  it('T-U-024 the first-run scope pills include boards and maps', () => {
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked' })
    expect([...host.querySelectorAll('.ws-scope-pills span')].map(pill => pill.textContent)).toStrictEqual(['whole workspace', 'boards and maps', 'chats', 'excludes dot-folders'])
  })

  it('T-U-030 an item in .cooperate gets only the open actions; in a visible folder also reveal and copy; never open externally', async () => {
    workspaceSearch.mockResolvedValue(result([itemHit(), itemHit('plans')]))
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor' })
    await pressEnter(input('Search query'))
    const labels = () => [...document.body.querySelectorAll('[role="menuitem"]')].map(item => item.textContent?.trim())
    const rows = host.querySelectorAll<HTMLElement>('[data-testid="search-document"]')
    act(() => { rows[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    expect(labels()).toStrictEqual(['Open on canvas dbl-click', 'Open in new tab'])
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.querySelector<HTMLElement>('[role="menu"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    act(() => { rows[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    expect(labels()).toStrictEqual(['Open on canvas dbl-click', 'Open in new tab', 'Reveal in file tree', 'Copy path'])
  })

  it('T-U-024 a chat result gets only the open actions', async () => {
    workspaceSearch.mockResolvedValue(result([{ path: '/workspace/.cooperate/chats/c1', section: 'p000001', sectionLabel: 'You · 2026-11-02', snippet: 'vendor', score: 1, chat: { id: 'c1', title: 'Vendor chat', part: 'user', at: '2026-11-02T10:00:00.000Z' } }]))
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor' })
    await pressEnter(input('Search query'))
    const row = host.querySelector<HTMLElement>('[data-testid="search-document"]')!
    act(() => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    expect([...document.body.querySelectorAll('[role="menuitem"]')].map(item => item.textContent?.trim())).toStrictEqual(['Open on canvas dbl-click', 'Open in new tab'])
  })

  it('T-U-025 (surface): opening passes the query, and a late notice shows in the search', async () => {
    workspaceSearch.mockResolvedValue(result([itemHit()]))
    let late: ((notice: string) => void) | undefined
    const onOpenHit = vi.fn(async (_hit: WorkspaceSearchHit, modifiers: { query?: string; onLateNotice?: (notice: string) => void }) => { late = modifiers.onLateNotice; return {} })
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor' }, { onOpenHit })
    await pressEnter(input('Search query'))
    await act(async () => { host.querySelector<HTMLElement>('[data-testid="search-document"] .ws-headline')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await Promise.resolve() })
    expect(onOpenHit.mock.calls[0][1]).toMatchObject({ query: 'vendor' })
    act(() => late?.('That message is no longer in the chat.'))
    expect(host.querySelector('[data-testid="search-notice"]')?.textContent).toBe('That message is no longer in the chat.')
  })

  it('T-U-029 a notice from opening a gone item shows in the search, and a new search clears it', async () => {
    workspaceSearch.mockResolvedValue(result([itemHit()]))
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor' }, { onOpenHit: vi.fn(async () => ({ notice: 'This card no longer exists.' })) })
    await pressEnter(input('Search query'))
    await act(async () => { host.querySelector<HTMLElement>('[data-testid="search-document"] .ws-headline')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await Promise.resolve(); await Promise.resolve() })
    expect(host.querySelector('[data-testid="search-notice"]')?.textContent).toBe('This card no longer exists.')
    await pressEnter(input('Search query'))
    expect(host.querySelector('[data-testid="search-notice"]')).toBeNull()
  })
})

describe('SearchSurface while the workspace is indexing', () => {
  afterEach(() => { vi.useRealTimers() })
  const indexing = (done: number, hits: WorkspaceSearchHit[] = []): WorkspaceSearchResult => result(hits, { stats: { indexed: done, total: 10, failed: 0, failures: [], indexing: { done, total: 10 } } })

  it('the shown search refreshes until indexing is done, without resetting the session', async () => {
    vi.useFakeTimers()
    const onSessionChange = vi.fn()
    workspaceSearch
      .mockResolvedValueOnce(indexing(2))
      .mockResolvedValueOnce(indexing(6, [hit('/workspace/a.txt', 'l1', 'line 1', 1)]))
      .mockResolvedValueOnce(result([hit('/workspace/a.txt', 'l1', 'line 1', 1), hit('/workspace/b.txt', 'l1', 'line 1', 0.5)]))
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor' }, { onSessionChange })
    await pressEnter(input('Search query'))
    expect(host.querySelector('[data-search-state="no-results"]')?.textContent).toContain('Still indexing (2 of 10 files)')
    expect(host.querySelector('[data-testid="search-indexing"]')?.textContent).toBe('Indexing 2 of 10 files…')
    await act(async () => { await vi.advanceTimersByTimeAsync(INDEXING_REFRESH_MS) })
    expect(workspaceSearch).toHaveBeenCalledTimes(2)
    expect(workspaceSearch.mock.calls[1][1]).toMatchObject({ query: 'vendor' })
    expect(host.querySelector('[data-testid="search-indexing"]')?.textContent).toBe('Indexing 6 of 10 files…')
    await act(async () => { await vi.advanceTimersByTimeAsync(INDEXING_REFRESH_MS) })
    expect(workspaceSearch).toHaveBeenCalledTimes(3)
    expect(host.querySelector('[data-testid="search-indexing"]')).toBeNull()
    expect(onSessionChange.mock.calls.at(-1)![0].results.hits).toHaveLength(2)
    // Done: no more refreshes.
    await act(async () => { await vi.advanceTimersByTimeAsync(INDEXING_REFRESH_MS * 3) })
    expect(workspaceSearch).toHaveBeenCalledTimes(3)
  })

  it('a new search replaces a pending refresh; closing stops it', async () => {
    vi.useFakeTimers()
    workspaceSearch.mockResolvedValue(indexing(1))
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor' })
    await pressEnter(input('Search query'))
    changeField(input('Search query'), 'pricing')
    await pressEnter(input('Search query'))
    expect(workspaceSearch).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(INDEXING_REFRESH_MS) })
    expect(workspaceSearch).toHaveBeenCalledTimes(3)
    expect(workspaceSearch.mock.calls[2][1]).toMatchObject({ query: 'pricing' })
    act(() => root.unmount())
    root = createRoot(host)
    await act(async () => { await vi.advanceTimersByTimeAsync(INDEXING_REFRESH_MS * 3) })
    expect(workspaceSearch).toHaveBeenCalledTimes(3)
  })

  it('a refresh that fails leaves the shown results in place and tries again', async () => {
    vi.useFakeTimers()
    workspaceSearch.mockResolvedValueOnce(indexing(3, [hit('/workspace/a.txt', 'l1', 'line 1', 1)])).mockRejectedValueOnce(new Error('runtime restarted')).mockResolvedValue(result([hit('/workspace/a.txt', 'l1', 'line 1', 1)]))
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor' })
    await pressEnter(input('Search query'))
    await act(async () => { await vi.advanceTimersByTimeAsync(INDEXING_REFRESH_MS) })
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelector('[data-testid="search-indexing"]')?.textContent).toBe('Indexing 3 of 10 files…')
    expect(host.textContent).toContain('a.txt')
    await act(async () => { await vi.advanceTimersByTimeAsync(INDEXING_REFRESH_MS) })
    expect(workspaceSearch).toHaveBeenCalledTimes(3)
    expect(host.querySelector('[data-testid="search-indexing"]')).toBeNull()
  })
})

describe('SearchSurface opened to search something', () => {
  it('a surface opened to run its query searches once, as if submitted', async () => {
    workspaceSearch.mockResolvedValue(result([hit('/workspace/a.txt', 'l1', 'line 1', 1)]))
    await act(async () => {
      renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor', run: true })
      await Promise.resolve(); await Promise.resolve()
    })
    expect(workspaceSearch).toHaveBeenCalledTimes(1)
    expect(workspaceSearch.mock.calls[0][1]).toMatchObject({ query: 'vendor' })
    expect(host.textContent).toContain('a.txt')
    // Re-renders do not search again.
    await act(async () => { changeField(input('Search query'), 'vendors'); await Promise.resolve() })
    expect(workspaceSearch).toHaveBeenCalledTimes(1)
  })

  it('without the run flag, or with blank text, nothing is searched until submitted', async () => {
    await act(async () => { renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor' }); await Promise.resolve() })
    expect(workspaceSearch).not.toHaveBeenCalled()
    act(() => root.unmount())
    root = createRoot(host)
    await act(async () => { renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: '  ', run: true }); await Promise.resolve() })
    expect(workspaceSearch).not.toHaveBeenCalled()
  })
})

describe('artifact results (Artifacts REQ-027)', () => {
  const artifactHit = (id: string, label: string, score?: number): WorkspaceSearchHit => ({ path: '', section: '', sectionLabel: '', snippet: '', ...(score === undefined ? {} : { score }), artifact: { id, label } })
  const counts = { file: 1, board: 0, map: 0, chat: 0, artifact: 2 }
  const mixed = () => result([artifactHit('art_1a2b3c', 'Vendor comparison', 0.9), hit('/workspace/vendors.md', 'l3', 'line 3', 0.6, 'vendor list'), artifactHit('art_2b3c4d', 'Vendor shortlist', 0.4)], { kindCounts: counts })

  it('T-U-056 a ranked artifact result is its own row with the artifact glyph and label: no path, no snippet, no part chip', () => {
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor', results: mixed() })
    const rows = [...host.querySelectorAll<HTMLElement>('[data-testid="search-document"]')]
    expect(rows).toHaveLength(3)
    const [first, file, second] = rows
    expect([first.dataset.itemKind, first.dataset.artifactId]).toStrictEqual(['artifact', 'art_1a2b3c'])
    expect(second.dataset.artifactId).toBe('art_2b3c4d')
    expect(first.querySelector('.ws-filename')!.textContent).toBe('Vendor comparison')
    expect(first.querySelector<HTMLElement>('[data-item-icon="artifact"]')!.style.color).toBe('var(--panel-artifact)')
    expect(first.querySelector('.ws-snippet')).toBeNull()
    expect(first.querySelector('.ws-directory')).toBeNull()
    expect(first.querySelector('.ws-location')).toBeNull()
    expect(first.querySelector('.ws-chip')).toBeNull()
    expect(first.textContent).toBe('Vendor comparison0.90')
    // The file row beside it is unchanged.
    expect(file.dataset.itemKind).toBeUndefined()
    expect(file.querySelector('.ws-snippet')!.textContent).toBe('vendor list')
  })

  it('T-U-056 opening an artifact row hands on the artifact hit', () => {
    const results = mixed()
    const { onOpenHit } = renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor', results })
    const headline = host.querySelectorAll<HTMLElement>('[data-testid="search-document"]')[2].querySelector<HTMLElement>('.ws-headline')!
    act(() => { headline.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    expect(onOpenHit).toHaveBeenCalledExactlyOnceWith(results.hits[2], expect.objectContaining({ preserveSurface: false }))
  })

  it('T-U-056 the kind filter offers Artifacts with its count', () => {
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor', results: mixed() })
    const kinds = [...host.querySelectorAll<HTMLElement>('[data-testid="search-kinds"] [data-kind]')].map(item => [item.dataset.kind, item.textContent])
    expect(kinds).toStrictEqual([['all', 'All3'], ['file', 'Files1'], ['artifact', 'Artifacts2']])
  })

  it('T-U-056 the status line counts each artifact as one result', () => {
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor', results: result([artifactHit('art_1a2b3c', 'Vendor comparison', 0.9), artifactHit('art_2b3c4d', 'Vendor shortlist', 0.4)]) })
    expect(host.querySelectorAll('[data-testid="search-document"]')).toHaveLength(2)
    expect(host.querySelector('[data-testid="search-status"]')!.textContent).toContain('2 ')
  })

  it('T-U-056 in text mode an artifact is one row (glyph and label, no line under it) that opens on double-click and Enter', () => {
    const results = result([hit('/workspace/vendors.md', 'l3', 'line 3', undefined, 'vendor list'), artifactHit('art_1a2b3c', 'Vendor comparison')])
    const { onOpenHit } = renderSurface({ workspaceId: 'workspace-1', mode: 'text', query: 'vendor', results })
    const files = [...host.querySelectorAll<HTMLElement>('[data-testid="search-file"]')]
    expect(files).toHaveLength(2)
    expect(host.querySelectorAll('[data-testid="search-line"]')).toHaveLength(1)
    const row = files[1]
    expect([row.dataset.itemKind, row.dataset.artifactId]).toStrictEqual(['artifact', 'art_1a2b3c'])
    expect(row.textContent).toBe('Vendor comparison')
    expect(row.querySelector('[data-item-icon="artifact"]')).not.toBeNull()
    expect(row.getAttribute('draggable')).toBe('false')
    act(() => { row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    expect(onOpenHit).toHaveBeenCalledExactlyOnceWith(results.hits[1], expect.objectContaining({ preserveSurface: false }))
    // The arrow keys reach it, and Enter opens it.
    const list = host.querySelector<HTMLElement>('[data-testid="search-results"]')!
    act(() => { list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(row.dataset.selected).toBe('true')
    act(() => { list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(onOpenHit).toHaveBeenCalledTimes(2)
  })

  it('T-U-056 an artifact result is not offered as a file: no reveal, copy path or open externally in its menu', () => {
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor', results: mixed() })
    const row = host.querySelector<HTMLElement>('[data-testid="search-document"][data-item-kind="artifact"]')!
    act(() => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })) })
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!
    const labels = [...menu.querySelectorAll('[role="menuitem"], button')].map(item => item.textContent)
    expect(labels.some(label => /canvas|tab/i.test(label ?? ''))).toBe(true)
    expect(labels.some(label => /reveal|copy|external/i.test(label ?? ''))).toBe(false)
  })

  it('T-U-056 an artifact row is never handed on as the chosen file', () => {
    const onChoiceChange = vi.fn()
    renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor', results: mixed() }, { onChoiceChange })
    expect(onChoiceChange).toHaveBeenLastCalledWith(expect.objectContaining({ hit: null }))
  })

  it('T-U-056 results on screen follow a rename', async () => {
    let changed: ((payload: { workspaceId: string; id: string }) => void) | undefined
    let label = 'Vendor comparison'
    useAppStore.setState({
      workspaces: [{ id: 'workspace-1', name: 'Workspace', rootPath: '/workspace', panels: {}, color: '' }] as never,
      selectedWorkspaceId: 'workspace-1',
    })
    Object.assign(window.electronAPI, {
      artifactList: vi.fn(async () => [{ id: 'art_1a2b3c', label, folder: '.cooperate/artifacts/vendor-comparison', file: 'artifact.jsx', kind: 'jsx', creatorChat: null, createdAt: 'a', updatedAt: 'a', ready: true, open: false, kept: false }]),
      onArtifactChanged: vi.fn((callback: typeof changed) => { changed = callback; return () => { changed = undefined } }),
    })
    await act(async () => { renderSurface({ workspaceId: 'workspace-1', mode: 'ranked', query: 'vendor', results: mixed() }); await Promise.resolve() })
    const name = () => host.querySelector('[data-artifact-id="art_1a2b3c"] .ws-filename')!.textContent
    expect(name()).toBe('Vendor comparison')
    label = 'Vendors, compared'
    await act(async () => { changed!({ workspaceId: 'workspace-1', id: 'art_1a2b3c' }); await Promise.resolve(); await Promise.resolve() })
    expect(name()).toBe('Vendors, compared')
    expect(host.querySelector('[data-artifact-id="art_2b3c4d"] .ws-filename')!.textContent).toBe('Vendor shortlist')
  })
})
