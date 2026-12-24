// Voice Models Test Plan T-U-022 (Plan §5 Phase 1): saving or clearing one speech key keeps the
// others. Deepgram's key, Groq's key (shared with AI models) and an endpoint's key live in three
// stores; each is written through its real code into a temporary profile. Made-up keys only.
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import fs from 'node:fs'

let userData = ''
vi.mock('electron', () => ({
  app: { getPath: () => userData, getVersion: () => '0.0.0-test', on: vi.fn(), once: vi.fn(), isPackaged: false },
  // A stand-in for the OS keychain: reversible, never the plain key on disk.
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`sealed:${value}`),
    decryptString: (value: Buffer) => value.toString().replace(/^sealed:/, ''),
  },
}))

import { clearSpeechKey, getSpeechKey, saveSpeechKey } from './speechKeyStore'
import { readGroqCredential } from './groqKey'
import { readSpeechEndpoints } from './speechEndpoints'
import { authManager } from '../../agent/main/authManager'
import { saveCustomOpenAIProvider } from '../../agent/main/customModels'
import { makeTestTemp } from '../../test/testTempFolder'

beforeEach(() => { userData = makeTestTemp('speech-keys-'); vi.stubEnv('GROQ_API_KEY', '') })
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(userData, { recursive: true, force: true }) })

const endpoint = (apiKey: string) => saveCustomOpenAIProvider({ id: 'custom-openai-speech-box', name: 'Speech box',
  baseUrl: 'http://127.0.0.1:9/v1', apiKey, models: [], speechModels: ['speech-model-small'] })
async function keys() {
  return { deepgram: await getSpeechKey(), groq: (await readGroqCredential()).key, endpoint: (await readSpeechEndpoints())[0]?.key ?? null }
}

test('T-U-022 saving or clearing one speech key keeps the other two', async () => {
  await saveSpeechKey('fake-deepgram-key')
  await authManager.saveApiKey('groq', 'fake-groq-key')
  await endpoint('fake-endpoint-key')
  await expect(keys()).resolves.toStrictEqual({ deepgram: 'fake-deepgram-key', groq: 'fake-groq-key', endpoint: 'fake-endpoint-key' })

  await clearSpeechKey()
  await expect(keys()).resolves.toStrictEqual({ deepgram: null, groq: 'fake-groq-key', endpoint: 'fake-endpoint-key' })

  await saveSpeechKey('fake-deepgram-key-2')
  await endpoint('fake-endpoint-key-2')
  await expect(keys()).resolves.toStrictEqual({ deepgram: 'fake-deepgram-key-2', groq: 'fake-groq-key', endpoint: 'fake-endpoint-key-2' })

  await authManager.deleteProvider('groq')
  await expect(keys()).resolves.toStrictEqual({ deepgram: 'fake-deepgram-key-2', groq: null, endpoint: 'fake-endpoint-key-2' })

  // Clearing the endpoint's key (a keyless server) leaves Deepgram's alone.
  await endpoint('')
  await expect(keys()).resolves.toStrictEqual({ deepgram: 'fake-deepgram-key-2', groq: null, endpoint: null })
})
