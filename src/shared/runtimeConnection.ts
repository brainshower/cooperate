import type { RemoteConnectSpec, RuntimeConnection } from './types'

/** A connection that needs an out-of-process runtime (SSH server or WSL). */
export type RemoteRuntimeConnection = Exclude<RuntimeConnection, { kind: 'local' }>

/** Canonical interpretation of absent/local connection records. */
export function isRemoteRuntimeConnection(
  connection: RuntimeConnection | null | undefined,
): connection is RemoteRuntimeConnection {
  return connection != null && connection.kind !== 'local'
}

/** Runtime-absolute workspace path, independent of the transport kind. */
export function runtimeConnectionPath(connection: RemoteRuntimeConnection): string {
  return connection.kind === 'server' ? connection.remotePath : connection.distroPath
}

/** Human-readable endpoint identity used for workspace names and status UI. */
export function runtimeConnectionLabel(
  connection: RemoteRuntimeConnection | RemoteConnectSpec,
): string {
  return connection.kind === 'server'
    ? `${connection.user ? `${connection.user}@` : ''}${connection.host}`
    : connection.distro
}

/** The joined server as every place on a screen names it (Build Spec C-16 naming
 *  rule): its computer name from the last join, else its address. */
export function runtimeServerName(connection: RemoteRuntimeConnection): string {
  return (connection.kind === 'server' && connection.serverName) || runtimeConnectionLabel(connection)
}

/** Persistable, secret-free connection record for a newly registered runtime. */
export function runtimeConnectionFromSpec(
  runtimeId: string,
  spec: RemoteConnectSpec,
): RemoteRuntimeConnection {
  return spec.kind === 'server'
    ? {
        kind: 'server',
        runtimeId,
        host: spec.host,
        user: spec.user,
        port: spec.port,
        remotePath: spec.remotePath,
      }
    : {
        kind: 'wsl',
        runtimeId,
        distro: spec.distro,
        distroPath: spec.distroPath,
      }
}

/** Transport input reconstructed from persisted connection data. Secrets stay
 *  outside this adapter and are re-attached by the main-process secret store. */
export function remoteConnectSpecFromConnection(
  connection: RemoteRuntimeConnection,
): RemoteConnectSpec {
  return connection.kind === 'server'
    ? {
        kind: 'server',
        host: connection.host,
        user: connection.user,
        port: connection.port,
        remotePath: connection.remotePath,
        ...(connection.serverId ? { serverId: connection.serverId } : {}),
        ...(connection.addresses?.length ? { addresses: connection.addresses } : {}),
      }
    : {
        kind: 'wsl',
        distro: connection.distro,
        distroPath: connection.distroPath,
      }
}

/** Which server a connection is on: the same user, host and port (or WSL
 *  distro), whatever its folder. Remove and Update act on every open workspace
 *  with the same key (phase 23 REQ-007 AC5, REQ-021). */
export function runtimeServerKey(connection: RemoteRuntimeConnection): string {
  return connection.kind === 'server'
    ? `server:${connection.user}@${connection.host}:${connection.port ?? 22}`
    : `wsl:${connection.distro}`
}

/** Every open workspace's runtime on the same server as `connection`, it first. */
export function runtimeIdsOnServer(connection: RemoteRuntimeConnection, open: readonly RemoteRuntimeConnection[]): string[] {
  const key = runtimeServerKey(connection)
  const others = open.filter((c) => c.runtimeId !== connection.runtimeId && runtimeServerKey(c) === key).map((c) => c.runtimeId)
  return [connection.runtimeId, ...others]
}
