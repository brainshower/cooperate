// Test Plan: voice-interface §4.1.4
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { mkdtempSync, readFileSync, statSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
let dir = ''
let available = true
vi.mock('electron', () => ({
  app: { getPath: () => dir },
  safeStorage: {
    isEncryptionAvailable: () => available,
    encryptString: (s: string) => Buffer.from(s.split('').reverse().join('')),
    decryptString: (b: Buffer) => b.toString().split('').reverse().join(''),
  },
}))
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'voice-key-')); available = true })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
test('T-U-020 stores only OS ciphertext with mode 0600 and clears the key', async () => {
  const store = await import('./speechKeyStore')
  await store.saveSpeechKey('a-secret-deepgram-key')
  const file = path.join(dir, 'speech-api-keys.json')
  expect(readFileSync(file, 'utf8')).not.toContain('a-secret-deepgram-key')
  expect(statSync(file).mode & 0o777).toBe(0o600)
  await expect(store.getSpeechKey()).resolves.toBe('a-secret-deepgram-key')
  await store.clearSpeechKey()
  await expect(store.getSpeechKey()).resolves.toBeNull()
})
test('T-U-020 refuses to store plaintext when secure storage is unavailable', async () => {
  available = false
  const store = await import('./speechKeyStore')
  await expect(store.saveSpeechKey('secret')).rejects.toThrow('OS secure storage is unavailable')
  expect(existsSync(path.join(dir, 'speech-api-keys.json'))).toBe(false)
})
test('phase17 key state: missing file is "no key", an unreadable file is "unknown", and the keychain is never asked', async () => {
  const store = await import('./speechKeyStore')
  const file = path.join(dir, 'speech-api-keys.json')
  await expect(store.speechKeyState()).resolves.toBe(false)
  await store.saveSpeechKey('a-secret-deepgram-key')
  await expect(store.speechKeyState()).resolves.toBe(true)
  writeFileSync(file, '{ not json')
  await expect(store.speechKeyState()).resolves.toBeNull()
  const { safeStorage } = await import('electron')
  const decrypt = vi.spyOn(safeStorage, 'decryptString').mockImplementation(() => { throw new Error('keychain locked') })
  await store.saveSpeechKey('a-secret-deepgram-key')
  await expect(store.speechKeyState()).resolves.toBe(true)
  expect(decrypt).not.toHaveBeenCalled()
  decrypt.mockRestore()
  await store.clearSpeechKey()
  await expect(store.speechKeyState()).resolves.toBe(false)
})
