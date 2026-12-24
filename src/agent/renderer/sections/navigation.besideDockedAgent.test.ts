// @vitest-environment jsdom
// Navigation Consolidation, phase 5: Pi's "beside the agent" with the agent
// docked as a real tab (files, boards and maps), and the canvas case it must
// not break. Uses the real app, dock and canvas stores; only the file open
// itself is stubbed, to read the placement it was given.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DockLayoutNode, WorkspaceState } from '../../../shared/types'

vi.mock('../../../renderer/lib/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))
vi.mock('../../../renderer/lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { setPendingRestore: vi.fn(), dispose: vi.fn(), disposeWorkspace: vi.fn(), getEntry: vi.fn(), has: vi.fn(() => false) },
}))
vi.mock(import('../../../renderer/lib/fs/fileRouting'), async importOriginal => ({ ...await importOriginal<typeof import('../../../renderer/lib/fs/fileRouting')>(), openFileAsPanel: vi.fn(() => 'new-panel') }))

import { openFileAsPanel } from '../../../renderer/lib/fs/fileRouting'
import { useAppStore } from '../../../renderer/stores/appStore'
import { useWindowPanelStore } from '../../../renderer/stores/windowPanelStore'
import { getOrCreateWorkspaceDockStore } from '../../../renderer/lib/workspace/dockRegistry'
import { createCleanDockSnapshot } from '../../../renderer/stores/appStore/helpers'
import { getOrCreateCanvasStoreForPanel } from '../../../renderer/stores/canvasStore'
import { setActivePanel } from '../../../renderer/lib/activePanel'
import { PANEL_DEFINITIONS } from '../../../shared/panels'
import { openFile, performAction } from './navigation'

let n = 0
const panel = (id: string, type: string) => ({ id, type, title: id, isDirty: false })

/** A workspace with a canvas and the agent `lead` (not placed yet), selected. */
function setup() {
  n += 1
  const ws = `nav-gaps-${n}`, canvasId = `nav-canvas-${n}`
  useAppStore.setState({
    workspaces: [{ id: ws, name: ws, color: '', rootPath: `/tmp/${ws}`, panels: {
      [canvasId]: panel(canvasId, 'canvas'), lead: panel('lead', 'cateAgent'), other: panel('other', 'editor'),
    } }] as unknown as WorkspaceState[],
    selectedWorkspaceId: ws,
  })
  const dock = getOrCreateWorkspaceDockStore(ws)
  dock.getState().restoreSnapshot(createCleanDockSnapshot())
  dock.getState().dockPanel(canvasId, 'center')
  getOrCreateCanvasStoreForPanel(canvasId)
  const stackOf = (id: string) => { const l = dock.getState().getPanelLocation(id); return l?.type === 'dock' ? l.stackId : undefined }
  /** The agent docked as a real tab, split to the canvas's right. */
  const dockLead = () => { dock.getState().dockPanel('lead', 'center', { type: 'split', stackId: stackOf(canvasId)!, edge: 'right' }); return stackOf('lead')! }
  /** The agent as a node on the canvas. */
  const leadOnCanvas = () => getOrCreateCanvasStoreForPanel(canvasId).getState().addNode('lead', 'cateAgent', { x: 0, y: 0 }, { width: 400, height: 300 })
  const nodes = () => Object.keys(getOrCreateCanvasStoreForPanel(canvasId).getState().nodes).length
  const stacks = (node: DockLayoutNode | null | undefined): string[] => !node ? [] : node.type === 'tabs' ? [node.id] : node.children.flatMap(stacks)
  return { ws, canvasId, dock, stackOf, dockLead, leadOnCanvas, nodes, centerStacks: () => stacks(dock.getState().zones.center.layout) }
}
const context = (ws: string) => ({ workspaceId: ws, rootPath: `/tmp/${ws}`, agentPanelId: 'lead' })
const panelsOf = (ws: string) => Object.values(useAppStore.getState().workspaces.find(w => w.id === ws)!.panels)

beforeEach(() => {
  vi.mocked(openFileAsPanel).mockClear()
  useWindowPanelStore.setState({ panels: [] } as never)
  setActivePanel(null)
})

describe('openFile beside the agent', () => {
  it('the agent docked as a tab: a split to the right of its tab', async () => {
    const t = setup()
    const leadStack = t.dockLead()
    await openFile(t.ws, '/tmp/a.ts', 'lead')
    expect(openFileAsPanel).toHaveBeenCalledWith(t.ws, '/tmp/a.ts', undefined,
      expect.objectContaining({ target: 'dock', zone: 'center', stackId: leadStack, split: 'right' }))
  })

  it('the agent on the canvas: still the canvas placement next to its node (regression)', async () => {
    const t = setup()
    t.leadOnCanvas()
    await openFile(t.ws, '/tmp/a.ts', 'lead')
    expect(openFileAsPanel).toHaveBeenCalledWith(t.ws, '/tmp/a.ts', undefined, expect.objectContaining({
      target: 'canvas', placementGroupId: 'lead', size: PANEL_DEFINITIONS.editor.defaultSize,
    }))
  })

  it('the agent placed nowhere: the canvas placement, not a split', async () => {
    const t = setup()
    await openFile(t.ws, '/tmp/a.ts', 'lead')
    expect(vi.mocked(openFileAsPanel).mock.calls[0][3]).toMatchObject({ target: 'canvas', placementGroupId: 'lead' })
  })

  it('no agent: no placement (the default)', async () => {
    const t = setup()
    t.dockLead()
    await openFile(t.ws, '/tmp/a.ts', undefined)
    expect(openFileAsPanel).toHaveBeenCalledWith(t.ws, '/tmp/a.ts', undefined, undefined)
  })

  it('"Open as tab" wins over the agent\'s tab', async () => {
    const t = setup()
    t.dockLead()
    await openFile(t.ws, '/tmp/a.ts', 'lead', true)
    expect(openFileAsPanel).toHaveBeenCalledWith(t.ws, '/tmp/a.ts', undefined, { target: 'dock', zone: 'center' })
  })

  it('via performAction open-file, with the agent docked: the same split', async () => {
    const t = setup()
    const leadStack = t.dockLead()
    await expect(performAction({ kind: 'open-file', path: '/tmp/b.md' }, context(t.ws))).resolves.toBe(true)
    expect(vi.mocked(openFileAsPanel).mock.calls[0][3]).toMatchObject({ target: 'dock', stackId: leadStack, split: 'right' })
  })
})

describe.each([
  { kind: 'reopen-board' as const, type: 'kanban', field: 'boardId' as const, action: { kind: 'reopen-board' as const, boardId: 'board-1' } },
  { kind: 'reopen-map' as const, type: 'map', field: 'mapId' as const, action: { kind: 'reopen-map' as const, mapId: 'map-1' } },
])('performAction $kind beside the agent', ({ type, field, action }) => {
  const reopened = (ws: string) => panelsOf(ws).find(p => p.type === type)

  it('the agent docked as a tab: the window opens in a split beside its tab, and the canvas gains nothing', async () => {
    const t = setup()
    const leadStack = t.dockLead()
    const before = t.nodes()
    await expect(performAction(action, context(t.ws))).resolves.toBe(true)
    const created = reopened(t.ws)
    expect(created).toBeDefined()
    expect(created![field]).toBe(field === 'boardId' ? 'board-1' : 'map-1')
    const stack = t.stackOf(created!.id)
    expect(stack).toBeDefined()
    expect([leadStack, t.stackOf(t.canvasId)]).not.toContain(stack)
    expect(t.centerStacks()).toHaveLength(3)
    expect(t.nodes()).toBe(before)
  })

  it('the next item beside the same agent goes into that split as a tab', async () => {
    const t = setup()
    t.dockLead()
    await performAction(action, context(t.ws))
    const splitStack = t.stackOf(reopened(t.ws)!.id)
    await openFile(t.ws, '/tmp/c.ts', 'lead')
    expect(vi.mocked(openFileAsPanel).mock.calls.at(-1)![3]).toMatchObject({ target: 'dock', stackId: splitStack })
    expect(vi.mocked(openFileAsPanel).mock.calls.at(-1)![3]).not.toHaveProperty('split')
  })

  it('the agent on the canvas: the window lands on the canvas, not in a tab (regression)', async () => {
    const t = setup()
    t.leadOnCanvas()
    const before = t.nodes()
    await performAction(action, context(t.ws))
    const created = reopened(t.ws)
    expect(created).toBeDefined()
    expect(t.dock.getState().getPanelLocation(created!.id)?.type).not.toBe('dock')
    expect(t.nodes()).toBe(before + 1)
  })

  it('already open somewhere: revealed, nothing new created', async () => {
    const t = setup()
    t.dockLead()
    useWindowPanelStore.setState({ panels: [{ workspaceId: t.ws, panelId: 'remote', type, title: 'x', [field]: action.kind === 'reopen-board' ? 'board-1' : 'map-1' }] } as never)
    await expect(performAction(action, context(t.ws))).resolves.toBe(true)
    expect(reopened(t.ws)).toBeUndefined()
  })
})
