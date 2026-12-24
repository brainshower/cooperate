// @vitest-environment jsdom
// REQ-018: the territory layer mounts only when it has something to draw.
// Test Plan: ui-performance §4.5.3
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  membership: { groups: [] as { worktreeId: string; color: string; nodeIds: string[] }[], colorById: {} as Record<string, string> },
  layerMounts: 0, layerUnmounts: 0, glContexts: 0,
}))
vi.mock(import('./worktree/useWorktreeMembership'), () => ({ useWorktreeMembership: () => h.membership }))
vi.mock('./worktree/WorktreeTerritoryLayer', () => ({
  default: function FakeLayer(props: { containerWidth: number; containerHeight: number }) {
    React.useEffect(() => { h.layerMounts++; h.glContexts++; return () => { h.layerUnmounts++; h.glContexts-- } }, [])
    return <canvas data-worktree-territory data-w={props.containerWidth} />
  },
}))
import { WorktreeTerritoryGate } from './worktree'

let host: HTMLDivElement, root: Root
beforeEach(() => { h.membership = { groups: [], colorById: {} }; h.layerMounts = 0; h.layerUnmounts = 0; h.glContexts = 0; host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })
const render = () => act(() => root.render(<WorktreeTerritoryGate containerWidth={800} containerHeight={600} />))

test('T-U-048 with the setting on and fewer than two live worktrees the layer is not mounted and holds no GL context', () => {
  render()
  expect(host.querySelector('[data-worktree-territory]')).toBeNull()
  expect(h.layerMounts).toBe(0); expect(h.glContexts).toBe(0)
})

test('T-U-049 with two or more live worktrees and tagged nodes the layer mounts', () => {
  h.membership = { groups: [{ worktreeId: 'a', color: '#e5484d', nodeIds: ['n1'] }, { worktreeId: 'b', color: '#30a46c', nodeIds: ['n2'] }], colorById: { a: '#e5484d', b: '#30a46c' } }
  render()
  expect(host.querySelector('[data-worktree-territory]')).not.toBeNull()
  expect(h.layerMounts).toBe(1); expect(h.glContexts).toBe(1)
})

test('T-U-051 when the live worktree count drops below two the layer unmounts and its context is released', () => {
  h.membership = { groups: [{ worktreeId: 'a', color: '#e5484d', nodeIds: ['n1'] }, { worktreeId: 'b', color: '#30a46c', nodeIds: ['n2'] }], colorById: { a: '#e5484d', b: '#30a46c' } }
  render()
  expect(h.glContexts).toBe(1)
  h.membership = { groups: [], colorById: {} } // useWorktreeMembership returns EMPTY below two live worktrees
  render()
  expect(host.querySelector('[data-worktree-territory]')).toBeNull()
  expect(h.layerUnmounts).toBe(1); expect(h.glContexts).toBe(0)
})
