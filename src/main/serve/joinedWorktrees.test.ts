// Always-On Server REQ-007 AC2 (GAP-039): the joining app keeps each joined
// server's worktree list with its paths as locators for that server, so a run
// card's git calls go there, and gives it to a window that loads later.
import { describe, it, expect } from 'vitest'
import { formatLocator } from '../../shared/runtimeLocator'
import { forgetJoinedWorktrees, joinedWorktreeLists, noteJoinedWorktrees, worktreesAsLocators } from './joinedWorktrees'

describe('the joined server\'s worktrees on this computer (GAP-039, T-U-23.2.08)', () => {
  it('paths become locators for the server; the ids stay the server\'s', () => {
    const kept = noteJoinedWorktrees('srv_1', [{ id: 'wt-a', path: '/w/.cooperate/worktrees/run-a', color: '#10b981' }, { bad: true }])
    expect(kept).toStrictEqual([{ id: 'wt-a', path: formatLocator({ runtimeId: 'srv_1', path: '/w/.cooperate/worktrees/run-a' }), color: '#10b981' }])
    expect(joinedWorktreeLists(id => id === 'srv_1' ? 'ws-here' : undefined)).toStrictEqual([{ workspaceId: 'ws-here', worktrees: kept }])
  })

  it('a path already a locator is kept; a list that isn\'t one is empty', () => {
    const already = formatLocator({ runtimeId: 'srv_1', path: '/w' })
    expect(worktreesAsLocators('srv_1', [{ id: 'p', path: already, color: '#fff' }])[0].path).toBe(already)
    expect(worktreesAsLocators('srv_1', null)).toStrictEqual([])
  })

  it('a new join forgets the old list; a server whose workspace isn\'t here gives none', () => {
    noteJoinedWorktrees('srv_2', [{ id: 'wt-b', path: '/v/b', color: '#fff' }])
    expect(joinedWorktreeLists(() => undefined)).toStrictEqual([])
    forgetJoinedWorktrees('srv_2')
    expect(joinedWorktreeLists(id => id).map(entry => entry.workspaceId)).not.toContain('srv_2')
  })
})
