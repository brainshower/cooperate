// A folder-less workspace that is pointed at a folder on a machine that hasn't connected
// yet: the background chosen without a folder must be written once that machine connects.
// Runs the real workspace manager and the real Workspace Configuration store together.
// Test Plan: always-on-server-fixes §4.6.2
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { makeTestTemp } from '../test/testTempFolder'

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
const state = vi.hoisted(() => ({
  dir: '',
  connected: false,
  handlers: new Map<string, Handler>(),
  connectListeners: [] as Array<(id: string, runtime: unknown) => void>,
}))
const runtimeId = 'srv_reconnect'
const hostRoot = '/projects/demo'
const root = `cooperate-runtime://${runtimeId}${hostRoot}`
const remoteFile = `${hostRoot}/.cooperate/workspace-config.json`
const onDisk = (file: string): string => path.join(state.dir, file)
const remoteRuntime = {
  id: runtimeId,
  addAllowedRoot: vi.fn(async () => {}),
  removeAllowedRoot: vi.fn(async () => {}),
  setExclusions: vi.fn(async () => {}),
  file: {
    readFile: (file: string) => fs.readFile(onDisk(file), 'utf8'),
    mkdir: (dir: string) => fs.mkdir(onDisk(dir), { recursive: true }).then(() => {}),
    writeFile: (file: string, text: string) => fs.writeFile(onDisk(file), text),
    rename: (from: string, to: string) => fs.rename(onDisk(from), onDisk(to)),
    remove: (file: string) => fs.rm(onDisk(file), { force: true }),
  },
}
vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  dialog: { showMessageBox: vi.fn() },
  ipcMain: { handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler) },
}))
vi.mock('./logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('./windowRegistry', () => ({
  broadcastToAll: vi.fn(),
  mainWorkspaceHolder: vi.fn(), windowFromEvent: vi.fn(),
  closeWindowsForWorkspace: vi.fn(),
}))
vi.mock('./ipc/pathValidation', () => ({ addAllowedRoot: vi.fn(), removeAllowedRoot: vi.fn() }))
vi.mock('./workspaceRoots', () => ({ resolveTrustedWorkspaceRoot: vi.fn() }))
// The fixture is an already trusted folder. Its server owns all writes.
vi.mock(import('./workspaceStateStore'), () => ({ isProjectTrusted: () => true }))
vi.mock('./projectLock', () => ({ acquireProjectLock: vi.fn(), releaseProjectLock: vi.fn() }))
vi.mock('./workspaceAbout', () => ({
  refreshWorkspaceAbout: vi.fn(async () => {}),
  releaseWorkspaceAbout: vi.fn(),
}))
vi.mock('../skills/main/seedWorkspaceCliSkill', () => ({ seedCateCliSkill: vi.fn(async () => {}) }))
vi.mock('./runtime/runtimeManager', () => ({
  runtimes: {
    journalConnection: () => undefined,
    has: () => state.connected,
    isConnected: () => state.connected,
    resolve: () => {
      if (!state.connected) throw new Error(`Runtime ${runtimeId} is not connected`)
      return remoteRuntime
    },
    onConnected: (listener: (id: string, runtime: unknown) => void) => {
      state.connectListeners.push(listener)
      return () => {}
    },
  },
}))
vi.mock('./workspaceFileRuntime', () => ({
  workspaceFileRuntime: () => {
    if (!state.connected) throw new Error(`Runtime ${runtimeId} is not connected`)
    return { runtime: remoteRuntime, path: hostRoot, workspaceId: 'workspace-remote' }
  },
}))

const { seedCateCliSkill } = await import('../skills/main/seedWorkspaceCliSkill')
const channels = await import('../shared/ipc-channels')
const { registerWorkspaceHandlers } = await import('./workspaceManager')
const { registerWorkspaceConfigHandlers, getWorkspaceConfig, releaseWorkspaceConfig } =
  await import('./workspaceConfigStore')
registerWorkspaceHandlers()
registerWorkspaceConfigHandlers()
const call = (channel: string, ...args: unknown[]) => state.handlers.get(channel)!({}, ...args)

const otherSections = {
  files: { excluded: ['build'] },
  terminalAgents: { status: { codex: 'off' } },
  worktrees: { links: ['node_modules'] },
  skills: { folders: ['team-skills'], off: ['skills/demo/SKILL.md'] },
  voice: { keepLog: false },
}

beforeEach(async () => {
  state.dir = makeTestTemp('remote-reconnect-')
  state.connected = false
  await fs.mkdir(path.dirname(onDisk(remoteFile)), { recursive: true })
  await fs.writeFile(
    onDisk(remoteFile),
    JSON.stringify({ version: 1, appearance: { gridStyle: 'lines' }, ...otherSections }),
  )
})
afterEach(async () => {
  releaseWorkspaceConfig('workspace-remote', root)
  await call(channels.WORKSPACE_REMOVE, 'workspace-remote')
  await fs.rm(state.dir, { recursive: true, force: true })
})

test('phase17 T-I-063 writes a folder-less background into a remote folder once its machine connects', async () => {
  await call(channels.WORKSPACE_CREATE, { id: 'workspace-remote', name: 'Remote' })
  const chosen = await call(channels.WORKSPACE_CONFIG_CHANGE, {
    workspaceId: 'workspace-remote',
    change: { section: 'appearance', value: { gridStyle: 'dots' } },
  })
  expect(chosen).toStrictEqual({ ok: true })

  // The folder is chosen while its machine is still offline, so it can't be read yet.
  const updated = await call(channels.WORKSPACE_UPDATE, 'workspace-remote', { rootPath: root })
  expect(updated).toMatchObject({ ok: true })
  expect(JSON.parse(await fs.readFile(onDisk(remoteFile), 'utf8')).appearance.gridStyle)
    .toBe('lines')

  state.connected = true
  for (const listener of state.connectListeners) listener(runtimeId, remoteRuntime)

  await vi.waitFor(async () => {
    const saved = JSON.parse(await fs.readFile(onDisk(remoteFile), 'utf8'))
    expect(saved.appearance.gridStyle).toBe('dots')
  })
  const saved = JSON.parse(await fs.readFile(onDisk(remoteFile), 'utf8'))
  expect(saved).toMatchObject(otherSections)
  expect(getWorkspaceConfig(root)).toMatchObject({
    appearance: { gridStyle: 'dots' },
    ...otherSections,
  })
})

test('phase17 T-I-094 a remote workspace with teaching off is seeded only after its file is read',
  async () => {
    state.connected = true
    await fs.writeFile(onDisk(remoteFile), JSON.stringify({
      version: 1, terminalAgents: { teachCateCommand: false },
    }))
    const seen: boolean[] = []
    vi.mocked(seedCateCliSkill).mockImplementation(async (cwd: string) => {
      seen.push(getWorkspaceConfig(cwd).terminalAgents.teachCateCommand)
    })
    const created = await call(channels.WORKSPACE_CREATE, {
      id: 'workspace-remote', name: 'Remote', rootPath: root,
    })
    expect(created).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0))
    // The seeder decides from the folder's own file, never from the defaults.
    expect(seen).toStrictEqual([false])
    expect(seedCateCliSkill).toHaveBeenCalledWith(root, { scopeId: 'workspace-remote' })
  })

test('T-U-23.3.33 a joined folder restored before its server connects reads its configuration once it connects', async () => {
  // Restored at startup: the workspace is made with its folder before the join is up.
  state.connectListeners.length = 0
  const created = await call(channels.WORKSPACE_CREATE, { id: 'workspace-remote', name: 'Remote', rootPath: root })
  expect(created).toMatchObject({ ok: true })
  // Nothing was asked of the server yet, so nothing failed: the folder's own settings
  // aren't known, the defaults stand.
  expect(getWorkspaceConfig(root).files.excluded).not.toContain('build')
  expect(state.connectListeners.length).toBeGreaterThan(0)

  state.connected = true
  for (const listener of [...state.connectListeners]) listener(runtimeId, remoteRuntime)

  await vi.waitFor(() => expect(getWorkspaceConfig(root).files.excluded).toContain('build'))
  expect(getWorkspaceConfig(root)).toMatchObject(otherSections)
})

test('T-U-23.3.33 another server connecting leaves a waiting joined folder waiting', async () => {
  state.connectListeners.length = 0
  await call(channels.WORKSPACE_CREATE, { id: 'workspace-remote', name: 'Remote', rootPath: root })
  for (const listener of [...state.connectListeners]) listener('srv_other', remoteRuntime)
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(getWorkspaceConfig(root).files.excluded).not.toContain('build')
})
