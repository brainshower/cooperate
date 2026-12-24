import type { NetworkBlock, RuntimeIncompatibleInfo, RuntimePhase, RuntimeServerInfo, RuntimeUpdateNeededInfo, WorkspaceState } from '../../../shared/types'
import { isRemoteRuntimeConnection } from '../../../shared/runtimeConnection'
import type { SignInNeeded } from '../../../shared/serverSignIn'

// =============================================================================
// The ONE place that turns a workspace's stored state (connection record +
// canonical runtime phase) into the runtime status the whole UI switches on.
// Every consumer — the canvas lock, the sidebar dot, the git-monitor gate —
// reads from here so they can never disagree about whether a workspace is
// editable or which recovery action to offer.
// =============================================================================

/** Mirrors RuntimePhase, plus `local` for workspaces with no runtime. */
export type WorkspaceRuntimeStatus = 'local' | RuntimePhase

/**
 * What the connection card, the sidebar dot and the Server section read
 * (phase 23 REQ-004 states; Frontend Build Spec C-1, C-3, C-12):
 *  - `reconnecting`: `droppedAt`, `nextAttemptAt` (absent while `attempting`)
 *  - `incompatible`: `incompatible` (both releases, which is newer)
 *  - `updateNeeded`: `updateNeeded` (which side; the server's release, absent
 *    for REQ-010 AC3's "Install {{appName}} there" wording)
 *  - any phase, once main has looked at the server: `server`
 */
export interface WorkspaceRuntime {
  status: WorkspaceRuntimeStatus
  /** The canvas is interactive ONLY for `local` and `connected`. Everything
   *  else blocks it. */
  editable: boolean
  /** Failure reason (can't reach, not set up, …). */
  error?: string
  /** Whether a stored connection record exists to reconnect against. False
   *  during an initial connect that hasn't succeeded yet — the recovery UX then
   *  offers "Edit connection" (re-enter host/path/auth) rather than a bare retry. */
  hasConnection: boolean
  /** `reconnecting`: when the connection dropped (epoch ms). */
  droppedAt?: number
  /** `reconnecting`: when the next attempt runs (epoch ms); absent while one runs. */
  nextAttemptAt?: number
  /** `reconnecting`: an attempt is running ("Trying now…", Reconnect now disabled). */
  attempting?: boolean
  incompatible?: RuntimeIncompatibleInfo
  updateNeeded?: RuntimeUpdateNeededInfo
  /** `notRunning`: it was quit there; "Start it there" starts it (Always-On Server),
   *  and while main looks for it serving again `nextAttemptAt` / `attempting`
   *  carry the looks' countdown (Always-On Server Fixes REQ-022). */
  quit?: boolean
  /** `unreachable`: no answer at all, so it may be asleep or off (REQ-003 AC2);
   *  `nextAttemptAt` / `attempting` then carry the retries' countdown. */
  asleep?: boolean
  /** `unreachable`: this computer's operating system clearly blocked it from the
   *  home network (Always-On Server Fixes REQ-008): the card's blocked state. */
  networkBlock?: NetworkBlock
  /** `unreachable`: the server refused this computer's key, or its identity changed
   *  (Remote Works Like Local REQ-030 AC2, AC3): the card's sign-in states. */
  signIn?: SignInNeeded
  /** The server's copies and releases (Server section: Remove, the REQ-021 note). */
  server?: RuntimeServerInfo
}

/**
 * Derive a workspace's canonical runtime status.
 *
 * A workspace is treated as remote when it has a non-local connection record OR
 * an in-flight runtime runtime (the optimistic seed set during the very first
 * connect, before the connection record is persisted). Otherwise it is local
 * and always editable.
 */
export function workspaceRuntime(ws: WorkspaceState | undefined): WorkspaceRuntime {
  const conn = ws?.connection
  const runtime = ws?.runtime
  const isRemote = isRemoteRuntimeConnection(conn) || !!runtime
  if (!isRemote) return { status: 'local', editable: true, hasConnection: false }

  const hasConnection = isRemoteRuntimeConnection(conn)
  const error = runtime?.error
  const server = runtime?.server ? { server: runtime.server } : {}
  // No phase yet on a remote workspace (e.g. session restore in progress) reads
  // as still connecting, so the canvas stays blocked until it resolves.
  const phase = runtime?.phase ?? 'connecting'

  switch (phase) {
    case 'connected':
      return { status: 'connected', editable: true, hasConnection, ...server }
    case 'installing':
      return { status: 'installing', editable: false, hasConnection, ...server }
    case 'connecting':
      return { status: 'connecting', editable: false, hasConnection, ...server }
    case 'reconnecting':
      return {
        status: 'reconnecting',
        editable: false,
        error,
        hasConnection,
        attempting: runtime?.attempting === true,
        ...(runtime?.droppedAt !== undefined ? { droppedAt: runtime.droppedAt } : {}),
        ...(runtime?.nextAttemptAt !== undefined && !runtime.attempting ? { nextAttemptAt: runtime.nextAttemptAt } : {}),
        ...server,
      }
    case 'disconnected':
      return { status: 'disconnected', editable: false, error, hasConnection, ...server }
    case 'unreachable':
      return {
        status: 'unreachable',
        editable: false,
        error,
        hasConnection,
        ...(runtime?.asleep ? {
          asleep: true,
          attempting: runtime.attempting === true,
          ...(runtime.nextAttemptAt !== undefined && !runtime.attempting ? { nextAttemptAt: runtime.nextAttemptAt } : {}),
        } : {}),
        ...(runtime?.networkBlock ? { networkBlock: runtime.networkBlock } : {}),
        ...(runtime?.signIn ? { signIn: runtime.signIn } : {}),
        ...server,
      }
    case 'notRunning':
      return {
        status: 'notRunning',
        editable: false,
        error,
        hasConnection,
        quit: runtime?.quit === true,
        // After a quit there: main's look for it serving again (Always-On Server Fixes REQ-022).
        ...(runtime?.quit && (runtime.attempting !== undefined || runtime.nextAttemptAt !== undefined) ? {
          attempting: runtime.attempting === true,
          ...(runtime.nextAttemptAt !== undefined && !runtime.attempting ? { nextAttemptAt: runtime.nextAttemptAt } : {}),
        } : {}),
        ...server,
      }
    case 'cantStart':
    case 'notInstalled':
    case 'folderLocked':
    case 'servingOff':
    case 'noXvfb':
      return { status: phase, editable: false, error, hasConnection, ...server }
    case 'missing':
      return { status: 'missing', editable: false, error, hasConnection, ...server }
    case 'incompatible':
      return { status: 'incompatible', editable: false, error, hasConnection, ...(runtime?.incompatible ? { incompatible: runtime.incompatible } : {}), ...server }
    case 'updateNeeded':
      return { status: 'updateNeeded', editable: false, error, hasConnection, ...(runtime?.updateNeeded ? { updateNeeded: runtime.updateNeeded } : {}), ...server }
  }
}
