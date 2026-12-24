// Workspace open and close reach the journal from the workspace manager itself
// (Optimization Capture REQ-030, Test Plan T-U-24.1.35): the IPC handlers that
// open and close a workspace, with the runtime manager and capture runtime
// stood in for.
// These folders are made up: making the workspace's .cooperate folder there (REQ-010) is stood in for.
vi.mock('./serve/serverFolders', () => ({ makeWorkspaceFolder: vi.fn(async () => ({ ok: true, made: true })) }))
vi.mock('./workspaceConfigStore', () => ({ releaseWorkspaceConfig: vi.fn(), loadWorkspaceConfig: vi.fn(async () => ({})), attachWorkspaceConfig: vi.fn(async () => ({})) }))
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WORKSPACE_CREATE, WORKSPACE_REMOVE } from '../shared/ipc-channels'
import { formatLocator } from '../shared/runtimeLocator'
import type { JournalInput } from './journal/envelope'
import { makeJournalEvent } from './journal/envelope'
import { createJournalRedactor } from './journal/redact'
import { JournalTimeline } from './journal/timeline'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  dialog: { showMessageBox: vi.fn() },
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) } },
}))
vi.mock('./windowRegistry', () => ({
  broadcastToAll: vi.fn(), mainWorkspaceHolder: vi.fn(), windowFromEvent: vi.fn(), closeWindowsForWorkspace: vi.fn(),
  claimMainWorkspace: vi.fn(() => true), releaseMainWorkspace: vi.fn(), mainWorkspaceOwner: vi.fn(),
  takeInitialSession: vi.fn(), getWindow: vi.fn(), getWindowType: vi.fn(), focusWindow: vi.fn(), sendToWindow: vi.fn(),
}))
vi.mock('./ipc/pathValidation', () => ({ addAllowedRoot: vi.fn(), removeAllowedRoot: vi.fn() }))
vi.mock('./workspaceRoots', () => ({ resolveTrustedWorkspaceRoot: vi.fn(async (folder: string) => folder.replace(/\/$/, '')) }))
vi.mock('./projectLock', () => ({ acquireProjectLock: vi.fn(() => true), releaseProjectLock: vi.fn(), projectLockHeldElsewhere: vi.fn(() => false) }))
vi.mock('../skills/main/seedWorkspaceCliSkill', () => ({ seedCateCliSkill: vi.fn(async () => {}) }))

const capture = vi.hoisted(() => ({ active: true, events: [] as unknown[] }))
vi.mock('./journal/captureRuntime', () => ({
  optimizationCaptureActive: () => capture.active,
  recordJournalEvent: (event: unknown) => { capture.events.push(event); return capture.active },
}))

type JournalConnection = { hello: { runtimeVersion: string; features: string[] }; joinedServer?: string; clockOffset: Promise<number | null>; current: () => boolean }
const remote = vi.hoisted(() => ({ connections: new Map<string, unknown>() }))
const backEnd = { addAllowedRoot: vi.fn(async () => {}), removeAllowedRoot: vi.fn(async () => {}) }
vi.mock('./runtime/runtimeManager', () => ({
  runtimes: {
    has: vi.fn(() => true), isConnected: vi.fn(() => true), resolve: vi.fn(() => backEnd), onConnected: vi.fn(() => () => {}),
    closeRemote: vi.fn(async () => {}), journalConnection: vi.fn((id: string) => remote.connections.get(id)),
  },
}))

const { registerWorkspaceHandlers } = await import('./workspaceManager')
registerWorkspaceHandlers()
const event = { sender: {} }
const create = (options: Record<string, unknown>) =>
  handlers.get(WORKSPACE_CREATE)!(event, options) as Promise<{ ok: boolean; workspace: { id: string } }>
const remove = (id: string) => handlers.get(WORKSPACE_REMOVE)!(event, id) as Promise<boolean>
const journalled = () => capture.events as JournalInput[]
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

describe('T-U-24.1.35 workspace open and close in the journal', () => {
  beforeEach(() => {
    capture.active = true
    capture.events = []
    remote.connections.clear()
  })

  it('opening a local workspace writes ws.open with its display name, redacted, and closing it writes ws.close with only the id', async () => {
    const opened = await create({ name: 'Synthetic notes token=fixture-secret', rootPath: '/srv/synthetic-notes' })
    expect(opened.ok).toBe(true)
    const id = opened.workspace.id
    expect(journalled()).toStrictEqual([{ kind: 'ws.open', ws: id, data: { name: 'Synthetic notes token=fixture-secret', remote: 'local' } }])
    const written = makeJournalEvent(new JournalTimeline().stamp(), journalled()[0], createJournalRedactor({ home: '/home/fixture', secrets: [] }))
    expect(written.data).toStrictEqual({ name: 'Synthetic notes token=[redacted]', remote: 'local' })

    capture.events = []
    await expect(remove(id)).resolves.toBe(true)
    expect(journalled()).toStrictEqual([{ kind: 'ws.close', ws: id }])
  })

  it('an SSH workspace writes ws.open once with remote ssh and ws.runtime.connect with the measured offset', async () => {
    const connection: JournalConnection = { hello: { runtimeVersion: '2.0.0', features: ['clock', 'cli.marker'] }, clockOffset: Promise.resolve(42), current: () => true }
    remote.connections.set('ssh-fixture', connection)
    const opened = await create({
      name: 'Synthetic remote', rootPath: formatLocator({ runtimeId: 'ssh-fixture', path: '/srv/remote' }),
      connection: { kind: 'server', runtimeId: 'ssh-fixture', host: 'fixture.example', user: '', remotePath: '/srv/remote' },
    })
    await settle()
    const id = opened.workspace.id
    expect(journalled()).toStrictEqual([
      { kind: 'ws.open', ws: id, data: { name: 'Synthetic remote', remote: 'ssh' } },
      { kind: 'ws.runtime.connect', ws: id, runtime: '2.0.0', data: { host: 'fixture.example', remote: 'ssh', runtimeVersion: '2.0.0', clockOffset: 42, cliMarked: true } },
    ])
    capture.events = []
    await expect(remove(id)).resolves.toBe(true)
    expect(journalled()).toStrictEqual([{ kind: 'ws.close', ws: id }])
  })

  it('a joined workspace writes ws.open with remote joined, the server and its clock offset, and no runtime connect', async () => {
    remote.connections.set('joined-fixture', { hello: { runtimeVersion: '2.0.0', features: ['clock'] }, joinedServer: 'srv_fixture', clockOffset: Promise.resolve(null), current: () => true })
    const opened = await create({
      name: 'Synthetic joined', rootPath: formatLocator({ runtimeId: 'joined-fixture', path: '/srv/joined' }),
      connection: { kind: 'server', runtimeId: 'joined-fixture', host: 'fixture.example', user: '', remotePath: '/srv/joined' },
    })
    await settle()
    expect(journalled()).toStrictEqual([
      { kind: 'ws.open', ws: opened.workspace.id, data: { name: 'Synthetic joined', remote: 'joined', server: 'srv_fixture', clockOffset: null } },
    ])
  })

  it('a remote workspace whose runtime is gone by the time the offset arrives writes no ws.open', async () => {
    remote.connections.set('stale-fixture', { hello: { runtimeVersion: '2.0.0', features: [] }, clockOffset: Promise.resolve(null), current: () => false })
    await create({
      name: 'Synthetic stale', rootPath: formatLocator({ runtimeId: 'stale-fixture', path: '/srv/stale' }),
      connection: { kind: 'server', runtimeId: 'stale-fixture', host: 'fixture.example', user: '', remotePath: '/srv/stale' },
    })
    await settle()
    expect(journalled()).toStrictEqual([])
  })

  it('with capture off, opening a workspace builds no ws.open (the writer, off, drops the close)', async () => {
    capture.active = false
    const opened = await create({ name: 'Synthetic off', rootPath: '/srv/synthetic-off' })
    expect(opened.ok).toBe(true)
    expect(journalled()).toStrictEqual([])
    await expect(remove(opened.workspace.id)).resolves.toBe(true)
    expect(journalled().map(entry => entry.kind)).toStrictEqual(['ws.close'])
  })
})
