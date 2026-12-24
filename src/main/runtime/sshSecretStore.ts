// =============================================================================
// SSH secret store — passphrases for runtime server connections, encrypted at
// rest via Electron safeStorage. Mirrors the authManager pattern (userData JSON,
// atomic temp+rename, 0600). Key file PATHS are not secret and stored in
// plaintext; only the passphrase is encrypted.
//
// A server's sign-in is kept once, in its record (`server-records.json`,
// serverRecords.ts; Remote Works Like Local REQ-011): every saved workspace on
// that server reads it through its runtime id. The older per-runtime-id file
// (`runtime-ssh-secrets.json`) is read once on the first day, and after that
// only for a runtime id no record holds.
// =============================================================================

import { app, safeStorage } from 'electron'
import fsp from 'fs/promises'
import path from 'path'
import log from '../logger'
import { firstDayDone } from '../firstDayMark'
import { MessageError } from '../../shared/i18n/messageError'
import { writeJsonAtomic } from '../writeJsonAtomic'
import { isPlainObject } from '../jsonUtils'
import {
  attachRuntime, convertFirstDay, EMPTY_SERVER_RECORDS, forgetRecord, hasSignIn, keepSignedInServer, learnIdentity, matchRecord, normalizeServerRecords, recordForRuntime,
  type RecordTarget, type SavedServerWorkspace, type ServerRecord, type ServerRecordsFile, type StoredSignIn,
} from './serverRecords'
import { computerKeyPaths, readComputerKey } from './computerKey'
import type { HostKey } from './serverSignIn'
import type { ServerSystem } from '../../shared/serverSignIn'

export interface SshSecret {
  passphrase?: string
  keyPath?: string
  useAgent?: boolean
  /** The key is this computer's (REQ-017): it alone may sign in (GAP-004). Never stored. */
  computerKey?: boolean
}

type OnDisk = Record<string, { passphrase?: string; keyPath?: string; useAgent?: boolean }>

function secretsPath(): string {
  return path.join(app.getPath('userData'), 'runtime-ssh-secrets.json')
}

async function readRaw(): Promise<OnDisk> {
  try {
    const raw = await fsp.readFile(secretsPath(), 'utf-8')
    const parsed = JSON.parse(raw)
    if (isPlainObject(parsed)) return parsed as OnDisk
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      log.warn('[sshSecretStore] read failed: %O', err)
    }
  }
  return {}
}

async function writeRaw(data: OnDisk): Promise<void> {
  await writeJsonAtomic(secretsPath(), data, { mode: 0o600 })
}

/** A secret as it is kept: the passphrase encrypted. */
function stored(secret: SshSecret): StoredSignIn {
  const entry: StoredSignIn = {}
  if (secret.passphrase) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new MessageError({ key: 'workspace:runtime.errors.sshKey.secureStorageUnavailable' }, 'secure-storage-unavailable')
    }
    entry.passphrase = safeStorage.encryptString(secret.passphrase).toString('base64')
  }
  if (secret.keyPath) entry.keyPath = secret.keyPath
  if (secret.useAgent !== undefined) entry.useAgent = secret.useAgent
  return entry
}

function opened(entry: StoredSignIn, label: string): SshSecret {
  const out: SshSecret = { keyPath: entry.keyPath, useAgent: entry.useAgent }
  if (entry.passphrase) {
    try {
      out.passphrase = safeStorage.decryptString(Buffer.from(entry.passphrase, 'base64'))
    } catch (err) {
      log.warn('[sshSecretStore] failed to decrypt passphrase for %s: %O', label, err)
    }
  }
  return out
}

/** Save a sign-in: into its server's record when a record holds the runtime id,
 *  else (a runtime id no record holds yet) by runtime id as before. */
export async function saveSshSecret(runtimeId: string, secret: SshSecret): Promise<void> {
  const entry = stored(secret)
  const saved = await changeRecords(file => {
    const record = recordForRuntime(file, runtimeId)
    if (!record) return null
    return { ...file, records: file.records.map(other => other === record ? { ...record, signIn: entry } : other) }
  })
  if (saved) return
  const data = await readRaw()
  data[runtimeId] = entry
  await writeRaw(data)
}

/** A record's sign-in, opened: this computer's key (REQ-017 AC5) or what it saved. */
async function openedSignIn(record: ServerRecord): Promise<SshSecret> {
  if (!record.signIn.computerKey) return opened(record.signIn, record.id)
  const dataDir = app.getPath('userData')
  const key = await readComputerKey({ dataDir, safeStorage })
  // A deleted key reads as missing: the connection stops there, and the next sign-in makes it again.
  return key ? { keyPath: key.keyPath, passphrase: key.passphrase, useAgent: false, computerKey: true } : { keyPath: computerKeyPaths(dataDir).key, useAgent: false, computerKey: true }
}

/** The sign-in for a runtime id: its server's record's, else one saved by runtime id. */
export async function getSshSecret(runtimeId: string): Promise<SshSecret | null> {
  const record = recordForRuntime(await readRecords(), runtimeId)
  // A record with no sign-in yet (made by a connect before the first day's
  // conversion ran) leaves the one saved by runtime id in use.
  if (record && hasSignIn(record.signIn)) return openedSignIn(record)
  const data = await readRaw()
  const entry = data[runtimeId]
  if (!entry) return null
  return opened(entry, runtimeId)
}

export async function deleteSshSecret(runtimeId: string): Promise<void> {
  const data = await readRaw()
  if (runtimeId in data) {
    delete data[runtimeId]
    await writeRaw(data)
  }
}

// -----------------------------------------------------------------------------
// Server records (REQ-011): `server-records.json`, 0600, one per server.
// -----------------------------------------------------------------------------

function recordsPath(): string {
  return path.join(app.getPath('userData'), 'server-records.json')
}

async function readRecords(): Promise<ServerRecordsFile> {
  try {
    return normalizeServerRecords(JSON.parse(await fsp.readFile(recordsPath(), 'utf-8')))
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') log.warn('[sshSecretStore] server records unreadable: %O', err)
    return { ...EMPTY_SERVER_RECORDS, records: [] }
  }
}

/** One change at a time, so two connects never write over each other. */
let recordsQueue: Promise<unknown> = Promise.resolve()

/** Apply `change` to the records and write them; null leaves them as they are.
 *  Resolves to whether they were written. */
function changeRecords(change: (file: ServerRecordsFile) => ServerRecordsFile | null): Promise<boolean> {
  const run = recordsQueue.then(async () => {
    const next = change(await readRecords())
    if (!next) return false
    await writeJsonAtomic(recordsPath(), next, { mode: 0o600 })
    return true
  })
  recordsQueue = run.catch(() => {})
  return run
}

/** What a server workspace's connection says about its server. */
export type ServerRecordTarget = RecordTarget

/**
 * Point a server workspace's runtime id at its server's record, made if none
 * (REQ-011 AC2, AC3), and keep `secret` as the server's sign-in when given (its
 * blank fields keep what the record had). Every later folder, address, list or
 * folder ask on that server signs in the same way, asking nothing (AC1).
 */
export async function attachServerRuntime(runtimeId: string, target: ServerRecordTarget, secret?: SshSecret): Promise<void> {
  const entry = secret ? stored(secret) : undefined
  await changeRecords(file => {
    const next = attachRuntime(file, runtimeId, target, entry)
    return JSON.stringify(next) === JSON.stringify(file) ? null : next
  })
}

/**
 * A join or a server session learned the server's identity (its hello): the record
 * it went through keeps it, and a record of the same account that knew that server
 * by another address becomes one with it (learnIdentity). Resolves to the record's
 * id afterwards when it changed (it learned, or became one with another), else null.
 */
export async function recordServerIdentity(where: { runtimeId: string } | { id: string }, serverId: string): Promise<string | null> {
  let learned: string | null = null
  await changeRecords(file => {
    const next = learnIdentity(file, where, serverId)
    if (next === file) return null
    // One record of that account knows the server now: the one it learned in, or became one with.
    const user = ('runtimeId' in where ? recordForRuntime(file, where.runtimeId) : file.records.find(record => record.id === where.id))?.user
    learned = next.records.find(record => record.user === user && record.serverId === serverId)?.id ?? null
    return next
  })
  return learned
}

/** Keep a server a sign-in just set up, signing in with this computer's key (REQ-017 AC4); its record id. */
export async function saveSignedInServer(target: ServerRecordTarget, info: { hostKeys?: HostKey[]; system?: ServerSystem }): Promise<string> {
  let id = ''
  await changeRecords(file => {
    const kept = keepSignedInServer(file, target, info)
    id = kept.id
    return kept.file
  })
  return id
}

/** A server's record by its id (Forget), or by what a connect form says (its known system). */
export async function serverRecordById(id: string): Promise<ServerRecord | undefined> {
  return (await readRecords()).records.find(record => record.id === id)
}

/** Every saved server, its sign-in left out (the chooser's server groups). */
export async function listServerRecords(): Promise<Array<Omit<ServerRecord, 'signIn'>>> {
  return (await readRecords()).records.map(({ signIn: _signIn, ...record }) => record)
}

export async function serverRecordForTarget(target: ServerRecordTarget): Promise<ServerRecord | undefined> {
  return matchRecord(await readRecords(), target)
}

/** The sign-in of a record, opened (its passphrase in memory only). */
export async function recordSignIn(record: ServerRecord): Promise<SshSecret> {
  return openedSignIn(record)
}

/** The record a runtime id belongs to, its passphrase left out; null when none. */
export async function serverRecordFor(runtimeId: string): Promise<Omit<ServerRecord, 'signIn'> & { signIn: Omit<StoredSignIn, 'passphrase'> & { passphrase: boolean } } | null> {
  const record = recordForRuntime(await readRecords(), runtimeId)
  if (!record) return null
  return { ...record, signIn: { ...(record.signIn.keyPath ? { keyPath: record.signIn.keyPath } : {}), ...(record.signIn.useAgent !== undefined ? { useAgent: record.signIn.useAgent } : {}), ...(record.signIn.computerKey ? { computerKey: true } : {}), passphrase: !!record.signIn.passphrase } }
}

/**
 * The first day (REQ-011 AC5): the saved server workspaces of
 * `remote-workspaces.json` and their per-runtime-id sign-ins become one record
 * per server, once. Their runtime ids, and so their saved locators, don't change.
 * Once is the records file's own mark, and the first day's (`firstDayMark.ts`): a
 * records file set aside after the first day starts empty and never reads the old,
 * stale list again. The day's mark is read when this is called, before the first
 * day's seed (which starts first) can write it.
 */
export async function convertServerRecordsOnce(savedOrRead: SavedServerWorkspace[] | (() => SavedServerWorkspace[])): Promise<void> {
  const firstDayOver = firstDayDone()
  const secrets = await readRaw()
  await changeRecords(file => {
    if (file.converted) return null
    if (firstDayOver) {
      log.info('[sshSecretStore] the first day is over: the server records start empty, the saved workspaces aren\'t read')
      return { ...file, converted: true }
    }
    // The saved workspaces are read only now, on the first day (Spec §7.5).
    const saved = typeof savedOrRead === 'function' ? savedOrRead() : savedOrRead
    const { file: next, differing } = convertFirstDay(file, saved, secrets)
    if (differing.length) log.warn('[sshSecretStore] %d saved workspace(s) of one server had another sign-in; the server\'s first one is kept', differing.length)
    log.info('[sshSecretStore] one record per server: %d record(s) from %d saved workspace(s)', next.records.length, saved.length)
    return next
  })
}

/**
 * Forget a server on this computer (REQ-011 AC6): its record goes, with any
 * sign-in saved by its runtime ids. Resolves to those runtime ids; the caller
 * takes its workspaces out of the history and the sessions (REQ-018 AC2), the
 * saved layouts with them. (Taking this computer's key off the server is
 * Forget's other half, REQ-018.)
 */
export async function forgetServerRecord(id: string): Promise<string[]> {
  let runtimeIds: string[] = []
  await changeRecords(file => {
    const forgotten = forgetRecord(file, id)
    runtimeIds = forgotten.runtimeIds
    return runtimeIds.length || forgotten.file.records.length !== file.records.length ? forgotten.file : null
  })
  if (runtimeIds.length) {
    const data = await readRaw()
    const before = Object.keys(data).length
    for (const runtimeId of runtimeIds) delete data[runtimeId]
    if (Object.keys(data).length !== before) await writeRaw(data)
  }
  return runtimeIds
}
