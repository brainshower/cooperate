// =============================================================================
// A remote workspace is known by its server's identity and its folder, not by
// the address that reached it (Always-On Server REQ-004; Spec §7.6).
//
//   - An entry keeps every address of its server, the last that worked first;
//     Connect tries them in that order and uses the first that answers (AC3).
//   - Two entries with the same identity and folder are one workspace (AC2);
//     the same address with two identities is two servers, never merged (AC4).
//   - An entry made before identities (keyed by its address alone) keeps
//     working; its first join records the identity on it (AC5).
//
// The entry's runtime id stays the one it was made with: its open files,
// terminals and saved layout hang off it, so a second address joins that id
// instead of minting another.
// =============================================================================

import type { RuntimeConnection, ServerAddress } from './types'

export type ServerConnection = Extract<RuntimeConnection, { kind: 'server' }>

const DEFAULT_PORT = 22

/** An address as one comparable string: host names ignore case. */
export function addressKey(address: ServerAddress): string {
  return `${address.user}@${address.host.toLowerCase()}:${address.port ?? DEFAULT_PORT}`
}

export function sameAddress(a: ServerAddress, b: ServerAddress): boolean {
  return addressKey(a) === addressKey(b)
}

/** The address the entry was first made with. */
export function primaryAddress(connection: ServerConnection): ServerAddress {
  return { host: connection.host, user: connection.user, ...(connection.port !== undefined ? { port: connection.port } : {}) }
}

/** The addresses to try, in order: the last that worked first (AC3). */
export function connectionAddresses(connection: ServerConnection): ServerAddress[] {
  const listed = connection.addresses?.length ? connection.addresses : [primaryAddress(connection)]
  const out: ServerAddress[] = []
  for (const address of listed) if (!out.some(seen => sameAddress(seen, address))) out.push(address)
  return out
}

function clean(address: ServerAddress): ServerAddress {
  return { host: address.host, user: address.user, ...(address.port !== undefined ? { port: address.port } : {}) }
}

/** `address` worked: it goes first, the others keep their order. */
export function withAddressWorked(connection: ServerConnection, address: ServerAddress): ServerConnection {
  const rest = connectionAddresses(connection).filter(known => !sameAddress(known, address))
  return { ...connection, addresses: [clean(address), ...rest] }
}

/** Another address for the same server: after the known ones (the one that
 *  worked last stays first). Unchanged when it is already known. */
export function withAddressAdded(connection: ServerConnection, address: ServerAddress): ServerConnection {
  const known = connectionAddresses(connection)
  if (known.some(seen => sameAddress(seen, address))) return connection
  return { ...connection, addresses: [...known, clean(address)] }
}

export interface JoinRecord {
  serverId: string
  /** The folder as the server resolved it. */
  folder?: string
  /** The address that reached it. */
  address?: ServerAddress
  /** The server's platform as its hello reported it (REQ-003 AC2). */
  platform?: 'darwin' | 'linux'
  /** The server's computer name from its `join-ok` (Matt, 2026-12-08). */
  name?: string
}

/** A join succeeded: the entry gains the server's identity if it had none
 *  (AC5) and the address that worked goes first (AC3). An entry that already
 *  has another identity is returned unchanged: the transport never joins a
 *  different server for it (AC4). */
export function recordJoin(connection: ServerConnection, join: JoinRecord): ServerConnection {
  if (connection.serverId && connection.serverId !== join.serverId) return connection
  let next: ServerConnection = { ...connection, serverId: join.serverId }
  if (join.folder) next = { ...next, serverFolder: join.folder }
  if (join.platform) next = { ...next, serverPlatform: join.platform }
  if (join.name) next = { ...next, serverName: join.name }
  if (join.address) next = withAddressWorked(next, join.address)
  return next
}

/** Whether two saved connections changed in anything this module keeps. */
export function joinRecordChanged(before: ServerConnection, after: ServerConnection): boolean {
  return before.serverId !== after.serverId
    || before.serverFolder !== after.serverFolder
    || before.serverPlatform !== after.serverPlatform
    || before.serverName !== after.serverName
    || connectionAddresses(before).map(addressKey).join('\n') !== connectionAddresses(after).map(addressKey).join('\n')
}

function folderKey(connection: ServerConnection): string {
  const folder = connection.serverFolder ?? connection.remotePath
  return folder.length > 1 ? folder.replace(/\/+$/, '') : folder
}

/** One workspace: the same server and folder. With both identities known they
 *  decide alone (two addresses, one server: the same; one address, two
 *  servers: not). Without them, as before: the same address and folder. */
export function sameWorkspace(a: ServerConnection, b: ServerConnection): boolean {
  if (a.serverId && b.serverId) return a.serverId === b.serverId && folderKey(a) === folderKey(b)
  return sameAddress(primaryAddress(a), primaryAddress(b)) && a.remotePath === b.remotePath
}

/** The workspace of `connection` among `others` that is the same server and
 *  folder (both identities known), if any. */
export function findSameServerWorkspace<T>(
  connection: ServerConnection,
  others: readonly T[],
  connectionOf: (item: T) => RuntimeConnection | undefined,
): T | undefined {
  if (!connection.serverId) return undefined
  return others.find(item => {
    const other = connectionOf(item)
    return other?.kind === 'server' && other.runtimeId !== connection.runtimeId && !!other.serverId && sameWorkspace(connection, other)
  })
}

/** Saved entries as one per workspace: a later entry with the same identity
 *  and folder as an earlier one is folded into it (its addresses added); every
 *  other entry is kept as it is, in order. */
export function mergeWorkspaceEntries<T>(
  entries: readonly T[],
  connectionOf: (item: T) => RuntimeConnection | undefined,
  withConnection: (item: T, connection: ServerConnection) => T,
): T[] {
  const out: T[] = []
  for (const entry of entries) {
    const connection = connectionOf(entry)
    if (connection?.kind !== 'server' || !connection.serverId) { out.push(entry); continue }
    const at = out.findIndex(kept => {
      const other = connectionOf(kept)
      return other?.kind === 'server' && !!other.serverId && sameWorkspace(connection, other)
    })
    if (at < 0) { out.push(entry); continue }
    const kept = connectionOf(out[at]!) as ServerConnection
    let merged = kept
    for (const address of connectionAddresses(connection)) merged = withAddressAdded(merged, address)
    out[at] = withConnection(out[at]!, merged)
  }
  return out
}

/** Try each address in order and return the first that answers (AC3). An
 *  attempt's error that `fallsThrough` accepts (the address couldn't be reached,
 *  or reached another server) moves on to the next; any other is an answer and
 *  ends the search. With none answering, the first "couldn't reach" error is
 *  thrown (the can't-reach card), or "another server" when every address
 *  reached one. `addresses` is never empty (`connectionAddresses`). */
export async function firstAnswering<R>(
  addresses: readonly ServerAddress[],
  attempt: (address: ServerAddress) => Promise<R>,
  fallsThrough: (error: unknown) => 'unreachable' | 'other-server' | false,
): Promise<{ address: ServerAddress; result: R }> {
  let first: unknown = null
  let firstUnreachable: unknown = null
  for (const address of addresses) {
    try {
      return { address, result: await attempt(address) }
    } catch (error) {
      const why = fallsThrough(error)
      if (!why) throw error
      if (first === null) first = error
      if (why === 'unreachable' && firstUnreachable === null) firstUnreachable = error
    }
  }
  throw firstUnreachable ?? first
}
