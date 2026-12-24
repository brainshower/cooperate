// Workspace search handlers — the renderer's search and index status, run on the workspace's runtime
// Test Plans: board-and-map-search §4.1.1, chat-search §4.1.1, artifacts §4.6.3
// NO-TRACE: the option cleaning, path re-encoding, cold-index notice and refusals have no plan case
// of their own; they are the handler's contract with the search surface.
//
// Faked: Electron, the window registry and the runtime (its search and status are the search
// runtime's, a process edge; its `stat` is the runtime's real file capability on a temp folder).
// The workspace list (`../workspaceManager`) is faked: a workspace only enters it by being opened
// through the app. The board-and-map, chat and artifact scopes are faked: their registries load
// from a workspace opened through the app, and their own rules are proven in
// src/main/search/*.test.ts. Each fake answers only the person's request (`{ kind: 'human' }`),
// so the tests see that the handler asks for the person's view.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceSearchItemFolder, WorkspaceSearchArtifactSource, WorkspaceSearchChatSource, WorkspaceSearchResult, WorkspaceSearchStatus } from '../../shared/workspaceSearch'
import type { FileHost } from '../runtime/types'
import type { SearchCaller } from '../search/boardMapSearchScope'
import { makeTestTemp } from '../../test/testTempFolder'

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>

const electron = vi.hoisted(() => ({ handlers: new Map<string, Handler>() }))
const workspaces = vi.hoisted(() => new Map<string, { rootPath: string }>())
const runtime = vi.hoisted(() => ({
  file: {} as Partial<FileHost>,
}))
const scopes = vi.hoisted(() => ({
  folders: [] as WorkspaceSearchItemFolder[],
  chats: [] as WorkspaceSearchChatSource[],
  archivedChats: [] as WorkspaceSearchChatSource[],
  artifacts: [] as WorkspaceSearchArtifactSource[],
}))

vi.mock(import('electron'), () => ({
  ipcMain: { handle: (channel: string, handler: Handler) => { electron.handlers.set(channel, handler) } },
}) as unknown as typeof import('electron'))
vi.mock(import('../windowRegistry'), () => ({
  windowFromEvent: (event: { windowId?: number }) => (event.windowId === undefined ? undefined : { id: event.windowId }),
}) as unknown as typeof import('../windowRegistry'))
vi.mock(import('../workspaceManager'), () => ({
  getWorkspaceInfo: (id: string) => workspaces.get(id) as ReturnType<typeof import('../workspaceManager').getWorkspaceInfo>,
}))
vi.mock(import('../runtime/runtimeManager'), async () => {
  const { parseLocator } = await import('../../shared/runtimeLocator')
  return {
    resolveLocator: (locator: string) => ({ ...parseLocator(locator), runtime: { file: runtime.file } }),
  } as unknown as typeof import('../runtime/runtimeManager')
})
vi.mock(import('../search/boardMapSearchScope'), () => ({
  boardMapSearchScope: async (_workspaceId: string, caller: SearchCaller) => (caller.kind === 'human' ? scopes.folders : []),
  enrichBoardMapHits: (result: WorkspaceSearchResult) => result,
}))
vi.mock(import('../search/chatSearchScope'), () => ({
  chatSearchScope: async (_workspaceId: string, caller: SearchCaller, _sources?: unknown, includeArchived = false) =>
    (caller.kind === 'human' ? [...scopes.chats, ...(includeArchived ? scopes.archivedChats : [])] : []),
}))
vi.mock(import('../search/artifactSearchScope'), async importOriginal => ({
  ...await importOriginal(),
  artifactSearchScope: async () => scopes.artifacts,
}))

const { registerWorkspaceSearchHandlers } = await import('./workspaceSearch')
const { WORKSPACE_SEARCH, WORKSPACE_SEARCH_STATUS, WORKSPACE_SEARCH_INDEXING } = await import('../../shared/ipc-channels')
const { PROJECT_DIR } = await import('../../shared/brandFolders')
const { statEntry } = await import('../../runtime/capabilities/file')
const { shownText, taggedRef, untaggedText } = await import('../../shared/i18n/messageError')

const REMOTE_ROOT = 'cooperate-runtime://srv_test/remote/project'
const NO_HITS: WorkspaceSearchResult = { hits: [], stats: { indexed: 0, total: 0, failed: 0, failures: [] } }
const DEFAULT_OPTIONS = {
  query: '', mode: 'rank', limit: 20, includes: [], excludes: [], respectIgnore: true, matchCase: false, wholeWord: false,
  itemFolders: [], chats: [], artifacts: [],
}

const search = (event: object, ...args: unknown[]) => electron.handlers.get(WORKSPACE_SEARCH)!(event, ...args)
const searchStatus = (event: object, ...args: unknown[]) => electron.handlers.get(WORKSPACE_SEARCH_STATUS)!(event, ...args)

let root: string
let workspaceSearch: ReturnType<typeof vi.fn<NonNullable<FileHost['workspaceSearch']>>>
let workspaceStatus: ReturnType<typeof vi.fn<NonNullable<FileHost['workspaceStatus']>>>

beforeAll(() => {
  registerWorkspaceSearchHandlers()
})

beforeEach(() => {
  root = fs.realpathSync(makeTestTemp('workspace-search-'))
  workspaces.set('workspace-1', { rootPath: REMOTE_ROOT })
  workspaceSearch = vi.fn<NonNullable<FileHost['workspaceSearch']>>().mockResolvedValue(NO_HITS)
  workspaceStatus = vi.fn<NonNullable<FileHost['workspaceStatus']>>().mockResolvedValue({ indexed: 0, total: 0, failed: 0, failures: [] })
  runtime.file = { stat: path => statEntry(path), workspaceSearch, workspaceStatus }
  scopes.folders = []
  scopes.chats = []
  scopes.archivedChats = []
  scopes.artifacts = []
})

afterEach(() => {
  workspaces.clear()
  fs.chmodSync(root, 0o700)
  fs.rmSync(root, { recursive: true, force: true })
})

describe('WORKSPACE_SEARCH', () => {
  it('runs the search on the workspace\'s runtime, for the asking window and the workspace', async () => {
    await search({ windowId: 41 }, 'workspace-1', { query: 'needle', mode: 'rank' })

    expect(workspaceSearch).toHaveBeenCalledExactlyOnceWith('/remote/project', { ...DEFAULT_OPTIONS, query: 'needle' }, { ownerWindowId: 41, scopeId: 'workspace-1' })
  })

  it('names the hits and failures of a remote workspace by its runtime, so they open there', async () => {
    workspaceSearch.mockResolvedValue({
      hits: [{ path: '/remote/project/Quarterly Plan.pdf', section: 'p2', sectionLabel: 'p. 2', score: 0.73, snippet: 'needle' }],
      stats: { indexed: 4, total: 5, failed: 1, failures: [{ path: '/remote/project/broken.docx', reason: 'corrupt' }] },
      cursor: '20',
    })

    const result = await search({ windowId: 41 }, 'workspace-1', { query: 'needle' })

    expect(result).toStrictEqual({
      hits: [{ path: 'cooperate-runtime://srv_test/remote/project/Quarterly%20Plan.pdf', section: 'p2', sectionLabel: 'p. 2', score: 0.73, snippet: 'needle' }],
      stats: { indexed: 4, total: 5, failed: 1, failures: [{ path: 'cooperate-runtime://srv_test/remote/project/broken.docx', reason: 'corrupt' }] },
      cursor: '20',
    })
  })

  it('leaves the paths of a local workspace as plain paths', async () => {
    workspaces.set('workspace-1', { rootPath: root })
    workspaceSearch.mockResolvedValue({
      hits: [{ path: path.join(root, 'plan notes.md'), section: 'l3', sectionLabel: 'line 3', score: 0.42, snippet: 'needle' }],
      stats: { indexed: 1, total: 2, failed: 1, failures: [{ path: path.join(root, 'broken notes.md'), reason: 'unreadable' }] },
    })

    const result = await search({ windowId: 12 }, 'workspace-1', { query: 'needle' })

    expect(workspaceSearch).toHaveBeenCalledExactlyOnceWith(root, { ...DEFAULT_OPTIONS, query: 'needle' }, { ownerWindowId: 12, scopeId: 'workspace-1' })
    expect(result).toStrictEqual({
      hits: [{ path: path.join(root, 'plan notes.md'), section: 'l3', sectionLabel: 'line 3', score: 0.42, snippet: 'needle' }],
      stats: { indexed: 1, total: 2, failed: 1, failures: [{ path: path.join(root, 'broken notes.md'), reason: 'unreadable' }] },
    })
  })

  it('keeps the options a caller may set when they are valid', async () => {
    await search({}, 'workspace-1', {
      query: 'needle', mode: 'regex', limit: 50, cursor: '40', includes: ['*.md'], excludes: ['private/**'],
      respectIgnore: false, matchCase: true, wholeWord: true, extensions: ['acme.crm', 'Not An Id', 'acme.crm'],
    })

    expect(workspaceSearch.mock.calls[0][1]).toStrictEqual({
      ...DEFAULT_OPTIONS, query: 'needle', mode: 'regex', limit: 50, cursor: '40', includes: ['*.md'], excludes: ['private/**'],
      respectIgnore: false, matchCase: true, wholeWord: true, extensions: ['acme.crm'],
    })
  })

  it('replaces malformed options with their defaults before they reach the runtime', async () => {
    await search({}, 'workspace-1', {
      query: 23,
      mode: 'shell',
      limit: Number.POSITIVE_INFINITY,
      cursor: { offset: 4 },
      includes: ['*.md', 7, null],
      excludes: 'private/**',
      respectIgnore: 'no',
      matchCase: 1,
      wholeWord: 'yes',
    })

    expect(workspaceSearch.mock.calls[0][1]).toStrictEqual({ ...DEFAULT_OPTIONS, includes: ['*.md'] })
  })

  it.each([
    { limit: 5000, sent: 1000 },
    { limit: 0, sent: 1 },
    { limit: 7.9, sent: 7 },
  ])('holds a result limit of $limit to $sent', async ({ limit, sent }) => {
    await search({}, 'workspace-1', { query: 'needle', limit })

    expect(workspaceSearch.mock.calls[0][1].limit).toBe(sent)
  })

  // Requirement: REQ-001: When the person searches, the main process shall take the board and map folders from the registries, never from the caller, and shall keep only known kinds and a true includeArchived.
  it('T-U-004 board and map folders come from the main process, never the renderer; kinds and archived are kept', async () => {
    scopes.folders = [{ path: `${PROJECT_DIR}/boards/q4`, kind: 'board' }]

    await search({}, 'workspace-1', {
      query: 'vendor',
      itemFolders: [{ path: '../../etc', kind: 'board' }],
      kinds: ['board', 'nope', 'board', 'map'],
      includeArchived: true,
    })

    expect(workspaceSearch.mock.calls[0][1]).toStrictEqual({
      ...DEFAULT_OPTIONS, query: 'vendor', kinds: ['board', 'map'], includeArchived: true,
      itemFolders: [{ path: `${PROJECT_DIR}/boards/q4`, kind: 'board' }],
    })
  })

  it('drops kinds and includeArchived that are not a list and true', async () => {
    await search({}, 'workspace-1', { query: 'vendor', kinds: 'board', includeArchived: 'yes' })

    expect(workspaceSearch.mock.calls[0][1]).toStrictEqual({ ...DEFAULT_OPTIONS, query: 'vendor' })
  })

  // Requirement: REQ-001, REQ-008: When the person searches, the main process shall take the chats from the workspace's chat list, never from the caller, and shall accept `chat` as a kind.
  it('T-U-005 chats come from the main process, never the renderer; chat is a known kind and archived chats join on request', async () => {
    scopes.chats = [{ id: 'chat-1', title: 'Vendor call' }]
    scopes.archivedChats = [{ id: 'chat-0', title: 'Old vendor call', archived: true }]

    await search({}, 'workspace-1', {
      query: 'vendor',
      chats: [{ id: 'injected', title: 'Injected', transcript: `${PROJECT_DIR}/agent/mcp.json` }],
      kinds: ['chat', 'nope'],
      includeArchived: true,
    })

    expect(workspaceSearch.mock.calls[0][1]).toMatchObject({
      kinds: ['chat'],
      chats: [{ id: 'chat-1', title: 'Vendor call' }, { id: 'chat-0', title: 'Old vendor call', archived: true }],
    })
  })

  // Covers: T-I-011
  // Requirement: REQ-027: When the person searches the workspace, an artifact hit shall come back with its id and label and no path or text snippet, found among the workspace's own artifacts.
  it('artifacts come from the main process, never the renderer; an artifact hit comes back with its id and label and no path or snippet', async () => {
    scopes.artifacts = [{ id: 'art_1a2b3c', label: 'Vendor comparison', folder: `${PROJECT_DIR}/artifacts/vendor-comparison` }]
    workspaceSearch.mockResolvedValue({
      hits: [
        { path: `/remote/project/${PROJECT_DIR}/artifacts/art_1a2b3c`, section: 's', sectionLabel: 'S', score: 1, snippet: 'inside', artifact: { id: 'art_1a2b3c', label: 'Vendor comparison' } },
        { path: '/remote/project/notes.md', section: 's1', sectionLabel: 'Notes', score: 0.5, snippet: 'vendor list', line: 2 },
      ],
      stats: { indexed: 1, total: 1, failed: 0, failures: [] },
      kindCounts: { file: 1, board: 0, map: 0, chat: 0, artifact: 1 },
    })

    const result = await search({}, 'workspace-1', {
      query: 'vendor', kinds: ['artifact', 'file'],
      artifacts: [{ id: 'art_ffffff', label: 'Injected', folder: 'src' }],
    }) as WorkspaceSearchResult

    expect(workspaceSearch.mock.calls[0][1]).toMatchObject({ kinds: ['artifact', 'file'], artifacts: scopes.artifacts })
    expect(result.hits).toStrictEqual([
      { path: '', section: '', sectionLabel: '', score: 1, snippet: '', artifact: { id: 'art_1a2b3c', label: 'Vendor comparison' } },
      { path: 'cooperate-runtime://srv_test/remote/project/notes.md', section: 's1', sectionLabel: 'Notes', score: 0.5, snippet: 'vendor list', line: 2 },
    ])
    expect(result.kindCounts).toStrictEqual({ file: 1, board: 0, map: 0, chat: 0, artifact: 1 })
  })

  describe('the cold-index notice, when the caller names a request', () => {
    const sender = () => ({ send: vi.fn<(channel: string, payload: unknown) => void>(), isDestroyed: () => false })

    beforeEach(() => {
      workspaces.set('workspace-1', { rootPath: root })
    })

    it('tells the window the index is being built when the workspace has no index yet', async () => {
      const event = { windowId: 41, sender: sender() }

      await search(event, 'workspace-1', { query: 'needle' }, 'cold-1')

      expect(event.sender.send).toHaveBeenCalledExactlyOnceWith(WORKSPACE_SEARCH_INDEXING, { requestId: 'cold-1' })
      expect(workspaceStatus).not.toHaveBeenCalled()
    })

    it('says nothing when the index exists', async () => {
      fs.mkdirSync(path.join(root, PROJECT_DIR))
      fs.writeFileSync(path.join(root, PROJECT_DIR, 'workspace-search.sqlite'), '')
      const event = { windowId: 41, sender: sender() }

      await search(event, 'workspace-1', { query: 'needle' }, 'warm-2')

      expect(event.sender.send).not.toHaveBeenCalled()
    })

    it('says nothing when the index cannot be checked, rather than calling it cold', async () => {
      fs.mkdirSync(path.join(root, PROJECT_DIR))
      fs.chmodSync(root, 0o000)
      const event = { windowId: 41, sender: sender() }

      await search(event, 'workspace-1', { query: 'needle' }, 'unknown-3')

      expect(event.sender.send).not.toHaveBeenCalled()
    })

    it('says nothing when the caller names no request', async () => {
      const event = { windowId: 41, sender: sender() }

      await search(event, 'workspace-1', { query: 'needle' })

      expect(event.sender.send).not.toHaveBeenCalled()
    })
  })

  it('passes a runtime failure on rather than answering with an empty result', async () => {
    const failure = new Error('runtime disconnected')
    workspaceSearch.mockRejectedValue(failure)

    await expect(search({}, 'workspace-1', { query: 'needle' })).rejects.toBe(failure)
  })

  it('refuses an unknown workspace with its message key in the text that crosses IPC, shown in English', async () => {
    const error = await search({}, 'missing', { query: 'needle' }).then(() => undefined, (e: Error) => e)
    const arrived = `Error invoking remote method 'workspaceSearch:search': Error: ${error!.message}`

    expect(error).toMatchObject({ code: 'workspace-not-found' })
    expect(taggedRef(arrived)).toStrictEqual({ key: 'panels:search.errors.workspaceNotFound' })
    expect(untaggedText(error!.message)).toBe('Workspace not found')
    expect(shownText(arrived)).toBe("Error invoking remote method 'workspaceSearch:search': Error: Workspace not found")
  })

  it('refuses when the workspace\'s runtime cannot search', async () => {
    runtime.file = { stat: path => statEntry(path) }

    await expect(search({}, 'workspace-1', { query: 'needle' })).rejects.toMatchObject({ code: 'search-unavailable' })
  })
})

describe('WORKSPACE_SEARCH_STATUS', () => {
  it('returns the runtime\'s counts with failure paths named by its runtime', async () => {
    const status: WorkspaceSearchStatus = { indexed: 4, total: 5, failed: 1, failures: [{ path: '/remote/project/broken.docx', reason: 'corrupt' }] }
    workspaceStatus.mockResolvedValue(status)

    const result = await searchStatus({ windowId: 9 }, 'workspace-1')

    expect(workspaceStatus).toHaveBeenCalledExactlyOnceWith('/remote/project', { ownerWindowId: 9, scopeId: 'workspace-1' })
    expect(result).toStrictEqual({ ...status, failures: [{ path: 'cooperate-runtime://srv_test/remote/project/broken.docx', reason: 'corrupt' }] })
  })

  it('refuses an unknown workspace', async () => {
    await expect(searchStatus({}, 'missing')).rejects.toMatchObject({ code: 'workspace-not-found' })
  })

  it('refuses when the workspace\'s runtime cannot report status', async () => {
    runtime.file = { stat: path => statEntry(path) }

    await expect(searchStatus({}, 'workspace-1')).rejects.toMatchObject({ code: 'status-unavailable' })
  })
})
