// Search API key store — Test Plan §3.5 (T-U-049, T-U-050, T-U-051; REQ-012).
//
// safeStorage and app are mocked; the filesystem is real (a temp userData), so
// the case that the key never lands in plaintext is checked against actual bytes.

import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import { readFileSync, rmSync, existsSync } from 'node:fs'
import path from 'node:path'
import { makeTestTemp } from '../../test/testTempFolder'

let userData = ''
let encryptionAvailable = true

vi.mock('electron', () => ({
  app: { getPath: (_name: string) => userData },
  safeStorage: {
    isEncryptionAvailable: () => encryptionAvailable,
    // Stand-in for the OS keychain: reversible, and NOT the plaintext, which is
    // all the store's contract depends on.
    encryptString: (value: string) => Buffer.from(`enc:${value}`.split('').reverse().join('')),
    decryptString: (buf: Buffer) => {
      const text = buf.toString().split('').reverse().join('')
      if (!text.startsWith('enc:')) throw new Error('not encrypted by this keychain')
      return text.slice(4)
    },
  },
}))

const KEY = 'fc-live-SUPERSECRET-0123456789'

async function store() {
  return import('./searchKeyStore')
}

beforeEach(() => {
  userData = makeTestTemp('search-keys-')
  encryptionAvailable = true
  vi.resetModules()
})

afterEach(() => {
  rmSync(userData, { recursive: true, force: true })
})

const keyFile = (): string => path.join(userData, 'search-api-keys.json')

describe('REQ-012 key storage', () => {
  it('T-U-049 the key round-trips through safeStorage encrypt/decrypt', async () => {
    const { saveSearchKey, getSearchKey, hasSearchKey, deleteSearchKey } = await store()

    await expect(getSearchKey('p1')).resolves.toBeNull()
    await expect(hasSearchKey('p1')).resolves.toBe(false)

    await saveSearchKey('p1', KEY)
    await expect(getSearchKey('p1')).resolves.toBe(KEY)
    await expect(hasSearchKey('p1')).resolves.toBe(true)

    // Per provider, not one global key.
    await saveSearchKey('p2', 'a-different-key')
    await expect(getSearchKey('p1')).resolves.toBe(KEY)
    await expect(getSearchKey('p2')).resolves.toBe('a-different-key')

    await deleteSearchKey('p1')
    await expect(getSearchKey('p1')).resolves.toBeNull()
    await expect(getSearchKey('p2')).resolves.toBe('a-different-key')
  })

  it('T-U-049 what lands on disk is ciphertext, base64, never the key', async () => {
    const { saveSearchKey } = await store()
    await saveSearchKey('p1', KEY)

    const onDisk = readFileSync(keyFile(), 'utf-8')
    expect(onDisk).not.toContain(KEY)
    // Positive control: the file really does hold this provider's entry, so the
    // assertion above is not passing on an empty file.
    expect(onDisk).toContain('p1')
    const stored = JSON.parse(onDisk).p1 as string
    expect(Buffer.from(stored, 'base64').toString('base64')).toBe(stored)
  })

  it('T-U-050 the key is absent from settings.json after being set', async () => {
    const { writeFileSync } = await import('node:fs')
    const settings = path.join(userData, 'settings.json')
    // A real settings file, as an installed app has, so this is a before/after
    // comparison rather than an assertion that nothing exists.
    const before = JSON.stringify({ cliSearchEnabled: true, searchProvider: 'p1' }, null, 2)
    writeFileSync(settings, before)

    const { saveSearchKey } = await store()
    await saveSearchKey('p1', KEY)

    expect(readFileSync(settings, 'utf-8'), 'settings.json must be untouched').toBe(before)
    expect(readFileSync(settings, 'utf-8')).not.toContain(KEY)
    // Positive control: the key WAS stored — just somewhere else.
    expect(existsSync(keyFile())).toBe(true)
    expect(readFileSync(keyFile(), 'utf-8')).not.toContain(KEY)
  })

  it('T-U-051 no secure storage surfaces an error, with no plaintext fallback', async () => {
    encryptionAvailable = false
    const { saveSearchKey, getSearchKey } = await store()

    await expect(saveSearchKey('p1', KEY)).rejects.toThrow(/secure storage is unavailable/i)
    // The load-bearing half: nothing was written at all, in any form.
    expect(existsSync(keyFile())).toBe(false)
    await expect(getSearchKey('p1')).resolves.toBeNull()
  })

  it('T-U-051 an undecryptable entry reads as absent rather than as garbage', async () => {
    const { getSearchKey, hasSearchKey } = await store()
    const { writeFileSync } = await import('node:fs')
    writeFileSync(keyFile(), JSON.stringify({ p1: Buffer.from('junk').toString('base64') }))

    await expect(getSearchKey('p1')).resolves.toBeNull()
    await expect(hasSearchKey('p1')).resolves.toBe(false)
  })
})

test('phase17 key state: missing is "no key", an unreadable file is "unknown", and the keychain is never asked', async () => {
  const { saveSearchKey, searchKeyState } = await store()
  const { writeFileSync } = await import('node:fs')
  await expect(searchKeyState('p1')).resolves.toBe(false)
  await saveSearchKey('p1', KEY)
  await expect(searchKeyState('p1')).resolves.toBe(true)
  await expect(searchKeyState('p2')).resolves.toBe(false)
  writeFileSync(keyFile(), JSON.stringify({ p1: Buffer.from('not-from-this-keychain').toString('base64') }))
  const { safeStorage } = await import('electron')
  const decrypt = vi.spyOn(safeStorage, 'decryptString')
  await expect(searchKeyState('p1')).resolves.toBe(true)
  expect(decrypt).not.toHaveBeenCalled()
  writeFileSync(keyFile(), '{ not json')
  await expect(searchKeyState('p1')).resolves.toBeNull()
})
