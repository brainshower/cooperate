// T-U-23.4.10, T-U-23.4.11: the server's list of its workspaces (Remote Works Like Local
// REQ-008). Test Plan: remote-works-like-local §4.2.1. Made-up folders only (website-redesign, …).
import { describe, expect, it } from 'vitest'
import {
  createServerWorkspaces, describeWorkspaceFile, normalizeServerWorkspaces,
  EMPTY_SERVER_WORKSPACES, type ServerWorkspacesDeps, type ServerWorkspacesFile,
} from './serverWorkspaces'

function memoryStore(initial: ServerWorkspacesFile = EMPTY_SERVER_WORKSPACES) {
  let value: ServerWorkspacesFile = structuredClone(initial)
  const writes: ServerWorkspacesFile[] = []
  return {
    writes,
    get: () => value,
    set: (next: ServerWorkspacesFile) => { value = structuredClone(next); writes.push(value) },
  }
}

function setup(over: Partial<ServerWorkspacesDeps> = {}, initial?: ServerWorkspacesFile) {
  let clock = 1_000
  const store = memoryStore(initial)
  const warnings: string[] = []
  const deps: ServerWorkspacesDeps = {
    store,
    openFolders: () => [],
    recentFolders: () => [],
    describe: async () => null,
    now: () => clock,
    log: { info: () => {}, warn: message => { warnings.push(message) } },
    ...over,
  }
  const list = createServerWorkspaces(deps)
  return { list, store, warnings, tick: (ms = 10) => { clock += ms } }
}

describe('T-U-23.4.10 the server\'s list of its workspaces (REQ-008 AC1–AC5)', () => {
  it('keeps a workspace opened from the server window, a joined screen or the agent, with its name, canvases and when', () => {
    const { list, tick } = setup()
    list.opened({ folder: '/home/sam/website-redesign', name: 'Website redesign', canvases: ['Plan', 'Mood board'] })
    tick()
    list.opened({ folder: '/home/sam/quarterly-report', name: 'Quarterly report', canvases: ['Main'] })
    expect(list.list()).toStrictEqual([
      { folder: '/home/sam/quarterly-report', name: 'Quarterly report', canvases: ['Main'], lastOpened: 1_010 },
      { folder: '/home/sam/website-redesign', name: 'Website redesign', canvases: ['Plan', 'Mood board'], lastOpened: 1_000 },
    ])
  })

  it('orders by last opened: opening an older one again moves it to the top, once', () => {
    const { list, tick } = setup()
    list.opened({ folder: '/srv/a', name: 'A' })
    tick()
    list.opened({ folder: '/srv/b', name: 'B' })
    tick()
    list.opened({ folder: '/srv/a', name: 'A again' })
    expect(list.list().map(entry => [entry.folder, entry.name])).toStrictEqual([['/srv/a', 'A again'], ['/srv/b', 'B']])
  })

  it('keeps the canvases it knew when an open names none', () => {
    const { list, tick } = setup()
    list.opened({ folder: '/srv/a', name: 'A', canvases: ['Plan'] })
    tick()
    list.opened({ folder: '/srv/a', name: 'A' })
    expect(list.list()[0]!.canvases).toStrictEqual(['Plan'])
  })

  it('a canvas added and the workspace renamed after opening show in the list; when it was opened stays; a folder not listed is not added (GAP-014)', () => {
    const { list, store, tick } = setup()
    list.opened({ folder: '/srv/website-redesign', name: 'Website redesign' })
    tick()
    list.opened({ folder: '/srv/quarterly-report', name: 'Quarterly report', canvases: ['Main'] })
    tick()
    list.described('/srv/website-redesign', { name: 'Website', canvases: ['Research', 'Launch'] })
    expect(list.list()).toStrictEqual([
      { folder: '/srv/quarterly-report', name: 'Quarterly report', canvases: ['Main'], lastOpened: 1_010 },
      { folder: '/srv/website-redesign', name: 'Website', canvases: ['Research', 'Launch'], lastOpened: 1_000 },
    ])
    const writes = store.writes.length
    list.described('/srv/website-redesign', { name: 'Website', canvases: ['Research', 'Launch'] })
    list.described('/srv/not-listed', { name: 'Not listed', canvases: ['Plan'] })
    expect(store.writes).toHaveLength(writes)
    expect(list.list().map(entry => entry.folder)).not.toContain('/srv/not-listed')
    // A file with no name keeps the listed one.
    list.described('/srv/quarterly-report', { name: '', canvases: ['Main', 'Figures'] })
    expect(list.list()[0]).toMatchObject({ name: 'Quarterly report', canvases: ['Main', 'Figures'] })
  })

  it('has no cap', () => {
    const { list, tick } = setup()
    for (let n = 0; n < 250; n += 1) { list.opened({ folder: `/srv/project-${n}`, name: `Project ${n}` }); tick(1) }
    expect(list.list()).toHaveLength(250)
    expect(list.list()[0]!.folder).toBe('/srv/project-249')
  })

  it('keeps an entry whose folder is gone (opening it says "folder not found" elsewhere)', () => {
    // The list never looks at the disk: nothing here checks the folder.
    const { list } = setup()
    list.opened({ folder: '/srv/deleted-since', name: 'Deleted since' })
    expect(list.list().map(entry => entry.folder)).toStrictEqual(['/srv/deleted-since'])
  })

  it('removes an entry for every computer; a second remove is a no-op', () => {
    const { list, store } = setup()
    list.opened({ folder: '/srv/a', name: 'A' })
    list.opened({ folder: '/srv/b', name: 'B' })
    expect(list.remove('/srv/a')).toBe(true)
    expect(list.remove('/srv/a')).toBe(false)
    // The one file is the list every computer is served.
    expect(store.get().workspaces.map(entry => entry.folder)).toStrictEqual(['/srv/b'])
  })

  it('ignores a folder that isn\'t absolute', () => {
    const { list } = setup()
    list.opened({ folder: 'relative/folder', name: 'X' })
    expect(list.list()).toStrictEqual([])
  })

  it('an unreadable list file is rebuilt from what is open, and says so in the log only', async () => {
    const { list, warnings } = setup({
      wasCorrupt: () => true,
      openFolders: () => [{ folder: '/srv/open-now', name: 'Open now', canvases: ['Main'] }],
      recentFolders: () => ['/srv/recent'],
    }, { seeded: true, workspaces: [] })
    await list.start()
    expect(list.list().map(entry => entry.folder)).toStrictEqual(['/srv/open-now'])
    expect(warnings).toHaveLength(1)
  })

  it('the file\'s shape is checked: entries that aren\'t ones are dropped, a file that isn\'t a list is refused', () => {
    expect(normalizeServerWorkspaces({ seeded: true, workspaces: [
      { folder: '/srv/a', name: 'A', canvases: [], lastOpened: 5 },
      { folder: 'relative', name: 'B', canvases: [], lastOpened: 5 },
      { folder: '/srv/a', name: 'duplicate', canvases: [], lastOpened: 6 },
      { folder: '/srv/c', name: 'C', canvases: [1], lastOpened: 5 },
      null,
    ] })).toStrictEqual({ seeded: true, workspaces: [{ folder: '/srv/a', name: 'A', canvases: [], lastOpened: 5 }] })
    expect(() => normalizeServerWorkspaces({ workspaces: 'nope' })).toThrow()
    expect(() => normalizeServerWorkspaces([])).toThrow()
  })

  it('reads a saved layout\'s name and canvases\' names', () => {
    expect(describeWorkspaceFile({ version: 1, name: 'Website redesign', color: '', panels: {
      c1: { type: 'canvas', title: 'Plan' }, t1: { type: 'terminal', title: 'Shell' }, c2: { type: 'canvas', title: 'Mood board' },
    } })).toStrictEqual({ name: 'Website redesign', canvases: ['Plan', 'Mood board'] })
    expect(describeWorkspaceFile({ version: 1, color: '' })).toBeNull()
    expect(describeWorkspaceFile('nope')).toBeNull()
  })
})

describe('T-U-23.4.11 the first day: the list starts from what is open and the recent folders, once (REQ-008 AC6)', () => {
  it('seeds open folders first, then recent-projects.json in its order, with their saved names', async () => {
    const described: string[] = []
    const { list } = setup({
      openFolders: () => [{ folder: '/srv/open-now', name: 'Open now', canvases: ['Main'] }],
      recentFolders: () => ['/srv/open-now', '/srv/recent-one', '/srv/recent-two'],
      describe: async folder => { described.push(folder); return folder === '/srv/recent-one' ? { name: 'Recent one', canvases: ['Board'] } : null },
    })
    await list.start()
    expect(list.list()).toStrictEqual([
      { folder: '/srv/open-now', name: 'Open now', canvases: ['Main'], lastOpened: 1_000 },
      { folder: '/srv/recent-one', name: 'Recent one', canvases: ['Board'], lastOpened: 998 },
      { folder: '/srv/recent-two', name: 'recent-two', canvases: [], lastOpened: 997 },
    ])
    expect(described).toStrictEqual(['/srv/recent-one', '/srv/recent-two'])
  })

  it('runs once: a later start changes nothing, and an entry removed since stays removed', async () => {
    let recent = ['/srv/recent-one']
    const { list, store } = setup({ recentFolders: () => recent })
    await list.start()
    list.remove('/srv/recent-one')
    recent = ['/srv/recent-one', '/srv/recent-two']
    const writes = store.writes.length
    await list.start()
    expect(list.list()).toStrictEqual([])
    expect(store.writes).toHaveLength(writes)
  })

  it('keeps what was already in the list, and an open that came during the seed', async () => {
    let release: () => void = () => {}
    const waiting = new Promise<void>(resolve => { release = resolve })
    const { list, tick } = setup({
      recentFolders: () => ['/srv/recent'],
      describe: async () => { await waiting; return null },
    }, { seeded: false, workspaces: [{ folder: '/srv/kept', name: 'Kept', canvases: [], lastOpened: 500 }] })
    const started = list.start()
    tick(100)
    list.opened({ folder: '/srv/recent', name: 'Opened meanwhile' })
    release()
    await started
    expect(list.list().map(entry => [entry.folder, entry.name])).toStrictEqual([['/srv/recent', 'Opened meanwhile'], ['/srv/kept', 'Kept']])
  })
})
