// =============================================================================
// Search API key store — one key per provider, encrypted at rest via Electron
// safeStorage (REQ-012). Follows src/main/runtime/sshSecretStore.ts:48-66
// exactly: encryptString → base64 into a 0600 userData JSON, never settings.json.
//
// Nothing here ever logs, returns, or formats a key: the only reader is the
// main-process search service, and the renderer can ask whether a key exists but
// never what it is (REQ-013).
// =============================================================================

import { app, safeStorage } from 'electron'
import fsp from 'fs/promises'
import path from 'path'
import log from '../logger'
import { writeJsonAtomic } from '../writeJsonAtomic'
import { isPlainObject } from '../jsonUtils'
import { MessageError } from '../../shared/i18n/messageError'
import { KeyedLock } from '../keyedLock'

const mutations = new KeyedLock()

/** providerId → base64 of safeStorage.encryptString(key). */
type OnDisk = Record<string, string>

function keysPath(): string {
  return path.join(app.getPath('userData'), 'search-api-keys.json')
}

async function readRaw(): Promise<OnDisk> {
  try {
    const raw = await fsp.readFile(keysPath(), 'utf-8')
    const parsed = JSON.parse(raw)
    if (isPlainObject(parsed)) return parsed as OnDisk
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      log.warn('[searchKeyStore] read failed: %O', err)
    }
  }
  return {}
}

/** Store (or replace) a provider's key. Throws when the OS has no secure
 *  storage rather than writing plaintext — REQ-012's explicit no-fallback rule. */
/** The code on the error `saveSearchKey` throws when the OS cannot encrypt. */
export const SEARCH_KEY_UNAVAILABLE = 'unavailable'

export async function saveSearchKey(providerId: string, key: string): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new MessageError({ key: 'settings:connections.search.apiKey.errors.unavailable' }, SEARCH_KEY_UNAVAILABLE)
  }
  await mutations.run('keys',async () => {
    const data = await readRaw()
    data[providerId] = safeStorage.encryptString(key).toString('base64')
    await writeJsonAtomic(keysPath(), data, { mode: 0o600 })
  })
}

/** The decrypted key, or null when none is stored or it cannot be decrypted. */
export async function getSearchKey(providerId: string): Promise<string | null> {
  const entry = (await readRaw())[providerId]
  if (typeof entry !== 'string' || !entry) return null
  try {
    return safeStorage.decryptString(Buffer.from(entry, 'base64')) || null
  } catch (err) {
    // Deliberately logs the provider, never the ciphertext.
    log.warn('[searchKeyStore] failed to decrypt the key for %s: %O', providerId, err)
    return null
  }
}

/** Whether a key is stored; null when the file can't be read right now. The key itself isn't read:
 *  the OS keychain may ask the user first, and that holds the whole app until they answer. */
export async function searchKeyState(providerId: string): Promise<boolean | null> {
  let data: unknown
  try {
    data = JSON.parse(await fsp.readFile(keysPath(), 'utf-8'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return false
    return null
  }
  if (!isPlainObject(data)) return null
  const entry = (data as OnDisk)[providerId]
  return typeof entry === 'string' && !!entry
}

/** Whether a usable key is stored — what Settings shows, without the key itself. */
export async function hasSearchKey(providerId: string): Promise<boolean> {
  return (await getSearchKey(providerId)) !== null
}

export async function deleteSearchKey(providerId: string): Promise<void> {
  await mutations.run('keys',async () => {
    const data = await readRaw()
    if (providerId in data) {
      delete data[providerId]
      await writeJsonAtomic(keysPath(), data, { mode: 0o600 })
    }
  })
}
