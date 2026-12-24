// The joining app's side of the server's settings (Always-On Server Phase B, REQ-026
// AC1, AC3; Build Spec C-18, GAP-B4). Test Plan §4.7.1, T-I-23.2.25 (the joining
// app's half): always-on-server
//
// For a joined workspace: the server's values are read through its `settings`
// service and kept as last seen; when the server doesn't answer (it failed, or a
// dropped join never answers) the window gets the values last seen, `reachable:
// false`; overrides are kept per server id and never sent; a workspace of this
// computer has no server view. The join channel is a stand-in `serve` host.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  workspaces: new Map<string, { id: string; rootPath: string; connection?: unknown }>(),
  serveCall: vi.fn(),
  records: new Map<string, { overrides: Record<string, unknown>; known?: Record<string, unknown> }>(),
  broadcast: vi.fn(),
}))

vi.mock('electron', () => ({ app: { on: vi.fn() }, BrowserWindow: { fromWebContents: vi.fn() }, ipcMain: { handle: vi.fn() } }))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn() } }))
vi.mock('../settingsFile', () => ({ isSettingsKey: () => true }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: h.broadcast }))
vi.mock('../workspaceManager', () => ({
  getWorkspaceInfo: (id: string) => h.workspaces.get(id),
  listWorkspaces: () => [...h.workspaces.values()],
}))
vi.mock('../runtime/runtimeManager', () => ({
  runtimes: { backEndHello: () => ({ features: ['serve.settings'] }), resolve: () => ({ grantFileAccess: vi.fn() }), onConnected: vi.fn(), onDisconnected: vi.fn() },
}))
vi.mock('./joinedServer', () => ({
  joinedServeFor: (workspaceId: string) => ({ runtimeId: 'rt', workspaceId, serve: { call: h.serveCall } }),
  callServer: async (joined: { serve: { call: (...args: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string } }> } }, service: string, method: string, args: unknown[]) => {
    const answer = await joined.serve.call(service, method, args)
    if (answer.ok) return answer.value
    throw new Error(answer.error?.message ?? 'failed')
  },
}))
vi.mock('./settingsRecords', () => ({
  serverSettingsRecord: (id: string) => h.records.get(id) ?? { overrides: {} },
  updateServerSettingsRecord: (id: string, change: (r: { overrides: Record<string, unknown> }) => { overrides: Record<string, unknown> }) => {
    const next = change(h.records.get(id) ?? { overrides: {} })
    h.records.set(id, next)
    return next
  },
  flushSettingsRecordsSync: vi.fn(),
}))

import { servedSettingsFor, setServedSetting, setServerOverride, withinTime } from './joinedSettings'

const joinedTo = (id: string, serverId: string, serverName?: string) => h.workspaces.set(id, {
  id,
  rootPath: `cate-runtime://rt-${id}/home/me/work`,
  connection: { kind: 'server', runtimeId: `rt-${id}`, host: `${serverId}.local`, remotePath: '/home/me/work', serverId, ...(serverName ? { serverName } : {}) },
})

beforeEach(() => {
  h.workspaces.clear()
  h.records.clear()
  h.serveCall.mockReset()
  h.broadcast.mockReset()
})

describe('T-I-23.2.25 the joining app\'s side of the server\'s settings', () => {
  it('reads the server\'s values, names it by its computer name, and keeps them as last seen', async () => {
    joinedTo('ws', 'srv_home', 'home-mac')
    h.serveCall.mockResolvedValue({ ok: true, value: { agentDefaultModel: null, activeThemeId: 'cooperate-dark' } })
    const view = await servedSettingsFor('ws')
    expect(view).toMatchObject({ serverId: 'srv_home', serverName: 'home-mac', reachable: true, values: { activeThemeId: 'cooperate-dark' } })
    expect(h.serveCall).toHaveBeenCalledWith('settings', 'get', [process.platform])
    expect(h.records.get('srv_home')?.known).toStrictEqual({ agentDefaultModel: null, activeThemeId: 'cooperate-dark' })
  })

  it('the server failing to answer: its values last seen, not reachable', async () => {
    joinedTo('ws', 'srv_home', 'home-mac')
    h.serveCall.mockResolvedValueOnce({ ok: true, value: { activeThemeId: 'cooperate-dark' } })
    await servedSettingsFor('ws')
    h.serveCall.mockRejectedValueOnce(new Error('gone'))
    expect(await servedSettingsFor('ws')).toMatchObject({ reachable: false, values: { activeThemeId: 'cooperate-dark' } })
  })

  it('a dropped join that never answers counts as not reached, and a change there fails rather than waiting', async () => {
    vi.useFakeTimers()
    try {
      joinedTo('ws', 'srv_home')
      h.serveCall.mockReturnValue(new Promise(() => {}))
      const read = servedSettingsFor('ws')
      const write = setServedSetting('ws', 'agentSleepMinutes', 3)
      const failed = expect(write).rejects.toThrow('not-reachable')
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await read).toMatchObject({ reachable: false, values: {} })
      await failed
    } finally {
      vi.useRealTimers()
    }
  })

  it('names the server by what we connect with when it sent no name', async () => {
    joinedTo('ws', 'srv_studio')
    h.serveCall.mockResolvedValue({ ok: true, value: {} })
    expect((await servedSettingsFor('ws'))?.serverName).toBe('srv_studio.local')
  })

  it('overrides stay on this computer, per server, and only for D-override settings (AC3)', () => {
    joinedTo('a', 'srv_home')
    joinedTo('b', 'srv_studio')
    setServerOverride('a', 'activeThemeId', 'cooperate-light')
    setServerOverride('b', 'activeThemeId', 'cooperate-dark')
    setServerOverride('a', 'agentDefaultModel', null)
    expect(h.records.get('srv_home')?.overrides).toStrictEqual({ activeThemeId: 'cooperate-light' })
    expect(h.records.get('srv_studio')?.overrides).toStrictEqual({ activeThemeId: 'cooperate-dark' })
    expect(h.serveCall).not.toHaveBeenCalled()
    setServerOverride('a', 'activeThemeId', undefined)
    expect(h.records.get('srv_home')?.overrides).toStrictEqual({})
    expect(h.broadcast).toHaveBeenCalledWith('servedSettings:changed', { serverId: 'srv_home' })
  })

  it('a workspace of this computer, or a server never joined, has no server view', async () => {
    h.workspaces.set('local', { id: 'local', rootPath: '/home/me/local' })
    h.workspaces.set('ssh', { id: 'ssh', rootPath: 'cate-runtime://rt-ssh/srv', connection: { kind: 'server', runtimeId: 'rt-ssh', host: 'box', remotePath: '/srv' } })
    expect(await servedSettingsFor('local')).toBeNull()
    expect(await servedSettingsFor('ssh')).toBeNull()
  })

  it('withinTime passes an answer through', async () => {
    await expect(withinTime(Promise.resolve(7), 10)).resolves.toBe(7)
  })
})
