// =============================================================================
// One record per server on this computer (Remote Works Like Local REQ-011; Spec
// §7.3, §7.5). A server is one thing here: its addresses, the account signed in
// with, the server's identity, and how this computer signs in to it (a key file,
// the agent, a key's passphrase). Every workspace saved on that server points at
// the one record through its runtime id, so a second folder, a second address,
// the server's list and its folders need no further question (AC1–AC4).
//
// Runtime ids and saved `cate-runtime://<runtimeId>/…` locators stay one per
// folder (runtime.ts `mintRuntimeId`); each id belongs to exactly one record.
// A record is keyed by the server's identity and the account
// (`<user>@<serverId>`), or before the first hello by `<user>@<host>:<port>`;
// when a hello names the identity, records of the same account on that server
// become one. Different account names are different sign-ins: two records.
//
// First day (AC5): the per-folder entries of `remote-workspaces.json` and their
// saved sign-ins (`runtime-ssh-secrets.json`) become records once, when this
// version first runs. A passphrase moves as it was stored (encrypted by
// `safeStorage`); nothing is decrypted here.
//
// Pure: the file's value in, the new value out (sshSecretStore.ts keeps it).
// =============================================================================

import type { RuntimeConnection } from '../../shared/types'
import type { ServerSystem } from '../../shared/serverSignIn'
import type { HostKey } from './serverSignIn'

/** How this computer signs in to a server. `passphrase` is `safeStorage`'s
 *  ciphertext (base64), never the passphrase itself. */
export interface StoredSignIn {
  keyPath?: string
  useAgent?: boolean
  passphrase?: string
  /** Signs in with this computer's key (REQ-017): its path and passphrase come from computerKey.ts. */
  computerKey?: boolean
}

export interface RecordAddress { host: string; port?: number }

export interface ServerRecord {
  id: string
  /** The server's identity, once a hello named it. */
  serverId?: string
  /** The account signed in with ('' lets OpenSSH's own config decide). */
  user: string
  /** Every address it is reached by; the first is the one first used. */
  addresses: RecordAddress[]
  signIn: StoredSignIn
  /** The saved workspaces (folders) on it, by runtime id. */
  runtimeIds: string[]
  /** The server's keys as confirmed when it was added (REQ-013); a later address is checked against them (REQ-011 AC3). */
  hostKeys?: HostKey[]
  /** The server's system, from its sign-in (REQ-014 AC3). */
  system?: ServerSystem
}

export interface ServerRecordsFile {
  /** The first-day conversion ran (AC5). */
  converted: boolean
  records: ServerRecord[]
}

export const EMPTY_SERVER_RECORDS: ServerRecordsFile = { converted: false, records: [] }

/** A server workspace's way to its server: what a saved connection says. */
export interface RecordTarget {
  user: string
  host: string
  port?: number
  serverId?: string
  addresses?: Array<{ host: string; port?: number }>
}

const portOf = (address: RecordAddress) => address.port ?? 22
const sameAddress = (a: RecordAddress, b: RecordAddress) => a.host.toLowerCase() === b.host.toLowerCase() && portOf(a) === portOf(b)

function targetAddresses(target: RecordTarget): RecordAddress[] {
  const all: RecordAddress[] = [{ host: target.host, ...(target.port !== undefined ? { port: target.port } : {}) }]
  for (const address of target.addresses ?? []) {
    if (!all.some(known => sameAddress(known, address))) all.push({ host: address.host, ...(address.port !== undefined ? { port: address.port } : {}) })
  }
  return all
}

/** A record's key: the server's identity and the account, or its first address before a hello. */
export function recordId(user: string, serverId: string | undefined, address: RecordAddress): string {
  return serverId ? `${user}@${serverId}` : `${user}@${address.host.toLowerCase()}:${portOf(address)}`
}

/** The record a runtime id belongs to. */
export function recordForRuntime(file: ServerRecordsFile, runtimeId: string): ServerRecord | undefined {
  return file.records.find(record => record.runtimeIds.includes(runtimeId))
}

/** The record for a target: the same account, and the same identity or an address in common. */
export function matchRecord(file: ServerRecordsFile, target: RecordTarget): ServerRecord | undefined {
  const addresses = targetAddresses(target)
  const sameAccount = file.records.filter(record => record.user === target.user)
  if (target.serverId) {
    const byIdentity = sameAccount.find(record => record.serverId === target.serverId)
    if (byIdentity) return byIdentity
  }
  // A record that knows another identity is another server, whatever the address.
  return sameAccount.find(record => (!target.serverId || !record.serverId)
    && record.addresses.some(known => addresses.some(address => sameAddress(known, address))))
}

/** Keep blank fields as they were; `useAgent` is an explicit choice either way. */
export function mergeSignIn(current: StoredSignIn, next: StoredSignIn | undefined): StoredSignIn {
  if (!next) return current
  const merged: StoredSignIn = { ...current }
  if (next.keyPath) merged.keyPath = next.keyPath
  if (next.passphrase) merged.passphrase = next.passphrase
  if (next.useAgent !== undefined) merged.useAgent = next.useAgent
  if (next.computerKey !== undefined) merged.computerKey = next.computerKey
  return merged
}

export const hasSignIn = (signIn: StoredSignIn) => !!signIn.keyPath || !!signIn.passphrase || signIn.useAgent !== undefined || !!signIn.computerKey

function merged(into: ServerRecord, from: ServerRecord): ServerRecord {
  const addresses = [...into.addresses]
  for (const address of from.addresses) if (!addresses.some(known => sameAddress(known, address))) addresses.push(address)
  return {
    ...into,
    addresses,
    // The sign-in that was set up first is kept; the other's fills its blanks.
    signIn: hasSignIn(into.signIn) ? into.signIn : from.signIn,
    runtimeIds: [...new Set([...into.runtimeIds, ...from.runtimeIds])],
    ...(into.hostKeys ?? from.hostKeys ? { hostKeys: into.hostKeys ?? from.hostKeys } : {}),
    ...(into.system ?? from.system ? { system: into.system ?? from.system } : {}),
  }
}

/**
 * Point `runtimeId` at its server's record, making the record when there is
 * none (AC2, AC3). Addresses are added; a named identity is kept, and records of
 * the same account on that server become one; `signIn` fills or replaces the
 * record's (blank fields keep what it had).
 */
export function attachRuntime(file: ServerRecordsFile, runtimeId: string, target: RecordTarget, signIn?: StoredSignIn): ServerRecordsFile {
  const addresses = targetAddresses(target)
  const own = recordForRuntime(file, runtimeId)
  // A runtime id is one folder of one account on one server: if what it now
  // says points elsewhere (another account), it moves.
  const keepOwn = own && own.user === target.user && (!target.serverId || !own.serverId || own.serverId === target.serverId)
  let record: ServerRecord | undefined = keepOwn ? own : matchRecord(file, target)
  let records = file.records.map(existing => existing === own && !keepOwn
    ? { ...existing, runtimeIds: existing.runtimeIds.filter(id => id !== runtimeId) }
    : existing)
  if (!record) {
    record = { id: recordId(target.user, target.serverId, addresses[0]!), user: target.user, addresses: [], signIn: {}, runtimeIds: [] }
    records = [...records, record]
  }
  const current = records.find(existing => existing.id === record!.id) ?? record
  const next: ServerRecord = {
    ...current,
    ...(target.serverId ? { serverId: target.serverId } : {}),
    addresses: [...current.addresses],
    signIn: mergeSignIn(current.signIn, signIn),
    runtimeIds: current.runtimeIds.includes(runtimeId) ? [...current.runtimeIds] : [...current.runtimeIds, runtimeId],
  }
  for (const address of addresses) if (!next.addresses.some(known => sameAddress(known, address))) next.addresses.push(address)
  next.id = recordId(next.user, next.serverId, next.addresses[0]!)
  // The record the runtime id moved out of goes when nothing is left on it.
  const emptied = own && !keepOwn && own.runtimeIds.length === 1 ? own.id : null
  return { ...file, records: foldTwins(records.filter(other => other.id !== emptied), current.id, next) }
}

/** `next` in place of the record `currentId`, with the same account's other records on
 *  the same server (found by another address first) folded into it: one record. The one
 *  that knew the server first is the base: its sign-in was set up first. */
function foldTwins(records: ServerRecord[], currentId: string, next: ServerRecord): ServerRecord[] {
  const twins = next.serverId ? records.filter(other => other.id !== currentId && other.user === next.user && other.serverId === next.serverId) : []
  for (const twin of twins) next = merged(twin, next)
  return records.filter(other => !twins.includes(other)).map(other => other.id === currentId ? next : other)
}

/**
 * A connection learned the server's identity from its hello (a join, or a server
 * session): the record it went through keeps it, so a server first added by another
 * address becomes one record with the one that knew it (REQ-011 AC3). The record is
 * the one `runtimeId` belongs to, or the one with id `id`. A record that already
 * knows an identity keeps it (another one is another server, matchRecord); no record:
 * nothing changes.
 */
export function learnIdentity(file: ServerRecordsFile, where: { runtimeId: string } | { id: string }, serverId: string): ServerRecordsFile {
  const record = 'runtimeId' in where ? recordForRuntime(file, where.runtimeId) : file.records.find(existing => existing.id === where.id)
  if (!record || record.serverId || !serverId) return file
  // Its id stays (the chooser and its steps name the record by it); a record it becomes one with keeps its own.
  return { ...file, records: foldTwins(file.records, record.id, { ...record, serverId }) }
}

/**
 * Keep a server a sign-in just set up (REQ-017 AC4): its record (made, or the
 * one of the same account at that address), now signing in with this
 * computer's key, with the server's confirmed keys and system.
 */
export function keepSignedInServer(file: ServerRecordsFile, target: RecordTarget, info: { hostKeys?: HostKey[]; system?: ServerSystem }): { file: ServerRecordsFile; id: string } {
  const addresses = targetAddresses(target)
  const found = matchRecord(file, target)
  const base: ServerRecord = found ?? { id: recordId(target.user, target.serverId, addresses[0]!), user: target.user, addresses: [], signIn: {}, runtimeIds: [] }
  const next: ServerRecord = {
    ...base,
    addresses: [...base.addresses],
    signIn: { computerKey: true, useAgent: false },
    ...(info.hostKeys?.length ? { hostKeys: info.hostKeys.map(key => ({ type: key.type, blob: key.blob })) } : {}),
    ...(info.system ? { system: info.system } : {}),
  }
  for (const address of addresses) if (!next.addresses.some(known => sameAddress(known, address))) next.addresses.push(address)
  const records = found ? file.records.map(record => record === found ? next : record) : [...file.records, next]
  return { file: { ...file, records }, id: next.id }
}

/** The result of Forget (REQ-018): forgotten here, and whether this computer's key stayed on
 *  the server. `unreachable`: asked to forget a server only if it answers, it didn't, and
 *  nothing here changed (REQ-031 AC3: the second confirm follows). */
export interface ForgetOutcome { forgotten: boolean; keyStillOnServer: boolean; unreachable?: boolean }

/** What asking the server to take this computer's line off came to: taken off; nothing of
 *  this computer's to take (no key here); reached, but the server can't take it off (an
 *  older server, INV-05: the key stays); or not reached at any address. */
export type KeyRemoval = 'removed' | 'nothing' | 'not-offered' | 'unreachable'

export interface ForgetServerDeps {
  /** The record, or undefined when there is none. */
  record(id: string): Promise<ServerRecord | undefined>
  /** Close the open workspaces of these runtime ids or this server identity, as closing them does (AC5). */
  closeOpen(runtimeIds: string[], serverId?: string): Promise<void>
  /** Take this computer's marked line off the server (AC1, AC4). */
  removeKeyOnServer(record: ServerRecord): Promise<KeyRemoval>
  /** Remove the record, its saved workspaces and their sign-ins here; their runtime ids (AC2). */
  forgetHere(id: string): Promise<string[]>
  /** Remove what else this computer keeps of them: cached list, history, sessions (AC2). */
  forgetKept?(record: ServerRecord): Promise<void>
}

/**
 * Forget a server (REQ-018, REQ-031): its open workspaces closed first (AC5),
 * this computer's key taken off it while it can be reached (AC1, AC3), and then
 * everything this computer keeps of it removed (AC2). Not reached: with
 * `evenIfUnreachable` it is forgotten here anyway and the result says the key
 * stays there (AC4); without, nothing more changes and the result says it wasn't
 * reached, so the person is asked again (REQ-031 AC3, board F3).
 */
export async function forgetServer(id: string, deps: ForgetServerDeps, opts: { evenIfUnreachable?: boolean } = {}): Promise<ForgetOutcome> {
  const record = await deps.record(id)
  if (!record) return { forgotten: false, keyStillOnServer: false }
  // Closed as closing them does, before the server is asked (AC5). Not reached,
  // they couldn't be reached either: they stay closed whatever is chosen next.
  await deps.closeOpen([...record.runtimeIds], record.serverId)
  // Only a record signing in with this computer's key put a line there to take off.
  const removal: KeyRemoval = record.signIn.computerKey ? await deps.removeKeyOnServer(record).catch((): KeyRemoval => 'unreachable') : 'nothing'
  if (removal === 'unreachable' && !opts.evenIfUnreachable) return { forgotten: false, keyStillOnServer: true, unreachable: true }
  await deps.forgetHere(id)
  await deps.forgetKept?.(record)
  return { forgotten: true, keyStillOnServer: removal === 'unreachable' || removal === 'not-offered' }
}

/** Take this computer's line off a server through one ask of its session (REQ-018 AC1):
 *  `ask` runs the question at the server's addresses until one answers (askServer). */
export async function removeComputerKeyThere(
  publicKey: string | null,
  ask: (question: (session: { supports(feature: string): boolean; forgetKey(publicKey: string): Promise<boolean> }) => Promise<KeyRemoval>) => Promise<{ ok: true; value: KeyRemoval } | { ok: false }>,
  feature: string,
): Promise<KeyRemoval> {
  const asked = await ask(async session => {
    // Asked even with no key here: whether it answers decides the second confirm.
    if (!publicKey) return 'nothing'
    if (!session.supports(feature)) return 'not-offered'
    return await session.forgetKey(publicKey) ? 'removed' : 'nothing'
  })
  return asked.ok ? asked.value : 'unreachable'
}

/** Forget a server here (AC6): its record goes, with the runtime ids of every
 *  saved workspace on it, which the caller removes too. */
export function forgetRecord(file: ServerRecordsFile, id: string): { file: ServerRecordsFile; runtimeIds: string[] } {
  const record = file.records.find(existing => existing.id === id)
  if (!record) return { file, runtimeIds: [] }
  return { file: { ...file, records: file.records.filter(existing => existing !== record) }, runtimeIds: [...record.runtimeIds] }
}

/** A saved server workspace as the first day reads it from `remote-workspaces.json`. */
export interface SavedServerWorkspace { runtimeId: string; target: RecordTarget }

/** What a saved connection says about its server (its runtime id, account, addresses, identity). */
export function savedServerWorkspaces(entries: ReadonlyArray<{ connection: RuntimeConnection }>): SavedServerWorkspace[] {
  return entries.flatMap(({ connection }) => connection.kind === 'server'
    ? [{ runtimeId: connection.runtimeId, target: targetOfConnection(connection) }]
    : [])
}

/** A server connection's (or connect form's) way to its server. */
export function targetOfConnection(connection: { user: string; host: string; port?: number; serverId?: string; addresses?: Array<{ host: string; port?: number }> }): RecordTarget {
  return {
    user: connection.user, host: connection.host,
    ...(connection.port !== undefined ? { port: connection.port } : {}),
    ...(connection.serverId ? { serverId: connection.serverId } : {}),
    ...(connection.addresses?.length ? { addresses: connection.addresses.map(address => ({ host: address.host, ...(address.port !== undefined ? { port: address.port } : {}) })) } : {}),
  }
}

/**
 * The first day (AC5): every saved server workspace joins its server's record,
 * with the sign-in saved for its runtime id. Two folders of one server saved
 * with different sign-ins: the first one's is the record's, and the others are
 * named in `differing` (logged, never dropped silently). Runs once.
 */
export function convertFirstDay(file: ServerRecordsFile, saved: SavedServerWorkspace[], secrets: Record<string, StoredSignIn>): { file: ServerRecordsFile; differing: string[] } {
  if (file.converted) return { file, differing: [] }
  let next = file
  const differing: string[] = []
  for (const workspace of saved) {
    const secret = secrets[workspace.runtimeId]
    const before = recordForRuntime(next, workspace.runtimeId) ?? matchRecord(next, workspace.target)
    const keep = before && hasSignIn(before.signIn)
    if (keep && secret && hasSignIn(secret) && JSON.stringify(normalized(secret)) !== JSON.stringify(normalized(before.signIn))) differing.push(workspace.runtimeId)
    next = attachRuntime(next, workspace.runtimeId, workspace.target, keep ? undefined : secret)
  }
  return { file: { ...next, converted: true }, differing }
}

const normalized = (signIn: StoredSignIn) => ({ keyPath: signIn.keyPath ?? null, useAgent: signIn.useAgent ?? null, passphrase: signIn.passphrase ?? null, computerKey: signIn.computerKey ?? null })

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The records file, checked; entries that aren't records are dropped. */
export function normalizeServerRecords(parsed: unknown): ServerRecordsFile {
  if (!isRecord(parsed)) return { ...EMPTY_SERVER_RECORDS, records: [] }
  const records: ServerRecord[] = []
  const owned = new Set<string>()
  for (const raw of Array.isArray(parsed.records) ? parsed.records : []) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.user !== 'string') continue
    const addresses = (Array.isArray(raw.addresses) ? raw.addresses : [])
      .filter((address): address is RecordAddress => isRecord(address) && typeof address.host === 'string' && !!address.host
        && (address.port === undefined || Number.isInteger(address.port)))
      .map(address => ({ host: address.host, ...(address.port !== undefined ? { port: address.port } : {}) }))
    if (!addresses.length) continue
    const signInRaw = isRecord(raw.signIn) ? raw.signIn : {}
    const signIn: StoredSignIn = {
      ...(typeof signInRaw.keyPath === 'string' && signInRaw.keyPath ? { keyPath: signInRaw.keyPath } : {}),
      ...(typeof signInRaw.useAgent === 'boolean' ? { useAgent: signInRaw.useAgent } : {}),
      ...(typeof signInRaw.passphrase === 'string' && signInRaw.passphrase ? { passphrase: signInRaw.passphrase } : {}),
      ...(signInRaw.computerKey === true ? { computerKey: true } : {}),
    }
    const runtimeIds = (Array.isArray(raw.runtimeIds) ? raw.runtimeIds : [])
      .filter((id): id is string => typeof id === 'string' && !!id && !owned.has(id))
    for (const id of runtimeIds) owned.add(id)
    const hostKeys = (Array.isArray(raw.hostKeys) ? raw.hostKeys : [])
      .filter((key): key is HostKey => isRecord(key) && typeof key.type === 'string' && /^[\w@.-]+$/.test(key.type) && typeof key.blob === 'string' && /^[A-Za-z0-9+/=]+$/.test(key.blob))
      .map(key => ({ type: key.type, blob: key.blob }))
    const system = raw.system === 'darwin' || raw.system === 'linux' ? raw.system : undefined
    records.push({
      id: raw.id, user: raw.user, ...(typeof raw.serverId === 'string' && raw.serverId ? { serverId: raw.serverId } : {}), addresses, signIn, runtimeIds,
      ...(hostKeys.length ? { hostKeys } : {}), ...(system ? { system } : {}),
    })
  }
  return { converted: parsed.converted === true, records }
}
