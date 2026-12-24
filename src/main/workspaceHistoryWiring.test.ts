// What a window restoring at its start reopens, and server workspaces' saved layouts, after
// the first day — Phase 23.4 (REQ-024, REQ-025; Spec §7.5; Gaps GAP-033)
// Test Plan: remote-works-like-local §4.5.4
// The real history and sessions files in a temporary data folder; the old lists
// (`recent-projects.json`, `remote-workspaces.json`) are the store's getters, counted.
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteProjectEntry, SessionSnapshot } from '../shared/types'
import { WORKSPACE_REOPEN_INFO, WORKSPACE_SESSIONS_DROP, WORKSPACE_SNAPSHOTS_SAVE } from '../shared/ipc-channels'
import { formatLocator } from '../shared/runtimeLocator'

const state = vi.hoisted(() => ({
  dir: '',
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  recent: [] as string[],
  remote: [] as unknown[],
  owners: new Map<string, number>(),
  rootLeft: null as ((rootPath: string) => void) | null,
  folderGiven: null as ((workspace: { id: string; rootPath: string; name: string; connection?: unknown }) => void) | null,
  holders: new Map<string, number>(),
  loadProjectState: (async () => null) as (folder: string) => Promise<unknown>,
}))
const getRecentProjects = vi.hoisted(() => vi.fn(() => state.recent))
const getRemoteProjects = vi.hoisted(() => vi.fn(() => state.remote))

vi.mock('electron', () => ({
  app: { getPath: () => state.dir },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => { state.handlers.set(channel, handler) },
    on: () => {},
  },
}))
vi.mock('./logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('./projectWorkspaceStore', () => ({ loadProjectState: (folder: string) => state.loadProjectState(folder), onWorkspaceFileSaved: () => {} }))
vi.mock('./workspaceStateStore', () => ({ getRecentProjects, getRemoteProjects, getSidebarSession: () => null }))
vi.mock('./windowRegistry', () => ({
  getWindow: () => undefined,
  getWindowType: (id: number) => (id === 9 ? 'dock' : 'main'),
  listWindows: () => [],
  mainWorkspaceHolder: (id: string) => state.holders.get(id),
  mainWorkspaceOwner: (id: string) => state.owners.get(id),
  onMainWorkspaceClaimed: () => {},
  onWindowClosed: () => {},
  windowFromEvent: (event: { win?: { id: number } }) => event.win,
}))
vi.mock('./workspaceManager', () => ({
  listWorkspaces: () => [],
  mainWindowOwnsRoot: () => true,
  onWorkspaceRootLeft: (listener: (rootPath: string) => void) => { state.rootLeft = listener },
  onWorkspaceFolderGiven: (listener: NonNullable<typeof state.folderGiven>) => { state.folderGiven = listener },
}))
vi.mock('./lifecycle/sessionEnding', () => ({ onSessionEnding: () => {} }))

const SITE = formatLocator({ runtimeId: 'srv_abc', path: '/Users/sam/site' })
const serverConnection = { kind: 'server' as const, runtimeId: 'srv_abc', host: 'home-mac.local', user: 'sam', remotePath: '/Users/sam/site', serverId: 'srv-id-1' }
const siteSnapshot = (workspaceId = 'ws-site'): SessionSnapshot => ({ workspaceId, workspaceName: 'site', rootPath: SITE, connection: serverConnection, panels: { p1: { id: 'p1', type: 'terminal', title: 'Terminal' } as never } })

type Wiring = typeof import('./workspaceHistoryWiring')

/** Every copy a test started: each keeps a delayed write that must land before its folder goes. */
const started: Wiring[] = []

async function start(files: { history?: unknown; sessions?: unknown | string } = {}): Promise<Wiring> {
  if (files.history !== undefined) await writeFile(join(state.dir, 'workspace-history.json'), JSON.stringify(files.history))
  if (files.sessions !== undefined) await writeFile(join(state.dir, 'sessions.json'), typeof files.sessions === 'string' ? files.sessions : JSON.stringify(files.sessions))
  vi.resetModules()
  const wiring = await import('./workspaceHistoryWiring')
  wiring.installWorkspaceHistory()
  started.push(wiring)
  return wiring
}

/** An entry of the history as a seeded file holds it. */
const entry = (rootPath: string, lastOpened: number, extra: Record<string, unknown> = {}) => ({ rootPath, name: rootPath.split('/').pop(), canvases: [], lastOpened, ...extra })
const invoke = (channel: string, win: { id: number } | undefined, ...args: unknown[]) => state.handlers.get(channel)!({ win }, ...args)

beforeEach(async () => {
  state.dir = await mkdtemp(join(tmpdir(), 'history-wiring-'))
  state.handlers.clear()
  state.recent = []
  state.remote = []
  state.owners.clear()
  state.rootLeft = null
  state.folderGiven = null
  state.holders.clear()
  state.loadProjectState = async () => null
  getRecentProjects.mockClear()
  getRemoteProjects.mockClear()
})

afterEach(async () => {
  for (const wiring of started.splice(0)) wiring.flushWorkspaceHistory()
  await rm(state.dir, { recursive: true, force: true })
})

describe('after the first day: the start reads the sessions and the history, never the old lists', () => {
  it('T-U-23.4.26 a start reopens the newest session\'s workspaces, every window\'s in order, a server workspace with its saved layout', async () => {
    const wiring = await start({
      history: { seeded: true, entries: [entry('/work/notes', 3), entry(SITE, 2, { connection: serverConnection }), entry('/work/old', 1)], snapshots: { [SITE]: siteSnapshot() } },
      sessions: { seeded: true, sessions: [
        { savedAt: 20, windows: [{ workspaces: ['/work/notes', SITE] }, { workspaces: ['/work/report'] }] },
        { savedAt: 10, windows: [{ workspaces: ['/work/old'] }] },
      ] },
    })
    const info = await wiring.reopenInfo(null)
    expect(info.roots).toStrictEqual(['/work/notes', SITE, '/work/report'])
    expect(info.servers).toStrictEqual([{ rootPath: SITE, name: 'site', connection: serverConnection, snapshot: siteSnapshot() }])
    // Through the window's request too, and neither old list is read after the first day.
    await expect(invoke(WORKSPACE_REOPEN_INFO, { id: 1 }, null)).resolves.toStrictEqual(info)
    expect(getRecentProjects).not.toHaveBeenCalled()
    expect(getRemoteProjects).not.toHaveBeenCalled()
  })

  it('T-U-23.4.26 the roots asked for are read as given; a server workspace with no layout saved here comes with its name and connection only', async () => {
    const wiring = await start({ history: { seeded: true, entries: [entry(SITE, 2, { connection: serverConnection })] }, sessions: { seeded: true, sessions: [] } })
    await expect(wiring.reopenInfo([SITE, '/work/notes'])).resolves.toStrictEqual({ roots: [SITE, '/work/notes'], servers: [{ rootPath: SITE, name: 'site', connection: serverConnection }] })
  })

  it('T-U-23.4.26 no saved session, or a sessions file that can\'t be read: nothing to reopen, and nothing throws', async () => {
    const none = await start({ history: { seeded: true, entries: [entry('/work/notes', 1)] }, sessions: { seeded: true, sessions: [] } })
    await expect(none.reopenInfo(null)).resolves.toStrictEqual({ roots: [], servers: [] })

    const corrupt = await start({ history: { seeded: true, entries: [entry('/work/notes', 1)] }, sessions: '{ not json' })
    await expect(corrupt.reopenInfo(null)).resolves.toStrictEqual({ roots: [], servers: [] })
    // The unreadable file is set aside, not lost.
    expect((await readdir(state.dir)).some(name => name.startsWith('sessions.json') && name !== 'sessions.json')).toBe(true)
  })

  it('T-U-23.4.26 a server workspace\'s root nobody knows how to reach is not offered (a session root with no entry and no layout)', async () => {
    const wiring = await start({ history: { seeded: true, entries: [] }, sessions: { seeded: true, sessions: [{ savedAt: 1, windows: [{ workspaces: [SITE] }] }] } })
    await expect(wiring.reopenInfo(null)).resolves.toStrictEqual({ roots: [SITE], servers: [] })
  })
})

describe('the first day: what was open is reopened once the old lists are read', () => {
  it('T-U-23.4.26 a window asking while the first day\'s seed still runs waits for it, and gets what was open with the saved layouts', async () => {
    state.recent = ['/work/notes']
    state.remote = [{ locator: SITE, connection: serverConnection, snapshot: siteSnapshot() } satisfies RemoteProjectEntry]
    let describe!: (value: unknown) => void
    state.loadProjectState = () => new Promise(resolve => { describe = resolve })
    const wiring = await start()
    const asked = wiring.reopenInfo(null)
    let answered = false
    void asked.then(() => { answered = true })
    await new Promise(resolve => setTimeout(resolve, 20))
    // The seed is still reading the folder's file: no answer yet.
    expect(answered).toBe(false)
    describe({ workspace: { name: 'Notes', panels: {} } })
    await expect(asked).resolves.toStrictEqual({ roots: ['/work/notes', SITE], servers: [{ rootPath: SITE, name: 'site', connection: serverConnection, snapshot: siteSnapshot() }] })
    expect(wiring.workspaceHistory().map(item => item.name)).toStrictEqual(['Notes', 'site'])
  })
})

describe('the first day happens once: a history or sessions file set aside later never reads the old lists again', () => {
  const OLD_REMOTE = { locator: SITE, connection: serverConnection, snapshot: siteSnapshot() } satisfies RemoteProjectEntry
  const setAside = async (name: string) => (await readdir(state.dir)).some(file => file.startsWith(`${name}.corrupt-`))

  /** The first day on a data folder whose old lists hold a folder and a server workspace. */
  async function firstDay(): Promise<Wiring> {
    state.recent = ['/work/notes']
    state.remote = [OLD_REMOTE]
    const wiring = await start()
    expect((await wiring.reopenInfo(null)).roots).toStrictEqual(['/work/notes', SITE])
    return wiring
  }

  /** Writes the first instance's pending changes, sets `file` aside as unreadable, and starts again. */
  async function startWithCorrupt(first: Wiring, file: string): Promise<Wiring> {
    first.flushWorkspaceHistory()
    await writeFile(join(state.dir, file), '{ not json')
    getRecentProjects.mockClear()
    getRemoteProjects.mockClear()
    return start()
  }

  it('T-U-23.4.26 a sessions file set aside: nothing reopens, the old lists aren\'t read, and the history is kept', async () => {
    const first = await firstDay()
    const next = await startWithCorrupt(first, 'sessions.json')
    await expect(next.reopenInfo(null)).resolves.toStrictEqual({ roots: [], servers: [] })
    expect(next.workspaceHistory().map(item => item.rootPath)).toStrictEqual(['/work/notes', SITE])
    expect(getRecentProjects).not.toHaveBeenCalled()
    expect(getRemoteProjects).not.toHaveBeenCalled()
    await expect(setAside('sessions.json')).resolves.toBe(true)
  })

  it('T-U-23.4.26 a history file set aside: it starts empty; a removed folder and a forgotten server\'s workspace don\'t come back', async () => {
    const first = await firstDay()
    first.removeFromHistory('/work/notes')
    first.forgetServerHistory({ runtimeIds: ['srv_abc'] })
    const next = await startWithCorrupt(first, 'workspace-history.json')
    expect(next.workspaceHistory()).toStrictEqual([])
    expect(next.historyRoots()).toStrictEqual([])
    await expect(next.reopenInfo(null)).resolves.toStrictEqual({ roots: [], servers: [] })
    expect(getRecentProjects).not.toHaveBeenCalled()
    expect(getRemoteProjects).not.toHaveBeenCalled()
    await expect(setAside('workspace-history.json')).resolves.toBe(true)
  })

  it('T-U-23.4.26 a data folder from before the mark (both files seeded) is marked at its start; both files set aside later start empty', async () => {
    state.recent = ['/work/notes']
    state.remote = [OLD_REMOTE]
    const first = await start({ history: { seeded: true, entries: [entry('/work/report', 1)] }, sessions: { seeded: true, sessions: [] } })
    await first.reopenInfo(null)
    await expect((readdir(state.dir))).resolves.toContain('first-day-done')
    first.flushWorkspaceHistory()
    await writeFile(join(state.dir, 'sessions.json'), '{ not json')
    const next = await startWithCorrupt(first, 'workspace-history.json')
    expect(next.workspaceHistory()).toStrictEqual([])
    await expect(next.reopenInfo(null)).resolves.toStrictEqual({ roots: [], servers: [] })
    expect(getRecentProjects).not.toHaveBeenCalled()
    expect(getRemoteProjects).not.toHaveBeenCalled()
  })
})

describe('server workspaces\' layouts are kept with the history', () => {
  it('T-U-23.4.26 a window saves the layouts of the server workspaces it holds; another window\'s and a dock window\'s saves are refused', async () => {
    const wiring = await start({ history: { seeded: true, entries: [entry(SITE, 1, { connection: serverConnection })] }, sessions: { seeded: true, sessions: [] } })
    state.owners.set('ws-site', 1)
    await invoke(WORKSPACE_SNAPSHOTS_SAVE, { id: 2 }, [{ rootPath: SITE, snapshot: siteSnapshot() }])
    await invoke(WORKSPACE_SNAPSHOTS_SAVE, { id: 9 }, [{ rootPath: SITE, snapshot: siteSnapshot() }])
    expect((await wiring.reopenInfo([SITE])).servers[0].snapshot).toBeUndefined()
    await invoke(WORKSPACE_SNAPSHOTS_SAVE, { id: 1 }, [{ rootPath: SITE, snapshot: siteSnapshot() }, { rootPath: '/work/notes', snapshot: { workspaceId: 'ws-site', workspaceName: 'notes', rootPath: '/work/notes' } }, 'junk'])
    expect((await wiring.reopenInfo([SITE])).servers[0].snapshot).toStrictEqual(siteSnapshot())
  })

  it('T-U-23.4.26 a layout saved the moment a server workspace connects, before its entry, is kept and reopens with its connection', async () => {
    const wiring = await start({ history: { seeded: true, entries: [] }, sessions: { seeded: true, sessions: [] } })
    state.owners.set('ws-site', 1)
    await invoke(WORKSPACE_SNAPSHOTS_SAVE, { id: 1 }, [{ rootPath: SITE, snapshot: siteSnapshot() }])
    await expect(wiring.reopenInfo([SITE])).resolves.toStrictEqual({ roots: [SITE], servers: [{ rootPath: SITE, name: 'site', connection: serverConnection, snapshot: siteSnapshot() }] })
  })

  it('T-U-23.4.26 a server workspace closed or pointed elsewhere loses its saved layout, keeping its entry; a local folder leaving changes nothing', async () => {
    const wiring = await start({ history: { seeded: true, entries: [entry(SITE, 1, { connection: serverConnection })], snapshots: { [SITE]: siteSnapshot() } }, sessions: { seeded: true, sessions: [] } })
    state.rootLeft!('/work/notes')
    expect((await wiring.reopenInfo([SITE])).servers[0].snapshot).toStrictEqual(siteSnapshot())
    state.rootLeft!(SITE)
    await expect(wiring.reopenInfo([SITE])).resolves.toStrictEqual({ roots: [SITE], servers: [{ rootPath: SITE, name: 'site', connection: serverConnection }] })
    expect(wiring.workspaceHistory().map(item => item.rootPath)).toStrictEqual([SITE])
  })

  it('T-U-23.4.26 Remove from list and Forget take the saved layout with the entry', async () => {
    const wiring = await start({ history: { seeded: true, entries: [entry(SITE, 1, { connection: serverConnection })], snapshots: { [SITE]: siteSnapshot() } }, sessions: { seeded: true, sessions: [] } })
    wiring.forgetServerHistory({ runtimeIds: ['srv_abc'] })
    await expect(wiring.reopenInfo([SITE])).resolves.toStrictEqual({ roots: [SITE], servers: [] })
  })
})

describe('a workspace declined at a start', () => {
  it('T-U-23.4.26 leaves the saved sessions, so the next start doesn\'t ask again; the history keeps it', async () => {
    const wiring = await start({
      history: { seeded: true, entries: [entry('/work/notes', 2), entry('/work/untrusted', 1)] },
      sessions: { seeded: true, sessions: [{ savedAt: 1, windows: [{ workspaces: ['/work/notes', '/work/untrusted'] }] }] },
    })
    await invoke(WORKSPACE_SESSIONS_DROP, { id: 9 }, '/work/untrusted')
    expect((await wiring.reopenInfo(null)).roots).toStrictEqual(['/work/notes', '/work/untrusted'])
    await invoke(WORKSPACE_SESSIONS_DROP, { id: 1 }, '/work/untrusted')
    expect((await wiring.reopenInfo(null)).roots).toStrictEqual(['/work/notes'])
    expect(wiring.workspaceHistory().map(item => item.rootPath)).toStrictEqual(['/work/notes', '/work/untrusted'])
  })
})

describe('a workspace given its folder after its window took it is in the history while it is open (REQ-024 AC1)', () => {
  it('T-U-23.4.26 a join that reaches its server: the workspace is listed at once, with its name and connection, most recent first', async () => {
    const wiring = await start({ history: { seeded: true, entries: [entry('/work/notes', 1)] }, sessions: { seeded: true, sessions: [] } })
    state.holders.set('ws-site', 1)
    state.folderGiven!({ id: 'ws-site', rootPath: SITE, name: 'site', connection: serverConnection })
    const listed = wiring.workspaceHistory()
    expect(listed.map(item => item.rootPath)).toStrictEqual([SITE, '/work/notes'])
    expect(listed[0]).toMatchObject({ name: 'site', connection: serverConnection })
    // And reopens from it as a server workspace.
    expect((await wiring.reopenInfo([SITE])).servers).toStrictEqual([{ rootPath: SITE, name: 'site', connection: serverConnection }])
  })

  it('T-U-23.4.26 a new workspace given a folder of this computer is listed; pointed at another, both are kept, the new one first', async () => {
    const wiring = await start({ history: { seeded: true, entries: [] }, sessions: { seeded: true, sessions: [] } })
    state.holders.set('ws-new', 1)
    state.folderGiven!({ id: 'ws-new', rootPath: '/work/first', name: 'first' })
    state.folderGiven!({ id: 'ws-new', rootPath: '/work/second', name: 'second' })
    expect(wiring.workspaceHistory().map(item => item.rootPath)).toStrictEqual(['/work/second', '/work/first'])
  })

  it('T-U-23.4.26 a workspace no main window has (a joined screen\'s on the server, the agent\'s) or given no folder is not listed', async () => {
    const wiring = await start({ history: { seeded: true, entries: [entry('/work/notes', 1)] }, sessions: { seeded: true, sessions: [] } })
    state.folderGiven!({ id: 'ws-served', rootPath: '/work/served', name: 'served' })
    state.holders.set('ws-cleared', 1)
    state.folderGiven!({ id: 'ws-cleared', rootPath: '', name: 'Untitled' })
    expect(wiring.workspaceHistory().map(item => item.rootPath)).toStrictEqual(['/work/notes'])
  })
})
