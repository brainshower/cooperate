// A workspace's artifacts are read from its folder: the artifact service is
// told when a workspace gets a local folder, and when it gives one up.
// These folders are made up: making the workspace's .cooperate folder there (REQ-010) is stood in for.
// Test Plan: always-on-server §4.4.1
vi.mock('./serve/serverFolders', () => ({ makeWorkspaceFolder: vi.fn(async () => ({ ok: true, made: true })) }))
vi.mock('./workspaceConfigStore', () => ({ releaseWorkspaceConfig: vi.fn(), loadWorkspaceConfig: vi.fn(async () => ({})), attachWorkspaceConfig: vi.fn(async () => ({})) }))
import { beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, IpcHandler>()

vi.mock('electron', () => ({
  dialog: { showMessageBox: vi.fn() },
  ipcMain: { handle: vi.fn((channel: string, handler: (...args: never[]) => unknown) => { handlers.set(channel, handler as IpcHandler) }) },
}))
vi.mock('./windowRegistry', () => ({ broadcastToAll: vi.fn(), mainWorkspaceHolder: vi.fn(), windowFromEvent: vi.fn(), closeWindowsForWorkspace: vi.fn() }))
vi.mock('./ipc/pathValidation', () => ({ addAllowedRoot: vi.fn(), removeAllowedRoot: vi.fn() }))
vi.mock('./workspaceRoots', () => ({ resolveTrustedWorkspaceRoot: vi.fn(async (root: string) => root) }))
// Upgrading the saved format has its own tests.
vi.mock('./workspaceUpgrade', () => ({ upgradeOnOpen: vi.fn(async () => undefined) }))
vi.mock('./projectLock', () => ({ acquireProjectLock: vi.fn(() => true), releaseProjectLock: vi.fn() }))
vi.mock('./runtime/runtimeManager', () => ({
  runtimes: { has: vi.fn(() => true), isConnected: vi.fn(() => true), resolve: vi.fn(() => ({ addAllowedRoot: vi.fn(async () => {}), removeAllowedRoot: vi.fn(async () => {}) })), onConnected: vi.fn(() => () => {}) },
}))
vi.mock('../skills/main/seedWorkspaceCliSkill', () => ({ seedCateCliSkill: vi.fn(async () => {}) }))

const { WORKSPACE_CREATE, WORKSPACE_UPDATE, WORKSPACE_REMOVE } = await import('../shared/ipc-channels')
const { registerWorkspaceHandlers, setWorkspaceArtifactLifecycle } = await import('./workspaceManager')

const [SITE, EMPTY, REMOTE, LATER, GONE, STURDY] = ['1', '2', '3', '4', '5', '6'].map(digit => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`)
const calls: string[] = []
const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args) as Promise<{ ok?: boolean }>

describe('the artifact lifecycle of a workspace', () => {
  beforeEach(() => {
    calls.length = 0
    registerWorkspaceHandlers()
    setWorkspaceArtifactLifecycle({ load: id => { calls.push(`load ${id}`) }, close: async id => { calls.push(`close ${id}`) } })
  })

  it('a workspace created with a local folder says its artifacts are there; one without a folder, or remote, does not', async () => {
    await expect(invoke(WORKSPACE_CREATE, { name: 'Site', rootPath: '/work/site', id: SITE })).resolves.toMatchObject({ ok: true })
    expect(calls).toStrictEqual([`load ${SITE}`])
    calls.length = 0
    await expect(invoke(WORKSPACE_CREATE, { name: 'Empty', id: EMPTY })).resolves.toMatchObject({ ok: true })
    await expect(invoke(WORKSPACE_CREATE, { name: 'Remote', rootPath: 'cooperate-runtime://srv_1/home/dev/site', id: REMOTE })).resolves.toMatchObject({ ok: true })
    expect(calls).toStrictEqual([])
  })

  it('a folder chosen later, or changed, drops the old folder\'s artifacts before the new ones are announced', async () => {
    await invoke(WORKSPACE_CREATE, { name: 'Later', id: LATER })
    await expect(invoke(WORKSPACE_UPDATE, LATER, { rootPath: '/work/later' })).resolves.toMatchObject({ ok: true })
    expect(calls).toStrictEqual([`close ${LATER}`, `load ${LATER}`])
    calls.length = 0
    await expect(invoke(WORKSPACE_UPDATE, LATER, { rootPath: '/work/elsewhere' })).resolves.toMatchObject({ ok: true })
    expect(calls).toStrictEqual([`close ${LATER}`, `load ${LATER}`])
    // A change that is not the folder touches nothing.
    calls.length = 0
    await expect(invoke(WORKSPACE_UPDATE, LATER, { name: 'Renamed' })).resolves.toMatchObject({ ok: true })
    expect(calls).toStrictEqual([])
  })

  it('a removed workspace gives its artifacts up; a lifecycle that fails does not stop the workspace opening', async () => {
    await invoke(WORKSPACE_CREATE, { name: 'Gone', rootPath: '/work/gone', id: GONE })
    calls.length = 0
    await invoke(WORKSPACE_REMOVE, GONE)
    expect(calls).toStrictEqual([`close ${GONE}`])
    setWorkspaceArtifactLifecycle({ load: () => { throw new Error('no windows yet') }, close: async () => {} })
    await expect(invoke(WORKSPACE_CREATE, { name: 'Sturdy', rootPath: '/work/sturdy', id: STURDY })).resolves.toMatchObject({ ok: true })
  })
})

// Covers: T-U-23.2.15
// Requirement (draft): REQ-015: When a workspace is removed, main shall announce it as closed once, so its browser pages close without a renderer call; removing an unknown workspace shall announce nothing.
describe('a removed workspace tells main it is closed', () => {
  it('WORKSPACE_REMOVE announces the workspace once; an unknown id announces nothing', async () => {
    registerWorkspaceHandlers()
    const { onWorkspaceClosed } = await import('./workspaceClosed')
    const closed: string[] = []
    const stop = onWorkspaceClosed(id => closed.push(id))
    const PAGES = '7'.repeat(8) + '-7777-4777-8777-' + '7'.repeat(12)
    await invoke(WORKSPACE_CREATE, { name: 'Pages', rootPath: '/work/pages', id: PAGES })
    await invoke(WORKSPACE_REMOVE, PAGES)
    await invoke(WORKSPACE_REMOVE, PAGES)
    stop()
    expect(closed).toStrictEqual([PAGES])
  })
})
