// Always-On Server REQ-007 AC2 (GAP-039): a joined screen keeps the server's
// worktree list, sent at the join and after each change of the workspace's
// saved list, so a coding agent's run card finds its run's worktree there.
import { describe, it, expect } from 'vitest'
import type { ServeEvent } from '../runtime/types'
import type { WorktreeMeta } from '../../shared/types'
import { createScreenServices } from './chatsServed'
import { followServedWorktrees, SERVE_WORKTREES_EVENT, type ServedWorktrees } from './worktreesServed'

const screen = { screenId: 's1', slot: 1, name: 'laptop', kind: 'computer' as const, folder: '/w' }
const noChats = {} as Parameters<typeof createScreenServices>[1]['chats']
const runA: WorktreeMeta = { id: 'wt-a', path: '/w/.cooperate/worktrees/run-a', color: '#10b981', label: 'Change A' }
const runB: WorktreeMeta = { id: 'wt-b', path: '/w/.cooperate/worktrees/run-b', color: '#f59e0b' }

/** The saved lists here, per folder, and their listeners. */
function savedHere(initial: Record<string, WorktreeMeta[]>) {
  const lists = { ...initial }
  const listeners = new Set<(rootPath: string, worktrees: readonly WorktreeMeta[]) => void>()
  const source: ServedWorktrees = {
    list: async rootPath => lists[rootPath] ?? [],
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  const save = (rootPath: string, worktrees: WorktreeMeta[]) => { lists[rootPath] = worktrees; for (const listener of listeners) listener(rootPath, worktrees) }
  return { source, save, listeners }
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('the server\'s worktrees for a joined screen (GAP-039, T-U-23.2.08)', () => {
  it('a screen that follows the events gets the workspace\'s list at once, then each change, removals too', async () => {
    const here = savedHere({ '/w': [runA] })
    const services = createScreenServices(screen, { chats: noChats, workspaceFor: async folder => ({ id: 'w', rootPath: folder }), worktrees: here.source })
    const lists: unknown[] = []
    await services.subscribe((event: ServeEvent) => { if (event.channel === SERVE_WORKTREES_EVENT) lists.push(event.args[0]) })
    await flush()
    expect(lists).toStrictEqual([[runA]])
    here.save('/w', [runA, runB])
    here.save('/w', [runB])
    expect(lists).toStrictEqual([[runA], [runA, runB], [runB]])
    services.release()
    expect(here.listeners.size).toBe(0)
  })

  it('another folder\'s list, or the same list saved again, sends nothing', async () => {
    const here = savedHere({ '/w': [runA], '/other': [runB] })
    const sent: WorktreeMeta[][] = []
    const stop = followServedWorktrees(Promise.resolve('/w'), here.source, list => sent.push(list))
    await flush()
    here.save('/other', [runA, runB])
    here.save('/w', [runA])
    expect(sent).toStrictEqual([[runA]])
    stop()
    here.save('/w', [])
    expect(sent).toStrictEqual([[runA]])
  })

  it('only the id, path, colour and label travel', async () => {
    const here = savedHere({ '/w': [{ ...runA, prNumber: 7, prUrl: 'https://example.invalid/pr/7' } as WorktreeMeta] })
    const sent: WorktreeMeta[][] = []
    followServedWorktrees(Promise.resolve('/w'), here.source, list => sent.push(list))
    await flush()
    expect(sent).toStrictEqual([[runA]])
  })

  it('with no worktree source (an older server) a screen gets no list', async () => {
    const services = createScreenServices(screen, { chats: noChats, workspaceFor: async folder => ({ id: 'w', rootPath: folder }) })
    const events: ServeEvent[] = []
    await services.subscribe(event => { events.push(event) })
    await flush()
    expect(events.filter(event => event.channel === SERVE_WORKTREES_EVENT)).toStrictEqual([])
  })
})
