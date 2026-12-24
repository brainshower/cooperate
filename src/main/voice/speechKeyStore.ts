import { englishT } from '../../shared/i18n'
import { app, safeStorage } from 'electron'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { writeJsonAtomic } from '../writeJsonAtomic'

const keyPath = () => path.join(app.getPath('userData'), 'speech-api-keys.json')

/** Main-only reader. Neither ciphertext nor key material is logged. */
export async function getSpeechKey(): Promise<string | null> {
  try {
    const data = JSON.parse(await fsp.readFile(keyPath(), 'utf8'))
    if (typeof data.deepgram !== 'string') return null
    return safeStorage.decryptString(Buffer.from(data.deepgram, 'base64')) || null
  } catch {
    return null
  }
}

/** Whether a Deepgram key is saved; null when the file can't be read right now. The key itself isn't
 *  read: the OS keychain may ask the user first, and that holds the whole app until they answer. */
export async function speechKeyState(): Promise<boolean | null> {
  let data: { deepgram?: unknown }
  try {
    data = JSON.parse(await fsp.readFile(keyPath(), 'utf8'))
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'ENOENT' ? false : null
  }
  return typeof data?.deepgram === 'string' && !!data.deepgram
}

export async function saveSpeechKey(key: string): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error(englishT('voice:speechKeyStore.secureStorageUnavailable'))
  }
  await writeJsonAtomic(keyPath(), {
    deepgram: safeStorage.encryptString(key).toString('base64'),
  }, { mode: 0o600 })
}

export async function clearSpeechKey(): Promise<void> {
  await writeJsonAtomic(keyPath(), {}, { mode: 0o600 })
}
