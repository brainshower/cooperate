// =============================================================================
// Extension items for workspace search (Extensions REQ-053).
//
// The search runtime reads the records of extension items as items, but only
// the main process knows which folders are items (the item registry) and which
// extensions are installed. This module hands the runtime the folder of every
// registered item, wherever it is saved, and after the search puts the names a
// person reads on each hit: the extension's name and icon, and the record's and
// the item's kind in the extension's words. An extension that was removed keeps
// its last name and has no icon.
// =============================================================================

import log from '../logger'
import { localFolderOf } from '../workspaceFolder'
import type { ExtensionItemView } from '../../shared/extensionData'
import { extensionItem, type WorkspaceSearchHit, type WorkspaceSearchItemFolder, type WorkspaceSearchResult } from '../../shared/workspaceSearch'
import type { DataCaller } from '../extensionData/types'
import { getWorkspaceInfo } from '../workspaceManager'
import type { SearchCaller } from './boardMapSearchScope'

export interface ExtensionSearchSources {
  /** The workspace's folder on this computer; undefined for a remote workspace. */
  workspaceRoot: (workspaceId: string) => string | undefined
  /** Every registered item of the workspace, archived ones too. */
  items: (workspaceId: string) => Promise<Array<Pick<ExtensionItemView, 'extension' | 'path' | 'archived' | 'missing'>>>
  /** Whether the caller may know of an extension's items (one still being checked is its building chat's alone). */
  visible: (extensionId: string, viewer: DataCaller) => boolean | Promise<boolean>
  warn: (message: string, error: unknown) => void
  /** A joined workspace's item folders, asked of its server (Remote Works Like Local REQ-004);
   *  null when this app's own registry applies. */
  served?: (workspaceId: string, options: { includeArchived?: boolean }) => Promise<WorkspaceSearchItemFolder[] | null>
}

const defaultSources: ExtensionSearchSources = {
  // This computer's folder; a joined workspace's items are its server's (`served`).
  workspaceRoot: (workspaceId) => localFolderOf(getWorkspaceInfo(workspaceId)?.rootPath),
  items: async workspaceId => (await (await import('../extensionData/extensionDataService')).getWorkspaceItems(workspaceId)).listViews(),
  // Loaded when first asked, so the search handlers do not pull the data service in at startup.
  visible: async (extensionId, viewer) => {
    const { extensionCatalogue } = await import('../extensionData/extensionDataService')
    return extensionCatalogue.find(extensionId, viewer) !== undefined || extensionCatalogue.get(extensionId) === undefined
  },
  warn: (message, error) => log.warn(message, error),
  served: async (workspaceId, options) => (await import('../serve/joinedSearch')).joinedSearchScope<WorkspaceSearchItemFolder>(workspaceId, 'extensionFolders', [options]),
}

/** The folder of every registered extension item, to read as items for this
 *  caller. An archived item's folder is hidden unless archived results were
 *  asked for; so is the folder of an extension the caller may not know of.
 *  Hidden folders are still passed, so none of their files turns up as a file
 *  result. Empty for a remote workspace. A registry that fails to load is
 *  logged and skipped, so the rest of the search works. */
export async function extensionSearchScope(workspaceId: string, caller: SearchCaller, options: { includeArchived?: boolean } = {}, sources: ExtensionSearchSources = defaultSources): Promise<WorkspaceSearchItemFolder[]> {
  // A joined workspace's, for the person: the server's registry (Remote Works Like Local REQ-004).
  const served = caller.kind === 'human' ? await sources.served?.(workspaceId, options.includeArchived === true ? { includeArchived: true } : {}) : null
  if (served) return served
  if (!sources.workspaceRoot(workspaceId)) return []
  const viewer: DataCaller = caller.kind === 'human' ? { kind: 'user' }
    : { kind: 'agent', id: caller.actor?.id ?? 'agent:none', name: caller.actor?.displayName ?? '' }
  try {
    const folders: WorkspaceSearchItemFolder[] = []
    for (const item of await sources.items(workspaceId)) {
      if (item.missing) continue
      const hidden = (item.archived && options.includeArchived !== true) || !(await sources.visible(item.extension, viewer))
      folders.push({ path: item.path, kind: 'extension', ...(hidden ? { hidden } : {}) })
    }
    return folders
  } catch (error) {
    sources.warn('[workspace-search] extension items unavailable for search', error)
    return []
  }
}

/** What the hits say about an extension: its name (the user's, else its own;
 *  its last one once removed), its icon, and its kinds in its own words. */
export interface SearchedExtension {
  name: string
  icon?: string
  removed: boolean
  recordLabel: (kind: string) => string | undefined
  kindLabel: (kind: string) => string | undefined
}

async function installedLookup(): Promise<(id: string) => SearchedExtension | undefined> {
  const registry = (await import('../extensions/installedExtensions')).installedExtensions()
  return (id) => {
    const entry = registry.entry(id)
    if (!entry) return undefined
    const view = registry.view(entry)
    return {
      name: view.name, removed: view.removed, ...(view.icon && !view.removed ? { icon: view.icon } : {}),
      recordLabel: kind => entry.declaration.data.recordKinds[kind]?.label,
      kindLabel: kind => entry.declaration.data.itemKinds[kind]?.label,
    }
  }
}

/** Name the extension and the kinds on every extension hit and on the counts
 *  per extension, and give each hit a plain label agents can read
 *  (`note · Vendor renewal`; `board` for an item found by its own name). An extension CoOperate never knew is shown as
 *  removed, under its id. The counts are ordered for the chips: most results
 *  first. Other hits are left as they are. */
export async function enrichExtensionHits(result: WorkspaceSearchResult, lookup?: (id: string) => SearchedExtension | undefined): Promise<WorkspaceSearchResult> {
  if (!result.extensions?.length && !result.hits.some(hit => extensionItem(hit))) return result
  const find = lookup ?? await installedLookup()
  const known = new Map<string, SearchedExtension | undefined>()
  const of = (id: string): SearchedExtension | undefined => { if (!known.has(id)) known.set(id, find(id)); return known.get(id) }
  const named = (id: string) => {
    const extension = of(id)
    return { name: extension?.name ?? id, ...(extension?.icon ? { icon: extension.icon } : {}), ...(extension && !extension.removed ? {} : { removed: true }) }
  }
  const hits = result.hits.map((hit): WorkspaceSearchHit => {
    const item = extensionItem(hit)
    if (!item) return hit
    const extension = of(item.extension)
    const { name: extensionName, ...shown } = named(item.extension)
    const kindLabel = extension?.kindLabel(item.kind) ?? item.kind
    // The item itself, found by its name: it says what kind of thing it is.
    if (item.recordKind === undefined) return { ...hit, sectionLabel: kindLabel, item: { ...item, extensionName, ...shown, kindLabel } }
    const recordLabel = extension?.recordLabel(item.recordKind) ?? item.recordKind
    return { ...hit, sectionLabel: `${recordLabel} · ${item.name}`, item: { ...item, extensionName, ...shown, recordLabel, kindLabel } }
  })
  // Most results first; of equals, installed extensions before removed ones, then by name.
  const extensions = result.extensions?.map(entry => ({ ...entry, ...named(entry.id) }))
    .sort((a, b) => b.count - a.count || Number(a.removed === true) - Number(b.removed === true) || a.name.localeCompare(b.name))
  return { ...result, hits, ...(extensions ? { extensions } : {}) }
}
