import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { AuthManager } from './authManager'
import { AUTH_DELETE, AUTH_SAVE_API_KEY, AUTH_STATUS, AUTH_VERIFY, KEY_CHECK_CANCEL } from '../../shared/ipc-channels'
const joinedFixture = vi.hoisted(() => ({ joined: new Map<string, unknown>(), callServer: vi.fn() }))
vi.mock('../../main/serve/joinedServer', () => ({
  joinedServeFor: (id: string) => joinedFixture.joined.get(id) ?? null,
  callServer: joinedFixture.callServer,
}))
const fixture = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>(), defaultModel: null as { provider: string; model: string } | null, update: vi.fn(), reconcile: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: (id: string, fn: (...args: any[]) => any) => fixture.handlers.set(id, fn) } }))
vi.mock('../../main/windowRegistry', () => ({ broadcastToAll: vi.fn() }))
vi.mock('../../main/logger', () => ({ default: { warn: vi.fn() } }))
vi.mock('../../main/serviceChoice', () => ({ reconcileConnectionChoices: fixture.reconcile, adoptFirstSpeechService: async () => {} }))
vi.mock('../../main/store', () => ({ getSettingSync: () => fixture.defaultModel, setSettingsFromMain: fixture.update }))
import { registerAuthHandlers } from './ipcAuth'
const auth = { saveApiKey: vi.fn(), deleteProvider: vi.fn(), status: vi.fn(), verify: vi.fn() }
const event = { sender: { id: 17 } }
const invoke = (channel: string, ...args: unknown[]) => fixture.handlers.get(channel)!(event, ...args)
beforeEach(() => {
  vi.clearAllMocks(); fixture.defaultModel = null; auth.status.mockResolvedValue([])
  registerAuthHandlers(auth as unknown as AuthManager)
})
afterEach(() => vi.unstubAllGlobals())
test.each([401, 403, 429, 500])('phase17 T-I-130 rejected or unavailable checks (%s) never write credentials', async status => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status })))
  await expect(invoke(AUTH_SAVE_API_KEY, { id: 'openai', key: 'canary',  requestId: 'request'  })).resolves.toStrictEqual({ result: status === 401 || status === 403 ? 'rejected' : 'unreachable' })
  expect(auth.saveApiKey).not.toHaveBeenCalled()
  expect(fixture.reconcile).not.toHaveBeenCalled()
})
test('phase17 T-I-130 Save anyway writes the trimmed key without contacting the service', async () => {
  vi.stubGlobal('fetch', vi.fn())
  await expect(invoke(AUTH_SAVE_API_KEY, { id: 'openai', key: ' canary ',  skipCheck: true  })).resolves.toStrictEqual({ result: 'saved' })
  expect(fetch).not.toHaveBeenCalled(); expect(auth.saveApiKey).toHaveBeenCalledWith('openai', 'canary')
  expect(fixture.reconcile).toHaveBeenCalledOnce()
})
test('phase17 T-I-130 cancellation abandons an in-flight check without saving', async () => {
  vi.stubGlobal('fetch', vi.fn((_url, options: RequestInit) => new Promise((_resolve, reject) => options.signal?.addEventListener('abort', () => reject(new Error('aborted'))))))
  const pending = invoke(AUTH_SAVE_API_KEY, { id: 'openai', key: 'canary',  requestId: 'cancel-me'  })
  invoke(KEY_CHECK_CANCEL, { requestId: 'cancel-me' })
  await expect(pending).resolves.toStrictEqual({ result: 'cancelled' }); expect(auth.saveApiKey).not.toHaveBeenCalled()
})
test('phase17 T-I-136 resets only a removed default connection with no remaining method', async () => {
  fixture.defaultModel = { provider: 'openai', model: 'test' }
  await invoke(AUTH_DELETE, 'groq'); expect(fixture.update).not.toHaveBeenCalled()
  auth.status.mockResolvedValue([{ id: 'openai', method: 'env', connected: true }])
  await invoke(AUTH_DELETE, 'openai'); expect(fixture.update).not.toHaveBeenCalled()
  auth.status.mockResolvedValue([])
  await invoke(AUTH_DELETE, 'openai'); expect(fixture.update).toHaveBeenCalledWith({ agentDefaultModel: null })
})

test('Always-On Server T-I-23.2.14 a joined workspace\'s sign-in status and checks are the server\'s; this computer\'s are never given in their place', async () => {
  const joined = { workspaceId: 'joined-ws', runtimeId: 'srv_home' }
  joinedFixture.joined.set('joined-ws', joined)
  auth.status.mockResolvedValue([{ id: 'groq', connected: true, method: 'api_key' }])
  auth.verify.mockResolvedValue({ id: 'openai', health: 'error' })
  joinedFixture.callServer.mockImplementation(async (_joined: unknown, _service: string, method: string, args: unknown[]) =>
    method === 'status' ? [{ id: 'openai', connected: true, method: 'api_key' }] : { id: args[0], health: 'ok' })

  await expect(invoke(AUTH_STATUS, 'joined-ws')).resolves.toStrictEqual([{ id: 'openai', connected: true, method: 'api_key' }])
  await expect(invoke(AUTH_VERIFY, 'openai', 'joined-ws')).resolves.toStrictEqual({ id: 'openai', health: 'ok' })
  expect(joinedFixture.callServer).toHaveBeenCalledWith(joined, 'auth', 'verify', ['openai'])
  expect(auth.verify).not.toHaveBeenCalled()
  // A workspace whose join isn't up: refused, not answered with this computer's sign-ins.
  await expect(invoke(AUTH_STATUS, 'not-joined-ws')).rejects.toThrow()
  await expect(invoke(AUTH_VERIFY, 'openai', 'not-joined-ws')).rejects.toThrow()
  // No workspace: this computer's, as before.
  await expect(invoke(AUTH_STATUS)).resolves.toStrictEqual([{ id: 'groq', connected: true, method: 'api_key' }])
  await expect(invoke(AUTH_VERIFY, 'openai')).resolves.toStrictEqual({ id: 'openai', health: 'error' })
  joinedFixture.joined.clear()
})
