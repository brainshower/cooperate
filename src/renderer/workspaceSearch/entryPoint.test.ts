// @vitest-environment jsdom

import { beforeEach, describe, expect, vi, it } from 'vitest'
import type { WorkspaceSearchResult } from '../../shared/workspaceSearch'
import { useUIStore } from '../stores/uiStore'
import { WORKSPACE_SEARCH_PIN_REQUEST, open, searchWorkspaceFor } from './entryPoint'

const precomputed: WorkspaceSearchResult = {
  hits: [{
    path: '/workspace/plan.pdf',
    section: 'p3',
    sectionLabel: 'p. 3',
    score: 0.72,
    snippet: 'Renewal plan',
  }],
  stats: { indexed: 4, total: 5, failed: 1, failures: [{ path: '/workspace/locked.docx', reason: 'password-protected' }] },
}

function setViewportWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
}

beforeEach(() => {
  useUIStore.getState().closeWorkspaceSearch()
  setViewportWidth(1_400)
})

describe('workspace search entry point', () => {
  it('T-U-051 opens the overlay with a prefilled query and the exact precomputed result object', () => {
    open('renewal', precomputed)

    expect(useUIStore.getState().workspaceSearchInvocation).toMatchObject({
      query: 'renewal',
      results: precomputed,
      width: 644,
    })
  })

  it('T-U-051 dispatches the pinned entry shape without leaving an overlay invocation open', () => {
    const listener = vi.fn()
    window.addEventListener(WORKSPACE_SEARCH_PIN_REQUEST, listener)

    open('renewal', precomputed, true)

    expect(useUIStore.getState().workspaceSearchInvocation).toBeNull()
    const event = listener.mock.calls[0]?.[0] as CustomEvent
    expect(event.detail).toStrictEqual({ query: 'renewal', results: precomputed })
    window.removeEventListener(WORKSPACE_SEARCH_PIN_REQUEST, listener)
  })

  it.each([
    [800, 560],
    [1_400, 644],
    [2_000, 900],
  ])('T-U-053 clamps 46%% of a %dpx window to %dpx', (viewportWidth, expectedWidth) => {
    setViewportWidth(viewportWidth)
    open()

    expect(useUIStore.getState().workspaceSearchInvocation).toMatchObject({ query: '', width: expectedWidth })
  })

  it('T-U-053 captures width once per invocation and only recomputes after reopen', () => {
    setViewportWidth(1_400)
    open('first')
    const first = useUIStore.getState().workspaceSearchInvocation

    setViewportWidth(2_000)
    expect(useUIStore.getState().workspaceSearchInvocation).toBe(first)
    expect(first?.width).toBe(644)

    open('second')
    expect(useUIStore.getState().workspaceSearchInvocation).toMatchObject({ query: 'second', width: 900 })
  })

  it.each([[300, 360], [700, 532], [1000, 680]])('T-U-053 captures and clamps height for a %dpx window', (height, expected) => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
    open()
    expect(useUIStore.getState().workspaceSearchInvocation).toMatchObject({ height: expected })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1200 })
    window.dispatchEvent(new Event('resize'))
    expect(useUIStore.getState().workspaceSearchInvocation).toMatchObject({ height: expected })
  })

  it('an argument-free reopen preserves the invocation, explicit input replaces it', () => {
    open('keepme', precomputed)
    const first = useUIStore.getState().workspaceSearchInvocation
    open()
    expect(useUIStore.getState().workspaceSearchInvocation).toBe(first)
    open('')
    expect(useUIStore.getState().workspaceSearchInvocation).not.toBe(first)
    expect(useUIStore.getState().workspaceSearchInvocation?.query).toBe('')
  })

  it('preserves the original pre-overlay focus target across repeated open calls', () => {
    const prior = document.createElement('button')
    const overlayInput = document.createElement('input')
    document.body.append(prior, overlayInput)
    prior.focus()

    open('first')
    overlayInput.focus()
    open('second')

    expect(useUIStore.getState().workspaceSearchInvocation?.restoreFocus).toBe(prior)
    prior.remove()
    overlayInput.remove()
  })

  it('searchWorkspaceFor opens the overlay set to run its query; a plain open only fills it in', () => {
    searchWorkspaceFor('vendor renewal')
    expect(useUIStore.getState().workspaceSearchInvocation).toMatchObject({ query: 'vendor renewal', run: true })
    open('vendor')
    expect(useUIStore.getState().workspaceSearchInvocation?.run).toBeUndefined()
    // Nothing to run for blank text.
    searchWorkspaceFor('   ')
    expect(useUIStore.getState().workspaceSearchInvocation?.run).toBeUndefined()
  })
})
