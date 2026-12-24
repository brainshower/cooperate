import { englishT } from '../../shared/i18n'
import { app, safeStorage } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import { MessageError } from '../../shared/i18n/messageError'
import { isPlainObject } from '../jsonUtils'
import { KeyedLock } from '../keyedLock'
import { writeJsonAtomic } from '../writeJsonAtomic'
import { OAUTH_SESSION, oauthSecrets, readOAuthSession } from './oauth'

type EncryptedSecrets = Record<string, Record<string, string>>

export function createToolSecrets(dir?: string) {
  const mutations = new KeyedLock()
  const redactionListeners = new Set<(values: readonly string[]) => void>()
  const file = () => path.join(dir ?? app.getPath('userData'), 'external-tools-secrets.json')

  async function read(): Promise<EncryptedSecrets> {
    let raw: string
    try {
      raw = await fs.readFile(file(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw error
    }
    const parsed: unknown = JSON.parse(raw)
    if (!isPlainObject(parsed)) throw new Error(englishT('externalTools:toolSecrets.invalidEncryptedFile'))
    return Object.fromEntries(Object.entries(parsed).flatMap(([id, fields]) => isPlainObject(fields)
      ? [[id, Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))]]
      : []))
  }

  function decrypt(value: string | undefined): string | null {
    if (!value) return null
    try {
      return safeStorage.decryptString(Buffer.from(value, 'base64')) || null
    } catch {
      return null
    }
  }

  function redactionValues(records: EncryptedSecrets): string[] {
    const values = new Set<string>()
    for (const fields of Object.values(records)) {
      for (const [field, value] of Object.entries(fields)) {
        const secret = decrypt(value)
        if (secret === null) continue
        values.add(secret)
        if (field === OAUTH_SESSION) {
          for (const token of oauthSecrets(readOAuthSession(secret))) values.add(token)
        }
      }
    }
    return [...values]
  }

  async function fields(id: string): Promise<Record<string, string>> {
    try {
      const current = await read()
      return Object.hasOwn(current, id) ? current[id] : {}
    } catch {
      return {}
    }
  }

  async function update(change: (current: EncryptedSecrets) => EncryptedSecrets): Promise<void> {
    try {
      await mutations.run('file', async () => {
        const current = await read()
        const next = change(current)
        if (next === current) return
        await writeJsonAtomic(file(), next, { mode: 0o600 })
        if (redactionListeners.size > 0) {
          const values = redactionValues(next)
          for (const listener of redactionListeners) listener(values)
        }
      })
    } catch (error) {
      throw new MessageError({ key: 'externalTools:errors.secretWrite' }, undefined, error)
    }
  }

  async function encrypt(fields: Record<string, string>) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new MessageError({ key: 'externalTools:errors.encryptionUnavailable' })
    }
    try {
      return Object.fromEntries(Object.entries(fields).map(([field, value]) =>
        [field, safeStorage.encryptString(value).toString('base64')]))
    } catch (error) {
      throw new MessageError({ key: 'externalTools:errors.encryptionUnavailable' }, undefined, error)
    }
  }

  async function setMany(id: string, fields: Record<string, string>) {
    const encrypted = await encrypt(fields)
    await update(current => ({
      ...current,
      [id]: { ...(Object.hasOwn(current, id) ? current[id] : {}), ...encrypted },
    }))
  }

  return {
    async observeRedactionValues(listener: (values: readonly string[]) => void): Promise<() => void> {
      await mutations.run('file', async () => {
        listener(redactionValues(await read().catch(() => ({}))))
        redactionListeners.add(listener)
      })
      return () => { redactionListeners.delete(listener) }
    },
    setMany,
    async addMany(records: Record<string, Record<string, string>>) {
      const encrypted = await Promise.all(Object.entries(records).map(async ([id, fields]) => [id, await encrypt(fields)] as const))
      if (encrypted.length) await update(current => ({ ...current, ...Object.fromEntries(encrypted) }))
    },
    async removeMany(ids: string[]) {
      await update(current => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.includes(id))))
    },
    async get(id: string, field: string) {
      const current = await fields(id)
      return Object.hasOwn(current, field) ? decrypt(current[field]) : null
    },
    async values(id: string) {
      const current = await fields(id)
      return Object.fromEntries(Object.entries(current).flatMap(([field, value]) => {
        const plaintext = decrypt(value)
        return plaintext === null ? [] : [[field, plaintext]]
      }))
    },
    async status(id: string) {
      return Object.fromEntries(Object.entries(await fields(id))
        .map(([field, value]) => [field, { stored: decrypt(value) !== null }]))
    },
    set: (id: string, field: string, value: string) => setMany(id, { [field]: value }),
    async clear(id: string, field: string) {
      await update(current => {
        if (!Object.hasOwn(current, id) || !Object.hasOwn(current[id], field)) return current
        const { [field]: _removed, ...remaining } = current[id]
        return { ...current, [id]: remaining }
      })
    },
    async remove(id: string) {
      await update(current => {
        if (!Object.hasOwn(current, id)) return current
        const { [id]: _removed, ...remaining } = current
        return remaining
      })
    },
  }
}

export type ToolSecrets = ReturnType<typeof createToolSecrets>
