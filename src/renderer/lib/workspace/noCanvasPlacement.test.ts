// @vitest-environment jsdom
// Navigation Consolidation, phase 5: where windows go when a workspace has no
// canvas.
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
import { centerFrontTab, getActiveCanvasPanelId, placementBesideTab, placementForActivePanel, placementForBackgroundPanel } from './canvasAccess'

let n = 0
const editor = (id: string) => ({ id, type: 'editor', title: id, isDirty: false })
const chat = (id: string) => ({ id, type: 'cateAgent', title: id, isDirty: false })

/** A tabs-only workspace B (with the given tabs in one center stack) next to a
 *  workspace A that has a canvas. B is selected. */
function setup(tabs: Array<ReturnType<typeof editor>> = [editor('e1')]) {
  n += 1
  const a = `ws-a-${n}`, b = `ws-b-${n}`, canvasA = `canvas-a-${n}`
  useAppStore.setState({
    workspaces: [
      { id: a, name: a, color: '', rootPath: `/tmp/${a}`, panels: { [canvasA]: { id: canvasA, type: 'canvas', title: 'Canvas', isDirty: false } } },
      { id: b, name: b, color: '', rootPath: `/tmp/${b}`, panels: Object.fromEntries(tabs.map(tab => [tab.id, tab])) },
    ] as unknown as WorkspaceState[],
    selectedWorkspaceId: b,
  })
  for (const ws of [a, b]) getOrCreateWorkspaceDockStore(ws).getState().restoreSnapshot(createCleanDockSnapshot())
  getOrCreateWorkspaceDockStore(a).getState().dockPanel(canvasA, 'center')
  for (const tab of tabs) getOrCreateWorkspaceDockStore(b).getState().dockPanel(tab.id, 'center')
  getOrCreateCanvasStoreForPanel(canvasA)
  return { a, b, canvasA, dock: () => getOrCreateWorkspaceDockStore(b).getState() }
}

const stacks = (node: DockLayoutNode | null | undefined): Array<{ id: string; panelIds: string[]; activeIndex: number }> =>
  !node ? [] : node.type === 'tabs' ? [node] : node.children.flatMap(stacks)
const frontOf = (dock: ReturnType<ReturnType<typeof setup>['dock']>) => stacks(dock.zones.center.layout).map(s => s.panelIds[s.activeIndex])
const canvasNodeCount = (canvasId: string) => Object.keys(getOrCreateCanvasStoreForPanel(canvasId).getState().nodes).length

beforeEach(() => { setActivePanel(null) })

describe('the active canvas is never another workspace\'s', () => {
  it('a canvas left active from the previous workspace is ignored', () => {
    const t = setup()
    setActivePanel(t.canvasA)
    expect(getActiveCanvasPanelId()).toBeNull()
    expect(placementForActivePanel()).toBeUndefined()
  })

  it('a stale pin to the other workspace\'s canvas lands as a tab here, and that canvas gains nothing', () => {
    const t = setup()
    const before = canvasNodeCount(t.canvasA)
    const id = useAppStore.getState().createEditor(t.b, undefined, undefined, { target: 'canvas', canvasPanelId: t.canvasA })
    expect(t.dock().getPanelLocation(id)?.type).toBe('dock')
    expect(canvasNodeCount(t.canvasA)).toBe(before)
  })

  it('switching into a tabs-only workspace points focus at its front tab', async () => {
    const t = setup([editor('e1'), editor('e2')])
    useAppStore.setState({ selectedWorkspaceId: t.a })
    setActivePanel(t.canvasA)
    await useAppStore.getState().selectWorkspace(t.b)
    expect(getActivePanelId()).toBe(centerFrontTab(t.b))
    expect(getActivePanelId()).toBe('e2')
    expect(placementForActivePanel()).toMatchObject({ target: 'dock', zone: 'center' })
  })
})

describe('creates with no canvas', () => {
  it('an ordinary create adds a tab in the active stack and brings it to the front', () => {
    const t = setup()
    setActivePanel('e1')
    const id = useAppStore.getState().createEditor(t.b)
    expect(t.dock().getPanelLocation(id)).toMatchObject({ type: 'dock', zone: 'center' })
    expect(frontOf(t.dock())).toEqual([id])
  })

  it('a background create (focus: false) adds a tab and leaves the front tab alone', () => {
    const t = setup()
    setActivePanel('e1')
    const id = useAppStore.getState().createEditor(t.b, undefined, undefined, { target: 'auto', focus: false })
    expect(t.dock().getPanelLocation(id)?.type).toBe('dock')
    expect(frontOf(t.dock())).toEqual(['e1'])
  })

  it('host API placement with no canvas and no group: a background tab, never another workspace\'s canvas', () => {
    const t = setup()
    setActivePanel(t.canvasA)
    const placement = placementForBackgroundPanel(t.b)
    expect(placement).toMatchObject({ target: 'canvas', focus: false })
    expect('canvasPanelId' in placement ? placement.canvasPanelId : undefined).toBeUndefined()
    const id = useAppStore.getState().createEditor(t.b, undefined, undefined, placement)
    expect(t.dock().getPanelLocation(id)?.type).toBe('dock')
    expect(frontOf(t.dock())).toEqual(['e1'])
  })

  it('a stale stack id falls back to the zone', () => {
    const t = setup()
    const id = useAppStore.getState().createEditor(t.b, undefined, undefined, { target: 'dock', zone: 'center', stackId: 'gone' })
    expect(t.dock().getPanelLocation(id)?.type).toBe('dock')
  })
})

describe('beside a chat that is a tab', () => {
  it('the first item splits to the right of the chat; the second goes into that split as a tab', () => {
    const t = setup([chat('c1')])
    const first = useAppStore.getState().createEditor(t.b, undefined, undefined, placementBesideTab(t.b, 'c1')!)
    const chatStack = t.dock().getPanelLocation('c1')
    const firstStack = t.dock().getPanelLocation(first)
    expect(firstStack?.type).toBe('dock')
    expect(firstStack && chatStack && firstStack.type === 'dock' && chatStack.type === 'dock' && firstStack.stackId !== chatStack.stackId).toBe(true)
    const layout = t.dock().zones.center.layout
    expect(layout?.type).toBe('split')
    const second = useAppStore.getState().createEditor(t.b, undefined, undefined, placementBesideTab(t.b, 'c1')!)
    expect(t.dock().getPanelLocation(second)).toMatchObject({ type: 'dock', stackId: (firstStack as { stackId: string }).stackId })
    expect(stacks(t.dock().zones.center.layout)).toHaveLength(2)
  })

  it('a split that was closed is made again', () => {
    const t = setup([chat('c1')])
    const first = useAppStore.getState().createEditor(t.b, undefined, undefined, placementBesideTab(t.b, 'c1')!)
    t.dock().undockPanel(first)
    expect(stacks(t.dock().zones.center.layout)).toHaveLength(1)
    const again = useAppStore.getState().createEditor(t.b, undefined, undefined, placementBesideTab(t.b, 'c1')!)
    expect(stacks(t.dock().zones.center.layout)).toHaveLength(2)
    expect(t.dock().getPanelLocation(again)).not.toMatchObject({ stackId: (t.dock().getPanelLocation('c1') as { stackId: string }).stackId })
  })

  it('the chat moved to another stack: the next item splits beside its new stack, not the old split', () => {
    const t = setup([chat('c1'), editor('e1')])
    const first = useAppStore.getState().createEditor(t.b, undefined, undefined, placementBesideTab(t.b, 'c1')!)
    const oldSplit = (t.dock().getPanelLocation(first) as { stackId: string }).stackId
    const home = (t.dock().getPanelLocation('e1') as { stackId: string }).stackId
    // Drag the chat's tab into a new stack below its old one.
    t.dock().undockPanel('c1')
    t.dock().dockPanel('c1', 'center', { type: 'split', stackId: home, edge: 'bottom' })
    const chatStack = (t.dock().getPanelLocation('c1') as { stackId: string }).stackId
    expect([home, oldSplit]).not.toContain(chatStack)
    const next = useAppStore.getState().createEditor(t.b, undefined, undefined, placementBesideTab(t.b, 'c1')!)
    const nextStack = (t.dock().getPanelLocation(next) as { stackId: string }).stackId
    expect([oldSplit, chatStack, home]).not.toContain(nextStack)
    expect(stacks(t.dock().zones.center.layout)).toHaveLength(4)
  })

  it('host API creates grouped with a chat in a tab go beside it, in the background', () => {
    const t = setup([chat('c1'), editor('e1')])
    setActivePanel('e1')
    const placement = placementForBackgroundPanel(t.b, 'c1')
    expect(placement).toMatchObject({ target: 'dock', split: 'right', focus: false })
    useAppStore.getState().createEditor(t.b, undefined, undefined, placement)
    expect(stacks(t.dock().zones.center.layout)).toHaveLength(2)
    expect(frontOf(t.dock())[0]).toBe('e1')
  })

  it('a chat that is not a tab gets no tab placement', () => {
    const t = setup()
    expect(placementBesideTab(t.b, 'not-docked')).toBeNull()
  })
})
