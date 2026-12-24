// Test Plan: map-panel §4.1.13
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, expect, vi, test } from 'vitest'
import { useCitationLink } from './useCitationLink'
import type { FollowLink } from './MarkdownContent'
const h = vi.hoisted(() => ({ create: vi.fn(), navigate: vi.fn(), panels: {} as Record<string, { id: string; type: string }> }))
vi.mock('../stores/appStore', () => ({ useAppStore: { getState: () => ({ workspaces: [{ id: 'ws', panels: h.panels }], createBrowser: h.create }) } }))
vi.mock('../stores/canvasStore', () => ({ peekCanvasStoreForPanel: () => ({ getState: () => ({ nodes: { source: { origin: { x: 10, y: 20 }, size: { width: 1010, height: 580 }, dockLayout: { type: 'tabs', id: 'tabs', panelIds: ['board'], activeIndex: 0 } } } }) }) }))
vi.mock('../lib/browser/browserDriver', () => ({ handleBrowserMethod: h.navigate }))
let follow: FollowLink
function Probe() { follow = useCitationLink('ws', 'board'); return null }
let host: HTMLDivElement, root: ReturnType<typeof createRoot>
beforeEach(() => {
  h.panels = { canvas: { id: 'canvas', type: 'canvas' }, board: { id: 'board', type: 'kanban' } }
  h.create.mockReset().mockImplementation(() => { const id = `browser${h.create.mock.calls.length}`; h.panels[id] = { id, type: 'browser' }; return id })
  h.navigate.mockReset().mockResolvedValue(undefined)
  host = document.createElement('div'); root = createRoot(host); act(() => root.render(<Probe />))
})
afterEach(() => act(() => root.unmount()))
const gesture = (mod = false) => ({ metaKey: mod, ctrlKey: false, shiftKey: false, altKey: false }) as React.MouseEvent<HTMLAnchorElement>
test('T-U-5B.1.61 T-U-5B.1.64 citation creates a browser beside its source in the human jar', () => {
  follow('https://example.com/one', gesture())
  expect(h.create).toHaveBeenCalledWith('ws', 'https://example.com/one', { x: 1044, y: 20 }, { target: 'canvas', canvasPanelId: 'canvas', position: { x: 1044, y: 20 } }, undefined, 'authenticated')
})
test('T-U-5B.1.62 a second citation reuses the same independent browser', () => {
  follow('https://example.com/one', gesture()); follow('https://example.com/two', gesture())
  expect(h.create).toHaveBeenCalledTimes(1)
  expect(h.navigate).toHaveBeenCalledWith('ws', 'cate.browser.open', { panelId: 'browser1', url: 'https://example.com/two' })
})
test('T-U-5B.1.63 modifier click opens a new browser and unsafe citations never open', () => {
  follow('https://example.com/one', gesture()); follow('https://example.com/two', gesture(true))
  expect(h.create).toHaveBeenCalledTimes(2); expect(h.navigate).not.toHaveBeenCalled()
  for (const url of ['javascript:alert(1)', 'file:///tmp/private', 'data:text/html,hello']) follow(url, gesture())
  expect(h.create).toHaveBeenCalledTimes(2)
})
