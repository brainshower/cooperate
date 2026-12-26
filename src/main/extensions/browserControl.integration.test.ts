// =============================================================================
// Browser-control INTEGRATION test — proves the cross-layer chain works WITHOUT
// mocking the layer under test. Every existing unit test mocks its neighbor
// (extensionHostReverse.test.ts mocks ./extensionHostHandlers; extensionHostHandlers.test.ts drives
// dispatch directly), so the contract BETWEEN the reverse HTTP responder and the
// real dispatch/forward core is unverified. This closes that:
//
//   raw HTTP POST → createCateApiReverse (real http parse off a tunnel Duplex)
//     → REAL dispatchCateInvoke (unmocked) → scope gate → resolveBrowserTargetWindow
//     → REAL forwardToOwner (sends CATE_HOST_FORWARD to a window's webContents)
//     → a SIMULATED renderer reply (CATE_HOST_FORWARD_REPLY through the fake ipcMain)
//     → the result flows back out as the HTTP 200 { result }.
//
// Only the leaf boundaries are faked (electron, window registry/panels, extension
// registry, storage, logger, agent) — mirroring extensionHostHandlers.test.ts's mock set.
// The dispatch, forward round-trip, and HTTP framing are the REAL code.
//
// NOT covered here: a real webview / browser panel, the real runtime tunnel bytes
// (the runtime is a capture fake), and extension-server consent prompts (we drive
// the trusted first-party path). Those live in their own unit tests.
// =============================================================================
// Test Plans: provenance-foundations §4.3.3, window-top-declutter §4.4.5

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { CATE_HOST_FORWARD, CATE_HOST_FORWARD_REPLY, CATE_HOST_INVOKE } from '../../shared/ipc-channels'

// --- electron: a fake ipcMain that records .on handlers so the test can drive
// the CATE_HOST_FORWARD_REPLY that the REAL forwardToOwner awaits. `handle`/`app`/
// `dialog` are inert — first-party callers never reach the consent dialog. --------
const { ipcMain, onHandlers, handleHandlers } = vi.hoisted(() => {
  const onHandlers = new Map<string, Array<(...a: unknown[]) => void>>()
  const handleHandlers = new Map<string, (...a: any[]) => unknown>()
  return {
    onHandlers,
    handleHandlers,
    ipcMain: {
      handle: (channel: string, handler: (...a: any[]) => unknown) => handleHandlers.set(channel, handler),
      on: (channel: string, handler: (...a: unknown[]) => void) => {
        const list = onHandlers.get(channel) ?? []
        list.push(handler)
        onHandlers.set(channel, list)
      },
    },
  }
})
vi.mock('electron', () => ({
  ipcMain,
  app: { on: vi.fn() },
  dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) },
}))

// --- window registry + panel union: the FAKE windows the forward targets. --------
const { activeWindow, windowsById, windowPanelList, upsertWindowPanel, revealWindowPanel, removeWindowPanel } = vi.hoisted(() => ({
  activeWindow: { value: undefined as unknown },
  windowsById: new Map<number, unknown>(),
  windowPanelList: { value: [] as Array<{
    panelId: string
    type: string
    workspaceId: string
    ownerWindowId: number
    browserJar?: 'authenticated' | 'research'
    name?: string
  }> },
  upsertWindowPanel: vi.fn(),
  revealWindowPanel: vi.fn(() => true),
  removeWindowPanel: vi.fn(),
}))
const { actors, sessionEndedListeners } = vi.hoisted(() => {
  const sessionEndedListeners: Array<(sessionKey: string) => void> = []
  return {
    sessionEndedListeners,
    actors: {
      actorForSession: vi.fn(),
      getActor: vi.fn(),
      sessionForCredential: vi.fn(),
      onSessionEnded: vi.fn((listener: (sessionKey: string) => void) => {
        sessionEndedListeners.push(listener)
        return () => {
          const index = sessionEndedListeners.indexOf(listener)
          if (index >= 0) sessionEndedListeners.splice(index, 1)
        }
      }),
    },
  }
})
vi.mock('../windowRegistry', () => ({
  getActiveMainWindow: () => activeWindow.value,
  getWindow: (id: number) => windowsById.get(id),
}))
vi.mock('../windowPanels', () => ({
  getWindowPanels: () => windowPanelList.value,
  upsertWindowPanel,
  revealWindowPanel,
  removeWindowPanel,
  subscribeWindowPanelRemoved: () => () => undefined,
}))
vi.mock('../actorStore', () => ({ actorStore: actors }))

// --- remaining leaf boundaries cateApiHandlers imports (mirror its own test). -----
vi.mock('./ExtensionManager', () => ({
  extensionManager: {
    // First-party callers skip the enabled gate, but registerExtensionHandlers
    // still calls these at startup, so keep them inert.
    isKnown: () => true,
    isEnabled: () => true,
    getManifest: () => ({
      id: 'cate.kitchensink', name: 'Kitchen Sink', cateApi: ['browser', 'terminal', 'panel'],
    }),
    init: vi.fn(),
    refresh: vi.fn(async () => {}),
    getCatalogSources: () => [],
    refreshCatalog: vi.fn(async () => {}),
  },
}))
vi.mock('./catalog', () => ({ getCachedCatalog: vi.fn(async () => []) }))
vi.mock('./proxyServer', () => ({
  getProxyUrlFor: vi.fn(),
  identityForGuestUrl: vi.fn(() => ({ extensionId: 'cate.kitchensink', workspaceId: 'ws-1' })),
  guestOwnsPanel: vi.fn(() => true),
  // No guest here is on a joined server's route (REQ-030): every call takes this computer's path.
  guestOnJoinedRoute: () => false,
}))
vi.mock('./ExtensionServerManager', () => ({ extensionServerManager: { onChange: () => () => {} } }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: {} }))
vi.mock('./storage', () => ({ getExtensionStorage: vi.fn() }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: vi.fn(() => ({ rootPath: '/ws/root' })) }))
vi.mock('../../shared/runtimeLocator', () => ({
  LOCAL_RUNTIME_ID: 'local',
  parseLocator: (raw: string) => ({ runtimeId: 'local', path: raw }),
  isLocalLocator: () => true,
}))
vi.mock('../settingsFile', () => ({ getAllSettings: () => ({}), getSetting: () => true }))
vi.mock('../themeBootCache', () => ({ resolveActiveTheme: () => ({ id: 'x', type: 'dark', app: {}, terminal: {} }) }))
vi.mock('../ipc/notifications', () => ({ showOsNotification: vi.fn() }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
// Panel-close policy has its own snapshot/authorization tests; this suite exercises
// the reverse HTTP and renderer-forwarding contract with an authorized close.
vi.mock('../agents/panelClose', () => ({ checkAgentPanelClose: vi.fn(async () => undefined) }))

// REAL modules under test — no mock of ./extensionHostHandlers.
import { createCateApiReverse } from './extensionHostReverse'
import { registerExtensionHandlers } from './extensionHostHandlers'
import type { Runtime } from '../runtime/types'

const TOKEN = 'secret-bearer-token'
const WS = 'ws-1'

// A fake runtime whose tunnel.write captures the endpoint's HTTP response bytes.
function makeRuntime(): { runtime: Runtime; output: () => Buffer } {
  const chunks: Buffer[] = []
  const runtime = {
    tunnel: {
      write: (_id: string, b64: string) => { chunks.push(Buffer.from(b64, 'base64')) },
      close: vi.fn(),
      ack: vi.fn(),
    },
  } as unknown as Runtime
  return { runtime, output: () => Buffer.concat(chunks) }
}

interface CapturedForward {
  requestId: string
  workspaceId: string
  panelId: string
  extensionId: string
  method: string
  args: unknown
}

// A FAKE window standing in for a renderer. When its webContents.send receives a
// CATE_HOST_FORWARD, it captures the payload and (unless told to stay silent)
// drives the reply back through the SAME channel the real forwardToOwner listens
// on — ipcMain.on(CATE_HOST_FORWARD_REPLY) — making the round-trip real.
function makeWindow(opts: { id?: number; replyResult?: unknown; replyFor?: (forward: CapturedForward) => unknown; reply?: boolean } = {}) {
  const forwards: CapturedForward[] = []
  const send = vi.fn((channel: string, payload: CapturedForward) => {
    if (channel !== CATE_HOST_FORWARD) return
    forwards.push(payload)
    if (opts.reply === false) return
    // Simulate an async renderer reply.
    queueMicrotask(() => {
      for (const h of onHandlers.get(CATE_HOST_FORWARD_REPLY) ?? []) {
        h({}, { requestId: payload.requestId, ok: true, result: opts.replyFor?.(payload) ?? opts.replyResult ?? { ok: true } })
      }
    })
  })
  return { win: { id: opts.id ?? 1, isDestroyed: () => false, webContents: { send } }, send, forwards }
}

interface HttpReply { status: number; body: unknown }

/** Feed a raw HTTP request into the endpoint and resolve with the parsed reply.
 *  Uses the response Content-Length to know the full reply has arrived. */
function request(
  endpoint: ReturnType<typeof createCateApiReverse>,
  output: () => Buffer,
  opts: { token?: string | null; actorToken?: string; json?: unknown; connId?: string },
): Promise<HttpReply> {
  const body = opts.json === undefined ? '' : JSON.stringify(opts.json)
  const previousBytes = output().length
  const headers = [
    'POST / HTTP/1.1',
    'Host: 127.0.0.1',
    'Connection: close',
    'Content-Type: application/json',
    `Content-Length: ${Buffer.byteLength(body)}`,
  ]
  if (opts.token !== null) headers.push(`Authorization: Bearer ${opts.token ?? TOKEN}`)
  if (opts.actorToken) headers.push(`X-CoOperate-Actor-Token: ${opts.actorToken}`)
  const raw = headers.join('\r\n') + '\r\n\r\n' + body

  const duplex = endpoint.feedConnection(opts.connId ?? 'rev-conn-1')
  duplex.push(Buffer.from(raw, 'utf8'))

  return new Promise<HttpReply>((resolve, reject) => {
    // Only names a hang: the first request loads modules, which takes seconds on a busy CI runner.
    const deadline = setTimeout(() => reject(new Error('endpoint did not reply')), 15_000)
    const poll = setInterval(() => {
      const text = output().subarray(previousBytes).toString('utf8')
      const sep = text.indexOf('\r\n\r\n')
      if (sep === -1) return
      const head = text.slice(0, sep)
      const rest = text.slice(sep + 4)
      const lenMatch = /content-length:\s*(\d+)/i.exec(head)
      if (!lenMatch) return
      if (Buffer.byteLength(rest) < Number(lenMatch[1])) return
      clearInterval(poll)
      clearTimeout(deadline)
      const status = Number(/HTTP\/1\.1 (\d+)/.exec(head)?.[1] ?? 0)
      let parsed: unknown = null
      try { parsed = rest ? JSON.parse(rest) : null } catch { parsed = rest }
      resolve({ status, body: parsed })
    }, 2)
  })
}

/** Build a first-party reverse session with the given granted scopes. */
function firstPartySession(runtime: Runtime, grantedScopes: string[]) {
  return createCateApiReverse({
    extensionId: 'first-party',
    workspaceId: WS,
    token: TOKEN,
    runtime,
    caller: 'first-party',
    grantedScopes,
  })
}

// Wire the REAL ipcMain.on(CATE_HOST_FORWARD_REPLY) resolver once — it's the sole
// path that completes a pending forward.
beforeAll(() => {
  registerExtensionHandlers()
})

beforeEach(() => {
  activeWindow.value = undefined
  windowsById.clear()
  windowPanelList.value = []
  upsertWindowPanel.mockClear()
  revealWindowPanel.mockClear()
  removeWindowPanel.mockClear()
  actors.actorForSession.mockReset()
  actors.getActor.mockReset()
  actors.sessionForCredential.mockReset()
})

describe('browser-control integration — HTTP → real dispatch → forward → renderer reply', () => {
  it('T-I-25.1.26 defaults a read to the caller’s browser', async () => {
    const rows = [
      { id: 'tab-source', title: 'Source', url: 'https://source.example', active: true },
      { id: 'tab-private', title: 'Private', url: 'https://private.example', active: false },
      { id: 'tab-held', title: 'Held', url: 'https://held.example', active: false },
    ]
    const owner = makeWindow({ id: 48, replyFor: forward => rows.find(row => row.id === (forward.args as { panelId?: string }).panelId) })
    activeWindow.value = owner.win
    windowsById.set(48, owner.win)
    windowPanelList.value = rows.map(row => ({
      panelId: row.id, type: 'browser', workspaceId: WS, ownerWindowId: 48,
      browserJar: row.id === 'tab-private' ? 'authenticated' : 'research',
    }))
    const actorA = { id: 'agent:codex:tabs-a', displayName: 'Agent A', kind: 'agent' }
    const actorB = { id: 'agent:codex:tabs-b', displayName: 'Agent B', kind: 'agent' }
    actors.sessionForCredential.mockImplementation(credential => credential)
    actors.actorForSession.mockImplementation(key => key === 'tabs-a' ? actorA : key === 'tabs-b' ? actorB : undefined)
    actors.getActor.mockImplementation(id => [actorA, actorB].find(actor => actor.id === id))
    const host = makeRuntime()
    const endpoint = firstPartySession(host.runtime, ['browser', 'panel'])
    let requestCount = 0
    const invoke = async (method: string, args: unknown, actorToken = 'tabs-a') => {
      const reply = await request(endpoint, host.output, { connId: `tab-command-${++requestCount}`, actorToken, json: { method, args } })
      return (reply.body as { result: unknown }).result
    }
    try {
      await expect(invoke('cate.panel.claim', { panelId: 'tab-source' })).resolves.toMatchObject({ ok: true })
      await expect(invoke('cate.panel.claim', { panelId: 'tab-held' }, 'tabs-b')).resolves.toMatchObject({ ok: true })
      await expect(invoke('cate.browser.readCommand', { command: ['read'] })).resolves.toMatchObject({ url: rows[0].url, title: rows[0].title })
    } finally {
      endpoint.dispose()
    }
  })

  it('T-I-041 filters inaccessible browser siblings and enforces the selected tab’s own claim', async () => {
    const rows = [
      { id: 'tab-source', title: 'Source', url: 'https://source.example', active: true },
      { id: 'tab-private', title: 'Private', url: 'https://private.example', active: false },
      { id: 'tab-held', title: 'Held', url: 'https://held.example', active: false },
    ]
    const owner = makeWindow({ id: 48, replyFor: forward => forward.method === 'cate.browser.tabs'
      ? { panelId: 'tab-source', tabs: rows }
      : { tabId: (forward.args as { tabId?: string }).tabId } })
    activeWindow.value = owner.win
    windowsById.set(48, owner.win)
    windowPanelList.value = rows.map(row => ({
      panelId: row.id, type: 'browser', workspaceId: WS, ownerWindowId: 48,
      browserJar: row.id === 'tab-private' ? 'authenticated' : 'research',
    }))
    const actorA = { id: 'agent:codex:tabs-a', displayName: 'Agent A', kind: 'agent' }
    const actorB = { id: 'agent:codex:tabs-b', displayName: 'Agent B', kind: 'agent' }
    actors.sessionForCredential.mockImplementation(credential => credential)
    actors.actorForSession.mockImplementation(key => key === 'tabs-a' ? actorA : key === 'tabs-b' ? actorB : undefined)
    actors.getActor.mockImplementation(id => [actorA, actorB].find(actor => actor.id === id))
    const host = makeRuntime()
    const endpoint = firstPartySession(host.runtime, ['browser', 'panel'])
    let requestCount = 0
    const invoke = async (method: string, args: unknown, actorToken = 'tabs-a') => {
      const reply = await request(endpoint, host.output, { connId: `tab-command-${++requestCount}`, actorToken, json: { method, args } })
      return (reply.body as { result: unknown }).result
    }
    try {
      await expect(invoke('cate.panel.claim', { panelId: 'tab-source' })).resolves.toMatchObject({ ok: true })
      await expect(invoke('cate.panel.claim', { panelId: 'tab-held' }, 'tabs-b')).resolves.toMatchObject({ ok: true })
      await expect(invoke('cate.browser.tabs', { panelId: 'tab-source' })).resolves.toStrictEqual({ panelId: 'tab-source', tabs: [rows[0], rows[2]] })
      await expect(invoke('cate.browser.tabSelect', { panelId: 'tab-source', tabId: 'tab-pri' })).resolves.toMatchObject({ error: 'no-such-tab' })
      await expect(invoke('cate.browser.tabClose', { panelId: 'tab-source', tabId: 'tab-held' })).resolves
        .toMatchObject({ ok: false, code: 'claim-held-by-other' })
      expect(owner.forwards.filter(forward => forward.method === 'cate.browser.tabClose' || forward.method === 'cate.browser.tabSelect')).toHaveLength(0)
      await expect(invoke('cate.browser.tabSelect', { panelId: 'tab-source', tabId: 'tab-sour' })).resolves.toStrictEqual({ tabId: 'tab-source' })
      expect(owner.forwards.at(-1)?.args).toMatchObject({ panelId: 'tab-source', tabId: 'tab-source', exactTabId: true })
    } finally {
      endpoint.dispose()
    }
  })

  it('records a newly opened browser immediately so its returned id is routable', async () => {
    const owner = makeWindow({ id: 77, replyResult: { panelId: 'new-browser', url: 'https://x.test' } })
    activeWindow.value = owner.win

    const { runtime, output } = makeRuntime()
    const endpoint = firstPartySession(runtime, ['browser'])
    const res = await request(endpoint, output, {
      json: { method: 'cate.browser.open', args: { url: 'https://x.test' } },
    })

    expect(res.body).toStrictEqual({ result: { panelId: 'new-browser', url: 'https://x.test' } })
    expect(upsertWindowPanel).toHaveBeenCalledWith(77, {
      panelId: 'new-browser',
      type: 'browser',
      browserJar: 'research',
      title: 'https://x.test',
      workspaceId: WS,
      url: 'https://x.test',
      focused: false,
    })
    endpoint.dispose()
  })

  it('happy path: cate.browser.open reaches the owner renderer and the reply flows back as HTTP 200', async () => {
    // A browser panel 'b1' owned by the same fake window that is active.
    const owner = makeWindow({ replyResult: { ok: true, navigated: 'https://x.test' } })
    activeWindow.value = owner.win
    windowsById.set(100, owner.win)
    windowPanelList.value = [{ panelId: 'b1', type: 'browser', workspaceId: WS, ownerWindowId: 100 }]

    const actor = { id: 'agent:codex:browser-owner', displayName: 'Browser owner', kind: 'agent' }
    actors.sessionForCredential.mockReturnValue('browser-owner')
    actors.actorForSession.mockReturnValue(actor)
    actors.getActor.mockReturnValue(actor)

    const claimHost = makeRuntime()
    const claimEndpoint = firstPartySession(claimHost.runtime, ['browser', 'panel'])
    const claim = await request(claimEndpoint, claimHost.output, {
      actorToken: 'browser-owner-token',
      json: { method: 'cate.panel.claim', args: { panelId: 'b1' } },
    })
    expect(claim.body).toMatchObject({ result: { ok: true, panelId: 'b1' } })
    owner.forwards.length = 0
    owner.send.mockClear()

    const { runtime, output } = makeRuntime()
    const endpoint = firstPartySession(runtime, ['browser'])
    const res = await request(endpoint, output, {
      actorToken: 'browser-owner-token',
      json: { method: 'cate.browser.open', args: { url: 'https://x.test', panelId: 'b1' } },
    })

    // The renderer received exactly the documented CATE_HOST_FORWARD payload.
    expect(owner.forwards).toHaveLength(1)
    const fwd = owner.forwards[0]!
    expect(fwd.method).toBe('cate.browser.open') // keeps the cate. prefix
    expect((fwd.args as { panelId?: string }).panelId).toBe('b1') // addressed panel in args
    expect(fwd.panelId).toBe('') // caller origin (server has no owning panel)
    expect(fwd.workspaceId).toBe(WS)
    expect(typeof fwd.requestId).toBe('string')

    // The simulated reply's result is what the HTTP caller sees.
    expect(res.status).toBe(200)
    expect(res.body).toStrictEqual({ result: { ok: true, navigated: 'https://x.test' } })
    endpoint.dispose()
    claimEndpoint.dispose()
  })

  it('owner-window routing: an addressed panel routes the forward to ITS window, not the active one', async () => {
    const active = makeWindow() // a DIFFERENT window that must NOT receive the forward
    const target = makeWindow({ replyResult: { ok: true } })
    activeWindow.value = active.win
    windowsById.set(1, active.win)
    windowsById.set(2, target.win)
    windowPanelList.value = [{ panelId: 'b2', type: 'browser', workspaceId: WS, ownerWindowId: 2 }]

    const actor = { id: 'agent:codex:router', displayName: 'Router', kind: 'agent' }
    actors.sessionForCredential.mockReturnValue('router')
    actors.actorForSession.mockReturnValue(actor)
    actors.getActor.mockReturnValue(actor)
    const claimHost = makeRuntime()
    const claimEndpoint = firstPartySession(claimHost.runtime, ['panel'])
    await request(claimEndpoint, claimHost.output, {
      actorToken: 'router-token',
      json: { method: 'cate.panel.claim', args: { panelId: 'b2' } },
    })
    target.send.mockClear()
    target.forwards.length = 0

    const { runtime, output } = makeRuntime()
    const endpoint = firstPartySession(runtime, ['browser'])
    const res = await request(endpoint, output, {
      actorToken: 'router-token',
      json: { method: 'cate.browser.back', args: { panelId: 'b2' } },
    })

    expect(target.send).toHaveBeenCalledTimes(1)
    expect(active.send).not.toHaveBeenCalled()
    expect(target.forwards[0]!.method).toBe('cate.browser.back')
    expect(res.status).toBe(200)
    expect(res.body).toStrictEqual({ result: { ok: true } })
    endpoint.dispose()
  })

  it('no-such-browser: an unknown or non-browser panelId errors without forwarding', async () => {
    const active = makeWindow()
    activeWindow.value = active.win
    windowsById.set(1, active.win)
    // Only a TERMINAL panel with this id exists — not a browser.
    windowPanelList.value = [{ panelId: 'term1', type: 'terminal', workspaceId: WS, ownerWindowId: 1 }]

    const { runtime, output } = makeRuntime()

    // Unknown panelId.
    const ep1 = firstPartySession(runtime, ['browser'])
    const unknown = await request(ep1, output, {
      json: { method: 'cate.browser.open', args: { url: 'https://x.test', panelId: 'nope' } },
      connId: 'rev-a',
    })
    expect(unknown.status).toBe(200)
    expect(unknown.body).toStrictEqual({
      result: { ok: false, code: 'no-such-panel', message: 'Panel not found' },
    })
    ep1.dispose()

    // A real panel id that is NOT a browser → same error.
    const two = makeRuntime()
    const ep2 = firstPartySession(two.runtime, ['browser'])
    const nonBrowser = await request(ep2, two.output, {
      json: { method: 'cate.browser.readCommand', args: { panelId: 'term1', command: ['read'] } },
      connId: 'rev-b',
    })
    expect(nonBrowser.body).toStrictEqual({
      result: { error: 'no-such-browser', method: 'cate.browser.readCommand' },
    })
    ep2.dispose()

    expect(active.send).not.toHaveBeenCalled()
  })

  it('scope denied: a session without the browser scope is rejected before any forward', async () => {
    const owner = makeWindow()
    activeWindow.value = owner.win
    windowsById.set(100, owner.win)
    windowPanelList.value = [{ panelId: 'b1', type: 'browser', workspaceId: WS, ownerWindowId: 100 }]

    const { runtime, output } = makeRuntime()
    const endpoint = firstPartySession(runtime, ['storage']) // no 'browser'
    const res = await request(endpoint, output, {
      json: { method: 'cate.browser.open', args: { url: 'https://x.test', panelId: 'b1' } },
    })

    expect(res.status).toBe(200)
    expect(res.body).toStrictEqual({ result: { error: 'scope-denied', method: 'cate.browser.open' } })
    expect(owner.send).not.toHaveBeenCalled()
    endpoint.dispose()
  })

  it('auth: an absent bearer token is rejected 401 before any dispatch/forward', async () => {
    const owner = makeWindow()
    activeWindow.value = owner.win
    windowsById.set(100, owner.win)
    windowPanelList.value = [{ panelId: 'b1', type: 'browser', workspaceId: WS, ownerWindowId: 100 }]

    const { runtime, output } = makeRuntime()
    const endpoint = firstPartySession(runtime, ['browser'])
    const res = await request(endpoint, output, {
      token: null,
      json: { method: 'cate.browser.open', args: { url: 'https://x.test', panelId: 'b1' } },
    })

    expect(res.status).toBe(401)
    expect(res.body).toStrictEqual({ error: 'unauthorized' })
    expect(owner.send).not.toHaveBeenCalled()
    endpoint.dispose()
  })

  it('auth: a wrong bearer token is rejected 401 before any dispatch/forward', async () => {
    const owner = makeWindow()
    activeWindow.value = owner.win
    windowsById.set(100, owner.win)
    windowPanelList.value = [{ panelId: 'b1', type: 'browser', workspaceId: WS, ownerWindowId: 100 }]

    const { runtime, output } = makeRuntime()
    const endpoint = firstPartySession(runtime, ['browser'])
    const res = await request(endpoint, output, {
      token: 'wrong-token',
      json: { method: 'cate.browser.open', args: { url: 'https://x.test', panelId: 'b1' } },
    })

    expect(res.status).toBe(401)
    expect(owner.send).not.toHaveBeenCalled()
    endpoint.dispose()
  })

  it('AUX-2.4.04 reverse extension close hides an authenticated panel and leaves it open', async () => {
    const owner = makeWindow({ id: 41, replyResult: { ok: true, closed: 'auth-1' } })
    activeWindow.value = owner.win
    windowsById.set(41, owner.win)
    windowPanelList.value = [{
      panelId: 'auth-1', type: 'browser', workspaceId: WS, ownerWindowId: 41,
      browserJar: 'authenticated',
    }]

    const hiddenHost = makeRuntime()
    const hiddenEndpoint = createCateApiReverse({
      extensionId: 'cate.kitchensink', workspaceId: WS, token: TOKEN, runtime: hiddenHost.runtime,
      grantedScopes: ['browser', 'panel'],
    })
    const hidden = await request(hiddenEndpoint, hiddenHost.output, {
      json: { method: 'cate.panel.close', args: { panelId: 'auth-1' } },
    })

    const absentHost = makeRuntime()
    const absentEndpoint = createCateApiReverse({
      extensionId: 'cate.kitchensink', workspaceId: WS, token: TOKEN, runtime: absentHost.runtime,
      grantedScopes: ['browser', 'panel'],
    })
    const absent = await request(absentEndpoint, absentHost.output, {
      json: { method: 'cate.panel.close', args: { panelId: 'absent' } },
    })

    const notFound = { result: { ok: false, code: 'no-such-panel', message: 'Panel not found' } }
    expect(hidden.body).toStrictEqual(notFound)
    expect(absent.body).toStrictEqual(notFound)
    expect(owner.send).not.toHaveBeenCalled()
    expect(windowPanelList.value).toContainEqual(expect.objectContaining({ panelId: 'auth-1' }))
    hiddenEndpoint.dispose()
    absentEndpoint.dispose()
  })

  it('AUX-2.4.05 authenticated CATE_HOST_INVOKE hides targets before forwarding', async () => {
    const owner = makeWindow({ id: 42, replyResult: { ok: true, leaked: true } })
    activeWindow.value = owner.win
    windowsById.set(42, owner.win)
    windowPanelList.value = [{
      panelId: 'auth-1', type: 'browser', workspaceId: WS, ownerWindowId: 42,
      browserJar: 'authenticated',
    }]
    const invoke = handleHandlers.get(CATE_HOST_INVOKE)!
    const event = { sender: { getURL: () => 'https://guest.invalid/' } }
    const payload = (panelId: string) => ({
      extensionId: 'cate.kitchensink', workspaceId: WS, panelId: 'extension-panel',
      method: 'cate.browser.snapshot', args: { panelId },
    })

    const hidden = await invoke(event, payload('auth-1'))
    const absent = await invoke(event, payload('absent'))

    const notFound = { ok: false, code: 'no-such-panel', message: 'Panel not found' }
    expect(hidden).toStrictEqual(notFound)
    expect(absent).toStrictEqual(notFound)
    expect(owner.send).not.toHaveBeenCalled()
  })

  it('AUX-2.4.06 actorless CATE_HOST_INVOKE writes cannot bypass the research-panel claim gate', async () => {
    const owner = makeWindow({ id: 43, replyResult: { ok: true, clicked: true } })
    activeWindow.value = owner.win
    windowsById.set(43, owner.win)
    windowPanelList.value = [{
      panelId: 'research-1', type: 'browser', workspaceId: WS, ownerWindowId: 43,
      browserJar: 'research',
    }]
    const invoke = handleHandlers.get(CATE_HOST_INVOKE)!
    const result = await invoke(
      { sender: { getURL: () => 'https://guest.invalid/' } },
      {
        extensionId: 'cate.kitchensink', workspaceId: WS, panelId: 'extension-panel',
        method: 'cate.browser.click', args: { panelId: 'research-1', selector: '#submit' },
      },
    )

    expect(result).toStrictEqual({
      ok: false,
      code: 'no-actor-binding',
      message: 'This terminal has no actor identity yet; a detected agent acquires one',
    })
    expect(owner.send).not.toHaveBeenCalled()
  })

  it('AUX-2.4.07 enumerates every addressed panel method on both extension ingresses', async () => {
    const owner = makeWindow({ id: 44, replyResult: { ok: true, reached: true } })
    activeWindow.value = owner.win
    windowsById.set(44, owner.win)
    windowPanelList.value = [
      {
        panelId: 'auth-1', type: 'browser', workspaceId: WS, ownerWindowId: 44,
        browserJar: 'authenticated', name: 'account',
      },
      {
        panelId: 'research-1', type: 'browser', workspaceId: WS, ownerWindowId: 44,
        browserJar: 'research', name: 'research',
      },
    ]
    const cases = [
      ['browser read', 'cate.browser.readCommand', (id: string) => ({ panelId: id, command: ['read'] }), 'read'],
      ['browser snapshot', 'cate.browser.snapshot', (id: string) => ({ panelId: id }), 'read'],
      ['browser screenshot', 'cate.browser.screenshot', (id: string) => ({ panelId: id }), 'read'],
      ['browser tabs', 'cate.browser.tabs', (id: string) => ({ panelId: id }), 'read'],
      ['browser wait', 'cate.browser.wait', (id: string) => ({ panelId: id, timeout: 1 }), 'read'],
      ['browser console read', 'cate.browser.readCommand', (id: string) => ({ panelId: id, command: ['console'] }), 'read'],
      ['browser console clear', 'cate.browser.readCommand', (id: string) => ({ panelId: id, command: ['console', '--clear'] }), 'write'],
      ['browser wait function', 'cate.browser.readCommand', (id: string) => ({ panelId: id, command: ['wait', '--fn', 'document.body.remove()'] }), 'write'],
      ['browser unknown command', 'cate.browser.readCommand', (id: string) => ({ panelId: id, command: ['future-command'] }), 'write'],
      ['browser navigate envelope', 'cate.browser.readCommand', (id: string) => ({ panelId: id, command: ['back'] }), 'write'],
      ['browser command', 'cate.browser.command', (id: string) => ({ panelId: id, command: ['click', '#go'] }), 'write'],
      ['browser open targeting', 'cate.browser.open', (id: string) => ({ panelId: id, url: 'https://x.test' }), 'write'],
      ['browser back', 'cate.browser.back', (id: string) => ({ panelId: id }), 'write'],
      ['browser forward', 'cate.browser.forward', (id: string) => ({ panelId: id }), 'write'],
      ['browser reload', 'cate.browser.reload', (id: string) => ({ panelId: id }), 'write'],
      ['browser new tab', 'cate.browser.tabNew', (id: string) => ({ panelId: id, url: 'https://x.test' }), 'write'],
      ['browser select tab', 'cate.browser.tabSelect', (id: string) => ({ panelId: id, tabId: 'tab-1' }), 'write'],
      ['browser close tab', 'cate.browser.tabClose', (id: string) => ({ panelId: id, tabId: 'tab-1' }), 'write'],
      ['browser viewport', 'cate.browser.viewport', (id: string) => ({ panelId: id, preset: 'compact' }), 'write'],
      ['browser resize', 'cate.browser.resize', (id: string) => ({ panelId: id, width: 800, height: 600 }), 'write'],
      ['browser click', 'cate.browser.click', (id: string) => ({ panelId: id, selector: '#go' }), 'write'],
      ['browser fill', 'cate.browser.fill', (id: string) => ({ panelId: id, selector: '#q', value: 'x' }), 'write'],
      ['browser type', 'cate.browser.type', (id: string) => ({ panelId: id, text: 'x' }), 'write'],
      ['browser press', 'cate.browser.press', (id: string) => ({ panelId: id, key: 'Enter' }), 'write'],
      ['panel focus', 'cate.panel.focus', (id: string) => ({ panelId: id }), 'target'],
      ['panel setTitle targeting', 'cate.panel.setTitle', (id: string) => ({ panelId: id, title: 'Renamed' }), 'write'],
      ['panel rename', 'cate.panel.rename', (id: string) => ({ panelId: id, name: 'renamed' }), 'write'],
      ['panel close', 'cate.panel.close', (id: string) => ({ panelId: id }), 'write'],
      ['panel set targeting', 'cate.panel.target.set', (id: string) => ({ panelId: id }), 'target'],
      ['panel claim', 'cate.panel.claim', (id: string) => ({ panelId: id }), 'read'],
      ['panel history', 'cate.panel.history', (id: string) => ({ panelId: id }), 'read'],
      ['panel find', 'cate.panel.find', (id: string) => ({ name: id === 'auth-1' ? 'account' : id === 'research-1' ? 'research' : 'absent' }), 'read'],
    ] as const
    const invoke = handleHandlers.get(CATE_HOST_INVOKE)!
    const event = { sender: { getURL: () => 'https://guest.invalid/' } }
    const noSuch = { ok: false, code: 'no-such-panel', message: 'Panel not found' }
    const noActor = {
      ok: false,
      code: 'no-actor-binding',
      message: 'This terminal has no actor identity yet; a detected agent acquires one',
    }

    const reverseInvoke = async (method: string, args: unknown) => {
      const host = makeRuntime()
      const endpoint = createCateApiReverse({
        extensionId: 'cate.kitchensink', workspaceId: WS, token: TOKEN, runtime: host.runtime,
        grantedScopes: ['browser', 'panel'],
      })
      const reply = await request(endpoint, host.output, { json: { method, args } })
      endpoint.dispose()
      return (reply.body as { result: unknown }).result
    }
    const webviewInvoke = (method: string, args: unknown) => invoke(event, {
      extensionId: 'cate.kitchensink', workspaceId: WS, panelId: 'extension-panel', method, args,
    })

    for (const [label, method, argsFor, action] of cases) {
      owner.send.mockClear()
      const reverseHidden = await reverseInvoke(method, argsFor('auth-1'))
      const reverseAbsent = await reverseInvoke(method, argsFor('absent'))
      expect(reverseHidden, `${label}: reverse hidden`).toStrictEqual(noSuch)
      expect(reverseAbsent, `${label}: reverse absent`).toStrictEqual(noSuch)
      expect(owner.send, `${label}: reverse downstream`).not.toHaveBeenCalled()

      const reverseResearch = await reverseInvoke(method, argsFor('research-1'))
      if (action === 'write') expect(reverseResearch, `${label}: reverse research write`).toStrictEqual(noActor)
      else expect(reverseResearch, `${label}: reverse research control`).not.toStrictEqual(noSuch)

      owner.send.mockClear()
      const webviewHidden = await webviewInvoke(method, argsFor('auth-1'))
      const webviewAbsent = await webviewInvoke(method, argsFor('absent'))
      expect(webviewHidden, `${label}: webview hidden`).toStrictEqual(noSuch)
      expect(webviewAbsent, `${label}: webview absent`).toStrictEqual(noSuch)
      expect(owner.send, `${label}: webview downstream`).not.toHaveBeenCalled()

      const webviewResearch = await webviewInvoke(method, argsFor('research-1'))
      if (action === 'write') expect(webviewResearch, `${label}: webview research write`).toStrictEqual(noActor)
      else expect(webviewResearch, `${label}: webview research control`).not.toStrictEqual(noSuch)
    }
  })

  it('AUX-2.4.08 panel.list filters authenticated rows on both extension ingresses', async () => {
    const owner = makeWindow({
      id: 45,
      replyResult: [
        { panelId: 'auth-1', type: 'browser', browserJar: 'authenticated', title: 'Account' },
        { panelId: 'research-1', type: 'browser', browserJar: 'research', title: 'Research' },
      ],
    })
    activeWindow.value = owner.win
    windowsById.set(45, owner.win)
    windowPanelList.value = [
      { panelId: 'auth-1', type: 'browser', workspaceId: WS, ownerWindowId: 45, browserJar: 'authenticated' },
      { panelId: 'research-1', type: 'browser', workspaceId: WS, ownerWindowId: 45, browserJar: 'research' },
    ]

    const reverseHost = makeRuntime()
    const reverseEndpoint = createCateApiReverse({
      extensionId: 'cate.kitchensink', workspaceId: WS, token: TOKEN, runtime: reverseHost.runtime,
      grantedScopes: ['panel'],
    })
    const reverse = await request(reverseEndpoint, reverseHost.output, {
      json: { method: 'cate.panel.list', args: {} },
    })
    const invoke = handleHandlers.get(CATE_HOST_INVOKE)!
    const webview = await invoke(
      { sender: { getURL: () => 'https://guest.invalid/' } },
      {
        extensionId: 'cate.kitchensink', workspaceId: WS, panelId: 'extension-panel',
        method: 'cate.panel.list', args: {},
      },
    )

    expect((reverse.body as { result: Array<{ panelId: string }> }).result.map((row) => row.panelId))
      .toStrictEqual(['research-1'])
    expect((webview as Array<{ panelId: string }>).map((row) => row.panelId)).toStrictEqual(['research-1'])
    reverseEndpoint.dispose()
  })

  it('AUX-2.4.09 internal claim bookkeeping passes the shared gate while wire owner updates stay blocked', async () => {
    const owner = makeWindow({ id: 46, replyResult: { ok: true } })
    activeWindow.value = owner.win
    windowsById.set(46, owner.win)
    windowPanelList.value = [
      { panelId: 'research-1', type: 'browser', workspaceId: WS, ownerWindowId: 46, browserJar: 'research' },
      { panelId: 'research-2', type: 'browser', workspaceId: WS, ownerWindowId: 46, browserJar: 'research' },
    ]
    const actor = { id: 'agent:codex:bookkeeper', displayName: 'Bookkeeper', kind: 'agent' }
    actors.sessionForCredential.mockReturnValue('bookkeeper-session')
    actors.actorForSession.mockReturnValue(actor)
    actors.getActor.mockReturnValue(actor)

    const invokeReverse = async (method: string, args: unknown) => {
      const host = makeRuntime()
      const endpoint = firstPartySession(host.runtime, ['browser', 'panel'])
      const reply = await request(endpoint, host.output, {
        actorToken: 'bookkeeper-token',
        json: { method, args },
      })
      return { endpoint, result: (reply.body as { result: unknown }).result }
    }

    const claim = await invokeReverse('cate.panel.claim', { panelId: 'research-1', name: 'alpha' })
    expect(claim.result).toMatchObject({ ok: true, panelId: 'research-1' })
    expect(owner.forwards.map((forward) => forward.method)).toStrictEqual([
      'cate.panel.rename',
      'cate.panel.updateOwner',
    ])

    owner.forwards.length = 0
    const rename = await invokeReverse('cate.panel.rename', { panelId: 'research-1', name: 'beta' })
    const generic = await invokeReverse('cate.browser.back', { panelId: 'research-1' })
    const release = await invokeReverse('cate.panel.release', { panelId: 'research-1' })
    expect(rename.result).toStrictEqual({ ok: true })
    expect(generic.result).toStrictEqual({ ok: true })
    expect(release.result).toStrictEqual({ ok: true, released: ['research-1'] })
    expect(owner.forwards.map((forward) => forward.method)).toStrictEqual([
      'cate.panel.rename',
      'cate.browser.back',
      'cate.panel.updateOwner',
    ])

    owner.forwards.length = 0
    const secondClaim = await invokeReverse('cate.panel.claim', { panelId: 'research-2' })
    expect(secondClaim.result).toMatchObject({ ok: true, panelId: 'research-2' })
    owner.forwards.length = 0
    const sessionListener = sessionEndedListeners.at(-1)!
    sessionListener('bookkeeper-session')
    await vi.waitFor(() => {
      expect(owner.forwards).toContainEqual(expect.objectContaining({
        method: 'cate.panel.updateOwner',
        args: { panelId: 'research-2', owner: null },
      }))
    })

    owner.forwards.length = 0
    const closeClaim = await invokeReverse('cate.panel.claim', { panelId: 'research-2' })
    owner.forwards.length = 0
    const close = await invokeReverse('cate.panel.close', { panelId: 'research-2' })
    expect(close.result).toStrictEqual({ ok: true })
    expect(owner.forwards.map((forward) => forward.method)).toStrictEqual(['cate.panel.close'])

    owner.forwards.length = 0
    const wireUpdate = await invokeReverse('cate.panel.updateOwner', {
      panelId: 'research-2', owner: 'forged-owner',
    })
    expect(wireUpdate.result).toStrictEqual({
      ok: false,
      code: 'bad-args',
      message: 'Panel owner is managed by the claim store',
    })
    expect(owner.forwards).toHaveLength(0)

    claim.endpoint.dispose()
    rename.endpoint.dispose()
    generic.endpoint.dispose()
    release.endpoint.dispose()
    secondClaim.endpoint.dispose()
    closeClaim.endpoint.dispose()
    close.endpoint.dispose()
    wireUpdate.endpoint.dispose()
  })

  it('AUX-2.4.10 preserves Phase 2.2 claim rejection envelopes and performs no rejected work', async () => {
    const owner = makeWindow({ id: 47, replyResult: { ok: true, reached: true } })
    activeWindow.value = owner.win
    windowsById.set(47, owner.win)
    windowPanelList.value = [
      { panelId: 'claimed', type: 'browser', workspaceId: WS, ownerWindowId: 47, browserJar: 'research' },
      { panelId: 'unclaimed', type: 'browser', workspaceId: WS, ownerWindowId: 47, browserJar: 'research' },
    ]
    const actorA = { id: 'agent:codex:a', displayName: 'Agent A', kind: 'agent' }
    const actorB = { id: 'agent:codex:b', displayName: 'Agent B', kind: 'agent' }
    actors.sessionForCredential.mockImplementation((credential) => credential)
    actors.actorForSession.mockImplementation((sessionKey) => sessionKey === 'a' ? actorA : sessionKey === 'b' ? actorB : undefined)
    actors.getActor.mockImplementation((actorId) => actorId === actorA.id ? actorA : actorId === actorB.id ? actorB : undefined)

    const invokeReverse = async (actorToken: string | undefined, panelId: string) => {
      const host = makeRuntime()
      const endpoint = firstPartySession(host.runtime, ['browser', 'panel'])
      const reply = await request(endpoint, host.output, {
        actorToken,
        json: { method: 'cate.browser.click', args: { panelId, selector: '#submit' } },
      })
      return { endpoint, result: (reply.body as { result: unknown }).result }
    }

    const claimHost = makeRuntime()
    const claimEndpoint = firstPartySession(claimHost.runtime, ['panel'])
    const claim = await request(claimEndpoint, claimHost.output, {
      actorToken: 'a',
      json: { method: 'cate.panel.claim', args: { panelId: 'claimed' } },
    })
    expect(claim.body).toMatchObject({ result: { ok: true, owner: actorA.id } })
    owner.forwards.length = 0
    owner.send.mockClear()

    const unbound = await invokeReverse(undefined, 'claimed')
    const free = await invokeReverse('b', 'unclaimed')
    const held = await invokeReverse('b', 'claimed')

    expect(unbound.result).toStrictEqual({
      ok: false,
      code: 'no-actor-binding',
      message: 'This terminal has no actor identity yet; a detected agent acquires one',
    })
    expect(free.result).toStrictEqual({
      ok: false,
      code: 'no-claim',
      message: "Panel unclaimed has no claim; run 'cooperate panel claim unclaimed' first",
    })
    expect(held.result).toStrictEqual({
      ok: false,
      code: 'claim-held-by-other',
      message: 'Panel claimed is claimed by Agent A (agent)',
    })
    expect(owner.send).not.toHaveBeenCalled()
    expect(owner.forwards).toHaveLength(0)

    claimEndpoint.dispose()
    unbound.endpoint.dispose()
    free.endpoint.dispose()
    held.endpoint.dispose()
  })
})
