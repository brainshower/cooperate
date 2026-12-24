import type { DocumentSection } from '../runtime/extract/handles'

/** What a result is: a file, something on a board or a map, a chat, an artifact,
 *  or a record of an extension's item. */
export type WorkspaceSearchKind = 'file' | 'board' | 'map' | 'chat' | 'artifact' | 'extension'
export const WORKSPACE_SEARCH_KINDS: readonly WorkspaceSearchKind[] = ['file', 'board', 'map', 'chat', 'artifact', 'extension']
/** Result groups per kind. `extension` (every extension's together) is absent from results kept from before extensions were searched. */
export type WorkspaceSearchKindCounts = Record<Exclude<WorkspaceSearchKind, 'extension'>, number> & { extension?: number }
/** An extension's id, as a search may be narrowed to one. */
export const SEARCH_EXTENSION_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/
export type SearchItemKind = 'board' | 'card' | 'map' | 'mapItem'
/** The piece of an item a hit matched. */
export type SearchItemPart = 'name' | 'title' | 'description' | 'linkNote' | 'comment'

/** A board or map folder, or the folder of an extension's item, that the
 *  search reads as items. Set only by the main process; `hidden` folders are
 *  indexed but never returned to this caller. */
export interface WorkspaceSearchItemFolder {
  /** Workspace-relative folder path. */
  path: string
  kind: 'board' | 'map' | 'extension'
  hidden?: boolean
}

/** What a board or map hit is. File hits carry none. */
export interface WorkspaceSearchItem {
  kind: SearchItemKind
  container: { kind: 'board' | 'map'; id: string; name: string }
  /** The card or map item id; absent for a board or map entry. */
  id?: string
  /** The board or map name, or the card or item title. */
  title: string
  /** A card's column name, or a map item's parent item title. */
  location?: string
  /** Non-archived cards or items; board and map entries only. */
  count?: number
  archived: boolean
  /** Workspace-relative item folder. */
  folder: string
  part: SearchItemPart
  /** `author` is the display name the main process resolves from `authorId`. */
  comment?: { index: number; authorId: string; author?: string; at: string }
}

/** What a hit in an extension's item is: one record of it, or the item itself
 *  when its name matched (then there is no record kind or summary, the part is
 *  `name`, and the hit has no `record`). The index knows the ids and the item's
 *  name; the main process adds the names a person reads. */
export interface WorkspaceSearchExtensionItem {
  /** The item's id. */
  id: string
  /** The id of the extension that owns the item. */
  extension: string
  /** The item's kind, as the extension declares it. */
  kind: string
  /** The item's name. */
  name: string
  archived: boolean
  /** Workspace-relative item folder. */
  folder: string
  /** The matched record's kind and its summary. Absent when the item's own name matched. */
  recordKind?: string
  summary?: string
  /** What matched: the record's text (`body`), the field of this name, or the item's own `name`. */
  part: string
  /** The extension's name: the user's, else its own; its last one once removed. Set by the main process. */
  extensionName?: string
  /** The extension's icon name. Left out of a removed extension. Set by the main process. */
  icon?: string
  /** The extension is no longer installed. Set by the main process. */
  removed?: boolean
  /** The record kind and the item kind in the extension's words ("note", "board"). Set by the main process. */
  recordLabel?: string
  kindLabel?: string
}

/** How many results one extension has, for its chip. */
export interface WorkspaceSearchExtensionCount {
  id: string
  count: number
  /** Set by the main process, as on a hit. */
  name?: string
  icon?: string
  removed?: boolean
}

/** A board or map hit's item, or undefined for any other hit. */
export function boardMapItem(hit: Pick<WorkspaceSearchHit, 'item'>): WorkspaceSearchItem | undefined {
  return hit.item && 'container' in hit.item ? hit.item : undefined
}
/** An extension hit's item, or undefined for any other hit. */
export function extensionItem(hit: Pick<WorkspaceSearchHit, 'item'>): WorkspaceSearchExtensionItem | undefined {
  return hit.item && 'extension' in hit.item ? hit.item : undefined
}

/** A chat the search reads. Set only by the main process. */
export interface WorkspaceSearchChatSource {
  archived?: boolean
  id: string
  title: string
  /** Workspace-relative transcript path; absent when the chat has none inside the workspace. */
  transcript?: string
  parentId?: string
  /** A worker chat's agent name, for its replies. */
  workerName?: string
  private?: boolean
  /** Indexed, never returned to this caller. */
  hidden?: boolean
}

/** An artifact the search finds by its label. Set only by the main process.
 *  Nothing inside the artifact's folder is ever read or returned (Artifacts INV-05). */
export interface WorkspaceSearchArtifactSource {
  id: string
  label: string
  /** Workspace-relative folder; its files are left out of the file results. */
  folder?: string
}

/** What an artifact hit is: found by label, opened in the viewer. */
export interface WorkspaceSearchArtifact {
  id: string
  label: string
}

/** The piece of a chat a hit matched. */
export type SearchChatPart = 'title' | 'user' | 'reply' | 'webResult' | 'pageRead'

/** What a chat hit is. */
export interface WorkspaceSearchChat {
  archived?: boolean
  link?: string
  id: string
  title: string
  parent?: { id: string; title: string }
  private?: boolean
  part: SearchChatPart
  /** Transcript entry id; absent for a title part. */
  entryId?: string
  /** A web result part's tool call. */
  toolCallId?: string
  /** ISO time of the part. */
  at?: string
  /** ISO time of the chat's latest part. */
  lastAt?: string
  /** The chat's first message, shown for a title match. */
  firstMessage?: string
  /** Who wrote the part (`You`, `Pi`, a worker's name). Set by the main process. */
  author?: string
}

export interface WorkspaceSearchOptions {
  /** Main only. Read names for a new chat without indexing document bodies. */
  startingPoints?: boolean
  query: string
  mode?: 'rank' | 'regex' | 'literal' | 'filename'
  limit?: number
  cursor?: string
  includes?: string[]
  excludes?: string[]
  respectIgnore?: boolean
  matchCase?: boolean
  wholeWord?: boolean
  /** Only these kinds of results. Absent = all. */
  kinds?: WorkspaceSearchKind[]
  /** Of extension results, only these extensions' (by id). Absent = every extension. */
  extensions?: string[]
  /** Return archived boards, cards, maps and map items, and the records of archived extension items, too. */
  includeArchived?: boolean
  /** Main process only: the board and map folders, and the extension item folders, to read as items. */
  itemFolders?: WorkspaceSearchItemFolder[]
  /** Main process only: the chats to read. */
  chats?: WorkspaceSearchChatSource[]
  /** Main process only: the artifacts, found by label. */
  artifacts?: WorkspaceSearchArtifactSource[]
}
export interface WorkspaceSearchHit {
  path: string
  section: string
  sectionLabel: string
  score?: number
  snippet: string
  line?: number
  /** Text mode: the 1-based column of the line's first match, measured on the
   *  source line — `snippet` is windowed 60 characters before the match, so a
   *  column measured on it is wrong past offset 60 (Context Service REQ-020
   *  AC3, GAP-008). */
  column?: number
  /** Present when the hit is a board, card, map or map item (it has a
   *  `container`), or a record of an extension's item (it has an `extension`). */
  item?: WorkspaceSearchItem | WorkspaceSearchExtensionItem
  /** An extension hit: the id of the record that matched, in `item`. Absent when the item's own name matched. */
  record?: string
  /** Present when the hit is a chat. */
  chat?: WorkspaceSearchChat
  /** Present when the hit is an artifact. Such a hit has no path, section or
   *  snippet (all empty): open it by `artifact.id`. */
  artifact?: WorkspaceSearchArtifact
}
export interface WorkspaceSearchStatus {
  indexed: number
  total: number
  failed: number
  failures: { path: string; reason: string }[]
  /** Files kept only in the cloud (not on this computer), so not searched. */
  onlineOnly?: number
  /** Files still being read into the index; results may be incomplete. */
  indexing?: { done: number; total: number }
}
export interface WorkspaceSearchResult {
  startingPoints?: import('./startingPoints').StartingItem[]
  hits: WorkspaceSearchHit[]
  stats: WorkspaceSearchStatus
  cursor?: string
  truncated?: boolean
  /** Result groups of each kind, before the kind filter and paging. */
  kindCounts?: WorkspaceSearchKindCounts
  /** The extensions with results, most results first: `kindCounts.extension` split by extension. */
  extensions?: WorkspaceSearchExtensionCount[]
}
export interface WorkspaceSearchPinRequest {
  query: string
  results?: WorkspaceSearchResult
  /** The submitted session the results were made with, so the pinned panel
   *  renders and reports the same mode and filters (REQ-020 AC2, GAP-029). */
  mode?: 'ranked' | 'text'
  includes?: string[]
  excludes?: string[]
  isRegex?: boolean
  matchCase?: boolean
  wholeWord?: boolean
  respectIgnore?: boolean
  kinds?: WorkspaceSearchKind[]
  extensions?: string[]
  includeArchived?: boolean
}
export interface WorkspaceSearchPinMainRequest extends WorkspaceSearchPinRequest {
  workspaceId: string
}
export interface WorkspaceReadResult {
  sourcePath: string
  format: string
  text: string
  sections: DocumentSection[]
}
export interface WorkspaceOutlineResult {
  sections: Omit<DocumentSection, 'text' | 'startLine' | 'endLine'>[]
  metadata: { sourcePath: string; format: string }
}
