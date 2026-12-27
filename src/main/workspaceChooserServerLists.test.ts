// The servers' lists in the chooser, refreshed quietly — Phase 23.4 (Remote Works Like Local REQ-022, REQ-032)
// Test Plan: remote-works-like-local §4.2.4, remote-works-like-local §4.5.2
// A list that didn't load shows nothing on screen (the rows stay as they were), so the log
// says which server and why, in the connection's own words: T-U-23.4.40. A list's answer names
// the server's identity, which a record that didn't know it keeps: T-U-23.4.42. An open chooser
// asks again only the servers whose list didn't load, and the log names each once: T-U-23.4.43.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) }), on: vi.fn() },
  screen: {},
}))
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }))
vi.mock('./logger', () => ({ default: log }))
vi.mock('./jsonStateFile', () => ({
  createJsonStateFile: () => {
    let value = { lists: {} }
    return { load: vi.fn(), get: () => value, set: (next: typeof value) => { value = next }, flushPendingWritesSync: vi.fn() }
  },
}))
const records = vi.hoisted(() => ({ listServerRecords: vi.fn(), serverRecordById: vi.fn(), recordServerIdentity: vi.fn() }))
vi.mock('./runtime/sshSecretStore', () => records)
const connection = vi.hoisted(() => ({ askServer: vi.fn() }))
vi.mock('./ipc/connectionSteps', () => connection)
const windows = vi.hoisted(() => ({ broadcastToAll: vi.fn(), getWindowType: vi.fn(), listWindows: vi.fn(() => []), sendToWindow: vi.fn(), windowFromEvent: vi.fn() }))
vi.mock('./windowRegistry', () => windows)
vi.mock('./windows/windowFactory', () => ({ createWindow: vi.fn() }))
vi.mock('./workspaceManager', () => ({ listWorkspaces: vi.fn(() => []) }))
vi.mock('./chooserOpenWorkspaces', () => ({ openNow: vi.fn(() => []) }))
vi.mock('./workspaceHistoryWiring', () => ({ forgetServerHistory: vi.fn(), openRootsByWindow: vi.fn(() => new Map()), removeFromHistory: vi.fn(), savedSessions: vi.fn(() => []), workspaceHistory: vi.fn(() => []) }))
vi.mock('./ipc/runtime', () => ({ mintRuntimeId: vi.fn() }))
vi.mock('./runtime/serverForgotten', () => ({ onServerForgotten: vi.fn() }))
vi.mock('./windowPlans', () => ({ setWindowPlan: vi.fn() }))
vi.mock('./lifecycle/launchChooser', () => ({ setLaunchChooserShowing: vi.fn() }))
vi.mock('./windows/bringForward', () => ({ bringWindowForward: vi.fn() }))
vi.mock('./workspaceRoots', () => ({ resolveTrustedWorkspaceRoot: vi.fn() }))

import { groupIntoWindows, CHOOSER_RETRY_MS, registerWorkspaceChooserHandlers } from './workspaceChooserIpc'
import { CHOOSER_REFRESH_SERVERS, CHOOSER_SERVER_LIST } from '../shared/ipc-channels'
import { MessageError } from '../shared/i18n/messageError'

const RECORD = { id: 'srv-home', user: 'sam', addresses: [{ host: 'home-mac.local' }], signIn: { passphrase: 'correct horse battery staple' }, runtimeIds: [] }
const FAILURE = 'command-line line 0: keyword controlpath extra arguments at end of line'

/** The chooser asks for the servers' lists, and the refresh runs to its end. */
async function refresh(): Promise<void> {
  handlers.get(CHOOSER_REFRESH_SERVERS)!()
  await vi.waitFor(() => expect(connection.askServer).toHaveBeenCalled())
  await new Promise(resolve => setTimeout(resolve, 0))
}

const listLines = () => log.info.mock.calls.filter(call => String(call[0]).includes('list of server'))

beforeEach(() => {
  vi.clearAllMocks()
  handlers.clear()
  records.listServerRecords.mockResolvedValue([RECORD])
  records.serverRecordById.mockResolvedValue(RECORD)
  registerWorkspaceChooserHandlers()
})

describe('T-U-23.4.40 a server\'s list that didn\'t load is logged with the server and the reason', () => {
  it('a failed ask logs one line naming the server\'s record and the connection\'s own message, and nothing secret', async () => {
    connection.askServer.mockResolvedValue({ ok: false, error: new MessageError({ key: 'workspace:runtime.errors.ssh.failed', params: { target: 'sam@home-mac.local', detail: FAILURE } }, 'ssh-failed') })
    await refresh()
    expect(listLines()).toHaveLength(1)
    const line = listLines()[0]!.slice(1).join(' ')
    expect(line).toContain('srv-home')
    expect(line).toContain(FAILURE)
    expect(JSON.stringify(log.info.mock.calls)).not.toContain('correct horse battery staple')
    // The screen stays quiet: no list is sent.
    expect(windows.broadcastToAll).not.toHaveBeenCalled()
  })

  it('a server with no address answering (no error at all) is logged too', async () => {
    connection.askServer.mockResolvedValue({ ok: false })
    await refresh()
    expect(listLines()).toHaveLength(1)
    expect(listLines()[0]!.slice(1).join(' ')).toContain('srv-home')
  })

  it('a list that loads logs nothing and reaches the chooser; a server without lists logs nothing', async () => {
    const workspaces = [{ folder: '/home/sam/site', name: 'site' }]
    connection.askServer.mockResolvedValue({ ok: true, value: workspaces })
    await refresh()
    expect(windows.broadcastToAll).toHaveBeenCalledWith(CHOOSER_SERVER_LIST, { serverId: 'srv-home', workspaces })
    connection.askServer.mockResolvedValue({ ok: true, value: null })
    await refresh()
    expect(connection.askServer).toHaveBeenCalledTimes(2)
    expect(listLines()).toHaveLength(0)
  })
})

describe('T-U-23.4.42 a server\'s list keeps the identity its hello named in a record that didn\'t know it (REQ-011 AC3)', () => {
  const workspaces = [{ folder: '/home/sam/site', name: 'site' }]
  const listSent = () => windows.broadcastToAll.mock.calls.filter(call => call[0] === CHOOSER_SERVER_LIST).map(call => call[1])

  it('a record without the identity keeps it; when it became one with the record that knew the server, the list goes under that record and the chooser reads its servers again', async () => {
    connection.askServer.mockResolvedValue({ ok: true, value: workspaces, serverId: 'srv-home-1' })
    records.recordServerIdentity.mockResolvedValue('sam@srv-home-1')
    await refresh()
    await vi.waitFor(() => expect(listSent()).toHaveLength(1))
    expect(records.recordServerIdentity).toHaveBeenCalledWith({ id: 'srv-home' }, 'srv-home-1')
    expect(listSent()[0]).toStrictEqual({ serverId: 'sam@srv-home-1', workspaces, replaces: 'srv-home' })
  })

  it('a server without lists whose record became one with another: the chooser still hears it was replaced', async () => {
    connection.askServer.mockResolvedValue({ ok: true, value: null, serverId: 'srv-home-1' })
    records.recordServerIdentity.mockResolvedValue('sam@srv-home-1')
    await refresh()
    await vi.waitFor(() => expect(listSent()).toHaveLength(1))
    // Its rows are what was last kept of the surviving record; the chooser reads its servers again anyway.
    expect(listSent()[0]).toMatchObject({ serverId: 'sam@srv-home-1', replaces: 'srv-home' })
  })

  it('nothing to keep: a record that already knows an identity, an answer naming none, or a record that didn\'t change sends the list as before', async () => {
    records.serverRecordById.mockResolvedValue({ ...RECORD, serverId: 'srv-home-1' })
    connection.askServer.mockResolvedValue({ ok: true, value: workspaces, serverId: 'srv-other-2' })
    await refresh()
    await vi.waitFor(() => expect(listSent()).toHaveLength(1))
    expect(records.recordServerIdentity).not.toHaveBeenCalled()
    expect(listSent()[0]).toStrictEqual({ serverId: 'srv-home', workspaces })

    records.serverRecordById.mockResolvedValue(RECORD)
    connection.askServer.mockResolvedValue({ ok: true, value: workspaces })
    await refresh()
    await vi.waitFor(() => expect(listSent()).toHaveLength(2))
    expect(records.recordServerIdentity).not.toHaveBeenCalled()

    connection.askServer.mockResolvedValue({ ok: true, value: workspaces, serverId: 'srv-home-1' })
    records.recordServerIdentity.mockResolvedValue(null)
    await refresh()
    await vi.waitFor(() => expect(listSent()).toHaveLength(3))
    expect(listSent()[2]).toStrictEqual({ serverId: 'srv-home', workspaces })
  })

  it('a records file that can\'t be written leaves the list as it was sent before; a failed ask keeps nothing', async () => {
    connection.askServer.mockResolvedValue({ ok: true, value: workspaces, serverId: 'srv-home-1' })
    records.recordServerIdentity.mockRejectedValue(new Error('EACCES'))
    await refresh()
    await vi.waitFor(() => expect(listSent()).toHaveLength(1))
    expect(listSent()[0]).toStrictEqual({ serverId: 'srv-home', workspaces })

    records.recordServerIdentity.mockClear()
    connection.askServer.mockResolvedValue({ ok: false })
    await refresh()
    expect(records.recordServerIdentity).not.toHaveBeenCalled()
  })
})

describe('T-U-23.4.43 an open chooser asks again only the servers whose list didn\'t load (REQ-022 AC8)', () => {
  const OTHER = { ...RECORD, id: 'srv-office', addresses: [{ host: 'office.local' }] }
  const workspaces = [{ folder: '/home/sam/site', name: 'site' }]
  const ask = (raw?: unknown) => handlers.get(CHOOSER_REFRESH_SERVERS)!({}, raw) as Promise<{ unloaded: number; retryMs: number }>
  const asked = () => connection.askServer.mock.calls.map(call => (call[0] as { id: string }).id)

  beforeEach(() => {
    records.listServerRecords.mockResolvedValue([RECORD, OTHER])
    records.serverRecordById.mockImplementation(async (id: string) => [RECORD, OTHER].find(record => record.id === id) ?? null)
  })

  it('answers how many servers have no list and when to ask again; the retry asks only those, and a list that loads then reaches the chooser', async () => {
    connection.askServer.mockImplementation(async (record: { id: string }) => record.id === 'srv-home' ? { ok: false } : { ok: true, value: workspaces })
    await expect(ask()).resolves.toStrictEqual({ unloaded: 1, retryMs: CHOOSER_RETRY_MS })
    expect(asked().sort()).toStrictEqual(['srv-home', 'srv-office'])

    connection.askServer.mockClear()
    connection.askServer.mockResolvedValue({ ok: true, value: workspaces })
    await expect(ask({ onlyUnloaded: true })).resolves.toStrictEqual({ unloaded: 0, retryMs: CHOOSER_RETRY_MS })
    expect(asked()).toStrictEqual(['srv-home'])
    expect(windows.broadcastToAll).toHaveBeenCalledWith(CHOOSER_SERVER_LIST, { serverId: 'srv-home', workspaces })

    // Nothing left to ask: a retry asks no server.
    connection.askServer.mockClear()
    await expect(ask({ onlyUnloaded: true })).resolves.toStrictEqual({ unloaded: 0, retryMs: CHOOSER_RETRY_MS })
    expect(connection.askServer).not.toHaveBeenCalled()
  })

  it('a server still not answering is logged once, and again only when the reason changes', async () => {
    connection.askServer.mockImplementation(async (record: { id: string }) => record.id === 'srv-home' ? { ok: false, error: new Error('not running') } : { ok: true, value: workspaces })
    await ask()
    await ask({ onlyUnloaded: true })
    await ask({ onlyUnloaded: true })
    expect(listLines()).toHaveLength(1)
    connection.askServer.mockResolvedValue({ ok: false, error: new Error(FAILURE) })
    await expect(ask({ onlyUnloaded: true })).resolves.toMatchObject({ unloaded: 1 })
    expect(listLines()).toHaveLength(2)
    expect(listLines()[1]!.slice(1).join(' ')).toContain(FAILURE)
  })

  it('a server forgotten while its list was missing is not asked again, and a record that became one with another is counted once', async () => {
    connection.askServer.mockResolvedValue({ ok: false })
    await expect(ask()).resolves.toMatchObject({ unloaded: 2 })
    records.listServerRecords.mockResolvedValue([OTHER])
    connection.askServer.mockClear()
    await expect(ask({ onlyUnloaded: true })).resolves.toMatchObject({ unloaded: 1 })
    expect(asked()).toStrictEqual(['srv-office'])

    // srv-office answers with an identity that makes it one with the record that knew the server.
    connection.askServer.mockResolvedValue({ ok: true, value: workspaces, serverId: 'srv-home-1' })
    records.recordServerIdentity.mockResolvedValue('sam@srv-home-1')
    records.listServerRecords.mockResolvedValueOnce([OTHER]).mockResolvedValue([{ ...OTHER, id: 'sam@srv-home-1' }])
    await expect(ask({ onlyUnloaded: true })).resolves.toMatchObject({ unloaded: 0 })
  })

  it('an asked record that is gone is no longer counted', async () => {
    connection.askServer.mockResolvedValue({ ok: false })
    await expect(ask()).resolves.toMatchObject({ unloaded: 2 })
    records.serverRecordById.mockResolvedValue(null)
    await expect(ask({ onlyUnloaded: true })).resolves.toMatchObject({ unloaded: 0 })
  })
})

// Requirement: REQ-017 When restoring an old group, the app shall cascade separate windows from the selected workspace.
it('T-U-23.4.303 restores a selected root at its old bounds and cascades only the other requested root', () => {
  const bounds = { x: 1, y: 2, width: 800, height: 600 }
  const a = { rootPath: '/a', name: 'A' }
  const b = { rootPath: '/b', name: 'B' }
  expect(groupIntoWindows([a, b], { savedAt: 1, windows: [{ workspaces: ['/a', '/b', '/c'], selected: '/b', bounds }] })).toStrictEqual([
    { workspaces: [b], selected: 0, bounds },
    { workspaces: [a], selected: 0, bounds: { ...bounds, x: 29, y: 30 } },
  ])
})
