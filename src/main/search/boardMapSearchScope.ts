import { englishT } from '../../shared/i18n'
// =============================================================================
// Board and map folders for workspace search.
//
// The search runtime reads boards and maps as items, but only the main process
// knows which folders are boards and maps (the registries) and who is asking.
// This module hands the runtime the folder list, marking the private ones the
// caller cannot read as hidden, and after the search puts names on comment
// authors. The human, searching from a CoOperate window, reads everything; an
// agent reads what the board and map tools would let it read.
// =============================================================================

import path from 'path'
import log from '../logger'
import { BRAND } from '../../shared/brand'
import { localFolderOf } from '../workspaceFolder'
import type { BoardCaller } from '../../shared/boards'
import { boardMapItem, type WorkspaceSearchHit, type WorkspaceSearchItemFolder, type WorkspaceSearchResult } from '../../shared/workspaceSearch'
import { getWorkspaceInfo } from '../workspaceManager'
import { actorStore } from '../actorStore'
import { getWorkspaceBoards } from '../boards/boardService'
import { getWorkspaceMaps } from '../maps/mapService'
import { canRead as canReadBoard } from '../boards/boardOps'
import { canRead as canReadMap } from '../maps/permissions'

/** Who is searching. `human` = the CoOperate window; otherwise an API caller,
 *  with its actor when it has one. */
export type SearchCaller =
  | { kind: 'human' }
  | { kind: 'api'; actor?: BoardCaller['actor']; humanAccess?: boolean }

export interface BoardMapSources {
  workspaceRoot: (workspaceId: string) => string | undefined
  boards: (workspaceId: string) => Promise<{ list(): Array<{ folder: string; read(): { board: Parameters<typeof canReadBoard>[1] } }> }>
  maps: (workspaceId: string) => Promise<{ list(): Array<{ folder: string; read(): { map: Parameters<typeof canReadMap>[1] } }> }>
  warn: (message: string, error: unknown) => void
  /** A joined workspace's folders, asked of its server (Remote Works Like Local REQ-004); null
   *  when this app's own registries apply. */
  served?: (workspaceId: string) => Promise<WorkspaceSearchItemFolder[] | null>
}

const defaultSources: BoardMapSources = {
  // This computer's folder; a joined workspace's boards and maps are its server's (`served`).
  workspaceRoot: (workspaceId) => localFolderOf(getWorkspaceInfo(workspaceId)?.rootPath),
  boards: getWorkspaceBoards,
  maps: getWorkspaceMaps,
  warn: (message, error) => log.warn(message, error),
  served: async workspaceId => (await import('../serve/joinedSearch')).joinedSearchScope<WorkspaceSearchItemFolder>(workspaceId, 'boardMapFolders'),
}

/** A caller with no actor owns and takes part in nothing. */
const NOBODY: BoardCaller['actor'] = { id: 'agent:none', kind: 'agent', displayName: '' }

/** The board and map folders to read as items for this caller: a joined workspace's from its
 *  server, for the person (Remote Works Like Local REQ-004); none for a folder elsewhere that
 *  isn't joined. A service that fails to load is logged and skipped, so file search still works. */
export async function boardMapSearchScope(workspaceId: string, caller: SearchCaller, sources: BoardMapSources = defaultSources): Promise<WorkspaceSearchItemFolder[]> {
  const served = caller.kind === 'human' ? await sources.served?.(workspaceId) : null
  if (served) return served
  const root = sources.workspaceRoot(workspaceId)
  if (!root) return []
  const actor = caller.kind === 'api' ? caller.actor ?? NOBODY : undefined
  const sessionCaller = actor ? { actor, sessionKey: '' } : undefined
  const folders: WorkspaceSearchItemFolder[] = []
  const relative = (folder: string) => path.relative(root, folder)
  try {
    for (const store of (await sources.boards(workspaceId)).list()) {
      const hidden = sessionCaller !== undefined && !canReadBoard(sessionCaller, store.read().board)
      folders.push({ path: relative(store.folder), kind: 'board', ...(hidden ? { hidden } : {}) })
    }
  } catch (error) { sources.warn('[workspace-search] boards unavailable for search', error) }
  try {
    for (const store of (await sources.maps(workspaceId)).list()) {
      const mapCaller = sessionCaller && { ...sessionCaller, ...(caller.kind === 'api' && caller.humanAccess ? { humanAccess: true } : {}) }
      const hidden = mapCaller !== undefined && !canReadMap(mapCaller, store.read().map)
      folders.push({ path: relative(store.folder), kind: 'map', ...(hidden ? { hidden } : {}) })
    }
  } catch (error) { sources.warn('[workspace-search] maps unavailable for search', error) }
  return folders
}

const PART_LABEL = { name: 'Name', title: englishT('main:workItemSearch.titleHeading'), description: 'Description', linkNote: 'Link note', comment: 'Comment' } as const

export function authorName(authorId: string, lookup: (id: string) => string | undefined = id => actorStore.getActor(id)?.displayName): string {
  if (authorId === 'system:cate') return BRAND.name
  return lookup(authorId) || authorId
}

/** Name comment authors and give board and map hits a plain label agents can
 *  read (`Comment · Pi · 2026-11-02`). File hits are left as they are. */
export function enrichBoardMapHits(result: WorkspaceSearchResult, lookup?: (id: string) => string | undefined): WorkspaceSearchResult {
  const hits = result.hits.map((hit): WorkspaceSearchHit => {
    const item = boardMapItem(hit)
    if (!item) return hit
    const comment = item.comment
    if (!comment) return { ...hit, sectionLabel: PART_LABEL[item.part] }
    const author = authorName(comment.authorId, lookup)
    return { ...hit, sectionLabel: `${PART_LABEL.comment} · ${author} · ${comment.at.slice(0, 10)}`, item: { ...item, comment: { ...comment, author } } }
  })
  return { ...result, hits }
}
