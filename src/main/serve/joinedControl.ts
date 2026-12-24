// =============================================================================
// Control of a joined workspace as the joining app shows it (Always-On Server
// REQ-020; Build Spec C-16 "Naming"): the server's view, with the server named
// by the name it sent at the join, else by what we connect with (Matt, 2026-12-08).
// =============================================================================

import { isRemoteRuntimeConnection, runtimeConnectionLabel } from '../../shared/runtimeConnection'
import type { WorkspaceControlView } from '../../shared/types'
import { getWorkspaceInfo } from '../workspaceManager'
import type { ControlView, UnsavedElsewhere } from '../workspaceModel/control'

/** The view a joined server sent, named for this app: the server by the name it
 *  sent at the join, else by what we connect with (Matt, 2026-12-08). */
export function joinedControlView(view: ControlView | null | undefined, workspaceId: string | undefined): WorkspaceControlView {
  if (!view || typeof view.inControl !== 'boolean') return { inControl: true, holderName: null, lost: false }
  let holderName = typeof view.holderName === 'string' ? view.holderName : null
  if (!view.inControl && (!holderName || view.holderIsServer)) holderName = holderName || joinedServerName(workspaceId)
  return { inControl: view.inControl, holderName, lost: view.lost === true }
}

/** The joined server as this app names it: by the name it sent at the join, else by what we connect with. */
export function joinedServerName(workspaceId: string | undefined): string | null {
  const connection = workspaceId ? getWorkspaceInfo(workspaceId)?.connection : undefined
  const remote = connection && isRemoteRuntimeConnection(connection) ? connection : undefined
  const kept = remote && 'serverName' in remote ? remote.serverName : undefined
  return kept || (remote ? runtimeConnectionLabel(remote) : null)
}

/** The screens with unsaved edits a joined server sent (REQ-017, GAP-039), named for this app as
 *  the control strip names them (`joinedControlView`): by the name the server sent, the server else by
 *  `joinedServerName`. */
export function joinedUnsavedElsewhere(found: unknown, workspaceId: string | undefined): UnsavedElsewhere[] {
  if (!Array.isArray(found)) return []
  return found.flatMap((entry): UnsavedElsewhere[] => {
    const item = entry as Partial<UnsavedElsewhere> | null
    const panelIds = Array.isArray(item?.panelIds) ? item.panelIds.filter((id): id is string => typeof id === 'string') : []
    if (!item || panelIds.length === 0) return []
    const sent = typeof item.name === 'string' && item.name ? item.name : null
    const name = item.isServer ? sent || joinedServerName(workspaceId) : sent
    return name ? [{ name, ...(item.isServer ? { isServer: true } : {}), panelIds }] : []
  })
}


export interface JoinedWindowWatchDeps {
  /** The joined workspaces whose server holds control (their `rootPath`s). */
  joinedRoots(): string[]
  /** A main window of this app shows the workspace at `rootPath` now. */
  shown(rootPath: string): boolean
  /** Ask the joined server's `control` service (`away` or `take`). */
  tell(rootPath: string, method: 'away' | 'take'): Promise<unknown>
  /** The clock (tests). */
  now?(): number
}

/** How long after a window closed a workspace no longer shown counts as closed with it. */
const CLOSE_SETTLE_MS = 2_000

/**
 * REQ-021 (Spec §7.4 rule 3, "window closed"): this app's window on a joined
 * workspace closed while the app keeps running (another window open, or the app
 * kept without windows): the server is told this screen is away, so control
 * passes on. A window showing it again takes control, as joining does (rule 1).
 * Only a window closing sends it away: a view whose last panel closed stays.
 */
export function createJoinedWindowWatch(deps: JoinedWindowWatchDeps): { windowClosed(): void; windowsChanged(): void } {
  const away = new Set<string>()
  // The window's panels may leave the union just before or after it reports closed.
  let closedAt = -Infinity
  const look = () => {
    const closed = (deps.now?.() ?? Date.now()) - closedAt <= CLOSE_SETTLE_MS
    for (const rootPath of deps.joinedRoots()) {
      const shown = deps.shown(rootPath)
      if (!shown && closed && !away.has(rootPath)) {
        away.add(rootPath)
        void deps.tell(rootPath, 'away').catch(() => { away.delete(rootPath) })
      } else if (shown && away.delete(rootPath)) {
        void deps.tell(rootPath, 'take').catch(() => {})
      }
    }
  }
  return {
    windowClosed() { closedAt = deps.now?.() ?? Date.now(); look() },
    windowsChanged() { look() },
  }
}
