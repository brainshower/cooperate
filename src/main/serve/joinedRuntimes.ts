// =============================================================================
// Which runtimes are joined server apps that keep their own chats, model
// servers and sign-ins (Always-On Server REQ-006, REQ-013 AC4). A small seam so
// low-level modules (customModels.ts) can ask without importing the runtime
// manager; joinedServer.ts installs the real check at startup.
// =============================================================================

let check: (runtimeId: string) => boolean = () => false
let joinedCheck: (runtimeId: string) => boolean = () => false
let recordCheck: (runtimeId: string) => boolean = () => false

export function installJoinedRuntimeCheck(fn: (runtimeId: string) => boolean, joined?: (runtimeId: string) => boolean, record?: (runtimeId: string) => boolean): void {
  check = fn
  if (joined) joinedCheck = joined
  if (record) recordCheck = record
}

/** True when `runtimeId` is a server app this app joined that serves its own chats. */
export function servedByJoinedApp(runtimeId: string): boolean {
  if (!runtimeId || runtimeId === 'local') return false
  try { return check(runtimeId) } catch { return false }
}

/** True when `runtimeId` is a server app this app joined (reached through its
 *  join channel), whether or not it serves chats: its agent is never driven
 *  from here (INV-04). */
export function joinedServerApp(runtimeId: string): boolean {
  if (!runtimeId || runtimeId === 'local') return false
  try { return joinedCheck(runtimeId) } catch { return false }
}

/** True when a workspace here is joined to a server app on `runtimeId` by its connection
 *  record, whether or not that server's hello is here now (GAP-061: what this computer may
 *  place there is known only from the hello, so until it is here, nothing is). */
export function joinedServerByRecord(runtimeId: string): boolean {
  if (!runtimeId || runtimeId === 'local') return false
  try { return recordCheck(runtimeId) } catch { return false }
}
