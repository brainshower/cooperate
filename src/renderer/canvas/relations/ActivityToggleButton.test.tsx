// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
vi.mock('../../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { release: vi.fn(), entries: () => [] } }))
import { ActivityToggleButton } from './ActivityToggleButton'
import { useShowRelatedStore } from '../../stores/showRelatedStore'
import { useAppStore } from '../../stores/appStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../../stores/canvasStore'
import { useActivePanelStore } from '../../lib/activePanel'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement, root: Root
const panel = (id: string, type: string) => ({ id, type, title: id, isDirty: false })
beforeEach(() => {
  vi.useFakeTimers()
  useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', name: 'ws', rootPath: '/repo', panels: { one: panel('one', 'canvas'), two: panel('two', 'canvas') } }] } as never)
  getOrCreateCanvasStoreForPanel('one'); getOrCreateCanvasStoreForPanel('two')
  useActivePanelStore.setState({ activePanelId: 'one' })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root.render(<><ActivityToggleButton canvasPanelId="one" /><ActivityToggleButton canvasPanelId="two" /></>))
})
afterEach(() => {
  act(() => root.unmount()); host.remove()
  useShowRelatedStore.getState().close(); vi.advanceTimersByTime(150)
  useShowRelatedStore.setState({ view: null, notice: null })
  releaseCanvasStoreForPanel('one'); releaseCanvasStoreForPanel('two')
  vi.useRealTimers()
})
const button = (canvas: 'one' | 'two') => host.querySelectorAll<HTMLButtonElement>('button[data-activity-toggle]')[canvas === 'one' ? 0 : 1]

test('A-U-30 off: unpressed, no accent; its label names the action and its key', () => {
  expect(button('one').getAttribute('aria-pressed')).toBe('false')
  expect(button('one').dataset.activityToggle).toBe('off')
  expect(button('one').className).not.toContain('text-accent')
  expect(button('one').style.background).toBe('')
  expect(button('one').getAttribute('aria-label')).toBe('Show Agent Activity')
  act(() => {
    button('one').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    vi.advanceTimersByTime(300)
  })
  expect(document.querySelector('[data-testid="tooltip-key"]')?.textContent).toBeTruthy()
})
test('A-U-31 a click turns the mode on for its canvas and a second turns it off; neither shows a message', () => {
  act(() => button('one').click())
  expect(useShowRelatedStore.getState().view).toMatchObject({ canvasPanelId: 'one', closing: false })
  expect(button('one').getAttribute('aria-pressed')).toBe('true')
  expect(button('one').className).toContain('text-accent')
  expect(button('one').style.background).toContain('var(--focus-blue)')
  act(() => button('one').click())
  expect(useShowRelatedStore.getState().view?.closing).toBe(true)
  expect(button('one').getAttribute('aria-pressed')).toBe('false')
  expect(useShowRelatedStore.getState().notice).toBeNull()
})
test('A-U-32 it follows changes made elsewhere, is unpressed during the fade and while another canvas has the mode; a click moves the mode here', () => {
  act(() => useShowRelatedStore.getState().toggle('one'))
  expect(button('one').getAttribute('aria-pressed')).toBe('true')
  expect(button('two').getAttribute('aria-pressed')).toBe('false')
  act(() => useShowRelatedStore.getState().close())
  expect(button('one').getAttribute('aria-pressed')).toBe('false')
  act(() => { vi.advanceTimersByTime(150); useShowRelatedStore.getState().open('one') })
  act(() => button('two').click())
  expect(useShowRelatedStore.getState().view).toMatchObject({ canvasPanelId: 'two', closing: false })
  expect(button('one').getAttribute('aria-pressed')).toBe('false')
  expect(button('two').getAttribute('aria-pressed')).toBe('true')
})
