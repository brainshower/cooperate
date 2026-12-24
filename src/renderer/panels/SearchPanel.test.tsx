import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: vi.fn(() => null),
  })
})
import type { WorkspaceState } from '../../shared/types'
import type { WorkspaceSearchResult } from '../../shared/workspaceSearch'
import { PANEL_DEFINITIONS } from '../../shared/panels'
import { clampPanelSize } from '../canvas/layoutEngine'
import { useAppStore } from '../stores/appStore'
import SearchPanel from './SearchPanel'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const initialAppState = useAppStore.getState()

const results: WorkspaceSearchResult = {
  hits: [{ path: '/workspace/alpha.md', section: 'document', sectionLabel: 'Document', snippet: 'alpha', line: 1, score: 0.4 }],
  stats: { indexed: 1, total: 1, failed: 0, failures: [] },
}

function workspace(): WorkspaceState {
  return {
    id: 'ws', name: 'Workspace', rootPath: '/workspace', panels: {},
  } as WorkspaceState
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAppStore.setState({ workspaces: [workspace()], selectedWorkspaceId: 'ws' })
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      workspaceSearch: vi.fn(async () => results),
      workspaceSearchStatus: vi.fn(async () => results.stats),
    },
  })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useAppStore.setState(initialAppState, true)
})

describe('T-U-050 SearchPanel', () => {
  it('creates independent persistent search panels carrying query and results', () => {
    const first = useAppStore.getState().createSearch('ws', { workspaceId: 'ws', query: 'alpha', results }, undefined, { target: 'none' })
    const second = useAppStore.getState().createSearch('ws', { workspaceId: 'ws', query: 'beta' }, undefined, { target: 'none' })
    const panels = useAppStore.getState().workspaces[0].panels

    expect(first).not.toBe(second)
    expect(panels[first]).toMatchObject({ type: 'search', title: 'Search: alpha', search: { query: 'alpha', results } })
    expect(panels[second]).toMatchObject({ type: 'search', title: 'Search: beta', search: { query: 'beta' } })
  })

  it('keeps the pinned query static until selected, reruns on Enter, survives Escape', async () => {
    const panelId = useAppStore.getState().createSearch('ws', { workspaceId: 'ws', query: 'alpha', results }, undefined, { target: 'none' })
    act(() => root.render(<SearchPanel panelId={panelId} workspaceId="ws" />))

    const query = host.querySelector<HTMLInputElement>('input[aria-label="Search query"]')!
    expect(query.readOnly).toBe(true)

    act(() => query.focus())
    expect(query.readOnly).toBe(false)
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(query, 'beta')
      query.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(window.electronAPI.workspaceSearch).not.toHaveBeenCalled()
    // Typing alone never retitles the panel.
    expect(useAppStore.getState().workspaces[0].panels[panelId].title).toBe('Search: alpha')
    await act(async () => {
      query.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(window.electronAPI.workspaceSearch).toHaveBeenCalledOnce()
    expect(useAppStore.getState().workspaces[0].panels[panelId].search?.query).toBe('beta')

    act(() => host.querySelector<HTMLElement>('[data-testid="workspace-search-surface"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(useAppStore.getState().workspaces[0].panels[panelId]).toBeDefined()
  })

  it('renders no title stripe, grip or pin of its own; the native title follows every re-search; close unpins', async () => {
    const panelId = useAppStore.getState().createSearch('ws', { workspaceId: 'ws', query: 'alpha', results }, undefined, { target: 'none' })
    act(() => root.render(<SearchPanel panelId={panelId} workspaceId="ws" />))
    const title = (): string => useAppStore.getState().workspaces[0].panels[panelId].title

    expect(host.querySelector('header, .ws-grip, [data-testid="search-panel-title"], [data-testid="search-panel-dot"]')).toBeNull()
    expect(host.querySelector('[data-pin-state], button[aria-label="Unpin"], button[aria-label="Pin to canvas"], button[aria-label="Close search"]')).toBeNull()
    // The query is named by the native bar alone; the body holds it only as the field's value.
    expect(host.textContent).not.toContain('Search: alpha')
    expect(title()).toBe('Search: alpha')
    // The native bar's accent is the panel-type standard: the token, never a raw hex.
    expect(PANEL_DEFINITIONS.search.tintClass).toBe('text-[var(--panel-search)]')

    const query = host.querySelector<HTMLInputElement>('input[aria-label="Search query"]')!
    for (const next of ['beta', 'gamma terms']) {
      act(() => query.focus())
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(query, next)
        query.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => {
        query.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(title()).toBe(`Search: ${next}`)
    }

    // Close = unpin: the native close control calls closePanel.
    act(() => useAppStore.getState().closePanel('ws', panelId))
    expect(useAppStore.getState().workspaces[0].panels[panelId]).toBeUndefined()
    expect(host.querySelector('[data-testid="search-panel"]')).toBeNull()
  })

  it('routes an external-format hit at the OS boundary without removing the panel', async () => {
    const externalResults: WorkspaceSearchResult = {
      ...results,
      hits: [{ path: '/workspace/deck.pptx', section: 'slide-2', sectionLabel: 'Slide 2', snippet: 'alpha', score: 0.4 }],
    }
    const shellShowInFolder = vi.fn(async () => undefined)
    const shellOpenPath = vi.fn(async () => undefined)
    Object.assign(window.electronAPI, { shellShowInFolder, shellOpenPath })
    const panelId = useAppStore.getState().createSearch('ws', { workspaceId: 'ws', query: 'alpha', results: externalResults }, undefined, { target: 'none' })
    act(() => root.render(<SearchPanel panelId={panelId} workspaceId="ws" />))

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="search-document"] button')!
        .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(shellShowInFolder).toHaveBeenCalledWith('/workspace/deck.pptx', 'ws')
    expect(shellOpenPath).toHaveBeenCalledWith('/workspace/deck.pptx', 'ws')
    expect(useAppStore.getState().workspaces[0].panels[panelId]).toBeDefined()
  })
})

describe('T-U-052 search panel sizing', () => {
  it('clamps shrinking and growth in both dimensions to the search limits', () => {
    expect(PANEL_DEFINITIONS.search.defaultSize).toStrictEqual({ width: 700, height: 500 })
    expect(clampPanelSize('search', { width: 100, height: 100 })).toStrictEqual({ width: 360, height: 360 })
    expect(clampPanelSize('search', { width: 900, height: 700 })).toStrictEqual({ width: 900, height: 700 })
    expect(clampPanelSize('search', { width: 1800, height: 1200 })).toStrictEqual({ width: 1200, height: 900 })
  })

})
