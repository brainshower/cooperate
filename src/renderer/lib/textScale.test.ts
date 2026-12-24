// @vitest-environment jsdom
// Text size in tabs / on the canvas. PanelHost sizes a panel's contents by its text base
// times its own zoom in a tab; on the canvas by the canvas text base alone, because the
// canvas zoom is applied by the canvas around the node. Interface size zooms the whole
// window, so PanelHost never folds it in. Only chats, documents, boards and maps follow
// the text bases; the editor, the terminal and the Markdown preview keep their own sizes.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'

vi.mock('../panels/registry', () => ({
  getPanelDef: () => ({ canLiveOnCanvas: true }),
  renderPanelComponent: () => createElement('span', null, 'body'),
}))
vi.mock('./logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))

import { panelTextScale } from './textScale'
import { PanelHost } from '../panels/PanelHost'
import { useSettingsStore } from '../stores/settingsStore'
import type { PanelState, PanelType } from '../../shared/types'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const TEXT_KINDS = ['cateAgent', 'document', 'kanban', 'map'] as const
const OWN_SIZE_KINDS = ['editor', 'terminal'] as const
const previous = useSettingsStore.getState()
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  useSettingsStore.setState({ tabTextScale: 1.3, canvasTextScale: 1.5, uiScale: 1.4 })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useSettingsStore.setState({
    tabTextScale: previous.tabTextScale, canvasTextScale: previous.canvasTextScale, uiScale: previous.uiScale,
  })
})

/** The zoom PanelHost puts on a panel's contents. `canvasZoom` is set only on the canvas. */
function contentZoom(type: PanelType, panelZoom: number, canvasZoom?: number, extra: Partial<PanelState> = {}) {
  const panel = { id: 'p', type, title: 'p', isDirty: false, zoom: panelZoom, ...extra } as PanelState
  const onCanvas = canvasZoom !== undefined
  act(() => root.render(createElement(PanelHost, {
    panelId: 'p', panels: { p: panel }, workspaceId: 'ws',
    nodeId: onCanvas ? 'node-1' : undefined, zoomLevel: canvasZoom,
  })))
  return Number(host.querySelector<HTMLElement>('[data-panel-content="p"]')!.style.zoom)
}

test('phase17 T-U-052 the text bases apply to chat, document, board and map only', () => {
  const settings = { tabTextScale: 1.3, canvasTextScale: 1.5 }
  for (const type of TEXT_KINDS) {
    expect(panelTextScale(type, false, settings), type).toBe(1.3)
    expect(panelTextScale(type, true, settings), type).toBe(1.5)
  }
  for (const type of [...OWN_SIZE_KINDS, 'browser', 'canvas'] as const) {
    expect(panelTextScale(type, false, settings), type).toBe(1)
    expect(panelTextScale(type, true, settings), type).toBe(1)
  }
})

test('phase17 T-U-052 in a tab the effective size is the tab text base times the panel zoom', () => {
  for (const type of TEXT_KINDS) expect(contentZoom(type, 1.2), type).toBeCloseTo(1.3 * 1.2, 5)
  useSettingsStore.setState({ tabTextScale: 2 })
  expect(contentZoom('document', 1.2)).toBeCloseTo(2.4, 5)
})

test('phase17 T-U-052 on the canvas the size is the canvas text base, with canvas zoom left to the canvas', () => {
  for (const type of TEXT_KINDS) {
    // The tab zoom is set aside and the canvas zoom is not applied twice.
    expect(contentZoom(type, 1.2, .8), type).toBeCloseTo(1.5, 5)
    expect(contentZoom(type, 1.2, 2), type).toBeCloseTo(1.5, 5)
  }
})

test('phase17 T-U-052 Interface size sits on top and is never folded into a panel', () => {
  const before = contentZoom('cateAgent', 1.1)
  useSettingsStore.setState({ uiScale: .6 })
  expect(contentZoom('cateAgent', 1.1)).toBe(before)
  expect(before).toBeCloseTo(1.3 * 1.1, 5)
})

test('phase17 T-U-052 editor, terminal and Markdown preview ignore the text bases', () => {
  for (const type of OWN_SIZE_KINDS) {
    // The terminal is never CSS-zoomed: it scales its own font by the panel zoom
    // (TerminalPanel.renderScale.test.tsx T-I-167).
    expect(contentZoom(type, 1.2), type).toBeCloseTo(type === 'terminal' ? 1 : 1.2, 5)
    expect(contentZoom(type, 1.2, .8), type).toBe(1)
  }
  expect(contentZoom('editor', 1, undefined, { markdownPreview: true })).toBe(1)
  expect(contentZoom('editor', 1, .8, { markdownPreview: true })).toBe(1)
})
