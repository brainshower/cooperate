// Navigation Consolidation, phase 5: dragging the last canvas out into
// its own window. Drives the real useDragOp → runtime → commitDrop → its
// onRemovedFromCanvas path with a canvas tab in the workspace's real dock
// store. Only window.electronAPI is stubbed (setup.ts): the new window's id.
import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), setPendingRestore: vi.fn(), dispose: vi.fn(), disposeWorkspace: vi.fn(), getEntry: vi.fn(), has: vi.fn(() => false) },
}))
vi.mock('../lib/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))

import { useDragOp, __flushPendingDragMoveForTest, type DragOpSourceSpec } from './useDragOp'
import { useDragStore } from './store'
import { INITIAL_DRAG_STATE } from './types'
import { getDefaultSession } from './session'
import { useAppStore } from '../stores/appStore'
import { getOrCreateWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { createCleanDockSnapshot } from '../stores/appStore/helpers'
import { getOrCreateCanvasStoreForPanel } from '../stores/canvasStore'
import type { DockLayoutNode, PanelState, WorkspaceState } from '../../shared/types'

let n = 0
let root: Root | null = null
let host: HTMLDivElement | null = null

afterEach(() => {
  if (root) act(() => root!.unmount())
  host?.remove()
  root = null; host = null
  document.body.classList.remove('canvas-interacting', 'canvas-dragging')
})

const panel = (id: string, type: string): PanelState =>
  ({ id, type, title: id, isDirty: false, owner: null, creatorActorId: 'human:process' }) as PanelState

/** A workspace whose main area holds its only canvas, plus `others` as tabs in
 *  the same stack. */
function setup(others: string[]) {
  n += 1
  const ws = `drag-gaps-${n}`, canvasId = `drag-canvas-${n}`
  useAppStore.setState({
    workspaces: [{ id: ws, name: ws, color: '', rootPath: `/tmp/${ws}`, panels: {
      [canvasId]: panel(canvasId, 'canvas'), ...Object.fromEntries(others.map(id => [id, panel(id, 'editor')])),
    } }] as unknown as WorkspaceState[],
    selectedWorkspaceId: ws,
  })
  const dock = getOrCreateWorkspaceDockStore(ws)
  dock.getState().restoreSnapshot(createCleanDockSnapshot())
  dock.getState().dockPanel(canvasId, 'center')
  getOrCreateCanvasStoreForPanel(canvasId)
  for (const id of others) dock.getState().dockPanel(id, 'center')
  const loc = dock.getState().getPanelLocation(canvasId)
  const stackId = loc?.type === 'dock' ? loc.stackId : ''
  return { ws, canvasId, dock, stackId }
}

function CanvasTab({ spec }: { spec: DragOpSourceSpec }) {
  const { handleDragStart } = useDragOp({ workspaceId: undefined })
  return <div data-tab-panel-id={spec.panelId} onMouseDown={(e) => handleDragStart(e, spec)} />
}

function fire(type: 'mousemove' | 'mouseup', x: number, y: number) {
  act(() => {
    window.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, screenX: x, screenY: y, bubbles: true }))
    if (type === 'mousemove') __flushPendingDragMoveForTest()
  })
}

/** Drag the canvas's tab past the window's right edge and let go there. */
async function dragCanvasOut(t: ReturnType<typeof setup>, windowId: number | null = 42) {
  getDefaultSession().resetDispatch()
  useDragStore.getState().applyDragState(INITIAL_DRAG_STATE)
  const api = window.electronAPI as unknown as { crossWindowDragResolve: ReturnType<typeof vi.fn>; dragDetach: ReturnType<typeof vi.fn> }
  api.crossWindowDragResolve.mockResolvedValueOnce({ claimed: false })
  api.dragDetach.mockResolvedValueOnce(windowId)
  const spec: DragOpSourceSpec = {
    kind: 'dock-tab', dockStoreApi: t.dock, zone: 'center', stackId: t.stackId,
    panelId: t.canvasId, panelType: 'canvas', panelTitle: 'Canvas', panel: panel(t.canvasId, 'canvas'),
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(<CanvasTab spec={spec} />))
  const el = host.querySelector<HTMLElement>('[data-tab-panel-id]')!
  act(() => { el.dispatchEvent(new MouseEvent('mousedown', { clientX: 100, clientY: 100, screenX: 100, screenY: 100, button: 0, bubbles: true })) })
  fire('mousemove', 106, 106)
  fire('mousemove', 300, 300)
  fire('mousemove', 2000, 400) // past jsdom's 1024px-wide window
  fire('mouseup', 2000, 400)
  for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve() })
  return api
}

const panelsOf = (ws: string) => Object.values(useAppStore.getState().workspaces.find(w => w.id === ws)?.panels ?? {})
const canvases = (ws: string) => panelsOf(ws).filter(p => p.type === 'canvas')
const centerIds = (t: ReturnType<typeof setup>) => {
  const walk = (node: DockLayoutNode | null | undefined): string[] => !node ? [] : node.type === 'tabs' ? node.panelIds : node.children.flatMap(walk)
  return walk(t.dock.getState().zones.center.layout)
}

describe('dragging the last canvas out into its own window', () => {
  it('tabs left behind: no canvas is added; the workspace is tabs only', async () => {
    const t = setup(['e1', 'e2'])
    const api = await dragCanvasOut(t)
    expect(api.dragDetach).toHaveBeenCalled()
    expect(canvases(t.ws)).toHaveLength(0)
    expect(centerIds(t).sort()).toStrictEqual(['e1', 'e2'])
    expect(panelsOf(t.ws).map(p => p.id).sort()).toStrictEqual(['e1', 'e2'])
  })

  it('nothing left behind: exactly one new canvas is added to the main area', async () => {
    const t = setup([])
    const api = await dragCanvasOut(t)
    expect(api.dragDetach).toHaveBeenCalled()
    const left = canvases(t.ws)
    expect(left).toHaveLength(1)
    expect(left[0].id).not.toBe(t.canvasId)
    expect(centerIds(t)).toStrictEqual([left[0].id])
  })

  it('the new window is refused: the canvas stays put and nothing is added', async () => {
    const t = setup(['e1'])
    await dragCanvasOut(t, null)
    expect(canvases(t.ws).map(p => p.id)).toStrictEqual([t.canvasId])
    expect(centerIds(t)).toContain(t.canvasId)
  })
})
