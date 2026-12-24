// Boards of a joined workspace, the joining app's side (Remote Works Like Local, phase 23
// sub-phase 4, REQ-001 AC1, AC5–AC7; INV-05). Test Plan §4.1.1, T-U-23.4.02:
// remote-works-like-local
// The join channel is a stand-in `serve` host. A joined workspace whose server offers
// `serve.boards` gets the server's boards in its own workspace id; one whose server can't be
// reached says "Can't reach …"; an older server (the feature withheld) says its CoOperate
// needs updating; a local workspace, or a folder elsewhere that isn't joined: null (this
// app's own boards, or today's refusal). A change refused for control nudges the strip.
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

import { installJoinedBoards, servedBoards } from './joinedBoards'
import { SERVE_BOARDS_EVENT } from './boardsServed'
import { BOARD_STATE, CONTROL_NUDGE } from '../../shared/ipc-channels'

const JOINED = { id: 'ws-screen', rootPath: 'cooperate-runtime://rt-1/home/sam/website-redesign', connection: { kind: 'server', serverId: 'srv-1', host: 'home-mac.local' } }

beforeEach(() => {
  h.features = ['pty.attach', 'serve.services', 'serve.boards']
  h.info = JOINED
  h.serveCall.mockReset()
  h.broadcast.mockReset()
})

describe('T-U-23.4.02 a joined workspace\'s boards are its server\'s', () => {
  it('reachable: the server\'s board state, in this app\'s workspace id, with no local-only refusal (AC1, AC5)', async () => {
    h.serveCall.mockResolvedValue({ ok: true, value: { workspaceId: 'ws-server', boards: [{ board: { id: 'brd_aaaaaa', name: 'Launch', owner: 'cate-agent:ws-server:cate-direct:chat-1' } }], actors: [], humanActorId: 'human:sam' } })
    const boards = servedBoards('ws-screen')!
    await expect(boards.state()).resolves.toStrictEqual({ workspaceId: 'ws-screen', boards: [{ board: { id: 'brd_aaaaaa', name: 'Launch', owner: 'cate-agent:ws-screen:cate-direct:chat-1' } }], actors: [], humanActorId: 'human:sam' })
    h.serveCall.mockResolvedValue({ ok: true, value: { ok: true, card: { id: 'crd_aaaaaa' } } })
    await expect(boards.operation('add', { board: 'brd_aaaaaa', title: 'Draft the homepage' })).resolves.toStrictEqual({ ok: true, card: { id: 'crd_aaaaaa' } })
    h.serveCall.mockResolvedValue({ ok: true, value: { boardId: 'brd_bbbbbb' } })
    await expect(boards.open('/home/sam/website-redesign/plans')).resolves.toStrictEqual({ boardId: 'brd_bbbbbb' })
    expect(h.serveCall.mock.calls.map(call => call.slice(0, 2))).toStrictEqual([['boards', 'state'], ['boards', 'op'], ['boards', 'open']])
  })

  it('unreachable: says it can\'t reach the server, by the name the person typed; an operation returns that as its refusal', async () => {
    h.serveCall.mockReturnValue(new Promise(() => {}))
    await expect(servedBoards('ws-screen')!.state()).rejects.toMatchObject({ code: 'not-reachable', message: expect.stringContaining('home-mac.local') })
    h.features = undefined
    const boards = servedBoards('ws-screen')!
    await expect(boards.detail('crd_aaaaaa')).rejects.toMatchObject({ code: 'not-reachable' })
    await expect(boards.operation('add', { board: 'brd_aaaaaa', title: 'x' })).resolves.toMatchObject({ ok: false, code: 'not-reachable', messageRef: { key: 'main:serve.workspaceData.unreachable' } })
  })

  it('an older server without the feature: says its CoOperate needs updating, never an empty board list (AC7)', async () => {
    h.features = ['pty.attach', 'serve.services']
    const boards = servedBoards('ws-screen')!
    await expect(boards.state()).rejects.toMatchObject({ code: 'server-older', ref: { key: 'main:serve.workspaceData.boardsNeedUpdate', params: { server: 'home-mac.local' } } })
    await expect(boards.operation('add', { board: 'brd_aaaaaa', title: 'x' })).resolves.toMatchObject({ ok: false, code: 'server-older' })
    expect(h.serveCall).not.toHaveBeenCalled()
  })

  it('a local workspace, or a folder elsewhere that isn\'t joined: null (this app\'s own boards, or today\'s refusal)', () => {
    h.info = { id: 'ws-local', rootPath: '/home/sam/notes' }
    expect(servedBoards('ws-local')).toBeNull()
    h.info = { id: 'ws-wsl', rootPath: 'cooperate-runtime://wsl-1/home/sam/notes', connection: { kind: 'wsl', distro: 'Ubuntu' } }
    expect(servedBoards('ws-wsl')).toBeNull()
  })

  it('a change refused because another screen is in control nudges the control strip and comes back refused', async () => {
    h.serveCall.mockResolvedValue({ ok: false, error: { message: 'This screen isn\'t in control, so nothing changed.', code: 'not-in-control' } })
    await expect(servedBoards('ws-screen')!.operation('add', { board: 'brd_aaaaaa', title: 'x' })).resolves.toMatchObject({ ok: false, code: 'not-in-control' })
    expect(h.broadcast).toHaveBeenCalledWith(CONTROL_NUDGE, { workspaceId: 'ws-screen' })
  })

  it('the server\'s change event reaches this app\'s windows in its own workspace id', () => {
    installJoinedBoards()
    h.served.get(SERVE_BOARDS_EVENT)!('rt-1', { channel: SERVE_BOARDS_EVENT, args: [{ workspaceId: 'ws-server', boards: [], actors: [], humanActorId: 'human:sam' }] })
    expect(h.broadcast).toHaveBeenCalledWith(BOARD_STATE, { workspaceId: 'ws-screen', boards: [], actors: [], humanActorId: 'human:sam' })
  })
})
