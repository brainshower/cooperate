// =============================================================================
// The worktree list each joined server app sent (Always-On Server REQ-007 AC2;
// GAP-039), the joining app's side: the server sends its workspace's list when
// the join starts and after each change; it is kept here, its paths as this
// app's locators for that server (so a run card's git calls go there), and
// passed to the windows. A window that loads later asks for it.
// =============================================================================

import type { WorktreeMeta } from '../../shared/types'
import { formatLocator, isLocalLocator } from '../../shared/runtimeLocator'

/** Per joined server (runtime id): its last list, paths as locators. */
const lists = new Map<string, WorktreeMeta[]>()

/** The server's list in this app's terms: each path a locator for that server. */
export function worktreesAsLocators(runtimeId: string, list: unknown): WorktreeMeta[] {
  if (!Array.isArray(list)) return []
  return (list as WorktreeMeta[]).filter(worktree => worktree && typeof worktree.id === 'string' && typeof worktree.path === 'string').map(worktree => ({
    ...worktree,
    path: isLocalLocator(worktree.path) ? formatLocator({ runtimeId, path: worktree.path }) : worktree.path,
  }))
}

/** Keep the list a joined server sent; returns it as kept. */
export function noteJoinedWorktrees(runtimeId: string, list: unknown): WorktreeMeta[] {
  const kept = worktreesAsLocators(runtimeId, list)
  lists.set(runtimeId, kept)
  return kept
}

/** A new join with that server sends the list again: drop what was kept. */
export function forgetJoinedWorktrees(runtimeId: string): void {
  lists.delete(runtimeId)
}

/** Every kept list, in this app's workspace ids (none for a server whose workspace isn't here). */
export function joinedWorktreeLists(workspaceIdOf: (runtimeId: string) => string | undefined): Array<{ workspaceId: string; worktrees: WorktreeMeta[] }> {
  const out: Array<{ workspaceId: string; worktrees: WorktreeMeta[] }> = []
  for (const [runtimeId, worktrees] of lists) {
    const workspaceId = workspaceIdOf(runtimeId)
    if (workspaceId) out.push({ workspaceId, worktrees })
  }
  return out
}
