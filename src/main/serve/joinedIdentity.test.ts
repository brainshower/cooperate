// "Your name and colour" for a joined workspace, the joining app's main (Always-On
// Server Phase B; configuration-ownership.md Q-23). Test Plan §4.7.1, T-I-23.2.42:
// always-on-server
//
// The join channel is a stand-in `serve` host. A joined workspace on a server app
// with the service reads and changes the server's; one whose server can't be reached
// is not reachable (nothing changed, never this computer's actor); a local workspace
// or an older server app: null, this computer's own.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  features: undefined as string[] | undefined,
  serveCall: vi.fn(),
  info: null as null | { rootPath: string; connection?: unknown },
}))

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn() } }))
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

import { servedIdentity, setServedIdentity } from './joinedIdentity'

const JOINED = { rootPath: 'cooperate-runtime://rt-1/work/repo', connection: { kind: 'server', serverId: 'srv-1', host: 'home-mac' } }
const FEATURES = ['pty.attach', 'serve.services', 'serve.identity']

beforeEach(() => {
  h.features = FEATURES
  h.info = JOINED
  h.serveCall.mockReset()
})

describe('T-I-23.2.42 a joined workspace\'s name and colour are its server\'s', () => {
  it('reads them from the server and changes them there', async () => {
    h.serveCall.mockResolvedValue({ ok: true, value: { displayName: 'Matt', color: '#123456' } })
    await expect(servedIdentity('ws-1')).resolves.toStrictEqual({ reachable: true, displayName: 'Matt', color: '#123456' })
    await setServedIdentity('ws-1', { displayName: 'Matthew' })
    await setServedIdentity('ws-1', { color: '#654321' })
    expect(h.serveCall.mock.calls).toStrictEqual([['identity', 'get', []], ['identity', 'rename', ['Matthew']], ['identity', 'setColor', ['#654321']]])
  })

  it('a server that isn\'t connected, fails or never answers is not reachable, and a change there fails', async () => {
    h.features = undefined
    await expect(servedIdentity('ws-1')).resolves.toStrictEqual({ reachable: false })
    await expect(setServedIdentity('ws-1', { displayName: 'X' })).rejects.toThrow('not-reachable')
    h.features = FEATURES
    h.serveCall.mockResolvedValueOnce({ ok: false, error: { message: 'gone' } }).mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce({ ok: false, error: { message: 'refused' } })
    await expect(servedIdentity('ws-1')).resolves.toStrictEqual({ reachable: false })
    await expect(servedIdentity('ws-1')).resolves.toStrictEqual({ reachable: false })
    await expect(setServedIdentity('ws-1', { color: 'red' })).rejects.toThrow('refused')
  })

  it('a local workspace or an older server app: this computer\'s own (null)', async () => {
    h.info = { rootPath: '/Users/me/repo' }
    await expect(servedIdentity('ws-1')).resolves.toBeNull()
    h.info = JOINED
    h.features = ['pty.attach', 'serve.services', 'serve.settings']
    await expect(servedIdentity('ws-1')).resolves.toBeNull()
    expect(h.serveCall).not.toHaveBeenCalled()
  })
})
