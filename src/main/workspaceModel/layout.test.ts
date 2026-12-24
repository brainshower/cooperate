// Workspace layout — windowless panel placement
// Test Plans: sections-and-arranging-execution §4.3, agent-ui-redesign §4.7.2
import { expect, test } from 'vitest'
import { createCanvasStore } from '../../renderer/stores/canvasStore'
import { placePanel } from './layout'

test('T-I-001 headless and renderer opens keep a maximized window’s restore area clear', () => {
  let counter = 0
  const newId = () => String(++counter)
  const fallback = { name: 'workspace', canvasTitle: 'canvas' }
  const base = placePanel(null, { panelId: 'one', title: 'one', type: 'editor' }, fallback, newId)
  const canvas = Object.values(base.canvases!)[0]
  const first = Object.values(canvas.canvasNodes)[0]
  const reserved = { x: 1200, y: 200 }
  first.preMaximizeOrigin = reserved
  first.preMaximizeSize = { width: 600, height: 400 }
  const opened = placePanel(base, { panelId: 'two', title: 'two', type: 'editor' }, fallback, newId)
  const added = Object.values(opened.canvases![canvas.id].canvasNodes).find(n => n.id !== first.id)!
  expect(added.origin.x).toBeGreaterThanOrEqual(1800)
  const store = createCanvasStore()
  store.getState().loadWorkspaceCanvas(canvas.canvasNodes, { x: 0, y: 0 }, 1)
  const id = store.getState().addNode('two', 'editor', reserved, { width: 600, height: 400 }, true)
  store.getState().toggleMaximize(first.id, { width: 1000, height: 700 }, 'restore')
  const { nodes } = store.getState()
  expect(nodes[first.id].origin).toStrictEqual(reserved)
  const at = nodes[id].origin
  expect(Math.abs(at.x - reserved.x) >= 600 || Math.abs(at.y - reserved.y) >= 400).toBe(true)
})

test('T-I-001 the same occupied start gives the same clear result every time, headless and in the renderer, and an undocked window lands clear', () => {
  const fallback = { name: 'workspace', canvasTitle: 'canvas' }
  const headless = () => {
    let counter = 0
    const newId = () => String(++counter)
    let ws = placePanel(null, { panelId: 'one', title: 'one', type: 'editor' }, fallback, newId)
    ws = placePanel(ws, { panelId: 'two', title: 'two', type: 'editor' }, fallback, newId)
    ws = placePanel(ws, { panelId: 'three', title: 'three', type: 'editor' }, fallback, newId)
    const nodes = Object.values(Object.values(ws.canvases!)[0].canvasNodes)
    return nodes.map(n => ({ origin: n.origin, size: n.size }))
  }
  const first = headless()
  expect(headless()).toStrictEqual(first)
  const apart = (a: { origin: { x: number; y: number }; size: { width: number; height: number } }, b: typeof a) =>
    a.origin.x + a.size.width <= b.origin.x || b.origin.x + b.size.width <= a.origin.x ||
    a.origin.y + a.size.height <= b.origin.y || b.origin.y + b.size.height <= a.origin.y
  first.forEach((a, i) => first.slice(i + 1).forEach(b => expect(apart(a, b)).toBe(true)))

  // The renderer, asked for the exact origin of an existing window, moves the new one clear
  // and lands in the same place from the same start.
  const size = { width: 600, height: 400 }
  const renderer = () => {
    const store = createCanvasStore()
    const s = store.getState()
    const host = s.addNode('host', 'editor', { x: 100, y: 100 }, size, true)
    // Undock: the second tab of `host` is dropped on the canvas at the host's own origin.
    const undocked = s.addNode('tab', 'editor', { x: 100, y: 100 }, size, true)
    const { nodes } = store.getState()
    return { host: nodes[host], undocked: nodes[undocked] }
  }
  const one = renderer(), two = renderer()
  expect(two.undocked.origin).toStrictEqual(one.undocked.origin)
  expect(one.host.origin).toStrictEqual({ x: 100, y: 100 })
  expect(apart(one.host, one.undocked)).toBe(true)
})

// Requirement: REQ-034: When a quick chat opens a terminal, the saved layout shall place it on its source canvas.
test('T-I-26.2.21 a windowless terminal is placed next to its origin on a secondary canvas', () => {
  let counter = 0
  const newId = () => String(++counter)
  const fallback = { name: 'workspace', canvasTitle: 'canvas' }
  const base = placePanel(null, { panelId: 'note', title: 'Note', type: 'editor' }, fallback, newId)
  const primary = Object.values(base.canvases!)[0]
  const source = Object.values(primary.canvasNodes)[0]
  base.canvases!.secondary = { ...primary, id: 'secondary', canvasNodes: { [source.id]: source } }
  primary.canvasNodes = {}

  const opened = placePanel(base, { panelId: 'build', title: 'Build', type: 'terminal' }, fallback, newId, 'note')
  expect(Object.values(opened.canvases!.secondary.canvasNodes)).toContainEqual(expect.objectContaining({
    origin: { x: source.origin.x + source.size.width + 40, y: source.origin.y },
    dockLayout: expect.objectContaining({ panelIds: ['build'] }),
  }))
})

// Requirement: REQ-034: When a quick chat creates a terminal beside a tab, the saved layout shall keep the selected tab.
test('T-I-26.2.22 a windowless terminal opens beside its docked origin without selecting it', () => {
  let counter = 0
  const newId = () => String(++counter)
  const fallback = { name: 'workspace', canvasTitle: 'canvas' }
  const base = placePanel(null, { panelId: 'note', title: 'Note', type: 'editor' }, fallback, newId)
  base.canvases = {}
  base.dockState!.zones.center.layout = { type: 'tabs', id: 'deck', panelIds: ['note', 'existing'], activeIndex: 1 }

  const opened = placePanel(base, { panelId: 'build', title: 'Build', type: 'terminal' }, fallback, newId, 'note')
  expect(opened.canvases).toStrictEqual({})
  expect(opened.dockState!.zones.center.layout).toStrictEqual({
    type: 'tabs', id: 'deck', panelIds: ['note', 'build', 'existing'], activeIndex: 2,
  })
})
