// Test Plan: voice-interface §4.1.4
vi.mock('../serviceChoice', () => ({ reconcileConnectionChoices: async () => {}, adoptFirstSpeechService: async () => {} }))
import { afterEach, expect, vi, test } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
const config = vi.hoisted(() => ({ data: {} as Record<string, unknown> }))
const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>(), send: vi.fn(), deepgram: null as string | null }))
vi.mock('electron', () => ({
  ipcMain: { handle: (key: string, fn: (...args: unknown[]) => unknown) => ipc.handlers.set(key, fn) },
  app: { getVersion: () => 'test-version', on: vi.fn(), once: vi.fn() },
  BrowserWindow: { fromWebContents: () => ({}), getAllWindows: () => [{ webContents: { send: ipc.send, isDestroyed: () => false } }] },
  systemPreferences: { getMediaAccessStatus: () => 'granted', askForMediaAccess: async () => true },
  shell: { openExternal: vi.fn(async () => {}) },
}))
vi.mock('./speechKeyStore', () => ({ getSpeechKey: async () => ipc.deepgram, speechKeyState: async () => ipc.deepgram !== null,
  saveSpeechKey: async (key: string) => { ipc.deepgram = key }, clearSpeechKey: async () => { ipc.deepgram = null } }))
vi.mock('../../agent/main/authManager', () => ({ subscribeAuthChanges: () => () => {} }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: '/workspace' }) }))
// Workspaces here: a joined one's turns go to its server (joinedVoiceLog.test covers those).
vi.mock('../serve/joinedVoiceLog', () => ({ joinedVoiceLog: () => null }))
vi.mock('../settingsFile', () => ({ getSetting: () => true }))
vi.mock('./turnLog', () => ({ appendVoiceTurn: vi.fn(async () => {}) }))
vi.mock('./deepgram', () => ({ openDeepgram: async () => stream() }))
vi.mock('./groq', () => ({ openGroq: async () => stream() }))
const stream = () => ({ push: () => {}, dispose: () => {}, cancel: async () => ({ partial: 'partial words' }),
  finalize: async () => ({ transcript: 'words', service: 'groq', model: 'whisper-large-v3-turbo', audioMs: 1, finalizeMs: 1 }) })
vi.mock('../../agent/main/codingDir', () => ({ sharedAuthPath: () => '/auth.json' }))
vi.mock('../../agent/main/codingConfigLock', () => ({ readCodingConfigFile: async () => config.data }))
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); config.data = {} })
test('T-U-022 T-U-024 Voice reads only the Groq key saved in Connections; an environment key counts only in a live test run', async () => {
  const { readGroqCredential } = await import('./groqKey')
  vi.stubEnv('GROQ_API_KEY', 'environment-key')
  config.data = { groq: { type: 'api_key', key: 'stored-key' } }
  await expect(readGroqCredential()).resolves.toStrictEqual({ key: 'stored-key', source: 'stored' })
  // Environment only: Voice has no Groq key (Decision 8).
  config.data = {}
  await expect(readGroqCredential()).resolves.toStrictEqual({ key: null, source: 'missing' })
  // One live-test flag alone is not enough; both are.
  await expect(readGroqCredential({ CATE_LIVE_VOICE: '1', GROQ_API_KEY: 'environment-key' })).resolves.toStrictEqual({ key: null, source: 'missing' })
  await expect(readGroqCredential({ CATE_E2E: '1', GROQ_API_KEY: 'environment-key' })).resolves.toStrictEqual({ key: null, source: 'missing' })
  await expect(readGroqCredential({ CATE_E2E: '1', CATE_LIVE_VOICE: '1', GROQ_API_KEY: 'environment-key' })).resolves.toStrictEqual({ key: 'environment-key', source: 'env' })
  await expect(readGroqCredential({ CATE_E2E: '1', CATE_LIVE_VOICE: '1', GROQ_API_KEY: ' ' })).resolves.toStrictEqual({ key: null, source: 'missing' })
  // A saved key wins in a live run too.
  config.data = { groq: { type: 'api_key', key: 'stored-key' } }
  await expect(readGroqCredential({ CATE_E2E: '1', CATE_LIVE_VOICE: '1', GROQ_API_KEY: 'environment-key' })).resolves.toStrictEqual({ key: 'stored-key', source: 'stored' })
})
test('T-U-022 no voice IPC channel returns or broadcasts a key value (channel census)', async () => {
  const secrets = ['GROQ-STORED-SENTINEL', 'GROQ-ENV-SENTINEL', 'DEEPGRAM-SENTINEL']
  vi.stubEnv('GROQ_API_KEY', secrets[1]); config.data = { groq: { type: 'api_key', key: secrets[0] } }
  const channels = await import('../../shared/ipc-channels')
  const { registerVoiceHandlers } = await import('./voiceIpc')
  registerVoiceHandlers()
  const frame = {}
  const event = { sender: { id: 1, mainFrame: frame, once: () => {} }, senderFrame: frame }
  const session = (sessionId: string) => ({ sessionId })
  const row = { v: 1, at: new Date(0).toISOString(), mode: 'dictate', service: 'groq', sttModel: 'm', transcript: 't', context: null, timings: { audioMs: 1 }, outcome: 'inserted' }
  // Every handler, in an order that keeps each one on its success path.
  const script: [string, unknown][] = [
    [channels.VOICE_KEY_SET, { id: 'deepgram', key: secrets[2], requestId: 'census-saved' }], [channels.VOICE_KEY_STATUS, undefined],
    [channels.VOICE_DIAGNOSTICS, undefined], [channels.VOICE_MIC_ACCESS, undefined], [channels.VOICE_REQUEST_MIC_ACCESS, undefined], [channels.VOICE_OPEN_MIC_SETTINGS, undefined],
    [channels.VOICE_START, { sessionId: 'a', chain: [{ service: 'groq' }], mode: 'dictate' }], [channels.VOICE_AUDIO, { sessionId: 'a', chunk: new Uint8Array([1]) }],
    [channels.VOICE_PCM, { sessionId: 'a', frame: new Uint8Array([1, 0]) }],
    [channels.VOICE_FINALIZE, session('a')], [channels.VOICE_RETRY, session('a')], [channels.VOICE_LOG_TURN, { workspaceId: 'w', row }],
    [channels.VOICE_RELEASE, session('a')],
    [channels.VOICE_START, { sessionId: 'b', chain: [{ service: 'deepgram' }], mode: 'new' }], [channels.VOICE_HALT, session('b')], [channels.VOICE_CANCEL, session('b')],
    [channels.VOICE_KEY_CLEAR, { service: 'deepgram' }], [channels.VOICE_KEY_STATUS, undefined],
    [channels.VOICE_SPEECH_MODELS_REFRESH, undefined],
    [channels.VOICE_SPEECH_MODEL_CHECK, { baseUrl: 'http://127.0.0.1:9/v1', model: 'speech-model-small' }],
  ]
  expect([...new Set(script.map(([channel]) => channel))].sort()).toStrictEqual([...ipc.handlers.keys()].sort())
  const returned: unknown[] = []
  // The real key check runs: a rejected and an unreachable answer come back
  // first, then the accepted one the rest of the script relies on.
  for (const [status, result] of [[401, 'rejected'], [503, 'unreachable']] as const) {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status })))
    const answer = await ipc.handlers.get(channels.VOICE_KEY_SET)!(event,
      { id: 'deepgram', key: secrets[2], requestId: `census-${status}` })
    expect(answer).toStrictEqual({ result })
    expect(ipc.deepgram).toBeNull()
    returned.push(answer)
  }
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
  for (const [channel, value] of script) returned.push(await ipc.handlers.get(channel)!(event, value))
  config.data = {}
  returned.push(await ipc.handlers.get(channels.VOICE_KEY_STATUS)!(event))
  // The environment's Groq key is not Voice's (Decision 8).
  expect(returned.at(-1)).toStrictEqual({ deepgram: 'missing', groq: 'missing', endpoints: [] })
  expect(returned[2]).toStrictEqual({ result: 'saved' })
  expect(ipc.send).toHaveBeenCalled()
  const wire = JSON.stringify([returned, ipc.send.mock.calls])
  for (const secret of secrets) expect(wire).not.toContain(secret)
  // The preload bridge exposes these voice calls and no other: none reads a key.
  const preload = readFileSync(path.resolve(__dirname, '../../preload/index.ts'), 'utf8')
  const exposed = [...new Set([...preload.matchAll(/^\s*((?:on)?[vV]oice\w+)\s*[:(]/gm)].map((match) => match[1]))].sort()
  expect(exposed).toStrictEqual(['onVoiceDiagnosticsChanged', 'onVoiceEscape', 'onVoiceKeyStatusChanged', 'onVoiceSend', 'onVoiceWords', 'voiceAudio', 'voiceCancel', 'voiceDiagnostics', 'voiceFinalize', 'voiceGuestTarget', 'voiceHalt', 'voiceKeyClear',
    'voiceKeySet', 'voiceKeyStatus', 'voiceLogTurn', 'voiceMicAccess', 'voiceOpenMicSettings', 'voicePcm', 'voiceRelease', 'voiceRequestMicAccess', 'voiceRetry', 'voiceSpeechModelCheck', 'voiceSpeechModelsRefresh', 'voiceStart'])
})
