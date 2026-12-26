// These folders are made up: making the workspace's .cooperate folder there (REQ-010) is stood in for.
vi.mock('./serve/serverFolders', () => ({ makeWorkspaceFolder: vi.fn(async () => ({ ok: true, made: true })) }))
vi.mock('./workspaceConfigStore', () => ({ releaseWorkspaceConfig: vi.fn(), loadWorkspaceConfig: vi.fn(async () => ({})), attachWorkspaceConfig: vi.fn(async () => ({})) }))
import { beforeEach, describe, expect, it, vi, test } from 'vitest'
import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown

const handlers = new Map<string, IpcHandler>()
const connectedListeners: Array<(id: string, runtime: typeof remoteRuntime) => void> = []
const fireConnected = (id: string): void => {
  for (const listener of connectedListeners) listener(id, remoteRuntime)
}
let connected = false

const remoteRuntime = {
  addAllowedRoot: vi.fn(async () => {}),
  removeAllowedRoot: vi.fn(async () => {}),
}

vi.mock('electron', () => ({
  dialog: { showMessageBox: vi.fn() },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: never[]) => unknown) => {
      handlers.set(channel, handler as IpcHandler)
    }),
  },
}))
vi.mock('./windowRegistry', async importOriginal => ({
  ...await importOriginal<typeof import('./windowRegistry')>(),
  broadcastToAll: vi.fn(),
  windowFromEvent: vi.fn((event: { window?: BrowserWindow }) => event.window),
  closeWindowsForWorkspace: vi.fn(),
}))
vi.mock('./windows/reveal', () => ({ IS_E2E: true }))
vi.mock('./ipc/pathValidation', () => ({
  addAllowedRoot: vi.fn(),
  removeAllowedRoot: vi.fn(),
}))
vi.mock('./workspaceRoots', () => ({ resolveTrustedWorkspaceRoot: vi.fn() }))
vi.mock('./projectLock', () => ({ acquireProjectLock: vi.fn(), releaseProjectLock: vi.fn() }))
vi.mock('./runtime/runtimeManager', () => ({
  runtimes: {
    has: vi.fn(() => connected),
    isConnected: vi.fn(() => connected),
    resolve: vi.fn(() => remoteRuntime),
    onConnected: vi.fn((listener: (typeof connectedListeners)[number]) => {
      connectedListeners.push(listener)
      return () => {}
    }),
  },
}))
vi.mock('../skills/main/seedWorkspaceCliSkill', () => ({ seedCateCliSkill: vi.fn(async () => {}) }))

const { WORKSPACE_ACTIVATE, WORKSPACE_CREATE, WORKSPACE_SELECT, WORKSPACE_UPDATE } = await import('../shared/ipc-channels')
const { registerWorkspaceHandlers } = await import('./workspaceManager')
const { mainWorkspaceOwner, registerWindow } = await import('./windowRegistry')
const { seedCateCliSkill } = await import('../skills/main/seedWorkspaceCliSkill')
const { resolveTrustedWorkspaceRoot } = await import('./workspaceRoots')

test('keeps the active workspace in its own window and forwards its sibling to the other window', async () => {
  registerWorkspaceHandlers()
  const create = handlers.get(WORKSPACE_CREATE)!
  const activate = handlers.get(WORKSPACE_ACTIVATE)!
  const first = Object.assign(new EventEmitter(), { id: 101, isDestroyed: () => false, webContents: { send: vi.fn() } })
  const second = Object.assign(new EventEmitter(), { id: 102, isDestroyed: () => false, webContents: { send: vi.fn() } })
  registerWindow(first as unknown as BrowserWindow, 'main')
  registerWindow(second as unknown as BrowserWindow, 'main')
  try {
    await expect(create({ window: first }, { id: 'workspace-active' })).resolves.toMatchObject({ ok: true })
    await expect(create({ window: second }, {
      id: 'workspace-saved',
      rootPath: 'cooperate-runtime://srv_other/home/dev/saved',
      deferActivation: true,
    })).resolves.toMatchObject({ ok: true })
    expect(mainWorkspaceOwner('workspace-saved')).toBeUndefined()

    await expect(Promise.all([
      activate({ window: second }, 'workspace-saved'),
      activate({ window: first }, 'workspace-saved'),
    ])).resolves.toStrictEqual(['restore', 'forwarded'])
    expect(mainWorkspaceOwner('workspace-active')).toBe(first.id)
    expect(mainWorkspaceOwner('workspace-saved')).toBe(second.id)
    expect(second.webContents.send).toHaveBeenCalledWith(WORKSPACE_SELECT, 'workspace-saved')
    // The owner comes forward (REQ-026 AC5); a test copy records it instead of focusing it.
    expect((globalThis as { __cateE2E?: { broughtForward?: number[] } }).__cateE2E?.broughtForward).toStrictEqual([second.id])
  } finally {
    delete (globalThis as { __cateE2E?: unknown }).__cateE2E
    first.emit('closed')
    second.emit('closed')
  }
})

describe('remote workspace root scopes', () => {
  beforeEach(() => {
    connected = false
    remoteRuntime.addAllowedRoot.mockReset().mockResolvedValue(undefined)
    remoteRuntime.removeAllowedRoot.mockReset().mockResolvedValue(undefined)
  })

  it('registers roots by workspace id and replays them after connection and reconnect', async () => {
    connectedListeners.length = 0
    registerWorkspaceHandlers()
    const create = handlers.get(WORKSPACE_CREATE)
    expect(create).toBeDefined()

    const runtimeId = 'srv_runtime'
    const workspaceId = 'workspace-alpha'
    const root = '/home/dev/project'
    await create!({}, {
      id: workspaceId,
      name: 'Project',
      rootPath: `cooperate-runtime://${runtimeId}${root}`,
    })

    // The workspace is restored before its runtime connects, so no live handle
    // exists yet. Initial connection must replay it under the workspace id (not
    // the runtime id carried by the locator).
    expect(remoteRuntime.addAllowedRoot).not.toHaveBeenCalled()
    connected = true
    fireConnected(runtimeId)
    expect(remoteRuntime.addAllowedRoot).toHaveBeenLastCalledWith(root, workspaceId)
    expect(workspaceId).not.toBe(runtimeId)

    // A live daemon accepts newly-created workspaces immediately.
    const secondId = 'workspace-beta'
    const secondRoot = '/home/dev/other'
    await create!({}, {
      id: secondId,
      name: 'Other',
      rootPath: `cooperate-runtime://${runtimeId}${secondRoot}`,
    })
    expect(remoteRuntime.addAllowedRoot).toHaveBeenLastCalledWith(secondRoot, secondId)

    // Reconnect creates a fresh daemon root registry; both workspace scopes are
    // replayed onto the replacement runtime.
    remoteRuntime.addAllowedRoot.mockClear()
    fireConnected(runtimeId)
    expect(remoteRuntime.addAllowedRoot.mock.calls).toStrictEqual([
      [root, workspaceId],
      [secondRoot, secondId],
    ])
  })

  it('seeds the cooperate-cli skill at create, at rootPath attach, and on runtime connect', async () => {
    connectedListeners.length = 0
    registerWorkspaceHandlers()
    const create = handlers.get(WORKSPACE_CREATE)!
    const update = handlers.get(WORKSPACE_UPDATE)!
    const seed = vi.mocked(seedCateCliSkill)
    seed.mockClear()

    const runtimeId = 'srv_seeding'
    const locator = (p: string): string => `cooperate-runtime://${runtimeId}${p}`

    // Open with a folder → seed attempt for that root.
    await create({}, { id: 'workspace-seed-a', name: 'A', rootPath: locator('/home/dev/a') })
    expect(seed).toHaveBeenLastCalledWith(locator('/home/dev/a'), { scopeId: 'workspace-seed-a' })

    // A rootless workspace seeds nothing until a folder is attached (the local
    // folder-pick / remote-attach path, which lands as an update).
    await create({}, { id: 'workspace-seed-b', name: 'B' })
    expect(seed).toHaveBeenCalledTimes(1)
    await update({}, 'workspace-seed-b', { rootPath: locator('/home/dev/b') })
    expect(seed).toHaveBeenLastCalledWith(locator('/home/dev/b'), { scopeId: 'workspace-seed-b' })

    // Runtime (re)connect replays seeding for every workspace on that runtime —
    // the moment a REMOTE workspace can actually seed.
    seed.mockClear()
    fireConnected(runtimeId)
    await vi.waitFor(() => expect(seed.mock.calls.map(([root]) => root).sort()).toStrictEqual([
      locator('/home/dev/a'),
      locator('/home/dev/b'),
    ]))

    // Other runtimes' connects don't touch these workspaces.
    seed.mockClear()
    fireConnected('srv_other')
    expect(seed).not.toHaveBeenCalled()
  })

  it('rejects workspace creation when path aliases resolve to an open root', async () => {
    registerWorkspaceHandlers()
    const create = handlers.get(WORKSPACE_CREATE)!
    const resolveRoot = vi.mocked(resolveTrustedWorkspaceRoot)
    resolveRoot.mockResolvedValue('/canonical/project')

    const first = await create({}, {
      id: 'workspace-canonical-a',
      name: 'A',
      rootPath: '/alias/a',
    }) as { ok: boolean }
    const duplicate = await create({}, {
      id: 'workspace-canonical-b',
      name: 'B',
      rootPath: '/alias/b',
    }) as {
      ok: boolean
      error?: { code: string; conflictingWorkspaceId?: string }
    }

    expect(first.ok).toBe(true)
    expect(duplicate).toStrictEqual({
      ok: false,
      error: {
        code: 'DUPLICATE_ROOT',
        message: 'This folder is already open in another workspace: /canonical/project',
        conflictingWorkspaceId: 'workspace-canonical-a',
      },
    })
  })

  it('waits for a connected daemon to acknowledge the root before creation completes', async () => {
    registerWorkspaceHandlers()
    connected = true
    let acknowledge!: () => void
    remoteRuntime.addAllowedRoot.mockReturnValueOnce(new Promise<void>((resolve) => { acknowledge = resolve }))
    const create = handlers.get(WORKSPACE_CREATE)!
    const pending = create({}, {
      id: 'workspace-pending',
      name: 'Pending',
      rootPath: 'cooperate-runtime://srv_pending/home/dev/pending',
    }) as Promise<{ ok: boolean }>
    let completed = false
    void pending.then(() => { completed = true })
    await Promise.resolve()
    expect(remoteRuntime.addAllowedRoot).toHaveBeenCalledWith('/home/dev/pending', 'workspace-pending')
    expect(completed).toBe(false)
    acknowledge()
    expect((await pending).ok).toBe(true)
  })

  it('rejects failed daemon registration without treating the workspace as open', async () => {
    registerWorkspaceHandlers()
    connected = true
    remoteRuntime.addAllowedRoot.mockRejectedValueOnce(new Error('registration refused'))
    const create = handlers.get(WORKSPACE_CREATE)!
    const failed = await create({}, {
      id: 'workspace-failed',
      rootPath: 'cooperate-runtime://srv_failed/home/dev/failed',
    }) as { ok: boolean; error?: { code: string; message: string } }
    expect(failed).toMatchObject({
      ok: false,
      error: { code: 'ROOT_REGISTRATION_FAILED', message: 'Could not register workspace root: registration refused' },
    })
    remoteRuntime.addAllowedRoot.mockClear()
    fireConnected('srv_failed')
    expect(remoteRuntime.addAllowedRoot).not.toHaveBeenCalledWith('/home/dev/failed', 'workspace-failed')
  })

  it('keeps the previous root when an updated root is rejected by the daemon', async () => {
    registerWorkspaceHandlers()
    connected = true
    const create = handlers.get(WORKSPACE_CREATE)!
    const update = handlers.get(WORKSPACE_UPDATE)!
    const oldRoot = 'cooperate-runtime://srv_update/home/dev/old'
    const newRoot = 'cooperate-runtime://srv_update/home/dev/new'
    expect((await create({}, { id: 'workspace-update', rootPath: oldRoot }) as { ok: boolean }).ok).toBe(true)
    remoteRuntime.addAllowedRoot.mockRejectedValueOnce(new Error('registration refused'))
    const failed = await update({}, 'workspace-update', { rootPath: newRoot }) as { ok: boolean; error?: { code: string } }
    expect(failed).toMatchObject({ ok: false, error: { code: 'ROOT_REGISTRATION_FAILED' } })
    expect(remoteRuntime.removeAllowedRoot).not.toHaveBeenCalledWith('/home/dev/old', 'workspace-update')
    remoteRuntime.addAllowedRoot.mockClear()
    fireConnected('srv_update')
    expect(remoteRuntime.addAllowedRoot).toHaveBeenCalledWith('/home/dev/old', 'workspace-update')
    expect(remoteRuntime.addAllowedRoot).not.toHaveBeenCalledWith('/home/dev/new', 'workspace-update')
  })
})
