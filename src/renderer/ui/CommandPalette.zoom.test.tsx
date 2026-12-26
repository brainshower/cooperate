// Phase 13 REQ-005 — palette entries, zoom order and the quick-tap origin.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { entries: () => [], panelIdForPty: () => null, getEntry: vi.fn(), has: () => false },
}))
const runAction = vi.fn((..._args: unknown[]) => Promise.resolve())
vi.mock('../lib/runAction', () => ({ runAction: (...args: unknown[]) => runAction(...args) }))

import { CommandPalette } from './CommandPalette'
import { renderToStaticMarkup } from 'react-dom/server'
import { Pulse } from '@phosphor-icons/react'
import { WindowTypeContext } from '../stores/WindowTypeContext'
import { useUIStore } from '../stores/uiStore'
import { useAppStore } from '../stores/appStore'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn()
  useAppStore.setState({
    workspaces: [{ id: 'ws-A', name: 'Proj', color: '', rootPath: '/tmp/p', panels: { canvas: { id: 'canvas', type: 'canvas', title: 'Canvas' } } } as never],
    selectedWorkspaceId: 'ws-A',
  })
  useUIStore.getState().setShowCommandPalette(true)
  runAction.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => {
    root.render(
      <WindowTypeContext.Provider value="main">
        <CommandPalette />
      </WindowTypeContext.Provider>,
    )
  })
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  useUIStore.getState().setShowCommandPalette(false)
})

/** The command rows (the elements that carry a leading icon and a title) in DOM order. */
function commandTitles(): string[] {
  return Array.from(host.querySelectorAll<HTMLElement>('[data-palette-command]')).map((row) => row.dataset.paletteCommand ?? '')
}

function type(query: string): void {
  const input = host.querySelector<HTMLInputElement>('input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('T-U-012 the zoom entries are consecutive and in order; the five new or renamed non-zoom entries exist with icons', () => {
  const ids = commandTitles()
  const zoomStart = ids.indexOf('zoomIn')
  expect(zoomStart).toBeGreaterThan(-1)
  expect(ids.slice(zoomStart, zoomStart + 6)).toStrictEqual(['zoomIn', 'zoomOut', 'zoomReset', 'zoomToFit', 'zoomToSelection', 'zoomToPointer'])
  const text = host.textContent ?? ''
  for (const label of ['Zoom In', 'Zoom Out', 'Zoom to 100%', 'Zoom to Fit All Windows', 'Zoom to Focused Window',
    'Back to the Canvas', 'Next Tab', 'Previous Tab', 'Next Window', 'Previous Window']) {
    expect(text).toContain(label)
  }
  for (const id of ['releaseToCanvas', 'nextTab', 'previousTab', 'focusNext', 'focusPrevious']) {
    const row = host.querySelector(`[data-palette-command="${id}"]`)
    expect(row, id).not.toBeNull()
    expect(row!.querySelector('svg'), `${id} icon`).not.toBeNull()
  }
})

it('T-U-013 query "zoom" returns the six zoom entries and "tab" returns Next Tab and Previous Tab', () => {
  type('zoom')
  expect(commandTitles()).toStrictEqual(['zoomIn', 'zoomOut', 'zoomReset', 'zoomToFit', 'zoomToSelection', 'zoomToPointer'])
  type('tab')
  const ids = commandTitles()
  expect(ids).toContain('nextTab')
  expect(ids).toContain('previousTab')
  type('release')
  expect(commandTitles()).toStrictEqual(['releaseToCanvas'])
})

it('T-U-014 running Next Window passes a non-keyboard origin to runAction (quick tap, REQ-020)', () => {
  type('switch to next')
  const row = host.querySelector<HTMLElement>('[data-palette-command="focusNext"]')!
  act(() => row.click())
  expect(runAction).toHaveBeenCalledTimes(1)
  expect(runAction.mock.calls[0][0]).toBe('focusNext')
  expect(runAction.mock.calls[0][2]).toStrictEqual({ source: 'palette' })
})


it('T-U-006 / A-U-28 / A-U-35 typing "activity" finds Show Agent Activity, which runs showRelated once', () => {
  type('activity')
  expect(commandTitles()).toStrictEqual(['showRelated'])
  const row = host.querySelector<HTMLElement>('[data-palette-command="showRelated"]')!
  expect(row.querySelector('.truncate')?.textContent).toBe('Show Agent Activity')
  expect(row.querySelector('[data-palette-keys]')?.textContent).toBeTruthy()
  expect(row.querySelector('svg')?.getAttribute('width')).toBe('16')
  // A-U-35: the same pulse icon as the toolbar button (item 6).
  expect(row.querySelector('svg')!.innerHTML).toBe(new DOMParser().parseFromString(renderToStaticMarkup(<Pulse size={16} />), 'text/html').querySelector('svg')!.innerHTML)
  act(() => row.click())
  expect(runAction).toHaveBeenCalledTimes(1)
  expect(runAction.mock.calls[0][0]).toBe('showRelated')
  expect(runAction.mock.calls[0][2]).toStrictEqual({ source: 'palette' })
})

const CANVAS_ONLY = ['zoomIn', 'zoomOut', 'zoomReset', 'zoomToFit', 'zoomToSelection', 'tidyUp', 'fitToContents', 'compact',
  'distribute', 'autoLayout', 'smartOrganize', 'toggleMinimap', 'showRelated', 'releaseToCanvas', 'toggleTool']

it('lists the canvas commands while the workspace has a canvas, and none of them with tabs only, where they could do nothing', () => {
  expect(commandTitles()).toStrictEqual(expect.arrayContaining(CANVAS_ONLY))
  // The canvas closes: tabs only. The palette updates while it is open.
  act(() => {
    useAppStore.setState({ workspaces: [{ id: 'ws-A', name: 'Proj', color: '', rootPath: '/tmp/p', panels: {} } as never] })
  })
  const ids = commandTitles()
  for (const id of CANVAS_ONLY) expect(ids, id).not.toContain(id)
  // Commands that work without a canvas stay.
  expect(ids).toStrictEqual(expect.arrayContaining(['nextTab', 'previousTab', 'focusNext', 'undo', 'newCanvas']))
  type('tidy')
  expect(commandTitles()).not.toContain('tidyUp')
})
