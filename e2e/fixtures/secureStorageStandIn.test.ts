// The secure-storage stand-in every test and app-driver copy loads (Remote Works Like Local
// INV-08, Gaps GAP-035): it keeps and reads its own secrets, never plain text on disk, and
// can't read a real keychain's ciphertext copied into a profile.
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { installSecureStorageStandIn, SECURE_STORAGE_STAND_IN_PREFIX } = require('./secure-storage-stand-in.cjs') as {
  installSecureStorageStandIn(storage: Record<string, unknown>): void
  SECURE_STORAGE_STAND_IN_PREFIX: string
}

interface Storage {
  isEncryptionAvailable(): boolean
  getSelectedStorageBackend(): string
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

function standIn(): Storage {
  const keychain = (): never => { throw new Error('the system keychain was asked') }
  const storage = { isEncryptionAvailable: keychain, getSelectedStorageBackend: keychain, encryptString: keychain, decryptString: keychain }
  installSecureStorageStandIn(storage)
  return storage as unknown as Storage
}

describe('the secure-storage stand-in of a test or app-driver copy', () => {
  it('replaces every keychain call: available, not plain text, and reads back what it kept', () => {
    const storage = standIn()
    expect(storage.isEncryptionAvailable()).toBe(true)
    expect(storage.getSelectedStorageBackend()).not.toBe('basic_text')
    const sealed = storage.encryptString('correct horse ✓')
    expect(sealed.toString('utf8').startsWith(SECURE_STORAGE_STAND_IN_PREFIX)).toBe(true)
    expect(sealed.toString('utf8')).not.toContain('correct horse')
    expect(storage.decryptString(sealed)).toBe('correct horse ✓')
  })

  it('can\'t read a secret it didn\'t keep (a real keychain\'s ciphertext copied into a profile)', () => {
    expect(() => standIn().decryptString(Buffer.from('v10\u0001\u0002real-keychain-bytes'))).toThrow()
  })
})
