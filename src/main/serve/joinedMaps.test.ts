// Maps of a joined workspace, the joining app's side (Remote Works Like Local, phase 23
// sub-phase 4, REQ-002 AC1, AC5, AC7; INV-05). Test Plan §4.1.2, T-U-23.4.04:
// remote-works-like-local
// The join channel is a stand-in `serve` host. A joined workspace whose server offers
// `serve.maps` gets the server's maps (and its read marks) in its own workspace id; one whose
// server can't be reached says "Can't reach …"; an older server (the feature withheld) says
// its CoOperate needs updating; a local workspace: null (this app's own maps).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  features: undefined as string[] | undefined,
  serveCall: vi.fn(),
  info: null as null | { id?: string; rootPath: string; connection?: unknown },
  broadcast: vi.fn(),
  served: new Map<string, (runtimeId: string, event: { channel: string; args: unknown[] }) => void>(),
}))

vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn() } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => h.info }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: h.broadcast }))
vi.mock('./joinedSettings', () => ({ withinTime: <T>(work: Promise<T>) => Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('not-reachable')), 50))]) }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { backEndHello: () => (h.features ? { features: h.features } : null), onConnected: vi.fn() } }))
vi.mock('./joinedServer', async () => {
  const { MessageError } = await import('../../shared/i18n/messageError')
  return {
    joinedServeFor: (workspaceId: string) => ({ runtimeId: 'rt-1', workspaceId, serve: { call: h.serveCall } }),
    callServer: async (joined: { serve: { call: (...a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string; code?: string; messageRef?: never } }> } }, service: string, method: string, args: unknown[]) => {
      const answer = await joined.serve.call(service, method, args)
      if (answer.ok) return answer.value
      if (answer.error?.messageRef) throw new MessageError(answer.error.messageRef, answer.error.code)
      throw Object.assign(new Error(answer.error?.message ?? 'failed'), { code: answer.error?.code })
    },
    onServedEvent: (channel: string, handler: (runtimeId: string, event: { channel: string; args: unknown[] }) => void) => h.served.set(channel, handler),
    workspaceOfRuntime: () => h.info?.id ? { id: h.info.id, rootPath: h.info.rootPath } : undefined,
  }
})

import { installJoinedMaps, servedMaps } from './joinedMaps'
import { SERVE_MAPS_EVENT } from './mapsServed'
import { MAP_STATE } from '../../shared/ipc-channels'

const JOINED = { id: 'ws-screen', rootPath: 'cooperate-runtime://rt-1/home/sam/website-redesign', connection: { kind: 'server', serverId: 'srv-1', host: 'home-mac.local' } }

beforeEach(() => {
  h.features = ['pty.attach', 'serve.services', 'serve.maps']
  h.info = JOINED
  h.serveCall.mockReset()
  h.broadcast.mockReset()
})

describe('T-U-23.4.04 a joined workspace\'s maps are its server\'s', () => {
  it('reachable: the server\'s map state and read marks, in this app\'s workspace id (AC1, AC5)', async () => {
    h.serveCall.mockResolvedValue({ ok: true, value: { workspaceId: 'ws-server', maps: { map_aaaaaa: { map: { id: 'map_aaaaaa', owner: 'cate-agent:ws-server:cate-direct:chat-1' } } }, actors: [], humanActorId: 'human:sam' } })
    const maps = servedMaps('ws-screen')!
    await expect(maps.state()).resolves.toStrictEqual({ workspaceId: 'ws-screen', maps: { map_aaaaaa: { map: { id: 'map_aaaaaa', owner: 'cate-agent:ws-screen:cate-direct:chat-1' } } }, actors: [], humanActorId: 'human:sam' })
    h.serveCall.mockResolvedValue({ ok: true, value: { nod_000001: 2 } })
    await expect(maps.readMarks('map_aaaaaa')).resolves.toStrictEqual({ nod_000001: 2 })
    h.serveCall.mockResolvedValue({ ok: true, value: { ok: true, node: { id: 'nod_000002' } } })
    await expect(maps.operation('add', { map: 'map_aaaaaa', parent: 'root', title: 'Suppliers' })).resolves.toStrictEqual({ ok: true, node: { id: 'nod_000002' } })
    expect(h.serveCall.mock.calls.map(call => call.slice(0, 3))).toStrictEqual([['maps', 'state', []], ['maps', 'readMarks', ['map_aaaaaa']], ['maps', 'op', ['add', { map: 'map_aaaaaa', parent: 'root', title: 'Suppliers' }]]])
  })

  it('unreachable: says it can\'t reach the server; an operation or an open returns that as its refusal', async () => {
    h.serveCall.mockReturnValue(new Promise(() => {}))
    await expect(servedMaps('ws-screen')!.state()).rejects.toMatchObject({ code: 'not-reachable', message: expect.stringContaining('home-mac.local') })
    h.features = undefined
    const maps = servedMaps('ws-screen')!
    await expect(maps.readMarks('map_aaaaaa')).rejects.toMatchObject({ code: 'not-reachable' })
    await expect(maps.open('/home/sam/website-redesign/research')).resolves.toMatchObject({ ok: false, code: 'not-reachable', messageRef: { key: 'main:serve.workspaceData.unreachable' } })
  })

  it('an older server without the feature: says its CoOperate needs updating, never an empty map list (AC7)', async () => {
    h.features = ['pty.attach', 'serve.services', 'serve.boards']
    const maps = servedMaps('ws-screen')!
    await expect(maps.state()).rejects.toMatchObject({ code: 'server-older', ref: { key: 'main:serve.workspaceData.mapsNeedUpdate', params: { server: 'home-mac.local' } } })
    await expect(maps.operation('add', { map: 'map_aaaaaa', parent: 'root', title: 'x' })).resolves.toMatchObject({ ok: false, code: 'server-older' })
    expect(h.serveCall).not.toHaveBeenCalled()
  })

  it('a local workspace: null (this app\'s own maps)', () => {
    h.info = { id: 'ws-local', rootPath: '/home/sam/notes' }
    expect(servedMaps('ws-local')).toBeNull()
  })

  it('the server\'s change event reaches this app\'s windows in its own workspace id', () => {
    installJoinedMaps()
    h.served.get(SERVE_MAPS_EVENT)!('rt-1', { channel: SERVE_MAPS_EVENT, args: [{ workspaceId: 'ws-server', maps: {}, actors: [], humanActorId: 'human:sam', removedMapId: 'map_aaaaaa' }] })
    expect(h.broadcast).toHaveBeenCalledWith(MAP_STATE, { workspaceId: 'ws-screen', maps: {}, actors: [], humanActorId: 'human:sam', removedMapId: 'map_aaaaaa' })
  })
})
