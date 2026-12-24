// A joined server's worktree list in this window (Always-On Server REQ-007 AC2;
// GAP-039): main passes on the list the server sent (its ids; paths as this
// app's locators for it), at the join and after each change, and holds the
// latest for a window that loads later. The workspace keeps the server's ids, so
// a coding agent's run card finds its run's worktree and Apply / Discard work
// on a joined screen. The server's id wins by path over one this window's own
// worktree sync made for the same checkout; a worktree the server listed and
// no longer does is dropped; this window's own primary record stays.

import { useAppStore } from '../../stores/appStore'
import { pathKey } from '../../../shared/pathUtils'
import type { WorktreeMeta } from '../../../shared/types'

/** The workspace's worktrees with the server's list laid over them. */
export function withServedWorktrees(
  current: readonly WorktreeMeta[],
  served: readonly WorktreeMeta[],
  servedBefore: ReadonlySet<string>,
  ownPrimaryId: string,
): WorktreeMeta[] {
  const servedIds = new Set(served.map(worktree => worktree.id))
  const servedPaths = new Set(served.map(worktree => pathKey(worktree.path)))
  const kept = current.filter(worktree => worktree.id === ownPrimaryId
    || (!servedIds.has(worktree.id) && !servedPaths.has(pathKey(worktree.path)) && !servedBefore.has(worktree.id)))
  const ownPrimary = kept.find(worktree => worktree.id === ownPrimaryId)
  // The server's record of the primary checkout gives way to this window's own.
  const fromServer = served.filter(worktree => !ownPrimary || pathKey(worktree.path) !== pathKey(ownPrimary.path))
  return [...kept, ...fromServer]
}

function same(a: readonly WorktreeMeta[] | undefined, b: readonly WorktreeMeta[]): boolean {
  return !!a && a.length === b.length && a.every((worktree, index) => JSON.stringify(worktree) === JSON.stringify(b[index]))
}

/** Follow the worktree lists main passes on for joined workspaces; returns the stop. */
export function followServedWorktrees(): () => void {
  const latest = new Map<string, WorktreeMeta[]>()
  const servedBefore = new Map<string, Set<string>>()
  const apply = (workspaceId: string) => {
    const served = latest.get(workspaceId)
    const store = useAppStore.getState()
    const ws = store.workspaces.find(candidate => candidate.id === workspaceId)
    if (!served || !ws) return
    const before = servedBefore.get(workspaceId) ?? new Set<string>()
    const next = withServedWorktrees(ws.worktrees ?? [], served, before, `wt-primary-${workspaceId}`)
    for (const worktree of served) before.add(worktree.id)
    servedBefore.set(workspaceId, before)
    if (same(ws.worktrees, next)) return
    useAppStore.setState(state => ({
      workspaces: state.workspaces.map(candidate => candidate.id === workspaceId ? { ...candidate, worktrees: next } : candidate),
    }))
  }
  const take = (workspaceId: string, worktrees: WorktreeMeta[]) => {
    latest.set(workspaceId, worktrees)
    apply(workspaceId)
  }
  let stopped = false
  const off = window.electronAPI?.onCodingAgentServedWorktrees?.((workspaceId, worktrees) => take(workspaceId, worktrees))
  void window.electronAPI?.codingAgentJoinedWorktrees?.()
    .then(lists => {
      if (stopped) return
      // A list sent after this answer is newer: never taken back.
      for (const { workspaceId, worktrees } of lists ?? []) if (!latest.has(workspaceId)) take(workspaceId, worktrees)
    })
    .catch(() => { /* none to keep */ })
  // A restore or this window's own sync can land after the list: lay it over again.
  const offStore = useAppStore.subscribe((state, previous) => {
    if (state.workspaces === previous.workspaces) return
    for (const workspaceId of latest.keys()) {
      const ws = state.workspaces.find(candidate => candidate.id === workspaceId)
      const was = previous.workspaces.find(candidate => candidate.id === workspaceId)
      if (ws && (!was || ws.worktrees !== was.worktrees)) apply(workspaceId)
    }
  })
  return () => {
    stopped = true
    off?.()
    offStore()
  }
}
