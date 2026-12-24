// @vitest-environment jsdom
// Always-On Server REQ-007 AC2 (GAP-039): a joined workspace in this window
// keeps the server's worktree ids, laid over what this window's own sync found.
import { describe, it, expect } from 'vitest'
import type { WorktreeMeta } from '../../../shared/types'
import { withServedWorktrees } from './servedWorktrees'

const root = 'cate-runtime://srv_1/w'
const own: WorktreeMeta = { id: 'wt-primary-ws', path: root, color: '#111' }
const serverPrimary: WorktreeMeta = { id: 'wt-primary-server', path: root, color: '#222' }
const synced: WorktreeMeta = { id: 'wt-local-1', path: `${root}/.cooperate/worktrees/run-a`, color: '#333' }
const runA: WorktreeMeta = { id: 'wt-a', path: `${root}/.cooperate/worktrees/run-a`, color: '#10b981' }
const runB: WorktreeMeta = { id: 'wt-b', path: `${root}/.cooperate/worktrees/run-b`, color: '#f59e0b' }

describe('the server\'s worktrees in a joined window (GAP-039, T-U-23.2.08)', () => {
  it('the server\'s id wins by path over this window\'s own record of the same checkout', () => {
    expect(withServedWorktrees([own, synced], [runA, runB], new Set(), own.id)).toStrictEqual([own, runA, runB])
  })

  it('this window\'s own primary record stays; the server\'s for the same folder gives way', () => {
    expect(withServedWorktrees([own], [serverPrimary, runA], new Set(), own.id)).toStrictEqual([own, runA])
  })

  it('a worktree the server listed and no longer does is dropped; one it never listed stays', () => {
    const other: WorktreeMeta = { id: 'wt-other', path: `${root}/elsewhere`, color: '#444' }
    expect(withServedWorktrees([own, runA, runB, other], [runA], new Set(['wt-a', 'wt-b']), own.id)).toStrictEqual([own, other, runA])
  })
})
