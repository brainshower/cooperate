// =============================================================================
// Search of a joined workspace, the joining app's side (Remote Works Like Local
// REQ-004): the board, map, extension item and artifact scopes are the server's,
// asked through its `search` service, and so are the names on the hits. Each
// scope answers within the search's time or with nothing, so the other scopes'
// results still show (failure mode); an older server's scopes are empty, with
// no error (AC4). A workspace whose registries are this app's own: null.
// =============================================================================

import type { WorkspaceSearchResult } from '../../shared/workspaceSearch'
import { SERVE_SEARCH_FEATURE } from '../runtime/runtimeContract'
import { callServer } from './joinedServer'
import { withinTime } from './joinedSettings'
import { workspaceDataRoute } from './workspaceDataRoute'
import log from '../logger'

/** How long a scope may take before the search goes on without it. */
const SCOPE_MS = 5_000

/** The server's answer to `method` for the joined `workspaceId`: null when this app's own scopes
 *  apply; an empty list while the server can't answer, or when its CoOperate is older. */
export function joinedSearchScope<T>(workspaceId: string, method: 'boardMapFolders' | 'extensionFolders' | 'artifacts', args: unknown[] = []): Promise<T[]> | null {
  const route = workspaceDataRoute(workspaceId, SERVE_SEARCH_FEATURE)
  if (route.kind === 'local' || route.kind === 'elsewhere') return null
  if (route.kind !== 'joined') return Promise.resolve([])
  return withinTime(callServer(route.joined, 'search', method, args), SCOPE_MS)
    .then(value => Array.isArray(value) ? value as T[] : [])
    .catch(error => { log.warn('[joined search] the server gave no %s: %O', method, error); return [] })
}

/** The hits of a joined workspace's search named by its server; null when this app names them.
 *  Unnamed (as found) when the server can't answer. */
export function joinedSearchNames(workspaceId: string): ((result: WorkspaceSearchResult) => Promise<WorkspaceSearchResult>) | null {
  const route = workspaceDataRoute(workspaceId, SERVE_SEARCH_FEATURE)
  if (route.kind === 'local' || route.kind === 'elsewhere') return null
  return async result => {
    if (route.kind !== 'joined') return result
    try {
      const named = await withinTime(callServer(route.joined, 'search', 'enrich', [result]), SCOPE_MS) as WorkspaceSearchResult | null
      return named && Array.isArray(named.hits) ? named : result
    } catch (error) {
      log.warn('[joined search] the server could not name the hits: %O', error)
      return result
    }
  }
}
