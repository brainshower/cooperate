// @vitest-environment jsdom
// Navigation Consolidation, phase 5, no-canvas placement:
// "Beside a chat in a tab" when the workspace also has a canvas, several
// background creates across two stacks, and switching into a workspace whose
// main area has no tab to focus.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DockLayoutNode, WorkspaceState } from '../../../shared/types'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))
vi.mock('../terminal/terminalRegistry', () => ({
  terminalRegistry: { setPendingRestore: vi.fn(), dispose: vi.fn(), disposeWorkspace: vi.fn(), getEntry: vi.fn(), has: vi.fn(() => false) },
}))

import { useAppStore } from '../../stores/appStore'
import { getOrCreateWorkspaceDockStore } from './dockRegistry'
import { createCleanDockSnapshot } from '../../stores/appStore/helpers'
import { getOrCreateCanvasStoreForPanel } from '../../stores/canvasStore'
import { getActivePanelId, setActivePanel } from '../activePanel'
import { getActiveCanvasPanelId, placementBesideTab, placementForBackgroundPanel } from './canvasAccess'
import { besideAgent } from '../../../agent/renderer/sections/navigation'

let n = 0
type Panel = { id: string; type: string; title: string; isDirty: boolean }
const editor = (id: string): Panel => ({ id, type: 'editor', title: id, isDirty: false })
const chat = (id: string): Panel => ({ id, type: 'cateAgent', title: id, isDirty: false })
const canvas = (id: string): Panel => ({ id, type: 'canvas', title: 'Canvas', isDirty: false })

/** Workspace A (with a canvas) and workspace B (panels given), B selected.
 *  Nothing is docked in B; each test lays B out itself. */
function setup(bPanels: Panel[]) {
  n += 1
  const a = `gws-a-${n}`, b = `gws-b-${n}`, canvasA = `gcanvas-a-${n}`
  useAppStore.setState({
    workspaces: [
      { id: a, name: a, color: '', rootPath: `/tmp/${a}`, panels: { [canvasA]: canvas(canvasA) } },
      { id: b, name: b, color: '', rootPath: `/tmp/${b}`, panels: Object.fromEntries(bPanels.map(p => [p.id, p])) },
    ] as unknown as WorkspaceState[],
    selectedWorkspaceId: b,
  })
  for (const ws of [a, b]) getOrCreateWorkspaceDockStore(ws).getState().restoreSnapshot(createCleanDockSnapshot())
  getOrCreateWorkspaceDockStore(a).getState().dockPanel(canvasA, 'center')
  getOrCreateCanvasStoreForPanel(canvasA)
  return { a, b, canvasA, dock: () => getOrCreateWorkspaceDockStore(b).getState() }
}

const stacks = (node: DockLayoutNode | null | undefined): Array<{ id: string; panelIds: string[]; activeIndex: number }> =>
  !node ? [] : node.type === 'tabs' ? [node] : node.children.flatMap(stacks)
const centerStacks = (t: ReturnType<typeof setup>) => stacks(t.dock().zones.center.layout)
const frontOf = (t: ReturnType<typeof setup>) => centerStacks(t).map(s => s.panelIds[s.activeIndex])
const stackOf = (t: ReturnType<typeof setup>, panelId: string) => {
  const loc = t.dock().getPanelLocation(panelId)
  return loc?.type === 'dock' ? loc.stackId : undefined
}
const nodeCount = (canvasId: string) => Object.keys(getOrCreateCanvasStoreForPanel(canvasId).getState().nodes).length

beforeEach(() => { setActivePanel(null) })

// -----------------------------------------------------------------------------
// A chat in a tab while the workspace ALSO has a canvas.
// -----------------------------------------------------------------------------

/** B has its own canvas (front of the main area) and a chat in a tab, split to
 *  the canvas's right. */
function withCanvasAndChat() {
  const canvasB = `gcanvas-b-${n + 1}`
  const t = setup([canvas(canvasB), chat('c1'), editor('e1')])
  t.dock().dockPanel(canvasB, 'center')
  getOrCreateCanvasStoreForPanel(canvasB)
  t.dock().dockPanel('c1', 'center', { type: 'split', stackId: stackOf(t, canvasB)!, edge: 'right' })
  return { ...t, canvasB }
}

describe('beside a chat in a tab, with a canvas in the workspace too', () => {
  it('placementBesideTab splits beside the chat\'s tab, and the canvas gains no node', () => {
    const t = withCanvasAndChat()
    setActivePanel(t.canvasB)
    const before = nodeCount(t.canvasB)
    const chatStack = stackOf(t, 'c1')!
    const placement = placementBesideTab(t.b, 'c1')!
    expect(placement).toMatchObject({ target: 'dock', zone: 'center', stackId: chatStack, split: 'right' })
    const id = useAppStore.getState().createEditor(t.b, undefined, undefined, placement)
    const stack = stackOf(t, id)
    expect(stack).toBeDefined()
    expect([chatStack, stackOf(t, t.canvasB)]).not.toContain(stack)
    expect(centerStacks(t)).toHaveLength(3)
    expect(nodeCount(t.canvasB)).toBe(before)
  })

  it('besideAgent with a workspace id gives the split beside the chat\'s tab, not the canvas', () => {
    const t = withCanvasAndChat()
    const placement = besideAgent('c1', 'editor', t.b)
    expect(placement).toMatchObject({ target: 'dock', stackId: stackOf(t, 'c1'), split: 'right' })
    const before = nodeCount(t.canvasB)
    const id = useAppStore.getState().createEditor(t.b, undefined, undefined, placement)
    expect(t.dock().getPanelLocation(id)?.type).toBe('dock')
    expect(nodeCount(t.canvasB)).toBe(before)
  })

  it('besideAgent without a workspace id still gives the canvas placement (it can\'t see the tab)', () => {
    withCanvasAndChat()
    expect(besideAgent('c1', 'editor')).toMatchObject({ target: 'canvas', placementGroupId: 'c1' })
  })

  it('placementForBackgroundPanel grouped with the chat: beside its tab, in the background; the canvas gains nothing', () => {
    const t = withCanvasAndChat()
    setActivePanel(t.canvasB)
    const before = nodeCount(t.canvasB)
    const placement = placementForBackgroundPanel(t.b, 'c1')
    expect(placement).toMatchObject({ target: 'dock', split: 'right', focus: false, stackId: stackOf(t, 'c1') })
    const id = useAppStore.getState().createEditor(t.b, undefined, undefined, placement)
    expect(t.dock().getPanelLocation(id)?.type).toBe('dock')
    expect(nodeCount(t.canvasB)).toBe(before)
    // In the background: the canvas and the chat stay in front of their
    // stacks, and focus stays on the canvas. (The new item is alone in its new
    // split, so it is that stack's front by necessity.)
    expect(frontOf(t)).toEqual([t.canvasB, 'c1', id])
    expect(getActivePanelId()).toBe(t.canvasB)
  })

  it('grouped with a panel that is on the canvas: the canvas placement, pinned to that canvas', () => {
    const t = withCanvasAndChat()
    getOrCreateCanvasStoreForPanel(t.canvasB).getState().addNode('e1', 'editor', { x: 0, y: 0 }, { width: 400, height: 300 })
    const placement = placementForBackgroundPanel(t.b, 'e1')
    expect(placement).toMatchObject({ target: 'canvas', focus: false, canvasPanelId: t.canvasB, placementGroupId: 'e1' })
  })

  it('grouped with an id nothing matches: the canvas placement, not a split', () => {
    const t = withCanvasAndChat()
    setActivePanel(t.canvasB)
    expect(placementForBackgroundPanel(t.b, 'nobody')).toMatchObject({ target: 'canvas', focus: false, canvasPanelId: t.canvasB })
  })
})

// -----------------------------------------------------------------------------
// Several background creates in a tabs-only workspace with two stacks.
// -----------------------------------------------------------------------------

/** Tabs only: stack 1 [e1], stack 2 [e2, e3] (split right), e3 in front of
 *  stack 2. */
function twoStacks() {
  const t = setup([editor('e1'), editor('e2'), editor('e3')])
  t.dock().dockPanel('e1', 'center')
  t.dock().dockPanel('e2', 'center', { type: 'split', stackId: stackOf(t, 'e1')!, edge: 'right' })
  t.dock().dockPanel('e3', 'center', { type: 'tab', stackId: stackOf(t, 'e2')! })
  return t
}

describe('several background creates across two stacks', () => {
  it('three in a row: none takes the front of any stack, and all land in the active panel\'s stack', () => {
    const t = twoStacks()
    setActivePanel('e2')
    const fronts = frontOf(t)
    const target = stackOf(t, 'e2')!
    const ids = [1, 2, 3].map(() => useAppStore.getState().createEditor(t.b, undefined, undefined, { target: 'auto', focus: false }))
    expect(ids.map(id => stackOf(t, id))).toEqual([target, target, target])
    expect(frontOf(t)).toEqual(fronts)
    expect(centerStacks(t)).toHaveLength(2)
    expect(getActivePanelId()).toBe('e2')
  })

  it('the active panel in the other stack: they land there instead', () => {
    const t = twoStacks()
    setActivePanel('e1')
    const fronts = frontOf(t)
    const ids = [1, 2, 3].map(() => useAppStore.getState().createEditor(t.b, undefined, undefined, { target: 'canvas', focus: false }))
    expect(ids.map(id => stackOf(t, id))).toEqual(Array(3).fill(stackOf(t, 'e1')))
    expect(frontOf(t)).toEqual(fronts)
  })

  it('host API placement (no group) three times: same, and no canvas is made', () => {
    const t = twoStacks()
    setActivePanel('e3')
    const fronts = frontOf(t)
    const ids = [1, 2, 3].map(() => useAppStore.getState().createEditor(t.b, undefined, undefined, placementForBackgroundPanel(t.b)))
    expect(ids.map(id => stackOf(t, id))).toEqual(Array(3).fill(stackOf(t, 'e3')))
    expect(frontOf(t)).toEqual(fronts)
    const panels = Object.values(useAppStore.getState().workspaces.find(w => w.id === t.b)!.panels)
    expect(panels.filter(p => p.type === 'canvas')).toHaveLength(0)
  })

  it('nothing active: they still go in the background, as tabs in the main area', () => {
    const t = twoStacks()
    const fronts = frontOf(t)
    const ids = [1, 2, 3].map(() => useAppStore.getState().createEditor(t.b, undefined, undefined, { target: 'auto', focus: false }))
    for (const id of ids) expect(t.dock().getPanelLocation(id)).toMatchObject({ type: 'dock', zone: 'center' })
    expect(frontOf(t)).toEqual(fronts)
  })

  it('the active panel is in a side zone: they go to the main area, in the background', () => {
    const t = twoStacks()
    useAppStore.setState(s => ({ workspaces: s.workspaces.map(w => w.id === t.b ? { ...w, panels: { ...w.panels, side: editor('side') } } as unknown as WorkspaceState : w) }))
    t.dock().dockPanel('side', 'left')
    setActivePanel('side')
    const fronts = frontOf(t)
    const ids = [1, 2, 3].map(() => useAppStore.getState().createEditor(t.b, undefined, undefined, { target: 'auto', focus: false }))
    for (const id of ids) expect(t.dock().getPanelLocation(id)).toMatchObject({ type: 'dock', zone: 'center' })
    expect(frontOf(t)).toEqual(fronts)
  })
})

// -----------------------------------------------------------------------------
// selectWorkspace: no front tab in the main area; and the canvas regression.
// -----------------------------------------------------------------------------

describe('selectWorkspace and focus', () => {
  it('into a tabs-only workspace with no tab in its main area: focus is left alone, nothing throws', async () => {
    const t = setup([editor('side')])
    t.dock().dockPanel('side', 'left')
    useAppStore.setState({ selectedWorkspaceId: t.a })
    setActivePanel('elsewhere')
    await expect(useAppStore.getState().selectWorkspace(t.b)).resolves.toBeUndefined()
    expect(useAppStore.getState().selectedWorkspaceId).toBe(t.b)
    expect(getActivePanelId()).toBe('elsewhere')
    // The other workspace's canvas never counts as this one's.
    expect(getActiveCanvasPanelId()).not.toBe(t.canvasA)
    // The main area was empty, so ensureCenterCanvas gave it one canvas; the
    // side tab is untouched.
    const panels = Object.values(useAppStore.getState().workspaces.find(w => w.id === t.b)!.panels)
    expect(panels.filter(p => p.type === 'canvas')).toHaveLength(1)
    expect(t.dock().getPanelLocation('side')).toMatchObject({ type: 'dock', zone: 'left' })
  })

  it('into a workspace with a canvas: focus points at that canvas', async () => {
    const canvasB = `gcanvas-b-${n + 1}`
    const t = setup([canvas(canvasB), editor('e1')])
    t.dock().dockPanel('e1', 'center')
    t.dock().dockPanel(canvasB, 'center', { type: 'tab', stackId: stackOf(t, 'e1')! })
    getOrCreateCanvasStoreForPanel(canvasB)
    useAppStore.setState({ selectedWorkspaceId: t.a })
    setActivePanel(t.canvasA)
    await useAppStore.getState().selectWorkspace(t.b)
    expect(getActivePanelId()).toBe(canvasB)
    expect(getActiveCanvasPanelId()).toBe(canvasB)
  })

  it('into a workspace with a canvas whose front tab is an editor: still the canvas, not the tab', async () => {
    const canvasB = `gcanvas-b-${n + 1}`
    const t = setup([canvas(canvasB), editor('e1')])
    t.dock().dockPanel(canvasB, 'center')
    t.dock().dockPanel('e1', 'center', { type: 'tab', stackId: stackOf(t, canvasB)! })
    getOrCreateCanvasStoreForPanel(canvasB)
    expect(frontOf(t)).toEqual(['e1'])
    useAppStore.setState({ selectedWorkspaceId: t.a })
    await useAppStore.getState().selectWorkspace(t.b)
    expect(getActivePanelId()).toBe(canvasB)
  })
})
