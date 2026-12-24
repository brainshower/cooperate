// Kept independent of the live layout controller so canvas diagnostics
// can read this window's revision without loading panel lifecycles.
import type { ProjectWorkspaceFile } from '../../../shared/types'
import { isLocalLocator } from '../../../shared/runtimeLocator'
import log from '../logger'

export interface LiveView {
  rootPath: string
  /** The layout as this window last knew the model's (with its own changes the model has). */
  base: ProjectWorkspaceFile
  seq: number
  resyncing: boolean
  pendingGeometry?: { seq: number; agent: boolean; queued: boolean }
  /** A change arrived while resyncing: resync again when done. */
  missed: boolean
  /** This screen is giving the model its first layout: nothing else goes until that's answered. */
  seeding?: boolean
  /** The server's own window just became a view: its first send is the layout it showed then. */
  first?: boolean
  /** What this screen changed while in control and the model didn't have when control
   *  moved away (`intentTarget`s): handed over then, and never dropped or taken back
   *  as input that slipped through while watching. */
  owed?: Set<string>
}

export const views = new Map<string, LiveView>()

/** Log geometry only, never names, paths or window contents. The renderer
 * logger also feeds the optimization journal when capture is enabled. */
export function logSectionRefusal(workspaceId: string | undefined, canvasId: string | null, details: object) {
  const view = workspaceId ? views.get(workspaceId) : undefined
  const connection = !view ? 'local' : isLocalLocator(view.rootPath) ? 'server' : 'joined'
  log.warn('[canvas] section edit refused %s', JSON.stringify({
    workspaceId, canvasId, connection, seq: view?.seq, ...details,
  }))
}
