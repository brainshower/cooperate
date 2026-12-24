import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { WORKSPACE_SEARCH, WORKSPACE_SEARCH_STATUS, WORKSPACE_SEARCH_INDEXING } from '../../shared/ipc-channels'
import { formatLocator } from '../../shared/runtimeLocator'
import type {
  WorkspaceSearchOptions,
  WorkspaceSearchResult,
  WorkspaceSearchStatus,
} from '../../shared/workspaceSearch'
import { resolveLocator } from '../runtime/runtimeManager'
import { windowFromEvent } from '../windowRegistry'
import { getWorkspaceInfo } from '../workspaceManager'
import { MessageError, tagErrors } from '../../shared/i18n/messageError'
import { SEARCH_EXTENSION_ID, WORKSPACE_SEARCH_KINDS, type WorkspaceSearchKind } from '../../shared/workspaceSearch'
import { boardMapSearchScope, enrichBoardMapHits } from '../search/boardMapSearchScope'
import { chatSearchScope } from '../search/chatSearchScope'
import { artifactSearchScope, stripArtifactHits } from '../search/artifactSearchScope'
import { enrichExtensionHits, extensionSearchScope } from '../search/extensionSearchScope'
import { joinedSearchNames } from '../serve/joinedSearch'
import { PROJECT_DIR } from '../../shared/brandFolders'

const SEARCH_MODES = new Set<NonNullable<WorkspaceSearchOptions['mode']>>([
  'rank',
  'regex',
  'literal',
  'filename',
])

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

/** The search options a caller may set. Board and map folders, chats and
 *  artifacts are never taken from a caller: the main process adds them. */
export function sanitizeOptions(value: unknown): WorkspaceSearchOptions {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const mode = typeof raw.mode === 'string' && SEARCH_MODES.has(raw.mode as NonNullable<WorkspaceSearchOptions['mode']>)
    ? raw.mode as NonNullable<WorkspaceSearchOptions['mode']>
    : 'rank'
  const numericLimit = typeof raw.limit === 'number' && Number.isFinite(raw.limit) ? Math.floor(raw.limit) : 20
  const cursor = typeof raw.cursor === 'string' && /^\d+$/.test(raw.cursor) ? raw.cursor : undefined

  return {
    query: typeof raw.query === 'string' ? raw.query : '',
    mode,
    limit: Math.max(1, Math.min(1000, numericLimit)),
    ...(cursor !== undefined ? { cursor } : {}),
    includes: stringArray(raw.includes),
    excludes: stringArray(raw.excludes),
    respectIgnore: raw.respectIgnore !== false,
    matchCase: raw.matchCase === true,
    wholeWord: raw.wholeWord === true,
    ...searchKindOptions(raw),
  }
}

/** `kinds` (known values only), `extensions` (ids) and `includeArchived`, for any caller. */
export function searchKindOptions(raw: Record<string, unknown>): Pick<WorkspaceSearchOptions, 'kinds' | 'extensions' | 'includeArchived'> {
  const kinds = Array.isArray(raw.kinds) ? raw.kinds.filter((kind): kind is WorkspaceSearchKind => WORKSPACE_SEARCH_KINDS.includes(kind as WorkspaceSearchKind)) : []
  const extensions = Array.isArray(raw.extensions) ? raw.extensions.filter((id): id is string => typeof id === 'string' && SEARCH_EXTENSION_ID.test(id)) : []
  return { ...(kinds.length ? { kinds: [...new Set(kinds)] } : {}), ...(extensions.length ? { extensions: [...new Set(extensions)] } : {}), ...(raw.includeArchived === true ? { includeArchived: true } : {}) }
}

function encodeStatus(runtimeId: string, status: WorkspaceSearchStatus): WorkspaceSearchStatus {
  return {
    ...status,
    failures: status.failures.map((failure) => ({
      ...failure,
      path: formatLocator({ runtimeId, path: failure.path }),
    })),
  }
}

export function registerWorkspaceSearchHandlers(): void {
  // Tagged: the search surface is the only caller and shows a rejection
  // through shownText.
  ipcMain.handle(WORKSPACE_SEARCH, tagErrors(async (event: IpcMainInvokeEvent, workspaceId: string, rawOptions: unknown, requestId?: unknown): Promise<WorkspaceSearchResult> => {
    const workspace = getWorkspaceInfo(workspaceId)
    if (!workspace?.rootPath) throw new MessageError({ key: 'panels:search.errors.workspaceNotFound' }, 'workspace-not-found')

    const { runtime, path: root, runtimeId } = resolveLocator(workspace.rootPath)
    if (!runtime.file.workspaceSearch) throw new MessageError({ key: 'panels:search.errors.searchUnavailable' }, 'search-unavailable')
    const access = { ownerWindowId: windowFromEvent(event)?.id, scopeId: workspaceId }
    if (typeof requestId === 'string') {
      // A cheap stat on the owning host, never workspaceStatus (which reconciles).
      // Unknown/permission failures must not be presented as a cold index.
      try {
        await runtime.file.stat(`${root.replace(/[\\/]+$/, '')}/${PROJECT_DIR}/workspace-search.sqlite`, access)
      } catch (error) {
        if (/\bENOENT\b/.test(String(error)) && !event.sender.isDestroyed()) {
          event.sender.send(WORKSPACE_SEARCH_INDEXING, { requestId })
        }
      }
    }
    const options = sanitizeOptions(rawOptions)
    const [boardMapFolders, extensionFolders, chats, artifacts] = await Promise.all([boardMapSearchScope(workspaceId, { kind: 'human' }), extensionSearchScope(workspaceId, { kind: 'human' }, options), chatSearchScope(workspaceId, { kind: 'human' }, undefined, options.includeArchived), artifactSearchScope(workspaceId)])
    const itemFolders = [...boardMapFolders, ...extensionFolders]
    const found = stripArtifactHits(await runtime.file.workspaceSearch(root, { ...options, itemFolders, chats, artifacts }, access))
    // A joined workspace's hits are named by its server, which knows their authors and extensions (Remote Works Like Local REQ-004).
    const named = joinedSearchNames(workspaceId)
    const result = named ? await named(found) : await enrichExtensionHits(enrichBoardMapHits(found))

    return {
      ...result,
      // An artifact hit has no path: it is opened by its id.
      hits: result.hits.map((hit) => hit.artifact ? hit : ({
        ...hit,
        path: formatLocator({ runtimeId, path: hit.path }),
      })),
      stats: encodeStatus(runtimeId, result.stats),
    }
  }))

  ipcMain.handle(WORKSPACE_SEARCH_STATUS, async (event, workspaceId: string): Promise<WorkspaceSearchStatus> => {
    const workspace = getWorkspaceInfo(workspaceId)
    if (!workspace?.rootPath) throw new MessageError({ key: 'panels:search.errors.workspaceNotFound' }, 'workspace-not-found')

    const { runtime, path: root, runtimeId } = resolveLocator(workspace.rootPath)
    if (!runtime.file.workspaceStatus) throw new MessageError({ key: 'panels:search.errors.statusUnavailable' }, 'status-unavailable')
    const status = await runtime.file.workspaceStatus(root, {
      ownerWindowId: windowFromEvent(event)?.id,
      scopeId: workspaceId,
    })
    return encodeStatus(runtimeId, status)
  })
}
