// Extensions and External tools for a joined workspace, the joining app's main
// (Always-On Server REQ-026; run log Parked 30, option B). Test Plan §4.7.1, T-I-23.2.25.
// The join channel is a stand-in `serve` host. A joined workspace on a server app with
// the `lists` service reads the server's lists; one whose server can't be reached is
// not reachable (never this computer's lists in their place); a local workspace or an
// older server app: null, this computer's own.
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

import { servedLists } from './joinedLists'

const JOINED = { rootPath: 'cooperate-runtime://rt-1/work/repo', connection: { kind: 'server', serverId: 'srv-1', host: 'home-mac' } }

beforeEach(() => {
  h.features = ['pty.attach', 'serve.services', 'serve.lists']
  h.info = JOINED
  h.serveCall.mockReset()
})

describe('T-I-23.2.25 a joined workspace\'s Extensions and External tools are its server\'s', () => {
  it('reads both lists from the server', async () => {
    h.serveCall.mockImplementation(async (_service: string, method: string) => ({ ok: true, value: method === 'extensions'
      ? [{ id: 'sticky-board', name: 'Sticky Board', icon: null, whenToUse: '' }]
      : [{ id: 'notion', name: 'Notion', enabled: true }] }))
    await expect(servedLists('ws-1')).resolves.toStrictEqual({
      reachable: true,
      extensions: [{ id: 'sticky-board', name: 'Sticky Board', icon: null, whenToUse: '' }],
      externalTools: [{ id: 'notion', name: 'Notion', enabled: true }],
    })
    expect(h.serveCall.mock.calls.map(call => call.slice(0, 2))).toStrictEqual([['lists', 'extensions'], ['lists', 'externalTools']])
  })

  it('a server that doesn\'t answer, or isn\'t reached now: not reachable', async () => {
    h.serveCall.mockReturnValue(new Promise(() => {}))
    await expect(servedLists('ws-1')).resolves.toStrictEqual({ reachable: false })
    h.features = undefined
    await expect(servedLists('ws-1')).resolves.toStrictEqual({ reachable: false })
  })

  it('a local workspace or an older server app without the service: null (this computer\'s own)', async () => {
    h.features = ['pty.attach', 'serve.services']
    await expect(servedLists('ws-1')).resolves.toBeNull()
    h.info = { rootPath: '/work/local' }
    h.features = ['serve.lists']
    await expect(servedLists('ws-1')).resolves.toBeNull()
    expect(h.serveCall).not.toHaveBeenCalled()
  })
})
