// This computer's history of workspaces — Phase 23.4 (REQ-024, REQ-018 AC2)
// Test Plan: remote-works-like-local §4.5.4
import { describe, expect, it } from 'vitest'
import type { RuntimeConnection, SessionSnapshot } from '../shared/types'
import {
  describeForHistory, EMPTY_WORKSPACE_HISTORY, historyDescribed, historyEntries, historyForgetServer, historyOpened,
  historyRemove, historySnapshotDropped, historySnapshotsSaved, normalizeWorkspaceHistory, seedHistory, type WorkspaceHistoryFile,
} from './workspaceHistory'

const server: RuntimeConnection = { kind: 'server', runtimeId: 'srv_abc', host: 'home-mac.local', user: 'sam', remotePath: '/Users/sam/client-portal', serverId: 'srv-id-1' }
const fresh = (): WorkspaceHistoryFile => ({ ...EMPTY_WORKSPACE_HISTORY, entries: [] })

describe('the history of workspaces', () => {
  it('T-U-23.4.26 an opened workspace goes to the top and stays after it is closed', () => {
    let file = historyOpened(fresh(), { rootPath: '/work/website-redesign', name: 'website-redesign' }, 1_000)
    file = historyOpened(file, { rootPath: '/work/client-portal', name: 'client-portal' }, 2_000)
    // Closing a workspace has no step here: the history is told only of opens and saves.
    expect(historyEntries(file).map(entry => entry.rootPath)).toStrictEqual(['/work/client-portal', '/work/website-redesign'])
    // Opened again: back on top, keeping what was known of its canvases.
    file = historyDescribed(file, '/work/website-redesign', { name: 'website-redesign', canvases: [{ id: 'c1', name: 'Plan' }, { id: 'c2', name: 'Review' }], lastCanvas: 'c2' })
    file = historyOpened(file, { rootPath: '/work/website-redesign', name: 'website-redesign' }, 3_000)
    expect(historyEntries(file)[0]).toMatchObject({ rootPath: '/work/website-redesign', lastOpened: 3_000, lastCanvas: 'c2', canvases: [{ id: 'c1', name: 'Plan' }, { id: 'c2', name: 'Review' }] })
  })

  it('T-U-23.4.26 the history has no cap: twelve workspaces are all kept, most recent first', () => {
    let file = fresh()
    for (let i = 1; i <= 12; i++) file = historyOpened(file, { rootPath: `/work/project-${i}`, name: `project-${i}` }, i * 1_000)
    const roots = historyEntries(file).map(entry => entry.rootPath)
    expect(roots).toHaveLength(12)
    expect(roots[0]).toBe('/work/project-12')
    expect(roots[11]).toBe('/work/project-1')
  })

  it('T-U-23.4.26 Remove from list takes only that entry out; removing one that is gone changes nothing', () => {
    let file = historyOpened(fresh(), { rootPath: '/work/website-redesign', name: 'website-redesign' }, 1_000)
    file = historyOpened(file, { rootPath: '/work/client-portal', name: 'client-portal' }, 2_000)
    const removed = historyRemove(file, '/work/website-redesign')
    expect(historyEntries(removed).map(entry => entry.rootPath)).toStrictEqual(['/work/client-portal'])
    expect(historyRemove(removed, '/work/website-redesign')).toBe(removed)
  })

  it('T-U-23.4.26 the first day starts from the recent folders and the saved server workspaces, in their order, once', () => {
    const seeded = seedHistory(fresh(), {
      recentFolders: [
        { rootPath: '/work/website-redesign', description: { name: 'Website redesign', canvases: [{ id: 'c1', name: 'Plan' }, { id: 'c2', name: 'Review' }], lastCanvas: 'c1' } },
        { rootPath: '/work/notes', description: null },
      ],
      serverWorkspaces: [{ rootPath: 'cate-runtime://srv_abc/Users/sam/client-portal', name: 'client-portal', connection: server }],
    }, 10_000)
    expect(seeded.seeded).toBe(true)
    expect(historyEntries(seeded).map(entry => [entry.rootPath, entry.name])).toStrictEqual([
      ['/work/website-redesign', 'Website redesign'],
      ['/work/notes', 'notes'],
      ['cate-runtime://srv_abc/Users/sam/client-portal', 'client-portal'],
    ])
    expect(historyEntries(seeded)[0]).toMatchObject({ canvases: [{ id: 'c1', name: 'Plan' }, { id: 'c2', name: 'Review' }], lastCanvas: 'c1' })
    expect(historyEntries(seeded)[2].connection).toMatchObject({ kind: 'server', host: 'home-mac.local' })
    // Seeded already: a second seed changes nothing.
    expect(seedHistory(seeded, { recentFolders: [{ rootPath: '/work/other', description: null }], serverWorkspaces: [] }, 20_000)).toBe(seeded)
  })

  it('T-U-23.4.26 a forgotten server\'s workspaces leave the history; this computer\'s stay', () => {
    let file = historyOpened(fresh(), { rootPath: '/work/website-redesign', name: 'website-redesign' }, 1_000)
    file = historyOpened(file, { rootPath: 'cate-runtime://srv_abc/Users/sam/client-portal', name: 'client-portal', connection: server }, 2_000)
    const forgotten = historyForgetServer(file, { runtimeIds: ['srv_abc'] })
    expect(historyEntries(forgotten).map(entry => entry.rootPath)).toStrictEqual(['/work/website-redesign'])
    expect(historyEntries(historyForgetServer(file, { runtimeIds: [], serverId: 'srv-id-1' })).map(entry => entry.rootPath)).toStrictEqual(['/work/website-redesign'])
  })

  it('T-U-23.4.26 a saved file gives the canvases in order and the one showing in the main area', () => {
    const described = describeForHistory({
      version: 1, name: 'website-redesign', color: '',
      panels: { c1: { type: 'canvas', title: 'Plan' }, e1: { type: 'editor', title: 'notes.md' }, c2: { type: 'canvas', title: 'Review' } },
      dockState: { zones: { center: { position: 'center', visible: true, size: 0, layout: { type: 'tabs', id: 's1', panelIds: ['c1', 'c2'], activeIndex: 1 } } } },
    })
    expect(described).toStrictEqual({ name: 'website-redesign', canvases: [{ id: 'c1', name: 'Plan' }, { id: 'c2', name: 'Review' }], lastCanvas: 'c2' })
    expect(describeForHistory({ panels: {} })).toBeNull()
  })

  it('T-U-23.4.26 an unreadable file is refused whole; bad entries in a good one are dropped', () => {
    expect(() => normalizeWorkspaceHistory({ entries: 'no' })).toThrow()
    const file = normalizeWorkspaceHistory({ seeded: true, entries: [
      { rootPath: '/work/a', name: 'a', canvases: [], lastOpened: 1 },
      { rootPath: '/work/a', name: 'again', canvases: [], lastOpened: 2 },
      { rootPath: '', name: 'empty', canvases: [], lastOpened: 3 },
      { rootPath: '/work/b', name: 'b', lastOpened: 'soon' },
    ] })
    expect(file.entries.map(entry => entry.name)).toStrictEqual(['a'])
  })
})

const PORTAL = 'cate-runtime://srv_abc/Users/sam/client-portal'
const portalLayout = (name = 'client-portal'): SessionSnapshot => ({ workspaceId: 'ws-1', workspaceName: name, rootPath: PORTAL, connection: server })

describe('a server workspace\'s layout kept with its entry (Spec §7.5, GAP-033)', () => {
  it('T-U-23.4.26 a saved layout is kept by its root and survives opens and saves of the entry; saving the same again changes nothing', () => {
    let file = historyOpened(fresh(), { rootPath: PORTAL, name: 'client-portal', connection: server }, 1_000)
    file = historySnapshotsSaved(file, [{ rootPath: PORTAL, snapshot: portalLayout() }])
    expect(file.snapshots?.[PORTAL]).toStrictEqual(portalLayout())
    expect(historySnapshotsSaved(file, [{ rootPath: PORTAL, snapshot: portalLayout() }])).toBe(file)
    file = historyOpened(file, { rootPath: PORTAL, name: 'client-portal', connection: server }, 2_000)
    file = historyDescribed(file, PORTAL, { name: 'Client portal', canvases: [] })
    expect(file.snapshots?.[PORTAL]).toStrictEqual(portalLayout())
    // The chooser's entries carry no layout.
    expect(historyEntries(file)[0]).not.toHaveProperty('snapshot')
  })

  it('T-U-23.4.26 only a server workspace\'s layout is kept: a local folder\'s, one for another root, or one with no server connection is refused', () => {
    const file = historyOpened(fresh(), { rootPath: '/work/notes', name: 'notes' }, 1_000)
    expect(historySnapshotsSaved(file, [
      { rootPath: '/work/notes', snapshot: { workspaceName: 'notes', rootPath: '/work/notes' } },
      { rootPath: PORTAL, snapshot: { ...portalLayout(), rootPath: '/elsewhere' } },
      { rootPath: PORTAL, snapshot: { ...portalLayout(), connection: { kind: 'local' } } },
    ])).toBe(file)
  })

  it('T-U-23.4.26 dropped (closed, pointed elsewhere), removed from the list or its server forgotten: the layout goes', () => {
    let file = historyOpened(fresh(), { rootPath: PORTAL, name: 'client-portal', connection: server }, 1_000)
    file = historySnapshotsSaved(file, [{ rootPath: PORTAL, snapshot: portalLayout() }])
    const dropped = historySnapshotDropped(file, PORTAL)
    expect(dropped.snapshots).toBeUndefined()
    expect(historyEntries(dropped).map(entry => entry.rootPath)).toStrictEqual([PORTAL])
    expect(historySnapshotDropped(dropped, PORTAL)).toBe(dropped)
    expect(historyRemove(file, PORTAL).snapshots).toBeUndefined()
    expect(historyForgetServer(file, { runtimeIds: ['srv_abc'] }).snapshots).toBeUndefined()
  })

  it('T-U-23.4.26 the first day carries each saved server workspace\'s layout; a file read back keeps only layouts of listed roots', () => {
    const seeded = seedHistory(fresh(), { recentFolders: [], serverWorkspaces: [{ rootPath: PORTAL, name: 'client-portal', connection: server, snapshot: portalLayout() }] }, 10_000)
    expect(seeded.snapshots?.[PORTAL]).toStrictEqual(portalLayout())
    const read = normalizeWorkspaceHistory(JSON.parse(JSON.stringify({ ...seeded, snapshots: { ...seeded.snapshots, 'cate-runtime://srv_abc/gone': { ...portalLayout(), rootPath: 'cate-runtime://srv_abc/gone' } } })))
    expect(Object.keys(read.snapshots ?? {})).toStrictEqual([PORTAL])
  })
})
