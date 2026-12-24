// =============================================================================
// Artifacts for workspace search (Artifacts REQ-027).
//
// The search runtime knows nothing of the artifact registry; the main process
// hands it each artifact's id, label and folder with every search, as it does
// boards, maps and chats. The runtime finds artifacts by label only and leaves
// every file in an artifact's folder out of the results (INV-05). What comes
// back is an artifact hit; this module strips it to the id and the label
// before any caller sees it.
// =============================================================================

import log from '../logger'
import type { WorkspaceSearchArtifactSource, WorkspaceSearchResult } from '../../shared/workspaceSearch'
import type { ArtifactStore } from '../artifacts/artifactStore'

/** Loaded when first asked, so the search handlers do not pull the artifact service in at startup. */
const workspaceArtifacts = async (workspaceId: string): Promise<Pick<ArtifactStore, 'ids' | 'get'>> =>
  (await import('../artifacts/artifactService')).getWorkspaceArtifacts(workspaceId)

/** A joined workspace's artifacts, asked of its server (Remote Works Like Local REQ-004); null
 *  when this app's own registry applies. */
const servedArtifacts = async (workspaceId: string): Promise<WorkspaceSearchArtifactSource[] | null> =>
  (await import('../serve/joinedSearch')).joinedSearchScope<WorkspaceSearchArtifactSource>(workspaceId, 'artifacts')

/** Every artifact in the workspace: a joined workspace's from its server. The registry failing
 *  to load (a folder elsewhere that isn't joined has none) leaves the list empty, so the rest of
 *  the search works. */
export async function artifactSearchScope(workspaceId: string, artifacts: typeof workspaceArtifacts = workspaceArtifacts, served: typeof servedArtifacts = servedArtifacts): Promise<WorkspaceSearchArtifactSource[]> {
  const fromServer = await served(workspaceId)
  if (fromServer) return fromServer
  try {
    const store = await artifacts(workspaceId)
    return store.ids().map(id => { const record = store.get(id); return { id, label: record.label, folder: record.path } })
  } catch (error) {
    if (!(error instanceof Error && /local workspaces only/.test(error.message))) log.warn('[search] artifacts unavailable', error)
    return []
  }
}

/** An artifact hit as callers get it: the artifact's id and label, with no
 *  path, section or snippet (REQ-027.1, .6). Other hits are left as they are. */
export function stripArtifactHits(result: WorkspaceSearchResult): WorkspaceSearchResult {
  return { ...result, hits: result.hits.map(hit => hit.artifact
    ? { path: '', section: '', sectionLabel: '', ...(hit.score === undefined ? {} : { score: hit.score }), snippet: '', artifact: { id: hit.artifact.id, label: hit.artifact.label } }
    : hit) }
}
