vi.mock('../serviceChoice', () => ({ reconcileConnectionChoices: state.reconcile, adoptFirstSpeechService: state.adopt }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: vi.fn() }))
vi.mock('../store', () => ({ getSettingSync: () => null, setSettingsFromMain: vi.fn() }))
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { BRAND } from '../../shared/brand'
import type { VoiceTurnRow } from '../../shared/voice'
vi.mock('../workspaceManager', () => ({getWorkspaceInfo: vi.fn()}))
// Workspaces here: a joined one's turns go to its server (joinedVoiceLog.test covers those).
vi.mock('../serve/joinedVoiceLog', () => ({ joinedVoiceLog: () => null }))
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
import { makeTestTemp } from '../../test/testTempFolder'
const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(), stored: false,
  change: undefined as (() => void) | undefined, send: vi.fn(),
  appEvents: new Map<string, (() => void)[]>(), unsubscribed: 0, starts: [] as string[], disposed: [] as string[],
  reconcile: vi.fn(async () => {}), adopt: vi.fn(async (_setUp?: unknown) => {}), openFailure: undefined as unknown,
  providers: [] as import('../../shared/types').CustomOpenAIProvider[], providersChanged: undefined as (() => void) | undefined,
  /** Words as you speak: the callback the last Deepgram stream was opened with, and each window's sends. */
  words: undefined as ((words: { settled: string; unsettled: string }) => void) | undefined,
  windows: new Map<number, { send: ReturnType<typeof vi.fn>; isDestroyed: () => boolean }>(),
}))
vi.mock('../../agent/main/customModels', () => ({
  readCustomOpenAIProviders: async () => state.providers,
  onCustomProvidersChanged: (fn: () => void) => { state.providersChanged = fn; return () => { state.providersChanged = undefined } },
}))
vi.mock('electron', () => ({
  ipcMain: { handle: (key: string, fn: (...args: unknown[]) => unknown) => state.handlers.set(key, fn) },
  app: { getVersion: () => 'test-version', ...Object.fromEntries(['on', 'once'].map(name => [name, (event: string, fn: () => void) => {
    state.appEvents.set(event, [...state.appEvents.get(event) ?? [], fn])
  }])) },
  BrowserWindow: { fromWebContents: () => ({}), getAllWindows: () => [{ webContents: { send: state.send, isDestroyed: () => false } }] },
  webContents: { fromId: (id: number) => state.windows.get(id) },
  systemPreferences: { getMediaAccessStatus: () => 'granted' },
}))
vi.mock('./speechKeyStore', () => ({ getSpeechKey: async () => state.stored ? 'secret' : null, speechKeyState: async () => state.stored,
  saveSpeechKey: async () => { state.stored = true }, clearSpeechKey: async () => { state.stored = false } }))
vi.mock('./groqKey', () => ({ readGroqCredential: async () => ({ key: 'env-secret', source: 'env' }) }))
vi.mock('../../agent/main/authManager', () => ({ subscribeAuthChanges: (fn: () => void) => {
  state.change = fn; return () => { state.unsubscribed++; state.change = undefined }
} }))
vi.mock('./deepgram', () => ({ openDeepgram: async (opts: { words?: (words: { settled: string; unsettled: string }) => void }) => {
  if (state.openFailure) throw state.openFailure
  state.words = opts.words
  const id = String(state.starts.length); state.starts.push(id)
  return { push: () => {}, finalize: async () => ({ transcript: 'words', service: 'deepgram', model: 'nova-3', audioMs: 1, finalizeMs: 1 }),
    cancel: async () => ({ partial: '' }), dispose: () => { state.disposed.push(id) } }
} }))
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
  state.stored = false; state.handlers.clear(); state.send.mockClear(); state.appEvents.clear()
  state.unsubscribed = 0; state.starts = []; state.disposed = []
  state.reconcile.mockReset().mockResolvedValue(undefined); state.adopt.mockReset().mockResolvedValue(undefined); state.openFailure = undefined
  state.providers = []
  state.words = undefined; state.windows.clear()
})
test('T-U-023 returns only statuses and broadcasts changes from either credential store', async () => {
  const { registerVoiceHandlers } = await import('./voiceIpc')
  registerVoiceHandlers()
  const frame = {}
  const event = { sender: { id: 1, mainFrame: frame, once: vi.fn() }, senderFrame: frame }
  await expect(state.handlers.get('voice:keyStatus')!(event)).resolves.toStrictEqual({ deepgram: 'missing', groq: 'env', endpoints: [] })
  await state.handlers.get('voice:keySet')!(event, { id: 'deepgram', key: 'secret', requestId: 'voice-save' })
  expect(state.send).toHaveBeenLastCalledWith('voice:keyStatusChanged', { deepgram: 'stored', groq: 'env', endpoints: [] })
  state.change?.(); await new Promise((r) => setTimeout(r, 0))
  expect(JSON.stringify(state.send.mock.calls)).not.toContain('secret')
  await state.handlers.get('voice:keyClear')!(event, { service: 'deepgram' })
  await expect(state.handlers.get('voice:keyStatus')!(event)).resolves.toStrictEqual({ deepgram: 'missing', groq: 'env', endpoints: [] })
})
test('T-U-017 a cancelled quit leaves voice intact; only a committed quit tears it down', async () => {
  const { registerVoiceHandlers } = await import('./voiceIpc')
  registerVoiceHandlers()
  const frame = {}
  const destroyed = new Map<string, () => void>()
  const event = { sender: { id: 7, mainFrame: frame, once: (name: string, fn: () => void) => destroyed.set(name, fn) }, senderFrame: frame }
  state.stored = true
  await expect(state.handlers.get('voice:start')!(event, { sessionId: 'live', chain: [{ service: 'deepgram' }], mode: 'dictate' })).resolves.toBeNull()
  // A quit the user cancels fires before-quit and nothing else.
  for (const fn of state.appEvents.get('before-quit') ?? []) fn()
  expect(state.disposed).toStrictEqual([]); expect(state.unsubscribed).toBe(0)
  state.send.mockClear(); state.change?.(); await new Promise((r) => setTimeout(r, 0))
  expect(state.send).toHaveBeenCalledWith('voice:keyStatusChanged', { deepgram: 'stored', groq: 'env', endpoints: [] })
  await expect(state.handlers.get('voice:finalize')!(event, { sessionId: 'live' })).resolves.toMatchObject({ transcript: 'words' })
  // The committed quit disposes the session and drops the auth subscription.
  expect(state.appEvents.get('will-quit')).toHaveLength(1)
  state.appEvents.get('will-quit')![0]()
  expect(state.disposed).toStrictEqual(['0']); expect(state.unsubscribed).toBe(1)
  // Window teardown is wired per sender, for both ways a window can go.
  expect([...destroyed.keys()].sort()).toStrictEqual(['destroyed', 'render-process-gone'])
  await expect(state.handlers.get('voice:start')!(event, { sessionId: 'second', chain: [{ service: 'deepgram' }], mode: 'dictate' })).resolves.toBeNull()
  destroyed.get('destroyed')!()
  expect(state.disposed).toStrictEqual(['0', '1'])
})
test('diagnostics are available only to trusted Cate window frames', async () => {
  const { registerVoiceHandlers } = await import('./voiceIpc')
  registerVoiceHandlers()
  const frame = {}
  const event = { sender: { id: 1, mainFrame: frame, once: vi.fn() }, senderFrame: frame }
  const read = state.handlers.get('voice:diagnostics')!
  expect(read(event)).toMatchObject({ appVersion: 'test-version', attempts: [] })
  expect(() => read({ ...event, senderFrame: {} })).toThrow(`Voice is available only in ${BRAND.name} windows`)
})

afterEach(() => vi.unstubAllGlobals())
const trustedEvent = (id = 1) => {
  const frame = {}
  return { sender: { id, mainFrame: frame, once: vi.fn() }, senderFrame: frame }
}

test('phase17 T-I-131 VOICE_KEY_SET returns each check result and stores only saved keys', async () => {
  const { registerVoiceHandlers } = await import('./voiceIpc')
  const { cancelKeyCheck } = await import('../keyCheck')
  registerVoiceHandlers()
  const event = trustedEvent()
  const set = (value: Record<string, unknown>) => state.handlers.get('voice:keySet')!(event, value)
  for (const [status, result] of [[401, 'rejected'], [403, 'rejected'], [429, 'unreachable'],
    [500, 'unreachable'], [503, 'unreachable']] as const) {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status })))
    await expect(set({ id: 'deepgram', key: 'made-up-deepgram', requestId: `check-${status}` })).resolves
      .toStrictEqual({ result })
  }
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
  await expect(set({ id: 'deepgram', key: 'made-up-deepgram', requestId: 'offline' })).resolves
    .toStrictEqual({ result: 'unreachable' })
  vi.stubGlobal('fetch', vi.fn((_url: string, options: RequestInit) => new Promise((_resolve, reject) => {
    options.signal?.addEventListener('abort', () => reject(new Error('aborted')))
  })))
  const pending = set({ id: 'deepgram', key: 'made-up-deepgram', requestId: 'cancel-me' })
  cancelKeyCheck(event.sender.id, 'cancel-me')
  await expect(pending).resolves.toStrictEqual({ result: 'cancelled' })
  expect(state.stored).toBe(false)
  expect(state.send).not.toHaveBeenCalled()

  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
  await expect(set({ id: 'deepgram', key: 'made-up-deepgram', requestId: 'accepted' })).resolves
    .toStrictEqual({ result: 'saved' })
  expect(fetch).toHaveBeenCalledWith('https://api.deepgram.com/v1/projects',
    expect.objectContaining({ headers: { Authorization: 'Token made-up-deepgram' } }))
  expect(state.stored).toBe(true)

  state.stored = false
  vi.stubGlobal('fetch', vi.fn())
  await expect(set({ id: 'deepgram', key: 'made-up-deepgram', requestId: 'anyway', skipCheck: true })).resolves
    .toStrictEqual({ result: 'saved' })
  expect(fetch).not.toHaveBeenCalled()
  expect(state.stored).toBe(true)

  // A blank key is a request that never ran, as on the other save channels.
  state.stored = false
  await expect(set({ id: 'deepgram', key: '   ', requestId: 'blank' })).resolves.toStrictEqual({ result: 'cancelled' })
  expect(state.stored).toBe(false)
})

test('phase17 T-I-147 the choice rule runs after voice and Groq key changes and at startup', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
  const { registerVoiceHandlers } = await import('./voiceIpc')
  const { registerAuthHandlers } = await import('../../agent/main/ipcAuth')
  const auth = { saveApiKey: vi.fn(async () => {}), deleteProvider: vi.fn(async () => {}),
    status: vi.fn(async () => []) }
  registerVoiceHandlers()
  registerAuthHandlers(auth as never)
  const event = trustedEvent()
  // Each run must see the key change that triggered it.
  const storedWhenRun: boolean[] = []
  state.reconcile.mockImplementation(async () => { storedWhenRun.push(state.stored) })

  await state.handlers.get('voice:keySet')!(event,
    { id: 'deepgram', key: 'made-up-deepgram', requestId: 'rule-set' })
  await state.handlers.get('voice:keyClear')!(event)
  expect(storedWhenRun).toStrictEqual([true, false])

  await state.handlers.get('auth:saveApiKey')!(event,
    { id: 'groq', key: 'made-up-groq', requestId: 'rule-groq' })
  expect(auth.saveApiKey).toHaveBeenCalledWith('groq', 'made-up-groq')
  await state.handlers.get('auth:delete')!(event, 'groq')
  expect(auth.deleteProvider).toHaveBeenCalledWith('groq')
  expect(state.reconcile).toHaveBeenCalledTimes(4)
  const [save, remove] = [auth.saveApiKey, auth.deleteProvider]
    .map(writer => writer.mock.invocationCallOrder[0])
  const runs = state.reconcile.mock.invocationCallOrder
  expect(runs[2]).toBeGreaterThan(save)
  expect(runs[3]).toBeGreaterThan(remove)
  // Voice Models T-U-020: a key saved is a speech service set up; a key removed never is.
  expect(state.adopt.mock.calls).toStrictEqual([[['deepgram']], [['groq']]])

  // Startup: the deferred handler registration runs the rule once the key
  // handlers it depends on are registered.
  const source = readFileSync(path.resolve(__dirname, '../index.ts'), 'utf8')
  const start = source.indexOf('function registerDeferredHandlers(): void {')
  const body = source.slice(start, source.indexOf('\n}\n', start))
  expect(start).toBeGreaterThan(-1)
  const rule = body.indexOf('reconcileConnectionChoices()')
  expect(rule).toBeGreaterThan(body.indexOf('registerVoiceHandlers()'))
  expect(rule).toBeGreaterThan(body.indexOf('registerAuthHandlers(authManager)'))
  expect(body.indexOf('registerVoiceHandlers()')).toBeGreaterThan(-1)
  // Voice Models Decision 8: startup never runs the first-service rule, so an untouched chain
  // whose Primary was removed stays as it is after a restart.
  expect(body).not.toContain('adoptFirstSpeechService')
})

test('phase17 T-I-150 a Voice Test rejected for its key marks Deepgram as needing attention', async () => {
  const { keyHealth, setKeyHealth } = await import('../keyHealth')
  const { statusFailure } = await import('./speechFailure')
  setKeyHealth('deepgram', 'ok')
  const { registerVoiceHandlers } = await import('./voiceIpc')
  registerVoiceHandlers()
  state.stored = true
  state.openFailure = statusFailure('deepgram', 401)
  const event = trustedEvent()
  await expect(state.handlers.get('voice:start')!(event,
    { sessionId: 'voice-test', chain: [{ service: 'deepgram' }], mode: 'test' })).resolves.toMatchObject({ kind: 'auth' })
  expect(keyHealth('deepgram')).toBe('needsAttention')
  setKeyHealth('deepgram', 'ok')
})

test('phase17 T-I-089 VOICE_LOG_TURN writes the log only when this workspace keeps one locally', async () => {
  const fs = await import('node:fs/promises')
  const { getWorkspaceInfo } = await import('../workspaceManager')
  const { releaseWorkspaceConfig } = await import('../workspaceConfigStore')
  const { registerVoiceHandlers } = await import('./voiceIpc')
  registerVoiceHandlers()
  const temp = makeTestTemp('voice-log-')
  const workspaces: Record<string, { id: string; rootPath: string; connection?: unknown }> = {}
  vi.mocked(getWorkspaceInfo).mockImplementation(((id: string) => workspaces[id]) as never)
  const workspace = async (id: string, keepLog?: boolean, connection?: unknown) => {
    const rootPath = path.join(temp, id)
    await fs.mkdir(path.join(rootPath, '.cooperate'), { recursive: true })
    if (keepLog !== undefined) {
      const config = JSON.stringify({ version: 1, voice: { keepLog } })
      await fs.writeFile(path.join(rootPath, '.cooperate/workspace-config.json'), config)
    }
    workspaces[id] = { id, rootPath, ...(connection ? { connection } : {}) }
  }
  const row: VoiceTurnRow = {
    v: 1, at: new Date(0).toISOString(), mode: 'dictate', service: 'deepgram', sttModel: 'nova-3',
    transcript: 'hello', context: null, timings: { audioMs: 10 }, outcome: 'inserted',
  }
  const log = (id: string) => state.handlers.get('voice:logTurn')!(trustedEvent(), { workspaceId: id, row })
  const logFile = (id: string) => path.join(temp, id, '.cooperate/voice/turns.jsonl')
  try {
    await workspace('default')
    await workspace('on', true)
    await workspace('off', false)
    await workspace('remote', true, { runtimeId: 'srv-test' })
    for (const id of ['default', 'on', 'off', 'remote']) await log(id)
    for (const id of ['default', 'on']) {
      expect(JSON.parse(await fs.readFile(logFile(id), 'utf8'))).toMatchObject({ transcript: 'hello' })
    }
    for (const id of ['off', 'remote']) {
      await expect(fs.stat(path.join(temp, id, '.cooperate/voice'))).rejects.toMatchObject({ code: 'ENOENT' })
    }
  } finally {
    for (const { id, rootPath } of Object.values(workspaces)) releaseWorkspaceConfig(id, rootPath)
    await fs.rm(temp, { recursive: true, force: true })
  }
})

const speechBox = { id: 'custom-openai-speech-box', name: 'Speech box', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'made-up-box-key',
  models: [], speechModels: ['speech-model-small'] }
const boxEntry = { service: 'speech-server', endpointId: speechBox.id, model: 'speech-model-small' }

test('T-I-004 voiceStart accepts a chain with an endpoint, and refuses malformed chains and unknown services', async () => {
  const { registerVoiceHandlers } = await import('./voiceIpc')
  registerVoiceHandlers()
  state.providers = [speechBox]
  const fetched = vi.fn(async () => new Response(JSON.stringify({ text: 'from the box' }), { status: 200 }))
  vi.stubGlobal('fetch', fetched)
  const event = trustedEvent(3)
  const start = (value: unknown) => state.handlers.get('voice:start')!(event, value)
  await expect(start({ sessionId: 'box', chain: [boxEntry, { service: 'deepgram' }], mode: 'dictate' })).resolves.toBeNull()
  await state.handlers.get('voice:pcm')!(event, { sessionId: 'box', frame: new Uint8Array([1, 0, 2, 0]) })
  await expect(state.handlers.get('voice:finalize')!(event, { sessionId: 'box' })).resolves
    .toMatchObject({ transcript: 'from the box', service: 'speech-server', serviceLabel: 'Speech box' })
  // The key is read here, from the endpoint's saved config, and sent only to its server.
  expect(fetched).toHaveBeenCalledWith('http://127.0.0.1:9/v1/audio/transcriptions',
    expect.objectContaining({ headers: { Authorization: 'Bearer made-up-box-key' } }))
  await state.handlers.get('voice:release')!(event, { sessionId: 'box' })
  for (const bad of [
    { sessionId: 'x', service: 'deepgram', mode: 'dictate' },
    { sessionId: 'x', chain: [{ service: 'whisper-cloud' }], mode: 'dictate' },
    { sessionId: 'x', chain: [], mode: 'dictate' },
    { sessionId: 'x', chain: [{ service: 'speech-server', endpointId: speechBox.id }], mode: 'dictate' },
    { sessionId: 'x', chain: [{ service: 'groq' }, { service: 'groq' }], mode: 'dictate' },
    { sessionId: 'x', chain: [boxEntry, { service: 'groq' }], mode: 'test' },
    { sessionId: 'x', chain: [{ service: 'groq', apiKey: 'made-up' }], mode: 'dictate' },
    { sessionId: '', chain: [{ service: 'groq' }], mode: 'dictate' },
    { sessionId: 'x', chain: [{ service: 'groq' }], mode: 'shout' },
    { sessionId: 'x', chain: [{ service: 'groq' }], mode: 'dictate', liveWords: 'yes' },
  ]) expect(() => start(bad), JSON.stringify(bad)).toThrow('Invalid voice session')
  expect(() => state.handlers.get('voice:pcm')!(event, { sessionId: 'box', frame: [1, 2] })).toThrow('Invalid audio chunk')
})

test('T-I-004 another window cannot feed, finish or release a session it does not own', async () => {
  const { registerVoiceHandlers } = await import('./voiceIpc')
  registerVoiceHandlers()
  state.providers = [speechBox]
  const mine = trustedEvent(4), theirs = trustedEvent(5)
  await expect(state.handlers.get('voice:start')!(mine, { sessionId: 'owned', chain: [boxEntry], mode: 'dictate' })).resolves.toBeNull()
  for (const channel of ['voice:pcm', 'voice:audio']) {
    expect(() => state.handlers.get(channel)!(theirs, { sessionId: 'owned', frame: new Uint8Array([1]), chunk: new Uint8Array([1]) }))
      .toThrow('Voice session is unavailable')
  }
  expect(() => state.handlers.get('voice:finalize')!(theirs, { sessionId: 'owned' })).toThrow('Voice session is unavailable')
  await state.handlers.get('voice:release')!(mine, { sessionId: 'owned' })
})

test('T-I-017 words as you speak go only to the window that owns the session, numbered in order', async () => {
  const { registerVoiceHandlers } = await import('./voiceIpc')
  registerVoiceHandlers()
  state.stored = true
  const mine = trustedEvent(6)
  for (const id of [6, 7]) state.windows.set(id, { send: vi.fn(), isDestroyed: () => false })
  await expect(state.handlers.get('voice:start')!(mine, { sessionId: 'live', chain: [{ service: 'deepgram' }], mode: 'dictate', liveWords: true })).resolves.toBeNull()
  state.words!({ settled: '', unsettled: 'first' })
  state.words!({ settled: 'first words', unsettled: '' })
  expect(state.windows.get(6)!.send.mock.calls).toStrictEqual([
    ['voice:words', { sessionId: 'live', seq: 1, settled: '', unsettled: 'first' }],
    ['voice:words', { sessionId: 'live', seq: 2, settled: 'first words', unsettled: '' }],
  ])
  expect(state.windows.get(7)!.send).not.toHaveBeenCalled()
  expect(state.send).not.toHaveBeenCalledWith('voice:words', expect.anything())
  // Once the recording stops, nothing more is sent.
  await state.handlers.get('voice:finalize')!(mine, { sessionId: 'live' })
  state.words!({ settled: 'late', unsettled: '' })
  expect(state.windows.get(6)!.send).toHaveBeenCalledTimes(2)
  await state.handlers.get('voice:release')!(mine, { sessionId: 'live' })
})

test('T-I-017 T-I-026 without the setting the stream gets no words to send; a test that asks for them gets them', async () => {
  const { registerVoiceHandlers } = await import('./voiceIpc')
  registerVoiceHandlers()
  state.stored = true
  const event = trustedEvent(8)
  state.windows.set(8, { send: vi.fn(), isDestroyed: () => false })
  await state.handlers.get('voice:start')!(event, { sessionId: 'off', chain: [{ service: 'deepgram' }], mode: 'dictate' })
  expect(state.words).toBeUndefined()
  await state.handlers.get('voice:release')!(event, { sessionId: 'off' })
  await state.handlers.get('voice:start')!(event, { sessionId: 'off-test', chain: [{ service: 'deepgram' }], mode: 'test' })
  expect(state.words).toBeUndefined()
  await state.handlers.get('voice:release')!(event, { sessionId: 'off-test' })
  // Test speech to text shows words while it records (Plan §7 Decision 12).
  await state.handlers.get('voice:start')!(event, { sessionId: 'test', chain: [{ service: 'deepgram' }], mode: 'test', liveWords: true })
  state.words!({ settled: '', unsettled: 'testing words' })
  expect(state.windows.get(8)!.send).toHaveBeenCalledWith('voice:words', { sessionId: 'test', seq: 1, settled: '', unsettled: 'testing words' })
  await state.handlers.get('voice:release')!(event, { sessionId: 'test' })
})

test('T-I-004 key status names endpoints and their speech models, never their keys, and follows endpoint changes', async () => {
  const { registerVoiceHandlers } = await import('./voiceIpc')
  registerVoiceHandlers()
  state.providers = [speechBox, { id: 'custom-openai-desk', name: 'Desk server', baseUrl: 'http://127.0.0.1:9', apiKey: 'none', models: ['chat-model'] }]
  const status = await state.handlers.get('voice:keyStatus')!(trustedEvent())
  expect(status).toStrictEqual({ deepgram: 'missing', groq: 'env', endpoints: [
    { id: speechBox.id, name: 'Speech box', speechModels: ['speech-model-small'], hasKey: true },
    { id: 'custom-openai-desk', name: 'Desk server', speechModels: [], hasKey: false },
  ] })
  expect(JSON.stringify(status)).not.toContain('made-up-box-key')
  state.send.mockClear()
  state.providers = []
  state.providersChanged?.(); await new Promise((r) => setTimeout(r, 0))
  expect(state.send).toHaveBeenCalledWith('voice:keyStatusChanged', { deepgram: 'missing', groq: 'env', endpoints: [] })
})

test('T-I-004 the turn log redacts the keys of endpoints used for speech, not a short placeholder key', async () => {
  const fs = await import('node:fs/promises')
  const { getWorkspaceInfo } = await import('../workspaceManager')
  const { releaseWorkspaceConfig } = await import('../workspaceConfigStore')
  const { registerVoiceHandlers } = await import('./voiceIpc')
  registerVoiceHandlers()
  state.providers = [speechBox, { id: 'custom-openai-desk', name: 'Desk server', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'local', models: [], speechModels: ['speech-model-small'] }]
  const rootPath = makeTestTemp('voice-redact-')
  await fs.mkdir(path.join(rootPath, '.cooperate'), { recursive: true })
  vi.mocked(getWorkspaceInfo).mockImplementation((() => ({ id: 'redact', rootPath })) as never)
  const row: VoiceTurnRow = { v: 1, at: new Date(0).toISOString(), mode: 'dictate', service: 'speech-server', sttServiceLabel: 'Speech box',
    sttModel: 'speech-model-small', transcript: 'made-up-box-key works locally', context: null, timings: { audioMs: 10 }, outcome: 'inserted' }
  try {
    await state.handlers.get('voice:logTurn')!(trustedEvent(), { workspaceId: 'redact', row })
    const line = JSON.parse(await fs.readFile(path.join(rootPath, '.cooperate/voice/turns.jsonl'), 'utf8'))
    expect(line).toMatchObject({ transcript: '[REDACTED] works locally', sttServiceLabel: 'Speech box' })
  } finally {
    releaseWorkspaceConfig('redact', rootPath)
    await fs.rm(rootPath, { recursive: true, force: true })
  }
})

test('T-I-018 T-I-027 checking a typed speech model name uses the typed key, else the endpoint\'s saved one (an edited address too), and never answers with a key', async () => {
  const { registerVoiceHandlers } = await import('./voiceIpc')
  registerVoiceHandlers()
  state.providers = [speechBox]
  const sent: { url: string; authorization?: string }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: URL, init: RequestInit) => {
    sent.push({ url: String(url), authorization: (init.headers as Record<string, string>).Authorization })
    return new Response(JSON.stringify({ text: '' }), { status: 200 })
  }))
  const check = (request: unknown) => state.handlers.get('voice:speechModelCheck')!(trustedEvent(), request)
  const answer = await check({ baseUrl: speechBox.baseUrl, model: ' speech-model-typed ', providerId: speechBox.id })
  expect(answer).toStrictEqual({ result: 'ready' })
  expect(JSON.stringify(answer)).not.toContain('made-up-box-key')
  await check({ baseUrl: speechBox.baseUrl, model: 'speech-model-typed', providerId: speechBox.id, apiKey: 'typed-key' })
  // An edited address with the key field left empty keeps the saved key (Plan §7 Decision 9);
  // a typed key replaces it; a server with no id (a new one) has no saved key.
  await check({ baseUrl: 'http://127.0.0.1:10/v1', model: 'speech-model-typed', providerId: speechBox.id })
  await check({ baseUrl: 'http://127.0.0.1:10/v1', model: 'speech-model-typed', providerId: speechBox.id, apiKey: 'typed-key' })
  await check({ baseUrl: 'http://127.0.0.1:10/v1', model: 'speech-model-typed' })
  expect(sent).toStrictEqual([
    { url: `${speechBox.baseUrl.replace(/\/v1$/, '')}/v1/audio/transcriptions`, authorization: 'Bearer made-up-box-key' },
    { url: `${speechBox.baseUrl.replace(/\/v1$/, '')}/v1/audio/transcriptions`, authorization: 'Bearer typed-key' },
    { url: 'http://127.0.0.1:10/v1/audio/transcriptions', authorization: 'Bearer made-up-box-key' },
    { url: 'http://127.0.0.1:10/v1/audio/transcriptions', authorization: 'Bearer typed-key' },
    { url: 'http://127.0.0.1:10/v1/audio/transcriptions', authorization: undefined },
  ])
  // A name no server can know is refused before anything is sent.
  await expect(check({ baseUrl: speechBox.baseUrl, model: 'bad\u0007name' })).resolves.toStrictEqual({ result: 'unreachable' })
  expect(sent).toHaveLength(5)
})
