// Phase 13 REQ-015 / REQ-016 — switcher items and their order.
// Test Plan: canvas-keyboard-navigation §4.5.1, canvas-keyboard-navigation §4.5.2
import { describe, expect, it } from 'vitest'
import type { CanvasNodeState, DockLayoutNode, PanelState } from '../../../shared/types'
import { buildSwitcherItems } from './switcherItems'

const panel = (id: string, type: PanelState['type'], extra: Partial<PanelState> = {}): PanelState =>
  ({ id, type, title: id, isDirty: false, ...extra }) as PanelState
const stack = (id: string, panelIds: string[], activeIndex = 0): DockLayoutNode => ({ type: 'tabs', id, panelIds, activeIndex })
const split = (id: string, children: DockLayoutNode[]): DockLayoutNode =>
  ({ type: 'split', id, direction: 'horizontal', children, ratios: children.map(() => 1 / children.length) }) as DockLayoutNode
const node = (id: string, zOrder: number, dockLayout: DockLayoutNode | null): CanvasNodeState =>
  ({ id, origin: { x: 0, y: 0 }, size: { width: 100, height: 100 }, zOrder, creationIndex: zOrder, dockLayout }) as CanvasNodeState

describe(buildSwitcherItems, () => {
  it('T-U-047 T-U-012 each panel in a stack, split or browser window gives one item', () => {
    const panels = {
      a: panel('a', 'editor'), b: panel('b', 'editor'), c: panel('c', 'terminal'),
      l: panel('l', 'editor'), r: panel('r', 'terminal'),
      web: panel('web', 'browser', { tabs: [{ id: 't1', url: 'https://a', title: '' }, { id: 't2', url: 'https://b', title: '' }, { id: 't3', url: 'https://c', title: '' }, { id: 't4', url: 'https://d', title: '' }], activeTabId: 't2' }),
      bare: panel('bare', 'browser'),
    }
    const layouts: Record<string, DockLayoutNode> = {
      n1: stack('s1', ['a', 'b', 'c'], 1),
      n2: split('sp', [stack('sl', ['l']), stack('sr', ['r'])]),
      n3: stack('s3', ['web']),
      n4: stack('s4', ['bare']),
    }
    const items = buildSwitcherItems({
      nodes: { n1: node('n1', 4, null), n2: node('n2', 3, null), n3: node('n3', 2, null), n4: node('n4', 1, null) },
      liveLayout: (id) => layouts[id],
      panels,
      mru: [],
    })
    const forNode = (id: string) => items.filter((item) => item.nodeId === id)
    expect(forNode('n1').map((i) => i.key)).toStrictEqual(['p:a', 'p:b', 'p:c'])
    expect(forNode('n1').map((i) => i.indexInStack)).toStrictEqual([0, 1, 2])
    expect(forNode('n1').every((i) => i.stackId === 's1')).toBe(true)
    expect(forNode('n2').map((i) => [i.key, i.stackId])).toStrictEqual([['p:l', 'sl'], ['p:r', 'sr']])
    expect(forNode('n3').map((i) => i.key)).toStrictEqual(['p:web'])
    expect(forNode('n4').map((i) => [i.key, i.kind])).toStrictEqual([['p:bare', 'panel']])
    expect(items).toHaveLength(7)
  })

  it('T-U-048 outline and contextReadout panels give no items; panels not on this canvas give no items', () => {
    const panels = {
      e: panel('e', 'editor'), o: panel('o', 'outline', { sourceEditorPanelId: 'e' }), r: panel('r', 'contextReadout'),
      elsewhere: panel('elsewhere', 'terminal'),
    }
    const items = buildSwitcherItems({
      nodes: { n1: node('n1', 2, null), n2: node('n2', 1, null) },
      liveLayout: (id) => (id === 'n1' ? stack('s1', ['e', 'o']) : stack('s2', ['r'])),
      panels,
      mru: ['p:elsewhere', 'p:o'],
    })
    expect(items.map((i) => i.key)).toStrictEqual(['p:e'])
  })

  it('T-U-049 the liveLayout callback wins over node.dockLayout: a tab only in the live layout is listed', () => {
    const panels = { a: panel('a', 'editor'), b: panel('b', 'editor') }
    const items = buildSwitcherItems({
      nodes: { n1: node('n1', 1, stack('s1', ['a'])) },
      liveLayout: () => stack('s1', ['a', 'b']),
      panels,
      mru: [],
    })
    expect(items.map((i) => i.key)).toStrictEqual(['p:a', 'p:b'])
  })

  it('T-U-050 item keys are stable by panel ID across rebuilds', () => {
    const panels = { a: panel('a', 'editor'), web: panel('web', 'browser', { tabs: [{ id: 'x', url: 'https://x', title: '' }], activeTabId: 'x' }) }
    const input = { nodes: { n1: node('n1', 1, null) }, liveLayout: () => stack('s1', ['a', 'web']), panels, mru: [] }
    const first = buildSwitcherItems(input).map((i) => i.key)
    const second = buildSwitcherItems({ ...input, mru: ['b:web:x'] }).map((i) => i.key)
    expect(first).toStrictEqual(['p:a', 'p:web'])
    expect(second.sort()).toStrictEqual([...first].sort())
  })

  it('T-U-051 ordering: MRU keys first in MRU order, then unvisited by zOrder descending, then depth-first strip order', () => {
    const panels = {
      a: panel('a', 'editor'), b: panel('b', 'editor'),
      l: panel('l', 'editor'), r1: panel('r1', 'terminal'), r2: panel('r2', 'terminal'),
      web: panel('web', 'browser', { tabs: [{ id: 't1', url: 'https://a', title: '' }, { id: 't2', url: 'https://b', title: '' }], activeTabId: 't1' }),
    }
    const layouts: Record<string, DockLayoutNode> = {
      low: stack('s1', ['a', 'b']),
      top: split('sp', [stack('sl', ['l']), stack('sr', ['r1', 'r2'])]),
      mid: stack('s3', ['web']),
    }
    const items = buildSwitcherItems({
      nodes: { low: node('low', 1, null), top: node('top', 9, null), mid: node('mid', 5, null) },
      liveLayout: (id) => layouts[id],
      panels,
      // r2 visited most recently, then the browser panel, then a; a ghost key is ignored.
      mru: ['p:r2', 'p:web', 'ghost', 'p:a'],
    })
    expect(items.map((i) => i.key)).toStrictEqual([
      'p:r2', 'p:web', 'p:a',
      // unvisited: top (z 9) depth-first: l, r1; then low (z 1): b
      'p:l', 'p:r1', 'p:b',
    ])
  })
})
