// The joining app's side of a joined server app: when its windows ask for the
// workspace's layout (Always-On Server Phase B, REQ-019 AC2). Test Plan §4.5.1,
// T-E-23.2.17's unit side: always-on-server
//
// A Connect reaches the server before main knows the workspace (the trust question
// is asked there first, REQ-026 AC5), so a window that asked for the layout then was
// told it isn't live. Once the workspace is pointed at the folder, the windows are
// told to ask again: on a folder with nothing saved that no server window shows,
// that ask is how the joined screen gives the server its layout (GAP-028).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  features: ['serve.services', 'serve.layout', 'pty.attach'] as string[],
  workspaces: [] as Array<{ id: string; rootPath: string }>,
  rootSet: null as null | ((workspaceId: string) => void),
  connected: null as null | ((id: string, runtime: { serve?: unknown }) => void),
  broadcast: vi.fn(),
  serve: null as null | { subscribe: (listener: (event: unknown) => void) => Promise<void>; call: ReturnType<typeof vi.fn> },
}))

vi.mock('electron', () => ({ shell: { openExternal: vi.fn(async () => {}) }, ipcMain: { handle: vi.fn(), on: vi.fn() }, app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: h.broadcast }))
vi.mock('../workspaceManager', () => ({
  getWorkspaceInfo: (id: string) => h.workspaces.find(w => w.id === id) ?? null,
  listWorkspaces: () => h.workspaces,
  onWorkspaceRootSet: (listener: (workspaceId: string) => void) => { h.rootSet = listener },
}))
vi.mock('../runtime/runtimeManager', () => ({
  runtimes: {
    backEndHello: () => ({ features: h.features }),
    resolve: () => ({ serve: h.serve ?? { subscribe: () => Promise.resolve(), call: vi.fn() } }),
    onConnected: (listener: (id: string, runtime: { serve?: unknown }) => void) => { h.connected = listener },
  },
}))
vi.mock('./joinedBrowser', () => ({ deliverServedBrowser: vi.fn(), registerJoinedBrowserHandlers: vi.fn() }))
vi.mock('./joinedSettings', () => ({ servedSettingsChanged: vi.fn() }))

import { installJoinedServer } from './joinedServer'
import { AUTH_OAUTH_EVENT, LIVE_LAYOUT_CHANGED } from '../../shared/ipc-channels'
import net from 'net'

const ROOT = 'cooperate-runtime://srv-1/work/fresh'

beforeEach(() => {
  h.workspaces = []
  h.features = ['serve.services', 'serve.layout', 'pty.attach']
  h.broadcast.mockReset()
})

installJoinedServer(() => {})

const layoutAsks = () => h.broadcast.mock.calls.filter(([channel]) => channel === LIVE_LAYOUT_CHANGED).map(([, change]) => change)

describe('T-E-23.2.17 (unit) the windows ask a joined server for its layout once main knows the workspace', () => {
  it('a server reached before its workspace is known: nothing is asked then, and the windows ask once the workspace is pointed at the folder', () => {
    h.connected!('srv-1', { serve: { subscribe: () => Promise.resolve() } })
    expect(layoutAsks()).toStrictEqual([])
    h.workspaces = [{ id: 'ws-1', rootPath: ROOT }]
    h.rootSet!('ws-1')
    expect(layoutAsks()).toStrictEqual([{ rootPath: ROOT, seq: 0, intents: [], origin: 'server', resync: true }])
  })

  it('a server that doesn\'t hold the layout (no serve.layout): the windows aren\'t told to ask', () => {
    h.features = ['serve.services', 'pty.attach']
    h.workspaces = [{ id: 'ws-1', rootPath: ROOT }]
    h.rootSet!('ws-1')
    expect(layoutAsks()).toStrictEqual([])
  })

  it('a local folder pointed at: nothing is asked', () => {
    h.workspaces = [{ id: 'ws-2', rootPath: '/work/local' }]
    h.rootSet!('ws-2')
    expect(layoutAsks()).toStrictEqual([])
  })
})

describe('T-U-23.3.38 (wiring) a server\'s sign-in finished from this computer\'s browser goes back to that server (GAP-051)', () => {
  it('the address the browser comes back to is answered to the server\'s prompt; a method choice is answered with the browser sign-in', async () => {
    const port = await new Promise<number>(resolve => {
      const probe = net.createServer().listen(0, '127.0.0.1', () => {
        const free = (probe.address() as net.AddressInfo).port
        probe.close(() => resolve(free))
      })
    })
    let hear: (event: unknown) => void = () => {}
    const call = vi.fn(async () => ({ ok: true, value: undefined }))
    h.serve = { subscribe: async listener => { hear = listener }, call }
    h.workspaces = [{ id: 'ws-auth', rootPath: 'cooperate-runtime://srv-auth/work/notes' }]
    h.connected!('srv-auth', { serve: h.serve })
    await new Promise(resolve => setTimeout(resolve, 0))
    hear({ channel: AUTH_OAUTH_EVENT, args: ['openai-codex', { type: 'select', promptId: 'm1', message: 'method', options: [{ id: 'browser', label: 'Browser' }, { id: 'device-code', label: 'Device code' }] }] })
    expect(call).toHaveBeenCalledWith('auth', 'answerPrompt', ['m1', 'browser'])
    const redirect = `http://localhost:${port}/auth/callback`
    hear({ channel: AUTH_OAUTH_EVENT, args: ['openai-codex', { type: 'auth', url: `https://auth.example/authorize?redirect_uri=${encodeURIComponent(redirect)}` }] })
    hear({ channel: AUTH_OAUTH_EVENT, args: ['openai-codex', { type: 'manualCode', promptId: 'p1' }] })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect((await fetch(`http://127.0.0.1:${port}/auth/callback?code=c1&state=s1`)).status).toBe(200)
    for (let i = 0; i < 50 && call.mock.calls.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 10))
    expect(call).toHaveBeenLastCalledWith('auth', 'answerPrompt', ['p1', `${redirect}?code=c1&state=s1`])
    h.serve = null
  })
})
