// Web search keys for a joined workspace, the joining app's main (Always-On Server
// REQ-026 AC1; configuration-ownership.md Q-3). Test Plan §4.7.1, T-I-23.2.25. The join
// channel is a stand-in `serve` host, and the key IPC is driven as the renderer does:
// with a joined workspace's id the status, set and clear go to the server's `keys`
// service and this computer's key store is never touched; a server that can't be
// reached is unreachable (never this computer's keys in its place); a local workspace
// or an older server app: this computer's own store, as before.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  features: undefined as string[] | undefined,
  serveCall: vi.fn(),
  info: null as null | { rootPath: string; connection?: unknown },
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  store: { save: vi.fn(), has: vi.fn(async () => false), remove: vi.fn() },
  checkKey: vi.fn(async () => ({ result: 'saved' })),
  logged: [] as unknown[],
}))

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => h.handlers.set(channel, handler) } }))
vi.mock('../logger', () => ({ default: { warn: (...args: unknown[]) => h.logged.push(args), info: vi.fn() } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => h.info }))
vi.mock('./joinedSettings', () => ({ withinTime: <T>(work: Promise<T>) => Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('not-reachable')), 50))]) }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { backEndHello: () => (h.features ? { features: h.features } : null) } }))
vi.mock('./joinedServer', () => ({
  joinedServeFor: (workspaceId: string) => ({ runtimeId: 'rt-1', workspaceId, serve: { call: h.serveCall } }),
  callServer: async (joined: { serve: { call: (...a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string } }> } }, service: string, method: string, args: unknown[]) => {
    const answer = await joined.serve.call(service, method, args)
    if (answer.ok) return answer.value
    throw new Error(answer.error?.message ?? 'failed')
  },
}))
vi.mock('../search/searchKeyStore', () => ({ saveSearchKey: h.store.save, hasSearchKey: h.store.has, deleteSearchKey: h.store.remove }))
vi.mock('../keyCheck', () => ({ checkKey: h.checkKey }))
vi.mock('../keyHealth', () => ({ setKeyHealth: vi.fn() }))
vi.mock('../serviceChoice', () => ({ reconcileConnectionChoices: vi.fn(async () => {}) }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: vi.fn() }))

import { registerSearchKeyHandlers } from '../search/searchKeyIpc'
import { SEARCH_KEY_CLEAR, SEARCH_KEY_SET, SEARCH_KEY_STATUS } from '../../shared/ipc-channels'

const JOINED = { rootPath: 'cooperate-runtime://rt-1/work/repo', connection: { kind: 'server', serverId: 'srv-1', host: 'home-mac' } }
const FAKE = 'fake-brave-key-0123'
const event = { sender: { id: 7 } }
const ipc = (channel: string, ...args: unknown[]) => h.handlers.get(channel)!(event, ...args)

registerSearchKeyHandlers()

beforeEach(() => {
  h.features = ['pty.attach', 'serve.services', 'serve.keys']
  h.info = JOINED
  h.serveCall.mockReset()
  h.store.save.mockReset(); h.store.has.mockClear(); h.store.remove.mockReset(); h.checkKey.mockClear()
  h.logged.length = 0
})

describe('T-I-23.2.25 a joined workspace\'s web search keys are its server\'s', () => {
  it('reads whether the server has each key, never this computer\'s', async () => {
    h.serveCall.mockResolvedValue({ ok: true, value: [{ providerId: 'brave', stored: true }, { providerId: 'firecrawl', stored: false }] })
    await expect(ipc(SEARCH_KEY_STATUS, 'brave', 'ws-1')).resolves.toStrictEqual({ providerId: 'brave', stored: true, served: true })
    expect(h.serveCall).toHaveBeenCalledWith('keys', 'searchStatus', [])
    expect(h.store.has).not.toHaveBeenCalled()
  })

  it('sends a key set here to the server once: not checked, saved or logged on this computer', async () => {
    h.serveCall.mockResolvedValue({ ok: true, value: { result: 'saved' } })
    await expect(ipc(SEARCH_KEY_SET, { id: 'brave', key: FAKE, requestId: 'r1', skipCheck: true, workspaceId: 'ws-1' })).resolves.toStrictEqual({ result: 'saved' })
    expect(h.serveCall).toHaveBeenCalledWith('keys', 'setSearch', ['brave', FAKE, true])
    expect(h.checkKey).not.toHaveBeenCalled()
    expect(h.store.save).not.toHaveBeenCalled()
    h.serveCall.mockResolvedValue({ ok: false, error: { message: 'refused' } })
    await expect(ipc(SEARCH_KEY_SET, { id: 'brave', key: FAKE, workspaceId: 'ws-1' })).resolves.toMatchObject({ ok: false, code: 'write-failed' })
    expect(JSON.stringify(h.logged)).not.toContain(FAKE)
  })

  it('clears the server\'s key, not this computer\'s', async () => {
    h.serveCall.mockResolvedValue({ ok: true, value: true })
    await ipc(SEARCH_KEY_CLEAR, 'brave', 'ws-1')
    expect(h.serveCall).toHaveBeenCalledWith('keys', 'clearSearch', ['brave'])
    expect(h.store.remove).not.toHaveBeenCalled()
  })

  it('a server that doesn\'t answer, or isn\'t reached now: unreachable, and nothing is saved or cleared here', async () => {
    h.serveCall.mockReturnValue(new Promise(() => {}))
    await expect(ipc(SEARCH_KEY_STATUS, 'brave', 'ws-1')).resolves.toStrictEqual({ providerId: 'brave', stored: false, unreachable: true, served: true })
    h.features = undefined
    await expect(ipc(SEARCH_KEY_STATUS, 'brave', 'ws-1')).resolves.toStrictEqual({ providerId: 'brave', stored: false, unreachable: true, served: true })
    await expect(ipc(SEARCH_KEY_SET, { id: 'brave', key: FAKE, workspaceId: 'ws-1' })).resolves.toMatchObject({ ok: false })
    await expect(ipc(SEARCH_KEY_CLEAR, 'brave', 'ws-1')).rejects.toThrow()
    expect(h.store.save).not.toHaveBeenCalled()
    expect(h.store.remove).not.toHaveBeenCalled()
    expect(h.store.has).not.toHaveBeenCalled()
  })

  it('a local workspace, no workspace, or an older server app without the service: this computer\'s own keys', async () => {
    h.features = ['pty.attach', 'serve.services']
    // An older server's status is this computer's, and says so: not marked the server's (GAP-032).
    h.store.has.mockResolvedValueOnce(true)
    await expect(ipc(SEARCH_KEY_STATUS, 'brave', 'ws-1')).resolves.toStrictEqual({ providerId: 'brave', stored: true })
    h.info = { rootPath: '/work/local' }
    h.features = ['serve.keys']
    await ipc(SEARCH_KEY_SET, { id: 'brave', key: FAKE, requestId: 'r2', workspaceId: 'ws-1' })
    await ipc(SEARCH_KEY_CLEAR, 'brave')
    expect(h.serveCall).not.toHaveBeenCalled()
    expect(h.store.has).toHaveBeenCalledWith('brave')
    expect(h.store.save).toHaveBeenCalledWith('brave', FAKE)
    expect(h.store.remove).toHaveBeenCalledWith('brave')
  })
})
