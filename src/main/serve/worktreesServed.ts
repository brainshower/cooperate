// =============================================================================
// The server's worktree list for a joined screen (Always-On Server REQ-007 AC2;
// GAP-039): a coding agent's run card on a screen finds its run's worktree by
// the id the server gave it, so the screen keeps the server's list, not one of
// its own. Sent as an event, never asked for: the whole list when the screen
// starts following the server's events, then again each time the workspace's
// saved list changes (a worktree made or removed, from a window here or with
// nobody at one). Only the worktree's id, path (as this computer sees it),
// colour and label travel.
//
// Plain node: the list and its changes are injected; joinServerWiring.ts gives
// the app's own (session.json, read and followed).
// =============================================================================

import type { WorktreeMeta } from '../../shared/types'
import { folderKey } from '../workspaceModel/terminals'

/** The event a screen gets with the server's worktree list (`args[0]`). */
export const SERVE_WORKTREES_EVENT = 'serve:worktrees'

export interface ServedWorktrees {
  /** The workspace's saved worktree list here. */
  list(rootPath: string): Promise<readonly WorktreeMeta[]>
  /** Told after the saved list of a workspace here may have changed. */
  subscribe(listener: (rootPath: string, worktrees: readonly WorktreeMeta[]) => void): () => void
}

/** Only what a screen needs: never anything else a record may carry. */
export function servedWorktreeList(list: readonly WorktreeMeta[]): WorktreeMeta[] {
  return list
    .filter(worktree => worktree && typeof worktree.id === 'string' && typeof worktree.path === 'string')
    .map(worktree => ({ id: worktree.id, path: worktree.path, color: worktree.color, ...(worktree.label ? { label: worktree.label } : {}) }))
}

/**
 * Sends `emit` the worktree list of the screen's workspace (`rootPath`, once
 * known): now, then each time it changes. Returns the stop.
 */
export function followServedWorktrees(
  rootPath: Promise<string>,
  worktrees: ServedWorktrees,
  emit: (list: WorktreeMeta[]) => void,
  log?: { warn(message: string, ...args: unknown[]): void },
): () => void {
  let stopped = false
  let folder: string | null = null
  let last: string | null = null
  const send = (list: readonly WorktreeMeta[]) => {
    const served = servedWorktreeList(list)
    const text = JSON.stringify(served)
    if (stopped || text === last) return
    last = text
    emit(served)
  }
  const unsubscribe = worktrees.subscribe((changed, list) => {
    if (folder && folderKey(changed) === folder) send(list)
  })
  void rootPath.then(async root => {
    folder = folderKey(root)
    send(await worktrees.list(root))
  }).catch(error => log?.warn('[join] could not send the worktrees to a screen: %O', error))
  return () => { stopped = true; unsubscribe() }
}
