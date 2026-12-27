// =============================================================================
// The chooser's "open now" workspaces, as main tells them (Remote Works Like Local
// REQ-022 AC1, REQ-026; Build Spec C-31): each by root, with the window that has
// it, and for one on a server its server, so the list shows it once, as the
// server's, even when it isn't in the history yet. Pure, so it is tested alone.
// =============================================================================

import { parseLocator } from '../shared/runtimeLocator'
import type { OpenWorkspace, ServerRuntimeConnection } from '../shared/workspaceChooser'
import type { ServerRecord } from './runtime/serverRecords'

type RecordView = Pick<ServerRecord, 'id' | 'serverId' | 'runtimeIds' | 'addresses'>

/** A connection's address as the chooser names a server (B.4 rule 2): the port when not 22. */
function addressLabel(connection: Pick<ServerRuntimeConnection, 'host' | 'port'>): string {
  return connection.port !== undefined && connection.port !== 22 ? `${connection.host}:${connection.port}` : connection.host
}

/** The server record a server workspace belongs to: by its runtime id or its server's identity. */
export function recordOfRoot<R extends RecordView>(records: R[], rootPath: string, connection?: ServerRuntimeConnection): R | undefined {
  const runtimeId = parseLocator(rootPath).runtimeId
  return records.find(record => record.runtimeIds.includes(runtimeId) || (!!connection?.serverId && record.serverId === connection.serverId))
}

/** A server workspace's folder on its server. */
export function serverFolderOf(rootPath: string, connection?: ServerRuntimeConnection): string {
  return connection?.serverFolder ?? connection?.remotePath ?? parseLocator(rootPath).path
}

/** Every open workspace, each window's in order. A workspace on a server is matched to
 *  its server's record; with none here, it is named by its own address. */
export function openNow(
  byWindow: ReadonlyMap<number, readonly string[]>,
  windowId: number | undefined,
  records: RecordView[],
  connectionOf: (rootPath: string) => ServerRuntimeConnection | undefined,
  labelOf: (record: RecordView) => string,
): OpenWorkspace[] {
  const open: OpenWorkspace[] = []
  for (const [owner, roots] of byWindow) {
    for (const rootPath of roots) {
      const existing = open.find(item => item.rootPath === rootPath)
      if (existing) {
        existing.thisWindow ||= owner === windowId
        existing.viewCount = (existing.viewCount ?? 1) + 1
        continue
      }
      const item: OpenWorkspace = { rootPath, thisWindow: owner === windowId }
      // A folder here has no server connection, and no record names its runtime.
      const connection = connectionOf(rootPath)
      const record = recordOfRoot(records, rootPath, connection)
      const server = record ? labelOf(record) : connection ? addressLabel(connection) : undefined
      if (server) item.server = server
      if (record) {
        item.serverId = record.id
        item.folder = serverFolderOf(rootPath, connection)
      }
      open.push(item)
    }
  }
  return open
}
