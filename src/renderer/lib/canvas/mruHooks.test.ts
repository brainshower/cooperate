// Phase 13 REQ-016 — what fronts and drops MRU items, through the real stores.
// Test Plan: canvas-keyboard-navigation §4.5.2
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), dispose: vi.fn(), setPendingTransfer: vi.fn(), entries: () => [], panelIdForPty: () => null, has: () => false, getEntry: vi.fn() },
}))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))

import type { PanelState } from '../../../shared/types'
import { useAppStore } from '../../stores/appStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../../stores/canvasStore'
import { setActivePanel } from '../activePanel'
import { removePanelFromWindow } from '../panels/removePanelFromWindow'
import { installMruHooks } from './mruHooks'

const WS = 'ws-1'
const C1 = 'canvas-1'
const C2 = 'canvas-2'
const panel = (id: string, type: PanelState['type'], extra: Partial<PanelState> = {}): PanelState =>
  ({ id, type, title: id, isDirty: false, ...extra }) as PanelState

let uninstall: () => void
let c1: ReturnType<typeof getOrCreateCanvasStoreForPanel>
let c2: ReturnType<typeof getOrCreateCanvasStoreForPanel>

beforeEach(() => {
  useAppStore.setState({
    workspaces: [{
      id: WS, name: 'Proj', color: '', rootPath: '/tmp/p',
      panels: {
        [C1]: panel(C1, 'canvas'),
        [C2]: panel(C2, 'canvas'),
        t1: panel('t1', 'terminal'),
        e1: panel('e1', 'editor', { filePath: '/tmp/p/a.ts' }),
        o1: panel('o1', 'outline', { sourceEditorPanelId: 'e1' }),
        r1: panel('r1', 'contextReadout'),
        b1: panel('b1', 'browser', { tabs: [{ id: 'x', url: 'https://x.test', title: '' }], activeTabId: 'x' }),
        e2: panel('e2', 'editor'),
      },
    } as never],
    selectedWorkspaceId: WS,
  })
  c1 = getOrCreateCanvasStoreForPanel(C1)
  c2 = getOrCreateCanvasStoreForPanel(C2)
  for (const id of ['t1', 'e1', 'o1', 'r1', 'b1']) c1.getState().addNode(id, useAppStore.getState().workspaces[0].panels[id].type, { x: 0, y: 0 })
  c2.getState().addNode('e2', 'editor', { x: 0, y: 0 })
  setActivePanel(null)
  uninstall = installMruHooks()
})

afterEach(() => {
  uninstall()
  setActivePanel(null)
  releaseCanvasStoreForPanel(C1)
  releaseCanvasStoreForPanel(C2)
})

describe('activation hooks', () => {
  it('T-U-053 a canvas panel id is ignored; an outline fronts its source editor; a readout changes nothing; an editor fronts itself on its own canvas only', () => {
    setActivePanel(C1)
    expect(c1.getState().mru).toEqual([])
    setActivePanel('t1')
    expect(c1.getState().mru).toEqual(['p:t1'])
    setActivePanel('o1')
    expect(c1.getState().mru).toEqual(['p:e1', 'p:t1'])
    setActivePanel('r1')
    expect(c1.getState().mru).toEqual(['p:e1', 'p:t1'])
    setActivePanel('t1')
    expect(c1.getState().mru).toEqual(['p:t1', 'p:e1'])
    expect(c2.getState().mru).toEqual([])
  })

  it('T-U-054 browser navigation leaves the panel’s MRU key and position stable', () => {
    setActivePanel('b1')
    expect(c1.getState().mru).toEqual(['p:b1'])
    setActivePanel('t1')
    useAppStore.getState().updateBrowserActiveTabUrl(WS, 'b1', 'https://navigated.example')
    expect(c1.getState().mru).toEqual(['p:t1', 'p:b1'])
  })

  it('T-U-055 closePanel, a transfer removal and closing a browser panel drop their keys', () => {
    setActivePanel('b1')
    setActivePanel('e1')
    setActivePanel('t1')
    expect(c1.getState().mru).toEqual(['p:t1', 'p:e1', 'p:b1'])
    // Closing the browser tab removes its panel.
    useAppStore.getState().closePanel(WS, 'b1')
    expect(c1.getState().mru).toEqual(['p:t1', 'p:e1'])
    // Transfer to another window: the record leaves this window.
    removePanelFromWindow(WS, 'e1', 'editor', 'transfer')
    expect(c1.getState().mru).toEqual(['p:t1'])
    // Close.
    useAppStore.getState().closePanel(WS, 't1')
    expect(c1.getState().mru).toEqual([])
  })

  it('T-U-056 activating a panel on canvas B leaves canvas A\'s MRU unchanged', () => {
    setActivePanel('t1')
    setActivePanel('e2')
    expect(c1.getState().mru).toEqual(['p:t1'])
    expect(c2.getState().mru).toEqual(['p:e2'])
  })
})
