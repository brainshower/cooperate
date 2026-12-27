// This computer's last three sessions — Phase 23.4 (REQ-025, REQ-018 AC2)
// Test Plan: remote-works-like-local §4.5.5
import { describe, expect, it } from 'vitest'
import type { SavedSession } from '../shared/workspaceChooser'
import { EMPTY_WORKSPACE_SESSIONS, keepSession, normalizeWorkspaceSessions, seedSessions, sessionsWithout, type WorkspaceSessionsFile } from './workspaceSessions'

const fresh = (): WorkspaceSessionsFile => ({ ...EMPTY_WORKSPACE_SESSIONS, sessions: [] })
const session = (savedAt: number, ...windows: string[][]): SavedSession => ({
  savedAt, windows: windows.map(workspaces => ({ workspaces, selected: workspaces[workspaces.length - 1] })),
})

describe('the sessions', () => {
  it('T-U-23.4.27 the last window\'s close saves the session; the quit that follows in the same ending adds none: the first wins', () => {
    // The last main window closes: its session is saved.
    const file = keepSession(fresh(), session(1_000, ['/work/website-redesign', '/work/client-portal'], ['/work/notes']), false)
    expect(file.sessions).toHaveLength(1)
    // The quit then finds no window: nothing replaces the first.
    expect(keepSession(file, session(2_000), true)).toBe(file)
    // A quit that finds other windows in the same ending: the first save wins.
    expect(keepSession(file, session(2_000, ['/work/other']), true)).toBe(file)
    expect(file.sessions[0].windows.map(window => window.workspaces)).toStrictEqual([['/work/website-redesign', '/work/client-portal'], ['/work/notes']])
  })

  it('T-U-23.4.27 three sessions are kept, newest first; the fourth drops the oldest', () => {
    let file = fresh()
    for (let i = 1; i <= 4; i++) file = keepSession(file, session(i * 1_000, [`/work/project-${i}`]), false)
    expect(file.sessions.map(saved => saved.savedAt)).toStrictEqual([4_000, 3_000, 2_000])
  })

  it('T-U-23.4.27 an empty session (no workspace open) is not saved', () => {
    const file = keepSession(fresh(), session(1_000), false)
    expect(file.sessions).toStrictEqual([])
    expect(keepSession(fresh(), { savedAt: 1_000, windows: [{ workspaces: [] }] }, false).sessions).toStrictEqual([])
  })

  it('T-U-23.4.27 each window keeps its workspaces and the one it showed; a workspace is in one window only', () => {
    const file = keepSession(fresh(), { savedAt: 1_000, windows: [
      { workspaces: ['/work/a', '/work/b'], selected: '/work/b', bounds: { x: 10, y: 20, width: 1200, height: 800 } },
      { workspaces: ['/work/b', '/work/c'], selected: '/work/b' },
    ] }, false)
    expect(file.sessions[0].windows).toStrictEqual([
      { workspaces: ['/work/a', '/work/b'], selected: '/work/b', bounds: { x: 10, y: 20, width: 1200, height: 800 } },
      { workspaces: ['/work/c'] },
    ])
  })

  it('T-U-23.4.27 the first day, what was open is the first previous session; with nothing open there is none; never twice', () => {
    const seeded = seedSessions(fresh(), session(1_000, ['/work/website-redesign', '/work/client-portal']))
    expect(seeded.seeded).toBe(true)
    expect(seeded.sessions[0].windows[0].workspaces).toStrictEqual(['/work/website-redesign', '/work/client-portal'])
    expect(seedSessions(seeded, session(2_000, ['/work/other']))).toBe(seeded)
    const nothing = seedSessions(fresh(), null)
    expect(nothing).toStrictEqual({ seeded: true, sessions: [] })
  })

  it('T-U-23.4.27 a forgotten server\'s workspaces leave every session; an emptied window and session go', () => {
    let file = keepSession(fresh(), session(1_000, ['cate-runtime://srv_abc/Users/sam/client-portal']), false)
    file = keepSession(file, session(2_000, ['/work/website-redesign', 'cate-runtime://srv_abc/Users/sam/client-portal'], ['cate-runtime://srv_abc/Users/sam/notes']), false)
    const without = sessionsWithout(file, root => root.startsWith('cate-runtime://srv_abc/'))
    expect(without.sessions).toStrictEqual([{ savedAt: 2_000, windows: [{ workspaces: ['/work/website-redesign'] }] }])
  })

  it('T-U-23.4.27 an unreadable file is refused whole; empty windows in a good one are dropped', () => {
    expect(() => normalizeWorkspaceSessions({ sessions: {} })).toThrow()
    const file = normalizeWorkspaceSessions({ seeded: true, sessions: [
      { savedAt: 1, windows: [{ workspaces: [] }, { workspaces: ['/work/a'], selected: '/work/zzz' }] },
      { savedAt: 'later', windows: [] },
    ] })
    expect(file.sessions).toStrictEqual([{ savedAt: 1, windows: [{ workspaces: ['/work/a'] }] }])
  })
})

// Requirement: REQ-017 Saved sibling views shall retain independent front tabs.
it('T-U-23.4.304 two views of the same root survive a save and reload', () => {
  const windows = ['first','second'].map(front => ({ workspaces: ['/work/a'], selected: '/work/a', front }))
  const file = keepSession(fresh(), { savedAt: 10, windows }, false)
  expect(normalizeWorkspaceSessions(file).sessions[0].windows).toStrictEqual(windows)
})
