// The server's agent uses the server's sign-ins (Always-On Server Test Plan §2.4):
// the server app's REAL credential broker (AuthManager, PiRpcClient's default
// broker) on a temporary auth.json; screens joined through a REAL join server on
// a Unix socket, with the joining app's own client code (joinOverChannel,
// RemoteRuntime, joinedServer.ts, serverSignIn.ts). The provider's sign-in is a
// scripted one (no network); the joining computer's auth.json is a temporary
// file whose bytes are checked before and after.
//
// Phase 23 sub-phase 2 (Always-On Server), REQ-012 AC1–AC6; INV-04. Test Plan
// §4.2 (T-I-23.2.14, T-I-23.2.15, T-I-23.2.16, T-I-23.2.32):
// always-on-server
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  serverAuth: '',
  login: vi.fn(),
  openExternal: vi.fn(async () => {}),
  runtimes: new Map<string, unknown>(),
  hellos: new Map<string, unknown>(),
  workspaces: new Map<string, { id: string; name: string; rootPath: string; connection: unknown }>(),
}))

vi.mock('electron', () => ({ app: { getPath: () => '/unused-user-data', getAppPath: () => process.cwd() }, shell: { openExternal: h.openExternal } }))
vi.mock('../../main/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }))
vi.mock('./codingDir', async original => ({ ...await original<typeof import('./codingDir')>(), sharedAuthPath: () => h.serverAuth }))
vi.mock('./customModels', () => ({ readCustomOpenAIProviders: vi.fn(async () => []) }))
vi.mock('@earendil-works/pi-ai/compat', () => ({ findEnvKeys: vi.fn(), getEnvApiKey: vi.fn() }))
vi.mock('@earendil-works/pi-ai/providers/all', () => ({
  builtinProviders: () => [{ id: 'anthropic', auth: { oauth: { name: 'Anthropic', login: h.login, refresh: vi.fn(), toAuth: vi.fn() } } }],
  getBuiltinModels: vi.fn(() => []),
  getBuiltinProviders: vi.fn(() => ['openai', 'anthropic']),
}))
vi.mock('../../main/runtime/runtimeManager', () => ({ runtimes: {
  resolve: (id: string) => h.runtimes.get(id),
  backEndHello: (id: string) => h.hellos.get(id) ?? null,
  onConnected: vi.fn(),
} }))
vi.mock('../../main/workspaceManager', () => ({
  getWorkspaceInfo: (id: string) => h.workspaces.get(id),
  listWorkspaces: () => [...h.workspaces.values()],
}))
vi.mock('../../main/windowRegistry', () => ({ broadcastToAll: vi.fn() }))

import fs from 'node:fs/promises'
import path from 'node:path'
import { AuthManager, authManager, subscribeAuthChanges } from './authManager'
import { PiRpcClient } from './piRpcClient'
import { createScreenServices } from '../../main/serve/chatsServed'
import { callServer, joinedServeFor, openSignInPageAgain } from '../../main/serve/joinedServer'
import { createServerSignIn } from '../../main/serve/serverSignIn'
import { saveCheckedKey } from '../../main/keyCheck'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { formatLocator } from '../../shared/runtimeLocator'
import { serveFolder, type ServedFolder } from '../../test/serveHarness/servedFolder'
import type { Runtime } from '../../main/runtime/types'

const posixOnly = process.platform === 'win32'
const SERVER = 'matt@home-mac'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!().catch(() => {})
  h.runtimes.clear(); h.hellos.clear(); h.workspaces.clear()
  h.login.mockReset(); h.openExternal.mockClear()
})

/** A server app with its own auth.json, serving a folder; and a joining computer with its own. */
async function setup(serverAuth: Record<string, unknown>, laptopAuth: Record<string, unknown>) {
  const server = new AuthManager()
  const served: ServedFolder = await serveFolder(screen => createScreenServices(screen, {
    chats: {} as never,
    workspaceFor: async root => ({ id: 'server-ws', rootPath: root }),
    signIns: {
      status: () => server.status(),
      verify: providerId => server.verify(providerId),
      startOAuth: (providerId, receiver) => server.startOAuth(providerId, receiver, { openHere: false }),
      answerPrompt: (promptId, value) => server.handlePromptReply(promptId, value),
      cancelOAuth: providerId => server.cancelOAuth(providerId),
      saveApiKey: (providerId, key) => server.saveApiKey(providerId, key),
      saveCheckedApiKey: (providerId, key, skipCheck) => saveCheckedKey((id, value) => server.saveApiKey(id, value), providerId, key, skipCheck),
    },
    onSignInsChanged: listener => subscribeAuthChanges(listener),
  }))
  cleanups.push(() => served.stop())
  h.serverAuth = path.join(served.base, 'server-user-data', 'cate-agent', 'auth.json')
  await fs.mkdir(path.dirname(h.serverAuth), { recursive: true })
  await fs.writeFile(h.serverAuth, JSON.stringify(serverAuth))
  const laptopFile = path.join(served.base, 'laptop-user-data', 'auth.json')
  await fs.mkdir(path.dirname(laptopFile), { recursive: true })
  await fs.writeFile(laptopFile, JSON.stringify(laptopAuth, null, 2))
  const laptopBytes = await fs.readFile(laptopFile)
  // The joining computer's own keys, as authManager.apiKeyFor reads them: API keys only.
  const localApiKey = vi.fn(async (providerId: string) => {
    const stored = JSON.parse(await fs.readFile(laptopFile, 'utf8'))[providerId] as { type?: string; key?: string } | undefined
    return stored?.type === 'api_key' ? stored.key : undefined
  })
  const signIn = createServerSignIn({ localApiKey })

  /** A screen of the joining app on the served folder, in its workspace `workspaceId`. */
  async function join(runtimeId: string, workspaceId: string) {
    const screen = await served.join(runtimeId)
    h.runtimes.set(runtimeId, screen.runtime)
    h.hellos.set(runtimeId, screen.hello)
    h.workspaces.set(workspaceId, { id: workspaceId, name: 'work', rootPath: formatLocator({ runtimeId, path: served.folder }),
      connection: { kind: 'server', runtimeId, host: 'home-mac', user: 'matt', port: 22, remotePath: served.folder } })
    return screen
  }
  const serverFile = async () => JSON.parse(await fs.readFile(h.serverAuth, 'utf8')) as Record<string, Record<string, unknown>>
  return { server, served, signIn, localApiKey, join, serverFile, laptopUnchanged: async () => (await fs.readFile(laptopFile)).equals(laptopBytes) }
}

/** The server's agent process asking the server app's broker, as Pi's credential bridge does. */
async function askBroker(request: Record<string, unknown>) {
  let launch!: { id: string; env: Record<string, string> }
  let emit!: (id: string, line: string) => void
  const writeLine = vi.fn()
  const runtime = { id: 'local', agent: {
    start: vi.fn(async (options: { id: string; env: Record<string, string> }, onLine: typeof emit) => { launch = options; emit = onLine; return { id: options.id, pid: 1 } }),
    writeLine, stop: vi.fn(),
  } } as unknown as Runtime
  // No broker given: the one every chat the server app starts uses (codingManager.ts).
  const client = new PiRpcClient(runtime, { cwd: '/work' })
  await client.start()
  emit(launch.id, JSON.stringify({ type: 'cate_credentials', version: 1, token: launch.env.COOPERATE_AUTH_TOKEN, id: 'ask-1', request }))
  await vi.waitFor(() => expect(writeLine).toHaveBeenCalled())
  await client.stop()
  return JSON.parse(writeLine.mock.calls[0][1]) as { success: boolean; data?: unknown }
}

describe.skipIf(posixOnly)('Always-On Server: the server\'s agent uses the server\'s sign-ins (REQ-012)', () => {
  it('T-I-23.2.14 with nobody joined the agent gets the server\'s key from the server\'s auth.json; with a screen joined it still does, and the joining computer is never asked', async () => {
    const app = await setup({ openai: { type: 'api_key', key: 'sk-server' } }, { openai: { type: 'api_key', key: 'sk-laptop' }, groq: { type: 'api_key', key: 'gsk-laptop' } })
    expect(authManager).toBeInstanceOf(AuthManager)

    // Nobody joined.
    await expect(askBroker({ operation: 'read', providerId: 'openai' })).resolves.toMatchObject({ success: true, data: { type: 'api_key', key: 'sk-server' } })
    await expect(askBroker({ operation: 'list' })).resolves.toStrictEqual(expect.objectContaining({ success: true, data: [{ providerId: 'openai', type: 'api_key' }] }))

    // A screen joined whose computer has keys of its own: the server's still answer, and none of the screen's is lent.
    await app.join('srv_laptop', 'laptop-ws')
    await expect(askBroker({ operation: 'read', providerId: 'openai' })).resolves.toMatchObject({ data: { key: 'sk-server' } })
    const missing = await askBroker({ operation: 'read', providerId: 'groq' })
    expect(missing.success).toBe(true)
    expect(missing.data).toBeUndefined()
    expect(app.localApiKey).not.toHaveBeenCalled()
    await expect(app.laptopUnchanged()).resolves.toBe(true)
  })

  it('T-I-23.2.15 a server not signed in to the subscription: every joined screen is told so; signing the server in from one opens the page on that computer and stores the server\'s own new session, the joining computer\'s untouched', async () => {
    const laptopSession = { type: 'oauth', access: 'laptop-access', refresh: 'laptop-refresh', expires: 4102444800000 }
    const app = await setup({}, { anthropic: laptopSession })
    await app.join('srv_laptop', 'laptop-ws')
    await app.join('srv_desk', 'desk-ws')

    // Every screen: the server isn't signed in, named as the person typed it; no key here to lend.
    await expect(app.signIn.state('laptop-ws', 'anthropic')).resolves.toStrictEqual({ server: SERVER, serverHas: false, localKey: false })
    await expect(app.signIn.state('desk-ws', 'anthropic')).resolves.toStrictEqual({ server: SERVER, serverHas: false, localKey: false })

    h.login.mockImplementation(async (interaction: { notify(event: Record<string, unknown>): void }) => {
      interaction.notify({ type: 'auth_url', url: 'https://claude.example/oauth?flow=server' })
      return { type: 'oauth', access: 'server-access', refresh: 'server-refresh', expires: 4102444800000 }
    })
    await expect(app.signIn.signIn('laptop-ws', 'anthropic')).resolves.toBe(true)

    // The page opened on the joining computer (here), once: the server never opens it on its own screen.
    expect(h.openExternal.mock.calls).toStrictEqual([['https://claude.example/oauth?flow=server']])
    // The server has its own new session; the laptop's session was neither sent nor changed.
    const stored = (await app.serverFile()).anthropic
    expect(stored).toMatchObject({ type: 'oauth', access: 'server-access', refresh: 'server-refresh' })
    expect(JSON.stringify(await app.serverFile())).not.toContain('laptop-')
    await expect(app.laptopUnchanged()).resolves.toBe(true)
    await expect(app.signIn.state('desk-ws', 'anthropic')).resolves.toMatchObject({ serverHas: true })
    // "Open the sign-in page again" opens the same page here.
    expect(openSignInPageAgain('anthropic')).toBe(true)
    expect(h.openExternal).toHaveBeenLastCalledWith('https://claude.example/oauth?flow=server')
  })

  it('T-I-23.2.15 a sign-in that fails leaves the server as it was and says so; a workspace not on a joined server gets the shipped rows', async () => {
    const app = await setup({}, {})
    await app.join('srv_laptop', 'laptop-ws')
    h.login.mockRejectedValue(new Error('the person closed the page'))
    await expect(app.signIn.signIn('laptop-ws', 'anthropic')).rejects.toThrow('the person closed the page')
    await expect(app.serverFile()).resolves.toStrictEqual({})
    // Not joined to a server app: null, and nothing is started.
    await expect(app.signIn.state('local-ws', 'anthropic')).resolves.toBeNull()
    await expect(app.signIn.signIn('local-ws', 'anthropic')).resolves.toBe(false)
    expect(h.login).toHaveBeenCalledTimes(1)
  })

  it('T-I-23.2.16 an API key on this computer and none on the server is offered, and copied only when the person says yes; a subscription\'s session is never copied', async () => {
    const app = await setup({}, { openai: { type: 'api_key', key: 'sk-laptop' }, anthropic: { type: 'oauth', access: 'laptop-access', refresh: 'laptop-refresh', expires: 4102444800000 } })
    await app.join('srv_laptop', 'laptop-ws')

    // The offer: the server has none, this computer has one. Asking copies nothing.
    await expect(app.signIn.state('laptop-ws', 'openai')).resolves.toStrictEqual({ server: SERVER, serverHas: false, localKey: true })
    await expect(app.serverFile()).resolves.toStrictEqual({})

    // Yes: the key is on the server, and the server now has it.
    await expect(app.signIn.useKeyThere('laptop-ws', 'openai')).resolves.toBe(true)
    expect((await app.serverFile()).openai).toStrictEqual({ type: 'api_key', key: 'sk-laptop' })
    await expect(app.signIn.state('laptop-ws', 'openai')).resolves.toMatchObject({ serverHas: true })

    // A subscription isn't a key: nothing is offered or copied.
    await expect(app.signIn.state('laptop-ws', 'anthropic')).resolves.toMatchObject({ localKey: false })
    await expect(app.signIn.useKeyThere('laptop-ws', 'anthropic')).resolves.toBe(false)
    expect((await app.serverFile()).anthropic).toBeUndefined()
    await expect(app.server.apiKeyFor('openai')).resolves.toBe('sk-laptop')
    await expect(app.laptopUnchanged()).resolves.toBe(true)
  })

  it('T-I-23.2.32 a key typed for the server is checked and saved in the server\'s sign-ins only; a rejected one is kept nowhere', async () => {
    // The provider's check, answered by a local stand-in (the E2E seam): one key passes, others are refused.
    const provider = http.createServer((request, response) => {
      response.statusCode = request.headers.authorization === 'Bearer sk-typed-good' ? 200 : 401
      response.end('{}')
    })
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>(resolve => provider.close(() => resolve())))
    vi.stubEnv('CATE_E2E', '1')
    vi.stubEnv('CATE_E2E_KEY_CHECK_ENDPOINT', `http://127.0.0.1:${(provider.address() as AddressInfo).port}`)
    cleanups.push(async () => { vi.unstubAllEnvs() })
    const app = await setup({}, { groq: { type: 'api_key', key: 'gsk-laptop' } })
    await app.join('srv_laptop', 'laptop-ws')
    await expect(app.signIn.state('laptop-ws', 'openai')).resolves.toStrictEqual({ server: SERVER, serverHas: false, localKey: false })

    // Rejected by the provider: nothing kept on the server, nothing here.
    await expect(app.signIn.saveKeyThere('laptop-ws', 'openai', 'sk-typed-bad')).resolves.toStrictEqual({ result: 'rejected' })
    expect((await app.serverFile()).openai).toBeUndefined()

    // Accepted: in the server's auth.json; this computer's file byte-for-byte unchanged.
    await expect(app.signIn.saveKeyThere('laptop-ws', 'openai', '  sk-typed-good  ')).resolves.toStrictEqual({ result: 'saved' })
    expect((await app.serverFile()).openai).toStrictEqual({ type: 'api_key', key: 'sk-typed-good' })
    await expect(app.signIn.state('laptop-ws', 'openai')).resolves.toMatchObject({ serverHas: true })
    await expect(app.laptopUnchanged()).resolves.toBe(true)
    expect(app.localApiKey).not.toHaveBeenCalledWith('openai', expect.anything())

    // A workspace not on a joined server saves nothing anywhere.
    await expect(app.signIn.saveKeyThere('not-joined', 'openai', 'sk-typed-good')).resolves.toStrictEqual({ result: 'cancelled' })
  })

  it('T-I-23.2.14 a joined screen\'s composer reads the server\'s sign-ins through the join: signed in there and not here, it is ready; a provider only this computer has is not', async () => {
    const app = await setup({ openai: { type: 'api_key', key: 'sk-server' } }, { groq: { type: 'api_key', key: 'gsk-laptop' } })
    await app.join('srv_laptop', 'laptop-ws')
    const joined = joinedServeFor('laptop-ws')!
    const status = await callServer(joined, 'auth', 'status', []) as Array<{ id: string; connected: boolean }>
    expect(status.find(entry => entry.id === 'openai')).toMatchObject({ connected: true })
    expect(status.some(entry => entry.id === 'groq' && entry.connected)).toBe(false)
    await expect(callServer(joined, 'auth', 'verify', ['openai'])).resolves.toStrictEqual({ id: 'openai', health: 'ok' })
    await expect(callServer(joined, 'auth', 'verify', ['groq'])).resolves.toStrictEqual({ id: 'groq', health: 'error' })
    // Nothing of this computer's was read or lent to answer.
    expect(app.localApiKey).not.toHaveBeenCalled()
    await expect(app.laptopUnchanged()).resolves.toBe(true)
  })
})
