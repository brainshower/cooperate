// @vitest-environment jsdom
// REQ-035 T-U-097: a canvas node subscribes only to its own panels, the
// worktrees and the root path — a record change on another node is invisible.
// Test Plan: ui-performance §4.7.7
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { useAppStore } from '../stores/appStore'
import { useNodePanelRecords, useOrphanPanelIds, useSelectedWorkspaceRootPath, useSelectedWorkspaceWorktrees } from './nodeWorkspaceSelectors'
import type { PanelState, WorkspaceState } from '../../shared/types'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const initial = useAppStore.getState()
let host: HTMLDivElement, root: Root
const panel = (id: string, title = id): PanelState => ({ id, type: 'terminal', title } as PanelState)
const ws = (panels: Record<string, PanelState>, extra: Partial<WorkspaceState> = {}): WorkspaceState => ({ id: 'ws', name: 'ws', rootPath: '/repo', panels, worktrees: [], ...extra } as unknown as WorkspaceState)
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); useAppStore.setState(initial, true) })

test('T-U-097 a record change to a panel on another node does not re-render this node; this node\'s active panel does', () => {
  act(() => { useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [ws({ mine: panel('mine', 'Mine'), theirs: panel('theirs', 'Theirs') })] } as never) })
  let renders = 0; let seen: (PanelState | undefined)[] = []
  const Node = () => { renders++; seen = useNodePanelRecords(['mine']); useSelectedWorkspaceRootPath(); useSelectedWorkspaceWorktrees(); return <div data-title={seen[0]?.title} /> }
  act(() => root.render(<Node />))
  expect(renders).toBe(1)
  // another node's panel record changes (title, dirty flag, status …)
  act(() => { useAppStore.setState((s) => ({ workspaces: s.workspaces.map((w) => ({ ...w, panels: { ...w.panels, theirs: panel('theirs', 'Theirs (renamed)') } })) })) })
  expect(renders).toBe(1)
  // this node's active panel record changes: title, tint and status update
  act(() => { useAppStore.setState((s) => ({ workspaces: s.workspaces.map((w) => ({ ...w, panels: { ...w.panels, mine: panel('mine', 'Mine (renamed)') } })) })) })
  expect(renders).toBe(2)
  expect(host.firstElementChild?.getAttribute('data-title')).toBe('Mine (renamed)')
  // worktrees and root path are still live
  act(() => { useAppStore.setState((s) => ({ workspaces: s.workspaces.map((w) => ({ ...w, worktrees: [{ id: 'a', path: '/repo', color: '#e5484d' }] })) })) as never })
  expect(renders).toBe(3)
})

test('T-U-097 the orphan sweep subscribes to the orphan set of this node only', () => {
  act(() => { useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [ws({ a: panel('a') })] } as never) })
  let renders = 0; let orphans: string[] = []
  const Node = () => { renders++; orphans = useOrphanPanelIds(['a', 'ghost']); return null }
  act(() => root.render(<Node />))
  expect(orphans).toStrictEqual(['ghost']); expect(renders).toBe(1)
  act(() => { useAppStore.setState((s) => ({ workspaces: s.workspaces.map((w) => ({ ...w, panels: { ...w.panels, other: panel('other') } })) })) })
  expect(renders).toBe(1) // an unrelated record does not re-render
  act(() => { useAppStore.setState((s) => ({ workspaces: s.workspaces.map((w) => ({ ...w, panels: { ...w.panels, ghost: panel('ghost') } })) })) })
  expect(orphans).toStrictEqual([]); expect(renders).toBe(2)
})

test('T-U-097 CanvasNode and CanvasNodeWrapper no longer call useSelectedWorkspace()', () => {
  for (const file of ['src/renderer/canvas/CanvasNode.tsx', 'src/renderer/panels/CanvasPanel.tsx']) {
    const src = readFileSync(file, 'utf8')
    expect(src, file).not.toMatch(/useSelectedWorkspace\(/)
    expect(src, file).not.toMatch(/useAppStore\(\s*\(s\) => s\.workspaces\.find\([^)]*\)\?\.panels,?\s*\)/)
  }
})
