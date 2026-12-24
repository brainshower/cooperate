// Saved layouts for a joined workspace, the joining app's main (Always-On Server
// Phase B, REQ-022 AC1, Parked 27 option A). Test Plan §4.6, T-U-23.2.20 (saved
// layouts part): always-on-server
//
// The join channel is a stand-in `serve` host. A workspace joined to a server app
// with the service reads, saves and deletes the server's list; one whose server
// can't be reached lists nothing and saves nothing (never this computer's list in
// its place); a local workspace, a back end of its own or an older server app
// keeps this computer's list (null route).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  features: undefined as string[] | undefined,
  serveCall: vi.fn(),
  info: null as null | { rootPath: string; connection?: unknown },
  joined: true,
}))

vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => h.info }))
vi.mock('./joinedSettings', () => ({ withinTime: <T>(work: Promise<T>) => Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('not-reachable')), 50))]) }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { backEndHello: () => (h.features ? { features: h.features } : null) } }))
vi.mock('./joinedServer', () => ({
  joinedServeFor: (workspaceId: string) => (h.joined ? { runtimeId: 'rt-1', workspaceId, serve: { call: h.serveCall } } : null),
  callServer: async (joined: { serve: { call: (...a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string } }> } }, service: string, method: string, args: unknown[]) => {
    const answer = await joined.serve.call(service, method, args)
    if (answer.ok) return answer.value
    throw new Error(answer.error?.message ?? 'failed')
  },
}))

import { savedLayoutsRoute } from './joinedLayouts'

const JOINED = { rootPath: 'cooperate-runtime://rt-1/work/repo', connection: { kind: 'server', serverId: 'srv-1', host: 'home-mac' } }
const FEATURES = ['pty.attach', 'serve.services', 'serve.savedLayouts']

beforeEach(() => {
  h.features = FEATURES
  h.info = JOINED
  h.joined = true
  h.serveCall.mockReset()
})

describe('T-U-23.2.20 a joined workspace\'s saved layouts are its server\'s', () => {
  it('lists, loads, saves and deletes through the server\'s savedLayouts service', async () => {
    h.serveCall
      .mockResolvedValueOnce({ ok: true, value: ['Review'] })
      .mockResolvedValueOnce({ ok: true, value: { version: 1 } })
      .mockResolvedValueOnce({ ok: true, value: ['Review', 'Focus'] })
      .mockResolvedValueOnce({ ok: true, value: ['Focus'] })
    const route = savedLayoutsRoute('ws-1')!
    expect(route).not.toBeNull()
    await expect(route.list()).resolves.toStrictEqual(['Review'])
    await expect(route.load('Review')).resolves.toStrictEqual({ version: 1 })
    await route.save('Focus', { version: 1 })
    await route.delete('Review')
    expect(h.serveCall.mock.calls).toStrictEqual([
      ['savedLayouts', 'list', []],
      ['savedLayouts', 'load', ['Review']],
      ['savedLayouts', 'save', ['Focus', { version: 1 }]],
      ['savedLayouts', 'delete', ['Review']],
    ])
  })

  it('a joined server that can\'t be reached (not connected, gone from the channel, failing or silent) lists nothing and refuses a save; this computer\'s list is never used', async () => {
    h.features = undefined
    const notConnected = savedLayoutsRoute('ws-1')
    expect(notConnected).not.toBeNull()
    await expect(notConnected!.list()).resolves.toStrictEqual([])
    await expect(notConnected!.load('Review')).resolves.toBeNull()
    await expect(notConnected!.save('Focus', { version: 1 })).rejects.toThrow('not-reachable')
    await expect(notConnected!.delete('Focus')).rejects.toThrow('not-reachable')
    h.features = FEATURES
    h.joined = false
    await expect(savedLayoutsRoute('ws-1')!.save('Focus', { version: 1 })).rejects.toThrow('not-reachable')
    h.joined = true
    h.serveCall.mockResolvedValueOnce({ ok: false, error: { message: 'gone' } }).mockReturnValueOnce(new Promise(() => {})).mockReturnValueOnce(new Promise(() => {}))
    const route = savedLayoutsRoute('ws-1')!
    await expect(route.list()).resolves.toStrictEqual([])
    await expect(route.load('Review')).resolves.toBeNull()
    await expect(route.save('Focus', { version: 1 })).rejects.toThrow('not-reachable')
  })

  it('a local workspace, a back end of its own or an older server app: this computer\'s list (no route)', () => {
    h.info = { rootPath: '/Users/me/repo' }
    expect(savedLayoutsRoute('ws-1')).toBeNull()
    h.info = { rootPath: 'cooperate-runtime://rt-1/work/repo', connection: { kind: 'ssh', host: 'box' } }
    expect(savedLayoutsRoute('ws-1')).toBeNull()
    h.info = JOINED
    h.features = ['pty.attach', 'serve.services', 'serve.settings']
    expect(savedLayoutsRoute('ws-1')).toBeNull()
    h.info = null
    expect(savedLayoutsRoute('missing')).toBeNull()
    expect(h.serveCall).not.toHaveBeenCalled()
  })
})
