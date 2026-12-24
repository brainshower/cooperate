import fs from 'node:fs'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi, test } from 'vitest'
import { SEARCH_KEY_SET } from '../shared/ipc-channels'
import { SEARCH_PROVIDERS } from '../shared/search/providers'
import { recordedResponseFor } from '../shared/search/providers/fixtures'
import { allKeyHealth, keyHealth, observeKeyRequest, setKeyHealth } from './keyHealth'

// The speech, search and GitHub requests below run for real against a stubbed
// fetch; only their surroundings (windows, settings, key stores) are replaced.
const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}))
vi.mock('electron', () => ({
  ipcMain: { handle: (key: string, fn: (...args: unknown[]) => unknown) => state.handlers.set(key, fn) },
  app: { getVersion: () => 'test-version', on: vi.fn(), once: vi.fn() },
  BrowserWindow: { fromWebContents: () => ({}), getAllWindows: () => [] },
  systemPreferences: { getMediaAccessStatus: () => 'granted' },
}))
vi.mock('./logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('./windowRegistry', () => ({ broadcastToAll: vi.fn() }))
vi.mock('./store', () => ({ getSettingSync: () => null, setSettingsFromMain: vi.fn() }))
vi.mock('./serviceChoice', () => ({ reconcileConnectionChoices: vi.fn(async () => {}), adoptFirstSpeechService: vi.fn(async () => {}) }))
vi.mock('./workspaceManager', () => ({ getWorkspaceInfo: vi.fn() }))
vi.mock('./settingsFile', () => ({ getSetting: () => undefined }))
vi.mock('./voice/speechKeyStore', () => ({
  getSpeechKey: async () => 'made-up-deepgram', saveSpeechKey: async () => {}, clearSpeechKey: async () => {}, speechKeyState: async () => true,
}))
vi.mock('./voice/groqKey', () => ({
  readGroqCredential: async () => ({ key: 'made-up-groq', source: 'stored' }),
}))
vi.mock('../agent/main/authManager', () => ({ subscribeAuthChanges: () => () => {} }))
vi.mock('./search/searchKeyStore', () => ({
  getSearchKey: async () => 'made-up-search-key', saveSearchKey: async () => {},
  deleteSearchKey: async () => {}, hasSearchKey: async () => true,
}))

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
const settle = () => new Promise<void>(resolve => setImmediate(resolve))
const trustedEvent = () => {
  const frame = {}
  return { sender: { id: 1, mainFrame: frame, once: vi.fn() }, senderFrame: frame }
}

test('phase17 T-U-046 a rejected speech, search or GitHub request marks its key; replacement or a '
  + 'later success clears it; the mark is never written to disk', async () => {
  // Any write to disk during the test is recorded.
  const writes: string[] = []
  const record = (name: string) => (...args: unknown[]) => {
    writes.push(`${name} ${String(args[0])}`)
    return undefined as never
  }
  for (const name of ['writeFileSync', 'appendFileSync', 'renameSync', 'mkdirSync'] as const) {
    vi.spyOn(fs, name).mockImplementation(record(name))
  }
  for (const name of ['writeFile', 'appendFile', 'rename', 'mkdir'] as const) {
    vi.spyOn(fs.promises, name).mockImplementation(async (...args: unknown[]) => record(name)(...args))
  }

  // Speech: a Groq transcription the company rejects marks the saved key; a later one clears it.
  const { registerVoiceHandlers } = await import('./voice/voiceIpc')
  const { openGroq } = await import('./voice/groq')
  registerVoiceHandlers()
  const transcribe = async (status: number) => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ text: 'words' }), { status })))
    const stream = await openGroq({ key: 'made-up-groq', mimeType: 'audio/webm' })
    await stream.finalize().catch(() => {})
    await settle()
  }
  for (const status of [401, 403]) {
    await transcribe(status)
    expect(keyHealth('groq'), `groq ${status}`).toBe('needsAttention')
    await transcribe(200)
    expect(keyHealth('groq'), `groq ${status}`).toBe('ok')
  }
  // Replacing the Deepgram key clears its mark.
  setKeyHealth('deepgram', 'needsAttention')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
  await state.handlers.get('voice:keySet')!(trustedEvent(),
    { id: 'deepgram', key: 'made-up-deepgram-new', requestId: 'replace-deepgram' })
  expect(keyHealth('deepgram')).toBe('ok')

  // Search: a rejection through the status mapping marks only that provider; a later
  // search or a replaced key clears it.
  const { runSearch } = await import('./search/searchService')
  const { registerSearchKeyHandlers } = await import('./search/searchKeyIpc')
  registerSearchKeyHandlers()
  const search = (id: string, status: number) => runSearch({ query: 'q', provider: id }, {
    fetch: vi.fn(async () => ({ ok: status < 400, status,
      json: async () => recordedResponseFor(id).body }) as unknown as Response),
  } as never)
  for (const provider of SEARCH_PROVIDERS) {
    for (const status of [401, 403]) {
      await search(provider.id, status)
      expect(keyHealth(provider.id), `${provider.id} ${status}`).toBe('needsAttention')
      for (const other of SEARCH_PROVIDERS.filter(each => each.id !== provider.id)) {
        expect(keyHealth(other.id)).toBe('ok')
      }
      await search(provider.id, 200)
      expect(keyHealth(provider.id)).toBe('ok')
    }
    await search(provider.id, 401)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
    await state.handlers.get(SEARCH_KEY_SET)!({ sender: { id: 1 } },
      { id: provider.id, key: 'made-up-search-key-new', requestId: `replace-${provider.id}` })
    expect(keyHealth(provider.id)).toBe('ok')
  }

  // GitHub: a rejected token request marks the token.
  const { getRepoMeta } = await import('../skills/main/githubCrawl')
  for (const status of [401, 403]) {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('', { status }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 })))
    await getRepoMeta('owner/repo', 'made-up-token')
    expect(keyHealth('github'), `github ${status}`).toBe('needsAttention')
    setKeyHealth('github', 'ok')
  }

  // The marks are kept per key and method, in memory only.
  observeKeyRequest('brave', 401)
  expect(keyHealth('brave', 'oauth')).toBe('ok')
  expect(allKeyHealth()).toStrictEqual({ 'brave:api_key': 'needsAttention' })
  setKeyHealth('brave', 'ok')
  expect(allKeyHealth()).toStrictEqual({})
  expect(writes).toStrictEqual([])
  const source = readFileSync(path.resolve(__dirname, 'keyHealth.ts'), 'utf8')
  expect(source.match(/^import .*$/gm)).toStrictEqual([
    "import type { KeyCheckResult, ConnectionMethod } from '../shared/types'",
  ])
})
