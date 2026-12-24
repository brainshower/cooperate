// Phase 13 REQ-019 — the commit: order, tab selection, browser tabs.
// Test Plan: canvas-keyboard-navigation §4.6.2
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), dispose: vi.fn(), setPendingTransfer: vi.fn(), entries: () => [], panelIdForPty: () => null, has: () => false, getEntry: vi.fn() },
}))
vi.mock('../../lib/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))

import type { SwitcherItem } from '../../lib/canvas/switcherItems'
import { getOrCreateCanvasStoreForPanel } from '../../stores/canvasStore'
import { getNodeDockStore, unregisterNodeDockStore } from '../../panels/nodeDockRegistry'
import { getActivePanelId } from '../../lib/activePanel'
import { commitEnvFor, commitToItem, type CommitEnv } from './commit'

function env(options: { dock?: boolean } = {}) {
  const calls: string[] = []
  const stacks: Record<string, number> = {}
  const e: CommitEnv = {
    canvas: {
      setNodeDockLayout: () => {},
      focusNode: (id) => calls.push(`focusNode:${id}`),
      touchItem: (key) => calls.push(`touch:${key}`),
      zoomToSelection: () => calls.push('zoom'),
    },
    dockStoreFor: () => (options.dock === false ? undefined : { getState: () => ({ zones: { center: { layout: null } }, setActiveTab: (stackId: string, index: number) => { stacks[stackId] = index; calls.push(`tab:${stackId}:${index}`) } }) as never }),
    setActivePanel: (id) => calls.push(`active:${id}`),
  }
  return { e, calls, stacks }
}

const panelItem = (panelId: string, nodeId: string, stackId: string, indexInStack: number): SwitcherItem =>
  ({ key: `p:${panelId}`, kind: 'panel', panelId, nodeId, stackId, indexInStack })
describe(commitToItem, () => {
  it('T-U-068 call order: focusNode, tab selection, setActivePanel, MRU touch, then the camera starts', () => {
    const { e, calls } = env()
    commitToItem(panelItem('b', 'n1', 's1', 1), e)
    expect(calls).toEqual(['focusNode:n1', 'tab:s1:1', 'active:b', 'touch:p:b', 'zoom'])
  })

  it('T-U-069 a background dock tab in a 3-tab window becomes activeIndex in the node\'s live DockStore; a split-pane item activates its stack', () => {
    const { e, stacks } = env()
    commitToItem(panelItem('c', 'n1', 's1', 2), e)
    expect(stacks).toEqual({ s1: 2 })
    commitToItem(panelItem('r', 'n2', 'right-pane', 0), e)
    expect(stacks).toEqual({ s1: 2, 'right-pane': 0 })
  })

  it('T-U-070 choosing a browser item activates and fronts its physical panel', () => {
    const { e, calls } = env()
    commitToItem(panelItem('browser-second', 'n3', 's3', 1), e)
    expect(calls).toEqual(['focusNode:n3', 'tab:s3:1', 'active:browser-second', 'touch:p:browser-second', 'zoom'])
  })

  it('T-U-071 committing the current item only runs the camera (the other steps are idempotent); a window without a dock store still commits', () => {
    const { e, calls } = env({ dock: false })
    commitToItem(panelItem('a', 'n1', 's1', 0), e)
    commitToItem(panelItem('a', 'n1', 's1', 0), e)
    expect(calls.filter((c) => c === 'zoom')).toHaveLength(2)
    expect(calls).not.toContain(expect.stringMatching(/^tab:/))
    expect(calls.slice(-1)).toEqual(['zoom'])
  })

  it('an unmounted three-tab window persists tab 2 before it remounts', () => {
    const canvas = getOrCreateCanvasStoreForPanel('commit-canvas')
    canvas.setState({ nodes: {
      n1: { id: 'n1', origin: { x: 6000, y: 0 }, size: { width: 400, height: 300 },
        zOrder: 1, dockLayout: { type: 'tabs', id: 's1', panelIds: ['a', 'b', 'c'], activeIndex: 2 } } as never,
    } })
    unregisterNodeDockStore('commit-canvas', 'n1')
    expect(getNodeDockStore('commit-canvas', 'n1')).toBeUndefined()
    const e = commitEnvFor('commit-canvas')!
    e.canvas = { ...e.canvas, zoomToSelection: () => {} }
    commitToItem(panelItem('b', 'n1', 's1', 1), e)
    expect(canvas.getState().nodes.n1.dockLayout).toMatchObject({ activeIndex: 1 })
    expect(getNodeDockStore('commit-canvas', 'n1')?.getState().zones.center.layout).toMatchObject({ activeIndex: 1 })
    expect(getActivePanelId()).toBe('b')
    unregisterNodeDockStore('commit-canvas', 'n1')
  })
})
