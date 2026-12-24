// A joined screen's own state, kept on this computer (Always-On Server Phase B,
// REQ-019 §7.3, REQ-022 AC2, AC3). Test Plan §4.6, T-U-23.2.20 (view and dock
// windows per screen) and T-I-23.2.22 (session per screen):
// always-on-server
//
// The live save and load handlers, with the joined server's files a stand-in
// runtime and this computer's store in memory. A joined screen's save writes
// nothing on the server and keeps its view, panel zooms and dock windows here;
// loading the workspace again gives the server's layout with this screen's own
// state over it, never the server window's dock windows or zoom.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  serverFiles: new Map<string, string>(),
  writes: [] as string[],
  screens: new Map<string, unknown>(),
  servesLayout: true,
}))

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => h.handlers.set(channel, fn) } }))
vi.mock('./logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('./windowRegistry', () => ({ broadcastToAll: vi.fn() }))
vi.mock('./projectStateGitignore', () => ({ ensureCateGitignore: vi.fn(async () => {}), CATE_GITIGNORE_CONTENT: '' }))
vi.mock('./projectLock', () => ({ holdsProjectLock: () => true, acquireProjectLock: () => true }))
vi.mock('./serve/joinedServer', () => ({ servesLayout: () => h.servesLayout }))
vi.mock('./workspaceFileRuntime', () => ({
  workspaceFileRuntime: () => ({
    path: '/work/repo',
    workspaceId: 'ws-1',
    runtime: { file: {
      readFile: async (file: string) => { const text = h.serverFiles.get(file); if (text === undefined) throw new Error('ENOENT'); return text },
      writeFile: async (file: string) => { h.writes.push(file) },
      mkdir: async () => {},
    } },
  }),
}))
vi.mock('./workspaceStateStore', () => ({
  getScreenState: (locator: string) => h.screens.get(locator) ?? null,
  setScreenState: (locator: string, state: unknown) => { h.screens.set(locator, state) },
}))

import { registerProjectStateHandlers } from './projectWorkspaceStore'
import { PROJECT_STATE_LOAD, PROJECT_STATE_SAVE } from '../shared/ipc-channels'
import { PROJECT_DIR } from '../shared/brandFolders'
import type { DetachedDockWindowSnapshot, ProjectSessionFile, ProjectWorkspaceFile } from '../shared/types'

const ROOT = 'cooperate-runtime://srv_abc/work/repo'
const SERVER_WS = `/work/repo/${PROJECT_DIR}/workspace.json`
const SERVER_SESSION = `/work/repo/${PROJECT_DIR}/session.json`

const layout = (zoomLevel: number, x: number): ProjectWorkspaceFile => ({
  version: 1, name: 'repo', color: '',
  panels: { 'p-1': { type: 'editor', title: 'notes' } },
  canvases: { 'c-1': { id: 'c-1', canvasNodes: {}, zoomLevel, viewportOffset: { x, y: 0 } } },
})
const dockWindow = (id: string): DetachedDockWindowSnapshot => ({ workspaceId: 'ws-1', id, bounds: { x: 10, y: 20, width: 600, height: 400 }, panels: {} } as unknown as DetachedDockWindowSnapshot)

registerProjectStateHandlers()
const save = (ws: ProjectWorkspaceFile, sess: ProjectSessionFile) => h.handlers.get(PROJECT_STATE_SAVE)!(null, ROOT, ws, sess) as Promise<void>
const load = () => h.handlers.get(PROJECT_STATE_LOAD)!(null, ROOT) as Promise<{ workspace: ProjectWorkspaceFile; session: ProjectSessionFile | null } | null>

beforeEach(() => {
  h.serverFiles.clear()
  h.writes.length = 0
  h.screens.clear()
  h.servesLayout = true
  // The server's files: its layout at its own window's view, its window's dock window and zoom.
  h.serverFiles.set(SERVER_WS, JSON.stringify(layout(0.6, 900)))
  h.serverFiles.set(SERVER_SESSION, JSON.stringify({ version: 1, panels: { 'p-1': { panelId: 'p-1', zoom: 2, workingDirectory: '/work/repo' } }, dockWindows: [dockWindow('server-dock')] }))
})

describe('T-I-23.2.22 a joined screen\'s session is kept on that computer', () => {
  it('a save writes nothing on the server and keeps this screen\'s view, panel zoom and dock windows here', async () => {
    await save(layout(1.4, -200), { version: 1, panels: { 'p-1': { panelId: 'p-1', zoom: 1.5 } }, dockWindows: [dockWindow('screen-dock')] })
    expect(h.writes).toStrictEqual([])
    expect(h.screens.get(ROOT)).toStrictEqual({
      views: { 'c-1': { zoomLevel: 1.4, viewportOffset: { x: -200, y: 0 } } },
      panelZooms: { 'p-1': 1.5 },
      dockWindows: [dockWindow('screen-dock')],
    })
  })
})

describe('T-U-23.2.20 reopened, a joined screen shows the server\'s layout with its own view and dock windows', () => {
  it('the layout is the server\'s; the view, the panel\'s zoom and the dock windows are this screen\'s', async () => {
    await save(layout(1.4, -200), { version: 1, panels: { 'p-1': { panelId: 'p-1', zoom: 1.5 } }, dockWindows: [dockWindow('screen-dock')] })
    const loaded = (await load())!
    expect(loaded.workspace.panels).toStrictEqual({ 'p-1': { type: 'editor', title: 'notes' } })
    expect(loaded.workspace.canvases!['c-1']).toMatchObject({ zoomLevel: 1.4, viewportOffset: { x: -200, y: 0 } })
    expect(loaded.session!.panels['p-1']).toStrictEqual({ panelId: 'p-1', zoom: 1.5, workingDirectory: '/work/repo' })
    expect(loaded.session!.dockWindows).toStrictEqual([dockWindow('screen-dock')])
  })

  it('nothing kept here yet: the server window\'s dock windows and zoom are never shown on this screen', async () => {
    const loaded = (await load())!
    expect(loaded.session!.dockWindows).toBeUndefined()
    expect(loaded.session!.panels['p-1']).toStrictEqual({ panelId: 'p-1', workingDirectory: '/work/repo' })
    expect(loaded.workspace.canvases!['c-1']).toMatchObject({ zoomLevel: 0.6, viewportOffset: { x: 900, y: 0 } })
  })

  it('a canvas this screen never showed keeps the server\'s view; a canvas gone from the layout isn\'t brought back', async () => {
    await save({ ...layout(1.4, -200), canvases: { 'c-old': { id: 'c-old', canvasNodes: {}, zoomLevel: 3, viewportOffset: { x: 1, y: 1 } } } }, { version: 1, panels: {} })
    const loaded = (await load())!
    expect(Object.keys(loaded.workspace.canvases!)).toStrictEqual(['c-1'])
    expect(loaded.workspace.canvases!['c-1']).toMatchObject({ zoomLevel: 0.6 })
  })

  it('a workspace on a back end of its own (no serve.layout) keeps its files as they are', async () => {
    h.servesLayout = false
    await save(layout(1.4, -200), { version: 1, panels: {} })
    expect(h.screens.size).toBe(0)
    const loaded = (await load())!
    expect(loaded.session!.dockWindows).toStrictEqual([dockWindow('server-dock')])
  })
})
