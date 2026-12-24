// @vitest-environment jsdom
// ensureCenterCanvas: a main area holding only tabs is a normal state, so a
// canvas is added only when the center zone is completely empty.
import { describe, it, expect, vi } from 'vitest'
import type { WorkspaceState } from '../../../shared/types'

vi.mock('../../lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))
vi.mock('../../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: {
    setPendingRestore: vi.fn(), dispose: vi.fn(), disposeWorkspace: vi.fn(), getEntry: vi.fn(), has: vi.fn(() => false),
  },
}))

import { useAppStore } from '../appStore'
import { getOrCreateWorkspaceDockStore } from '../../lib/workspace/dockRegistry'
import { createCleanDockSnapshot } from './helpers'

let n = 0
function freshWorkspace(panels: WorkspaceState['panels'] = {}): string {
  const id = `ecc-${++n}`
  useAppStore.setState({
    workspaces: [{ id, name: id, color: '', rootPath: `/tmp/${id}`, panels } as WorkspaceState],
    selectedWorkspaceId: id,
  })
  getOrCreateWorkspaceDockStore(id).getState().restoreSnapshot(createCleanDockSnapshot())
  return id
}
const panelsOf = (id: string) => Object.values(useAppStore.getState().workspaces.find(w => w.id === id)!.panels)
const canvasCount = (id: string) => panelsOf(id).filter(p => p.type === 'canvas').length
const editor = (id: string) => ({ [id]: { id, type: 'editor', title: 'a.ts', isDirty: false } }) as WorkspaceState['panels']

describe('ensureCenterCanvas', () => {
  it('adds no canvas when the main area holds only tabs', () => {
    const ws = freshWorkspace(editor('e1'))
    getOrCreateWorkspaceDockStore(ws).getState().dockPanel('e1', 'center')
    useAppStore.getState().ensureCenterCanvas(ws)
    expect(canvasCount(ws)).toBe(0)
    expect(panelsOf(ws).map(p => p.id)).toStrictEqual(['e1'])
  })

  it('adds exactly one canvas when the main area is empty', () => {
    const ws = freshWorkspace()
    useAppStore.getState().ensureCenterCanvas(ws)
    expect(canvasCount(ws)).toBe(1)
  })

  it('adds nothing when the main area already has a canvas', () => {
    const ws = freshWorkspace()
    useAppStore.getState().ensureCenterCanvas(ws)
    const before = panelsOf(ws).map(p => p.id)
    useAppStore.getState().ensureCenterCanvas(ws)
    expect(panelsOf(ws).map(p => p.id)).toStrictEqual(before)
  })

  it('calling it twice on an empty main area adds one canvas, not two', () => {
    const ws = freshWorkspace()
    useAppStore.getState().ensureCenterCanvas(ws)
    useAppStore.getState().ensureCenterCanvas(ws)
    expect(canvasCount(ws)).toBe(1)
  })

  it('sweeps orphan tabs, and adds one canvas when that empties the main area', () => {
    const ws = freshWorkspace()
    // A tab in the layout whose panel record is gone.
    getOrCreateWorkspaceDockStore(ws).getState().dockPanel('ghost', 'center')
    useAppStore.getState().ensureCenterCanvas(ws)
    expect(canvasCount(ws)).toBe(1)
    const center = getOrCreateWorkspaceDockStore(ws).getState().zones.center.layout
    expect(JSON.stringify(center)).not.toContain('ghost')
  })
})

// Requirement: REQ-029 AC1. Emptying an open workspace shall leave the tab area available to the start card.
it('T-I-27D.8.03 closing the final tab keeps an empty dock until a new window is requested', () => {
  const id = freshWorkspace()
  useAppStore.getState().ensureCenterCanvas(id, 'live')
  expect(panelsOf(id)).toStrictEqual([])
  expect(getOrCreateWorkspaceDockStore(id).getState().zones.center.layout).toBeNull()
})
