// Always-On Server REQ-030 (run log "Plan: extension mirroring", build step 1): the server
// side of the `extensions` service. A joined screen's panel opens the server's own
// extension: a route on the server's proxy of the screen's own, and, for an extension with
// a program, that program run by the server's ExtensionServerManager with the server's
// reverse API endpoint and token. Holds per screen and panel, shared with the server's own
// window; a screen leaving drops only its own; the program stops 30 s after the last hold;
// crash restarts use the server's budget. Real ExtensionServerManager, fake runtime.
//
// T-I-23.2.43 (server half): the program a screen's open starts is the server's, with the
// server's endpoint and token, and neither travels to the screen (the joining half is in
// joinedExtensions.test.ts).
// T-I-23.2.44 (server half): lifecycle across screens, with fake time.
// Test Plans: always-on-server §4.11.1, always-on-server-fixes §4.1.3
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const serverStart = vi.fn()
const serverStop = vi.fn()
const exits: Array<(id: string, code: number | null, signal: string | null) => void> = []

const fakeRuntime = {
  id: 'local',
  server: { start: serverStart, stop: serverStop },
  tunnel: { open: vi.fn(), write: vi.fn(), close: vi.fn(), listen: vi.fn(), stopListen: vi.fn() },
}

vi.mock('electron', () => ({}))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { resolve: () => fakeRuntime } }))
vi.mock('../../shared/runtimeLocator', async importOriginal => ({
  ...(await importOriginal<object>()),
  parseLocator: () => ({ runtimeId: 'local', path: '/server/project' }),
}))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: '/server/project' }) }))
vi.mock('../extensions/ExtensionManager', () => ({
  extensionManager: {
    getManifest: () => ({ id: 'server-fixture', name: 'Server Fixture', panels: [{ id: 'main', label: 'Server Fixture' }], server: { command: 'node server.js', readyPath: '/health', portEnv: 'PORT' } }),
    ensureProvisioned: async () => '/server/extensions/server-fixture',
    isEnabled: () => true,
  },
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { ExtensionServerManager } from '../extensions/ExtensionServerManager'
import { createScreenServices, type ServedDeps } from './chatsServed'
import { ANSWER_HERE_METHODS, type ServedExtensions } from './extensionsServed'
import { englishT } from '../../shared/i18n'
import { pauseBlocksMethod } from '../agents/pauseStore'
import { serveExtensionApprovalsAdvertised, serveExtensionsAdvertised } from '../runtime/runtimeContract'
import type { ExtensionView, StoredApproval } from '../../shared/extensionData'
import { ENV_NAMES } from '../../shared/processEnvNames'

const SERVER_TOKEN = 'server-own-token-0123'
const SERVER_API_PORT = 47001
const PROGRAM_PORT = 5000
const PROXY_PORT = 6000
const SERVER_WS = 'server-ws-1'

function view(id: string, over: Partial<ExtensionView> = {}): ExtensionView {
  return {
    id, name: id === 'server-fixture' ? 'Server Fixture' : 'Notes', icon: null, version: 3, state: 'ready', origin: 'legacy', removed: false,
    whenToUse: 'Testing.', howTo: null, serverBacked: id === 'server-fixture', access: [{ kind: 'secret' } as never],
    buildChat: 'chat-on-server', buildWorkspace: 'ws-on-server', declared: { name: id, icon: null, whenToUse: '' },
    itemKinds: [], recordKinds: [], ...over,
  }
}

describe('REQ-030 the server\'s extensions for a joined screen', () => {
  let manager: ExtensionServerManager
  let endpoints: { ensure: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }
  let installed: ExtensionView[]
  let missing: Set<string>
  let routes: Map<string, Set<string>>
  let host: ServedExtensions
  let workspaceFor: ReturnType<typeof vi.fn>
  let pid: number

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    exits.length = 0
    pid = 100
    serverStart.mockImplementation(async (opts, _out, onExit) => {
      exits.push(onExit)
      return { id: opts.id, pid: ++pid, port: PROGRAM_PORT }
    })
    endpoints = { ensure: vi.fn(async () => ({ token: SERVER_TOKEN, port: SERVER_API_PORT })), dispose: vi.fn() }
    manager = new ExtensionServerManager(endpoints as never)
    installed = [view('server-fixture'), view('notes'), view('gone', { removed: true })]
    missing = new Set()
    routes = new Map()
    workspaceFor = vi.fn(async () => ({ id: SERVER_WS, rootPath: '/server/project' }))
    host = {
      views: async () => installed,
      refusal: async id => (missing.has(id) ? { missing: true } : null),
      routes: {
        async open({ extensionId, workspaceId, screenId, holdKey }) {
          const path = `/ext/${extensionId}-${workspaceId}-${screenId}/`
          routes.set(path, (routes.get(path) ?? new Set()).add(holdKey))
          return { proxyPort: PROXY_PORT, routePath: path }
        },
        close({ extensionId, workspaceId, screenId, holdKey }) {
          const path = `/ext/${extensionId}-${workspaceId}-${screenId}/`
          routes.get(path)?.delete(holdKey)
          if (routes.get(path)?.size === 0) routes.delete(path)
        },
        releaseScreen(screenId) { for (const path of [...routes.keys()]) if (path.endsWith(`-${screenId}/`)) routes.delete(path) },
      },
      programs: manager,
    }
  })
  afterEach(() => { vi.useRealTimers() })

  const screen = (screenId: string) =>
    createScreenServices({ screenId, slot: screenId.length, name: `Screen ${screenId}`, kind: 'computer', folder: '/server/project' }, { workspaceFor, extensions: host } as unknown as ServedDeps)
  const open = async (services: ReturnType<typeof screen>, extensionId: string, panelId = 'p1', extra: object = {}) => {
    const answer = await services.call('extensions', 'open', [{ extensionId, panelId, ...extra }]) as { ok: boolean; value: Record<string, unknown> }
    expect(answer.ok).toBe(true)
    return answer.value
  }
  const close = (services: ReturnType<typeof screen>, extensionId: string, panelId = 'p1') =>
    services.call('extensions', 'close', [{ extensionId, panelId }])

  // --- open -------------------------------------------------------------------------------

  it('opens a frontend-only extension on a route of the screen\'s own, and starts nothing', async () => {
    const answer = await open(screen('a'), 'notes')
    expect(answer).toMatchObject({ proxyPort: PROXY_PORT, routePath: `/ext/notes-${SERVER_WS}-a/`, view: { id: 'notes', version: 3, serverBacked: false } })
    expect(serverStart).not.toHaveBeenCalled()
  })

  it('T-I-23.2.43 (server half) starts an extension\'s program with the server\'s endpoint and token, and answers neither', async () => {
    const answer = await open(screen('a'), 'server-fixture')
    expect(serverStart).toHaveBeenCalledTimes(1)
    const env = serverStart.mock.calls[0][0].env as Record<string, string>
    expect(env[ENV_NAMES.TOKEN]).toBe(SERVER_TOKEN)
    expect(env[ENV_NAMES.API]).toBe(`http://127.0.0.1:${SERVER_API_PORT}`)
    expect(env.WORKSPACE_ROOT).toBe('/server/project')
    expect(endpoints.ensure).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: SERVER_WS, extensionId: 'server-fixture' }))
    expect(answer).toMatchObject({ proxyPort: PROXY_PORT, routePath: expect.stringMatching(/^\/ext\//) })
    const sent = JSON.stringify(answer)
    expect(sent).not.toContain(SERVER_TOKEN)
    expect(sent).not.toContain(String(PROGRAM_PORT))
    expect(sent).not.toContain(String(SERVER_API_PORT))
    // Only what the frame shows travels: nothing of who built it or its access.
    expect(sent).not.toMatch(/chat-on-server|ws-on-server|secret/)
  })

  it('uses the server\'s workspace for the screen\'s folder, whatever the screen names', async () => {
    await open(screen('a'), 'server-fixture', 'p1', { workspaceId: 'laptop-ws' })
    expect(workspaceFor).toHaveBeenCalledWith('/server/project')
    expect(manager.getState('server-fixture', SERVER_WS)).toBe('READY')
    expect(manager.getState('server-fixture', 'laptop-ws')).toBeNull()
  })

  it('answers missing for an extension the server hasn\'t installed, and starts or routes nothing', async () => {
    await expect(open(screen('a'), 'laptop-only')).resolves.toStrictEqual({ missing: true, extensionId: 'laptop-only' })
    expect(serverStart).not.toHaveBeenCalled()
    expect(routes.size).toBe(0)
  })

  it('GAP-056: one on the server\'s list that its proxy can\'t serve answers the server\'s error with the view, not missing, and starts or routes nothing', async () => {
    missing.add('server-fixture')
    await expect(open(screen('a'), 'server-fixture')).resolves.toStrictEqual({
      error: englishT('panels:extension.notFound'), messageRef: { key: 'panels:extension.notFound' }, view: expect.objectContaining({ id: 'server-fixture', removed: false }),
    })
    expect(serverStart).not.toHaveBeenCalled()
    expect(routes.size).toBe(0)
  })

  it('answers removed for one the server lists as removed', async () => {
    await expect(open(screen('a'), 'gone')).resolves.toMatchObject({ removed: true, view: { id: 'gone', removed: true } })
    expect(routes.size).toBe(0)
  })

  it('lists the server\'s extensions with removed ones marked', async () => {
    const answer = await screen('a').call('extensions', 'views', [])
    expect(answer).toMatchObject({ ok: true, value: [{ id: 'server-fixture' }, { id: 'notes' }, { id: 'gone', removed: true }] })
    expect(JSON.stringify(answer)).not.toMatch(/chat-on-server|secret/)
  })

  it('step 6: each view carries its manifest\'s first panel, its scopes and its origin, for the screen\'s frame and menus', async () => {
    host.declared = id => (id === 'notes' ? { panel: 'board', cateApi: ['storage', 'files.drop'] } : undefined)
    const answer = await screen('a').call('extensions', 'views', []) as { value: Array<Record<string, unknown>> }
    expect(answer.value.find(entry => entry.id === 'notes')).toMatchObject({ panel: 'board', cateApi: ['storage', 'files.drop'], origin: 'legacy' })
    expect(answer.value.find(entry => entry.id === 'server-fixture')).not.toHaveProperty('panel')
    await expect(open(screen('b'), 'notes')).resolves.toMatchObject({ view: { id: 'notes', panel: 'board' } })
  })

  it('step 6: a change to the server\'s list goes to each screen that read it, as views.changed; leaving stops it', async () => {
    const listeners = new Set<() => void>()
    host.onViewsChanged = listener => { listeners.add(listener); return () => { listeners.delete(listener) } }
    const a = screen('a')
    const got: Array<{ channel: string; args: unknown[] }> = []
    void a.subscribe(event => { if (event.channel === 'serve:extensions') got.push(event) })
    expect(listeners.size).toBe(0)
    await a.call('extensions', 'views', [])
    await a.call('extensions', 'views', [])
    expect(listeners.size).toBe(1)
    for (const listener of listeners) listener()
    expect(got).toStrictEqual([{ channel: 'serve:extensions', args: [{ topic: 'views.changed' }] }])
    a.release()
    expect(listeners.size).toBe(0)
  })

  it('refuses an open that names no panel, and an unknown method', async () => {
    await expect(screen('a').call('extensions', 'open', [{ extensionId: 'notes' }])).resolves.toMatchObject({ ok: false })
    await expect(screen('a').call('extensions', 'install', [{ extensionId: 'notes' }])).resolves.toMatchObject({ ok: false })
    expect(serverStart).not.toHaveBeenCalled()
  })

  it('is advertised in a screen\'s hello (GAP-060), in a shipped app whatever the withhold variable says', () => {
    expect(screen('a').extensions).toBe(true)
    vi.stubEnv('CATE_E2E', '')
    vi.stubEnv('VITEST', '')
    vi.stubEnv('CATE_E2E_SERVE_WITHHOLD', 'serve.extensions')
    try {
      expect(serveExtensionsAdvertised()).toBe(true)
      expect(screen('b').extensions).toBe(true)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('a test run can withhold it (CATE_E2E_SERVE_WITHHOLD=serve.extensions), so a server copy stands in for an older server', () => {
    vi.stubEnv('CATE_E2E', '1')
    vi.stubEnv('CATE_E2E_SERVE_WITHHOLD', 'serve.lists, serve.extensions')
    try {
      expect(serveExtensionsAdvertised()).toBe(false)
      expect(screen('a').extensions).toBeUndefined()
      vi.stubEnv('CATE_E2E_SERVE_WITHHOLD', 'serve.lists')
      expect(screen('b').extensions).toBe(true)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  // --- holds and lifecycle (T-I-23.2.44, server half) -------------------------------------

  it('T-I-23.2.44 two screens and the server\'s window share one program; one screen leaving keeps its pid', async () => {
    const a = screen('a')
    const b = screen('b')
    await manager.joinPanel('server-fixture', SERVER_WS, 'p1', { id: 9 } as unknown as Electron.WebContents)
    await open(a, 'server-fixture')
    await open(b, 'server-fixture')
    expect(serverStart).toHaveBeenCalledTimes(1)
    expect(manager.holdCount('server-fixture', SERVER_WS)).toBe(3)
    a.release()
    expect(manager.holdCount('server-fixture', SERVER_WS)).toBe(2)
    expect(routes.has(`/ext/server-fixture-${SERVER_WS}-a/`)).toBe(false)
    expect(routes.has(`/ext/server-fixture-${SERVER_WS}-b/`)).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(serverStop).not.toHaveBeenCalled()
    expect(serverStart).toHaveBeenCalledTimes(1)
  })

  it('T-I-23.2.44 the program stops 30 s after the last panel closes anywhere', async () => {
    const a = screen('a')
    const b = screen('b')
    await open(a, 'server-fixture')
    await open(b, 'server-fixture')
    await close(a, 'server-fixture')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(serverStop).not.toHaveBeenCalled()
    await close(b, 'server-fixture')
    await vi.advanceTimersByTimeAsync(29_000)
    expect(serverStop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(serverStop).toHaveBeenCalledTimes(1)
    expect(manager.getState('server-fixture', SERVER_WS)).toBeNull()
  })

  it('a screen closing another screen\'s panel id lets go only of its own', async () => {
    const a = screen('a')
    const b = screen('b')
    await open(a, 'server-fixture')
    await open(b, 'server-fixture', 'p9')
    await close(a, 'server-fixture', 'p9')
    expect(manager.holdCount('server-fixture', SERVER_WS)).toBe(2)
  })

  it('opening the same panel again on a screen keeps one hold and its route', async () => {
    const a = screen('a')
    const first = await open(a, 'server-fixture')
    await expect(open(a, 'server-fixture')).resolves.toMatchObject({ routePath: first.routePath })
    expect(routes.get(first.routePath as string)?.size).toBe(1)
    expect(manager.holdCount('server-fixture', SERVER_WS)).toBe(1)
    expect(serverStart).toHaveBeenCalledTimes(1)
  })

  it('T-I-23.2.44 a crash is restarted within the server\'s budget, the routes kept; past it open answers the error and restart starts it', async () => {
    const a = screen('a')
    const b = screen('b')
    const first = await open(a, 'server-fixture')
    await open(b, 'server-fixture')
    // Two crashes in the minute: each restarted with a new pid.
    exits.at(-1)!('x', 1, null)
    await vi.advanceTimersByTimeAsync(0)
    expect(serverStart).toHaveBeenCalledTimes(2)
    exits.at(-1)!('x', 1, null)
    await vi.advanceTimersByTimeAsync(0)
    expect(serverStart).toHaveBeenCalledTimes(3)
    expect(manager.getState('server-fixture', SERVER_WS)).toBe('READY')
    await expect(open(a, 'server-fixture')).resolves.toMatchObject({ routePath: first.routePath })
    // A third: the budget is spent.
    exits.at(-1)!('x', 1, null)
    await vi.advanceTimersByTimeAsync(0)
    expect(manager.getState('server-fixture', SERVER_WS)).toBe('ERROR')
    expect(serverStart).toHaveBeenCalledTimes(3)
    const broken = await open(b, 'server-fixture', 'p2')
    expect(broken).toMatchObject({ error: expect.stringMatching(/stopped several times/), view: { id: 'server-fixture' } })
    // As a resource, so the screen shows it in its own language, naming the program (DGAP-028).
    expect(broken).toMatchObject({ messageRef: { key: expect.stringMatching(/^extensions:serverProcess\.gaveUp/), params: { name: expect.any(String) } } })
    expect(serverStart).toHaveBeenCalledTimes(3)
    // Reload on a screen.
    await expect(b.call('extensions', 'restart', [{ extensionId: 'server-fixture' }])).resolves.toStrictEqual({ ok: true, value: { ok: true } })
    expect(serverStart).toHaveBeenCalledTimes(4)
    expect(manager.getState('server-fixture', SERVER_WS)).toBe('READY')
  })

  it('T-I-23.2.44 a Reload the server\'s program refuses comes back to the screen with its resource, so the screen shows it in its own language (DGAP-035)', async () => {
    const b = screen('b')
    await open(b, 'server-fixture')
    const refused = { ok: false, error: 'Failed to start', messageRef: { key: 'extensions:serverProcess.startFailed' as const } }
    const restart = vi.spyOn(manager, 'restart').mockResolvedValueOnce(refused)
    await expect(b.call('extensions', 'restart', [{ extensionId: 'server-fixture' }])).resolves.toStrictEqual({ ok: true, value: refused })
    expect(restart).toHaveBeenCalledWith('server-fixture', SERVER_WS)
  })

  it('GAP-057 a crash restarted, the give-up past the budget and a Reload each ask every screen holding the program to load its panels again; a screen holding none hears nothing; leaving stops it', async () => {
    const a = screen('a')
    const b = screen('b')
    const c = screen('c')
    const heard = (services: ReturnType<typeof screen>) => {
      const got: unknown[] = []
      void services.subscribe(event => { if (event.channel === 'serve:extensions') got.push(event.args[0]) })
      return got
    }
    const gotA = heard(a)
    const gotB = heard(b)
    const gotC = heard(c)
    await open(a, 'server-fixture', 'p1')
    await open(a, 'server-fixture', 'p2')
    await open(a, 'notes', 'p3')
    await open(b, 'server-fixture', 'p1')
    await open(c, 'notes', 'p1')
    const reload = (panelIds: string[]) => ({ topic: 'panels.reload', payload: { extensionId: 'server-fixture', panelIds } })
    exits.at(-1)!('x', 1, null)
    await vi.advanceTimersByTimeAsync(0)
    expect(gotA).toStrictEqual([reload(['p1', 'p2'])])
    expect(gotB).toStrictEqual([reload(['p1'])])
    exits.at(-1)!('x', 1, null)
    await vi.advanceTimersByTimeAsync(0)
    exits.at(-1)!('x', 1, null)
    await vi.advanceTimersByTimeAsync(0)
    expect(manager.getState('server-fixture', SERVER_WS)).toBe('ERROR')
    expect(gotA).toHaveLength(3)
    // Past the budget an open again answers the error: the panel shows it with Reload.
    await expect(open(a, 'server-fixture', 'p1')).resolves.toMatchObject({ error: expect.stringMatching(/stopped several times/) })
    // Reload on screen b: screen a's panels follow too.
    await b.call('extensions', 'restart', [{ extensionId: 'server-fixture' }])
    expect(gotA).toHaveLength(4)
    expect(gotB).toHaveLength(4)
    expect(gotC).toStrictEqual([])
    a.release()
    exits.at(-1)!('x', 1, null)
    await vi.advanceTimersByTimeAsync(0)
    expect(gotA).toHaveLength(4)
    expect(gotB).toHaveLength(5)
  })

  it('GAP-057 the extension replaced here: each screen\'s panels of it load the new files', async () => {
    const replaced = new Set<(extensionId: string) => void>()
    host.onReplaced = listener => { replaced.add(listener); return () => { replaced.delete(listener) } }
    const a = screen('a')
    const got: unknown[] = []
    void a.subscribe(event => { if (event.channel === 'serve:extensions') got.push(event.args[0]) })
    await open(a, 'server-fixture', 'p1')
    await open(a, 'notes', 'p2')
    for (const listener of replaced) listener('notes')
    expect(got).toStrictEqual([{ topic: 'panels.reload', payload: { extensionId: 'notes', panelIds: ['p2'] } }])
    a.release()
    expect(replaced.size).toBe(0)
  })

  it('a screen that leaves while its program start waits on another panel\'s holds nothing', async () => {
    let letStart: () => void = () => {}
    serverStart.mockImplementationOnce(async (opts, _out, onExit) => {
      exits.push(onExit)
      await new Promise<void>(resolve => { letStart = resolve })
      return { id: opts.id, pid: ++pid, port: PROGRAM_PORT }
    })
    const a = screen('a')
    const b = screen('b')
    const openingA = open(a, 'server-fixture')
    await vi.advanceTimersByTimeAsync(0)
    const openingB = b.call('extensions', 'open', [{ extensionId: 'server-fixture', panelId: 'p1' }])
    await vi.advanceTimersByTimeAsync(0)
    expect(routes.has(`/ext/server-fixture-${SERVER_WS}-b/`)).toBe(true)
    b.release()
    letStart()
    await openingA
    await expect(openingB).resolves.toMatchObject({ ok: false })
    expect(manager.holdCount('server-fixture', SERVER_WS)).toBe(1)
    expect(serverStart).toHaveBeenCalledTimes(1)
  })

  it('a screen that leaves while its panel opens holds nothing', async () => {
    let letWorkspace: (value: { id: string; rootPath: string }) => void = () => {}
    workspaceFor.mockReturnValueOnce(new Promise(resolve => { letWorkspace = resolve }))
    const a = screen('a')
    const opening = a.call('extensions', 'open', [{ extensionId: 'server-fixture', panelId: 'p1' }])
    await vi.advanceTimersByTimeAsync(0)
    a.release()
    letWorkspace({ id: SERVER_WS, rootPath: '/server/project' })
    await expect(opening).resolves.toMatchObject({ ok: false })
    expect(manager.holdCount('server-fixture', SERVER_WS)).toBe(0)
    expect(routes.size).toBe(0)
    expect(serverStart).not.toHaveBeenCalled()
  })

  // --- invoke: the panel's own cate.* calls, judged here (build step 3) ---------------------

  describe('T-U-23.2.35 the server judges a screen\'s panel calls', () => {
    let invoked: Array<Record<string, unknown>>
    let inControl: Set<string>
    const control = () => ({
      joined: vi.fn(), left: vi.fn(), subscribe: vi.fn(() => () => {}), view: vi.fn(() => null),
      allows: (_folder: string, screenId: string) => inControl.has(screenId),
    })
    beforeEach(() => {
      invoked = []
      inControl = new Set(['a', 'b'])
      host.invoke = async call => { invoked.push(call as unknown as Record<string, unknown>); return call.answerHere ? { answerHere: true } : { ok: true, answered: call.method } }
      host.changesSomething = (method, args) => pauseBlocksMethod(method, args)
    })
    const watched = (screenId: string) =>
      createScreenServices({ screenId, slot: screenId.length, name: `Screen ${screenId}`, kind: 'computer', folder: '/server/project' },
        { workspaceFor, extensions: host, control: control() } as unknown as ServedDeps)
    const invoke = async (services: ReturnType<typeof screen>, call: Record<string, unknown>) => {
      const answer = await services.call('extensions', 'invoke', [call]) as { ok: boolean; value: Record<string, unknown> }
      expect(answer.ok).toBe(true)
      return answer.value
    }

    it('T-I-23.2.45 an extension not on the server\'s list, or removed there, is never allowed, and nothing is asked', async () => {
      const a = watched('a')
      // `laptop-only` is what the joining app has and this one hasn't: its list is never asked.
      await expect(invoke(a, { extensionId: 'laptop-only', panelId: 'p1', method: 'cate.storage.set', args: { key: 'k', value: 1 } })).resolves
        .toStrictEqual({ error: 'not-enabled', method: 'cate.storage.set' })
      await expect(invoke(a, { extensionId: 'gone', panelId: 'p1', method: 'cate.storage.get', args: { key: 'k' } })).resolves
        .toStrictEqual({ error: 'not-enabled', method: 'cate.storage.get' })
      expect(invoked).toStrictEqual([])
    })

    it('a call is the server\'s, in its workspace, for a panel this screen holds; a forged workspace or panel is ignored', async () => {
      const a = watched('a')
      const b = watched('b')
      await open(a, 'notes', 'p1')
      await open(b, 'notes', 'p2')
      await expect(invoke(a, { extensionId: 'notes', panelId: 'p1', workspaceId: 'ws-on-the-laptop', method: 'cate.storage.set', args: { key: 'k', value: 1 } })).resolves
        .toStrictEqual({ ok: true, answered: 'cate.storage.set' })
      expect(invoked[0]).toStrictEqual({
        extensionId: 'notes', workspaceId: SERVER_WS, rootPath: '/server/project', screenId: 'a', panelId: 'p1',
        method: 'cate.storage.set', args: { key: 'k', value: 1 }, answerHere: false,
      })
      // Screen b's panel, a panel nobody opened, or this screen's panel under another extension.
      for (const call of [
        { extensionId: 'notes', panelId: 'p2', method: 'cate.storage.get' },
        { extensionId: 'notes', panelId: 'p9', method: 'cate.storage.get' },
        { extensionId: 'server-fixture', panelId: 'p1', method: 'cate.storage.get' },
      ]) await expect(invoke(a, call)).resolves.toStrictEqual({ error: 'identity-mismatch', method: 'cate.storage.get' })
      expect(invoked).toHaveLength(1)
      // A closed panel is no longer the screen's.
      await close(a, 'notes', 'p1')
      await expect(invoke(a, { extensionId: 'notes', panelId: 'p1', method: 'cate.storage.get' })).resolves.toStrictEqual({ error: 'identity-mismatch', method: 'cate.storage.get' })
    })

    it('a window-only method is judged here and answered on the screen', async () => {
      const a = watched('a')
      await open(a, 'notes', 'p1')
      await expect(invoke(a, { extensionId: 'notes', panelId: 'p1', method: 'cate.theme.get' })).resolves.toStrictEqual({ answerHere: true })
      expect(invoked[0]).toMatchObject({ method: 'cate.theme.get', answerHere: true })
      expect([...ANSWER_HERE_METHODS].sort()).toStrictEqual(['cate.links.open', 'cate.panel.focus', 'cate.panel.ready', 'cate.theme.get', 'cate.ui.notify'])
      // A link clicked, or a notification, from a watching screen: judged here, done there, no refusal.
      inControl.delete('a')
      await expect(invoke(a, { extensionId: 'notes', panelId: 'p1', method: 'cate.links.open', args: { href: 'https://example.test/' } })).resolves.toStrictEqual({ answerHere: true })
      await expect(invoke(a, { extensionId: 'notes', panelId: 'p1', method: 'cate.ui.notify', args: { message: 'hi' } })).resolves.toStrictEqual({ answerHere: true })
      inControl.add('a')
      await invoke(a, { extensionId: 'notes', panelId: 'p1', method: 'cate.storage.get' })
      expect(invoked.at(-1)).toMatchObject({ method: 'cate.storage.get', answerHere: false })
    })

    it('AC9 a screen not in control: a change is refused with the nudge\'s code, a read and the panel\'s loading are answered', async () => {
      const a = watched('a')
      await open(a, 'notes', 'p1')
      inControl.delete('a')
      await expect(invoke(a, { extensionId: 'notes', panelId: 'p1', method: 'cate.storage.set', args: { key: 'k', value: 1 } })).resolves
        .toStrictEqual({ ok: false, code: 'not-in-control', error: 'not-in-control', message: 'Only the screen in control can change this.', method: 'cate.storage.set' })
      await expect(invoke(a, { extensionId: 'notes', panelId: 'p1', method: 'cate.data.run', args: {} })).resolves.toMatchObject({ code: 'not-in-control' })
      expect(invoked).toStrictEqual([])
      for (const method of ['cate.storage.get', 'cate.storage.keys', 'cate.panel.context', 'cate.panel.attach', 'cate.version', 'cate.panel.ready', 'cate.theme.get']) {
        await expect(invoke(a, { extensionId: 'notes', panelId: 'p1', method })).resolves.not.toMatchObject({ code: 'not-in-control' })
      }
      expect(invoked.map(call => call.method)).toStrictEqual(['cate.storage.get', 'cate.storage.keys', 'cate.panel.context', 'cate.panel.attach', 'cate.version', 'cate.panel.ready', 'cate.theme.get'])
      // Back in control: the same change goes through.
      inControl.add('a')
      await expect(invoke(a, { extensionId: 'notes', panelId: 'p1', method: 'cate.storage.set', args: { key: 'k', value: 1 } })).resolves.toStrictEqual({ ok: true, answered: 'cate.storage.set' })
    })

    it('step 6: cate.panel.setTitle is a change: refused with the nudge\'s code from a screen not in control, sent on from the one in control', async () => {
      const a = watched('a')
      await open(a, 'notes', 'p1')
      inControl.delete('a')
      await expect(invoke(a, { extensionId: 'notes', panelId: 'p1', method: 'cate.panel.setTitle', args: { title: 'Q3 board' } })).resolves
        .toMatchObject({ code: 'not-in-control', method: 'cate.panel.setTitle' })
      expect(invoked).toStrictEqual([])
      inControl.add('a')
      await expect(invoke(a, { extensionId: 'notes', panelId: 'p1', method: 'cate.panel.setTitle', args: { title: 'Q3 board' } })).resolves
        .toStrictEqual({ ok: true, answered: 'cate.panel.setTitle' })
      expect(invoked).toMatchObject([{ method: 'cate.panel.setTitle', workspaceId: SERVER_WS, panelId: 'p1', rootPath: '/server/project' }])
    })

    // --- subscriptions (build step 4) -------------------------------------------------------

    describe('T-I-23.2.45 a screen panel\'s subscriptions, followed here', () => {
      let followed: Array<{ sub: Record<string, unknown>; send: (payload: unknown) => void; disposed: boolean }>
      beforeEach(() => {
        followed = []
        host.subscribe = async sub => {
          const entry = { sub: { ...sub, send: undefined }, send: sub.send, disposed: false }
          followed.push(entry)
          return { dispose: () => { entry.disposed = true } }
        }
      })
      const events = (services: ReturnType<typeof screen>) => {
        const got: Array<{ channel: string; args: unknown[] }> = []
        void services.subscribe(event => { if (event.channel === 'serve:extensions') got.push(event) })
        return got
      }
      const subscribe = async (services: ReturnType<typeof screen>, call: Record<string, unknown>) =>
        (await services.call('extensions', 'subscribe', [call]) as { value: unknown }).value

      it('a held panel\'s topic is followed in the server\'s workspace, and its events go to that screen by panel; a watching screen\'s too', async () => {
        const a = watched('a')
        const got = events(a)
        await open(a, 'notes', 'p1')
        inControl.delete('a')
        await expect(subscribe(a, { extensionId: 'notes', panelId: 'p1', workspaceId: 'ws-on-the-laptop', topic: 'storage.change' })).resolves.toStrictEqual({ ok: true })
        expect(followed[0].sub).toMatchObject({ extensionId: 'notes', workspaceId: SERVER_WS, rootPath: '/server/project', screenId: 'a', panelId: 'p1', topic: 'storage.change' })
        followed[0].send({})
        expect(got).toStrictEqual([{ channel: 'serve:extensions', args: [{ panelId: 'p1', topic: 'storage.change', payload: {} }] }])
      })

      it('off the server\'s list, or a panel the screen doesn\'t hold: refused, nothing followed', async () => {
        const a = watched('a')
        const b = watched('b')
        await open(b, 'notes', 'p2')
        await expect(subscribe(a, { extensionId: 'laptop-only', panelId: 'p1', topic: 'storage.change' })).resolves.toStrictEqual({ error: 'not-enabled' })
        await expect(subscribe(a, { extensionId: 'notes', panelId: 'p2', topic: 'storage.change' })).resolves.toStrictEqual({ error: 'identity-mismatch' })
        expect(followed).toStrictEqual([])
        await expect(a.call('extensions', 'subscribe', [{ extensionId: 'notes', panelId: 'p2' }])).resolves.toMatchObject({ ok: false })
      })

      it('one per panel and topic; unsubscribe, close and leaving drop them', async () => {
        const a = watched('a')
        await open(a, 'notes', 'p1')
        await open(a, 'notes', 'p3')
        await subscribe(a, { extensionId: 'notes', panelId: 'p1', topic: 'storage.change' })
        await subscribe(a, { extensionId: 'notes', panelId: 'p1', topic: 'storage.change' })
        expect(followed.map(entry => entry.disposed)).toStrictEqual([true, false])
        await a.call('extensions', 'unsubscribe', [{ extensionId: 'notes', panelId: 'p1', topic: 'storage.change' }])
        expect(followed[1].disposed).toBe(true)
        await subscribe(a, { extensionId: 'notes', panelId: 'p1', topic: 'data.change' })
        await subscribe(a, { extensionId: 'notes', panelId: 'p3', topic: 'data.change' })
        await close(a, 'notes', 'p1')
        expect(followed.map(entry => entry.disposed)).toStrictEqual([true, true, true, false])
        a.release()
        expect(followed.every(entry => entry.disposed)).toBe(true)
      })

      it('a subscription that lands after its panel closed is let go', async () => {
        const a = watched('a')
        await open(a, 'notes', 'p1')
        let land: () => void = () => {}
        const original = host.subscribe!
        host.subscribe = sub => new Promise(resolve => { land = () => resolve(original(sub)) })
        const subscribing = subscribe(a, { extensionId: 'notes', panelId: 'p1', topic: 'storage.change' })
        await vi.advanceTimersByTimeAsync(0)
        await close(a, 'notes', 'p1')
        land()
        await expect(subscribing).resolves.toStrictEqual({ error: 'identity-mismatch' })
        expect(followed[0].disposed).toBe(true)
      })
    })

    it('the screen\'s route on the proxy is given its control, so the proxy refuses its writes while it watches', async () => {
      const opened: Array<{ mayChange?: () => boolean }> = []
      const original = host.routes.open
      host.routes.open = async args => { opened.push(args); return original(args) }
      const a = watched('a')
      await open(a, 'notes', 'p1')
      expect(opened[0].mayChange?.()).toBe(true)
      inControl.delete('a')
      expect(opened[0].mayChange?.()).toBe(false)
    })

    it('T-U-23.2.35 the screen\'s consent answer is kept here for a held panel; a denial is kept nowhere', async () => {
      const kept: Array<[string, string]> = []
      host.keepConsent = (extensionId, capability) => { kept.push([extensionId, capability]) }
      const a = watched('a')
      await open(a, 'notes', 'p1')
      const consent = async (call: Record<string, unknown>) => a.call('extensions', 'consent', [call])
      await expect(consent({ extensionId: 'notes', panelId: 'p1', capability: 'agent', allow: true })).resolves.toStrictEqual({ ok: true, value: { ok: true } })
      await expect(consent({ extensionId: 'notes', panelId: 'p1', capability: 'browser', allow: false })).resolves.toStrictEqual({ ok: true, value: { ok: true } })
      expect(kept).toStrictEqual([['notes', 'agent']])
      // Another screen's panel, an extension off the list, a capability with no prompt, no answer.
      await expect(consent({ extensionId: 'notes', panelId: 'p9', capability: 'agent', allow: true })).resolves.toStrictEqual({ ok: true, value: { error: 'identity-mismatch' } })
      await expect(consent({ extensionId: 'laptop-only', panelId: 'p1', capability: 'agent', allow: true })).resolves.toStrictEqual({ ok: true, value: { error: 'not-enabled' } })
      await expect(consent({ extensionId: 'notes', panelId: 'p1', capability: 'secrets', allow: true })).resolves.toMatchObject({ ok: false })
      await expect(consent({ extensionId: 'notes', panelId: 'p1', capability: 'agent' })).resolves.toMatchObject({ ok: false })
      expect(kept).toStrictEqual([['notes', 'agent']])
    })

    it('AC9 a screen not in control can\'t grant a capability for everyone; a denial is answered', async () => {
      const kept: Array<[string, string]> = []
      host.keepConsent = (extensionId, capability) => { kept.push([extensionId, capability]) }
      const a = watched('a')
      await open(a, 'notes', 'p1')
      inControl.delete('a')
      const consent = async (call: Record<string, unknown>) => a.call('extensions', 'consent', [call])
      await expect(consent({ extensionId: 'notes', panelId: 'p1', capability: 'agent', allow: true })).resolves
        .toStrictEqual({ ok: true, value: { ok: false, code: 'not-in-control', error: 'not-in-control', message: 'Only the screen in control can change this.' } })
      await expect(consent({ extensionId: 'notes', panelId: 'p1', capability: 'agent', allow: false })).resolves.toStrictEqual({ ok: true, value: { ok: true } })
      expect(kept).toStrictEqual([])
      inControl.add('a')
      await expect(consent({ extensionId: 'notes', panelId: 'p1', capability: 'agent', allow: true })).resolves.toStrictEqual({ ok: true, value: { ok: true } })
      expect(kept).toStrictEqual([['notes', 'agent']])
    })

    it('AC9 Reload of a program is a change: refused from a screen not in control, one that holds no panel of it, or for an extension off the list; the screen in control holding it restarts it', async () => {
      const a = watched('a')
      const b = watched('b')
      await open(a, 'server-fixture', 'p1')
      expect(serverStart).toHaveBeenCalledTimes(1)
      const restart = async (services: ReturnType<typeof screen>, extensionId: string) => services.call('extensions', 'restart', [{ extensionId }])
      // Watching: refused with the nudge's code, nothing restarted.
      inControl.delete('a')
      await expect(restart(a, 'server-fixture')).resolves
        .toStrictEqual({ ok: true, value: { ok: false, code: 'not-in-control', error: 'not-in-control', message: 'Only the screen in control can change this.' } })
      // In control, but holding no panel of it (b), or an extension off the server's list.
      await expect(restart(b, 'server-fixture')).resolves.toStrictEqual({ ok: true, value: { ok: false, error: 'identity-mismatch' } })
      await expect(restart(b, 'laptop-only')).resolves.toStrictEqual({ ok: true, value: { ok: false, error: 'not-enabled' } })
      await expect(restart(b, 'gone')).resolves.toStrictEqual({ ok: true, value: { ok: false, error: 'not-enabled' } })
      expect(serverStart).toHaveBeenCalledTimes(1)
      expect(serverStop).not.toHaveBeenCalled()
      // Back in control, holding it: restarted.
      inControl.add('a')
      await expect(restart(a, 'server-fixture')).resolves.toStrictEqual({ ok: true, value: { ok: true } })
      expect(serverStart).toHaveBeenCalledTimes(2)
    })

    // --- items (build step 5) ---------------------------------------------------------------

    describe('T-I-23.2.46 a screen\'s items are the server\'s', () => {
      let asked: Array<[string, unknown]>
      let changed: Set<(event: { workspaceId: string } & Record<string, unknown>) => void>
      beforeEach(() => {
        asked = []
        changed = new Set()
        host.items = {
          item: async (workspaceId, itemId) => { asked.push(['item', { workspaceId, itemId }]); return { id: itemId, name: 'Board', extension: 'notes' } },
          list: async (workspaceId, extensionId) => { asked.push(['list', { workspaceId, extensionId }]); return [{ id: 'itm_1', extension: 'notes' }] },
          action: async request => { asked.push(['action', request]); return { ok: true } },
          linkTarget: async (workspaceId, extensionId, target, record) => {
            asked.push(['linkTarget', { workspaceId, extensionId, target, record }])
            return { item: { id: target, name: 'Board', kind: 'board', extension: extensionId }, record: record ?? null, extensionPanelId: 'main' }
          },
          onChanged: listener => { changed.add(listener); return () => { changed.delete(listener) } },
        }
      })
      const value = async (services: ReturnType<typeof screen>, method: string, call: Record<string, unknown>) => {
        const answer = await services.call('extensions', method, [call]) as { ok: boolean; value: unknown }
        expect(answer.ok).toBe(true)
        return answer.value
      }

      it('item, list and action are answered by the server\'s data service in its workspace; a forged workspace is ignored', async () => {
        const a = watched('a')
        await expect(value(a, 'item', { itemId: 'itm_1', workspaceId: 'ws-on-the-laptop' })).resolves.toStrictEqual({ id: 'itm_1', name: 'Board', extension: 'notes' })
        await expect(value(a, 'items', { extensionId: 'notes' })).resolves.toStrictEqual([{ id: 'itm_1', extension: 'notes' }])
        await expect(value(a, 'itemAction', { action: 'rename', workspaceId: 'ws-on-the-laptop', itemId: 'itm_1', name: 'New' })).resolves.toStrictEqual({ ok: true })
        await expect(value(a, 'itemAction', { action: 'new', workspaceId: 'ws-on-the-laptop', extensionId: 'notes', kind: 'board', name: 'B' })).resolves.toStrictEqual({ ok: true })
        expect(asked).toStrictEqual([
          ['item', { workspaceId: SERVER_WS, itemId: 'itm_1' }],
          ['list', { workspaceId: SERVER_WS, extensionId: 'notes' }],
          ['action', { action: 'rename', workspaceId: SERVER_WS, itemId: 'itm_1', name: 'New' }],
          ['action', { action: 'new', workspaceId: SERVER_WS, extensionId: 'notes', kind: 'board', name: 'B' }],
        ])
      })

      it('an extension only the joining app has (or one removed here) is refused, and nothing is asked', async () => {
        const a = watched('a')
        await expect(value(a, 'items', { extensionId: 'laptop-only' })).resolves.toStrictEqual([])
        await expect(value(a, 'itemAction', { action: 'new', extensionId: 'laptop-only', kind: 'board', name: 'B' })).resolves.toMatchObject({ ok: false, code: 'no-such-extension' })
        await expect(value(a, 'itemAction', { action: 'single', extensionId: 'gone' })).resolves.toMatchObject({ ok: false, code: 'no-such-extension' })
        expect(asked).toStrictEqual([])
      })

      it('AC9 a screen not in control: a change is refused with the nudge\'s code, reads are answered', async () => {
        const a = watched('a')
        inControl.delete('a')
        for (const request of [
          { action: 'rename', itemId: 'itm_1', name: 'New' }, { action: 'delete', itemId: 'itm_1' }, { action: 'archive', itemId: 'itm_1' },
          { action: 'new', extensionId: 'notes', kind: 'board', name: 'B' }, { action: 'single', extensionId: 'notes' },
        ]) {
          await expect(value(a, 'itemAction', request)).resolves.toStrictEqual({ ok: false, code: 'not-in-control', error: 'not-in-control', message: 'Only the screen in control can change this.' })
        }
        expect(asked).toStrictEqual([])
        await expect(value(a, 'item', { itemId: 'itm_1' })).resolves.toMatchObject({ id: 'itm_1' })
        await expect(value(a, 'items', {})).resolves.toHaveLength(1)
        await expect(value(a, 'itemAction', { action: 'openTarget', itemId: 'itm_1', recordId: 'r1' })).resolves.toStrictEqual({ ok: true })
        await expect(value(a, 'itemAction', { action: 'deleteInfo', itemId: 'itm_1' })).resolves.toStrictEqual({ ok: true })
        expect(asked.map(([kind, request]) => kind === 'action' ? (request as { action: string }).action : kind)).toStrictEqual(['item', 'list', 'openTarget', 'deleteInfo'])
        inControl.add('a')
        await expect(value(a, 'itemAction', { action: 'rename', itemId: 'itm_1', name: 'New' })).resolves.toStrictEqual({ ok: true })
        // Keep with the folder the screen's browser chose, relative to the workspace (REQ-036 AC3).
        await expect(value(a, 'itemAction', { action: 'keep', itemId: 'itm_1', destination: 'plans/board' })).resolves.toStrictEqual({ ok: true })
        expect(asked.at(-1)).toStrictEqual(['action', expect.objectContaining({ action: 'keep', destination: 'plans/board' })])
      })

      it('actions bound to a window or a computer\'s disk are not offered; a panel named is kept only when the screen holds it', async () => {
        const a = watched('a')
        await expect(value(a, 'itemAction', { action: 'pickFolder', itemId: 'itm_1' })).resolves.toMatchObject({ ok: false, code: 'not-local', reason: 'remote-workspace' })
        await expect(value(a, 'itemAction', { action: 'connectSource', itemId: 'itm_1', sourceId: 's', path: '/Users/me/x.csv', access: 'read' })).resolves.toMatchObject({ ok: false, code: 'not-local' })
        await expect(value(a, 'itemAction', { action: 'showRecord', itemId: 'itm_1', recordId: 'r1' })).resolves.toMatchObject({ ok: false, code: 'action-not-allowed' })
        // Keep names a folder relative to the workspace, never a path of the screen's computer (REQ-036).
        await expect(value(a, 'itemAction', { action: 'keep', itemId: 'itm_1', destination: '/Users/me/plans' })).resolves.toMatchObject({ ok: false, code: 'not-local' })
        expect(asked).toStrictEqual([])
        await open(a, 'notes', 'p1')
        await value(a, 'itemAction', { action: 'refreshSources', itemId: 'itm_1', panelId: 'p1' })
        await value(a, 'itemAction', { action: 'refreshSources', itemId: 'itm_1', panelId: 'someone-elses' })
        expect(asked.map(([, request]) => (request as { panelId?: string }).panelId)).toStrictEqual(['p1', undefined])
        await expect(a.call('extensions', 'itemAction', [{ itemId: 'itm_1' }])).resolves.toMatchObject({ ok: false })
      })

      it('the workspace\'s items-changed events go to the screen, without a panel; leaving stops them', async () => {
        const a = watched('a')
        const got: Array<{ channel: string; args: unknown[] }> = []
        void a.subscribe(event => { if (event.channel === 'serve:extensions') got.push(event) })
        await value(a, 'items', {})
        expect(changed.size).toBe(1)
        for (const listener of changed) {
          listener({ workspaceId: SERVER_WS, itemId: 'itm_1', kind: 'changed' })
          listener({ workspaceId: 'another-server-ws', itemId: 'itm_9', kind: 'changed' })
        }
        expect(got).toStrictEqual([{ channel: 'serve:extensions', args: [{ topic: 'items.changed', payload: { itemId: 'itm_1', kind: 'changed' } }] }])
        // A second call follows no more; an open starts nothing new.
        await value(a, 'item', { itemId: 'itm_1' })
        await open(a, 'notes', 'p1')
        expect(changed.size).toBe(1)
        a.release()
        expect(changed.size).toBe(0)
      })

      it('a held panel\'s link target is resolved here as its extension; another panel\'s is refused', async () => {
        const a = watched('a')
        await open(a, 'notes', 'p1')
        await expect(value(a, 'linkTarget', { extensionId: 'notes', panelId: 'p1', target: 'itm_1', record: 'r1' })).resolves
          .toStrictEqual({ item: { id: 'itm_1', name: 'Board', kind: 'board', extension: 'notes' }, record: 'r1', extensionPanelId: 'main' })
        expect(asked).toStrictEqual([['linkTarget', { workspaceId: SERVER_WS, extensionId: 'notes', target: 'itm_1', record: 'r1' }]])
        await expect(value(a, 'linkTarget', { extensionId: 'notes', panelId: 'p9', target: 'itm_1' })).resolves.toStrictEqual({ error: 'identity-mismatch' })
        await expect(value(a, 'linkTarget', { extensionId: 'laptop-only', panelId: 'p1', target: 'itm_1' })).resolves.toStrictEqual({ error: 'not-enabled' })
        expect(asked).toHaveLength(1)
      })
    })

    it('a call with no method or panel is refused', async () => {
      const a = watched('a')
      await expect(a.call('extensions', 'invoke', [{ extensionId: 'notes', panelId: 'p1' }])).resolves.toMatchObject({ ok: false })
      await expect(a.call('extensions', 'invoke', [{ extensionId: 'notes', method: 'cate.version' }])).resolves.toMatchObject({ ok: false })
    })
  })

  // Always-On Server Fixes REQ-003 AC2, AC3, AC6 (Test Plan §4.1.3):
  // always-on-server-fixes
  describe('T-U-23.3.04 the server\'s install requests and their answer', () => {
    let requests: StoredApproval[]
    let answered: Array<[string, string]>
    let inControl: Set<string>
    const request = (requestId: string, over: Partial<StoredApproval> = {}): StoredApproval => ({
      requestId, kind: 'install', extensionId: 'notes', name: 'Notes', icon: 'note', source: '/server/home/.cooperate/build/notes',
      fingerprint: 'sha256-made-up', installedVersion: null, newVersion: 1, accessEntries: [{ id: 'files', kind: 'files' } as never],
      chat: 'cate-agent:server-ws-1:panel', actorId: 'actor-on-server', workspaceId: SERVER_WS, interruptId: 'int-1',
      createdAt: '2026-12-11T10:00:00.000Z', state: 'pending', resolvedAt: null, ...over,
    })
    const withControl = (screenId: string) => createScreenServices({ screenId, slot: screenId.length, name: `Screen ${screenId}`, kind: 'computer', folder: '/server/project' }, {
      workspaceFor, extensions: host,
      control: { joined: vi.fn(), left: vi.fn(), subscribe: vi.fn(() => () => {}), view: vi.fn(() => null), allows: (_folder: string, id: string) => inControl.has(id) },
    } as unknown as ServedDeps)
    beforeEach(() => {
      requests = [request('req-here'), request('req-elsewhere', { workspaceId: 'another-ws', extensionId: 'other' })]
      answered = []
      inControl = new Set(['a'])
      host.approvals = () => requests
      host.answerApproval = async (requestId, answer) => { answered.push([requestId, answer]); return { ok: true, state: answer === 'install' ? 'approved' : 'declined' } }
    })

    it('lists the workspace\'s requests only, with nothing private: no source, fingerprint, asker, chat or question', async () => {
      const listed = await withControl('a').call('extensions', 'approvals', []) as { ok: boolean; value: Array<Record<string, unknown>> }
      expect(listed.ok).toBe(true)
      expect(listed.value.map(entry => entry.requestId)).toStrictEqual(['req-here'])
      expect(listed.value[0]).toStrictEqual({
        requestId: 'req-here', kind: 'install', extensionId: 'notes', name: 'Notes', icon: 'note', installedVersion: null, newVersion: 1,
        accessEntries: [{ id: 'files', kind: 'files' }], createdAt: '2026-12-11T10:00:00.000Z', state: 'pending', resolvedAt: null,
      })
      expect(JSON.stringify(listed.value)).not.toMatch(/server\/home|sha256|actor-on-server|cate-agent:|int-1|server-ws-1/)
    })

    it('a change of a request reaches a screen that read only the requests, as views.changed', async () => {
      const listeners = new Set<() => void>()
      host.onViewsChanged = listener => { listeners.add(listener); return () => { listeners.delete(listener) } }
      const a = withControl('a')
      const got: unknown[] = []
      void a.subscribe(event => { if (event.channel === 'serve:extensions') got.push(event.args[0]) })
      await a.call('extensions', 'approvals', [])
      for (const listener of listeners) listener()
      expect(got).toStrictEqual([{ topic: 'views.changed' }])
    })

    it('Install from the screen in control is given here, on the server\'s request', async () => {
      await expect(withControl('a').call('extensions', 'answer', [{ requestId: 'req-here', answer: 'install' }])).resolves.toStrictEqual({ ok: true, value: { ok: true, state: 'approved' } })
      await expect(withControl('a').call('extensions', 'answer', [{ requestId: 'req-here', answer: 'not-now' }])).resolves.toStrictEqual({ ok: true, value: { ok: true, state: 'declined' } })
      expect(answered).toStrictEqual([['req-here', 'install'], ['req-here', 'not-now']])
    })

    it('a watching screen is refused not-in-control and nothing is answered', async () => {
      for (const answer of ['install', 'not-now']) {
        await expect(withControl('b').call('extensions', 'answer', [{ requestId: 'req-here', answer }])).resolves
          .toStrictEqual({ ok: true, value: { ok: false, code: 'not-in-control', error: 'not-in-control', message: englishT('extensions:api.notInControl') } })
      }
      expect(answered).toStrictEqual([])
    })

    it('another workspace\'s request, one that isn\'t there, or a bad answer is refused, and nothing is answered', async () => {
      const a = withControl('a')
      await expect(a.call('extensions', 'answer', [{ requestId: 'req-elsewhere', answer: 'install' }])).resolves.toMatchObject({ ok: true, value: { ok: false, code: 'bad-args' } })
      await expect(a.call('extensions', 'answer', [{ requestId: 'req-none', answer: 'install' }])).resolves.toMatchObject({ ok: true, value: { ok: false, code: 'bad-args' } })
      await expect(a.call('extensions', 'answer', [{ requestId: 'req-here', answer: 'uninstall' }])).resolves.toMatchObject({ ok: false })
      await expect(a.call('extensions', 'answer', [{ answer: 'install' }])).resolves.toMatchObject({ ok: false })
      expect(answered).toStrictEqual([])
    })

    it('is advertised beside serve.extensions; a test run can withhold it alone; a server without requests offers neither the feature nor the methods', async () => {
      expect(withControl('a').extensionApprovals).toBe(true)
      vi.stubEnv('CATE_E2E', '1')
      vi.stubEnv('CATE_E2E_SERVE_WITHHOLD', 'serve.extensionApprovals')
      try {
        expect(serveExtensionApprovalsAdvertised()).toBe(false)
        const older = withControl('a')
        expect(older.extensions).toBe(true)
        expect(older.extensionApprovals).toBeUndefined()
        vi.stubEnv('CATE_E2E_SERVE_WITHHOLD', 'serve.extensions')
        expect(serveExtensionApprovalsAdvertised()).toBe(false)
      } finally {
        vi.unstubAllEnvs()
      }
      delete host.approvals
      delete host.answerApproval
      const none = withControl('a')
      expect(none.extensionApprovals).toBeUndefined()
      await expect(none.call('extensions', 'approvals', [])).resolves.toMatchObject({ ok: false })
      await expect(none.call('extensions', 'answer', [{ requestId: 'req-here', answer: 'install' }])).resolves.toMatchObject({ ok: false })
    })
  })

  it('step 6 (REQ-003 AC5): a view carries an update\'s checked reload and the extension\'s how-to, for the screen\'s card', async () => {
    installed = [view('notes', { updatePendingVersion: 4, updateError: 'Its page did not load.', howTo: 'Open a board.' })]
    const listed = await screen('a').call('extensions', 'views', []) as { value: Array<Record<string, unknown>> }
    expect(listed.value[0]).toMatchObject({ id: 'notes', updatePendingVersion: 4, updateError: 'Its page did not load.', howTo: 'Open a board.' })
  })
})
