import type { CardComment, MapNodeFrontmatter } from './boards'
export type { MapNodeFrontmatter } from './boards'
export interface MapConfig {
  id: string; name: string; slug: string; owner: string; owner_role?: string | null; owner_model?: string | null
  created_by: string; created_at: string; updated_at: string; archived_at: string | null
  visibility: 'private' | 'workspace'; visibility_explicit?: boolean; participants: string[]
  /** Phase 12.2 R5: what the map is for. Absent on older maps. */
  description?: string
}
export interface MapRecord extends MapConfig { path: string; class: 'scratch' | 'project-tree' }
export type MapDiscoveryEntry = Pick<MapRecord, 'id' | 'name' | 'visibility' | 'archived_at'> & { access: 'request-required' }
export type MapListEntry = MapDiscoveryEntry | (MapRecord & { access: 'participant' | 'readable' })
export interface MapNodeRecord extends MapNodeFrontmatter { description: string; comments: CardComment[]; filename: string }
export interface MapNodeSummary extends MapNodeFrontmatter { filename: string; comment_count: number }
export type MapHistoryAction = 'node-created' | 'node-edited' | 'node-moved' | 'node-reordered' | 'node-linked' | 'node-unlinked'
  | 'comment-added' | 'comment-removed' | 'node-archived' | 'node-restored' | 'node-deleted' | 'map-created' | 'map-renamed'
  | 'map-relocated' | 'map-settings-changed' | 'participant-added' | 'participant-removed' | 'handoff-released' | 'handoff-applied' | 'handoff-dismissed' | 'seen'
export interface MapHistoryEvent { ts: string; actor: string; action: MapHistoryAction; node?: string; [field: string]: unknown }
export type MapEventInput = Omit<MapHistoryEvent, 'ts'> & { actor: string; action: MapHistoryAction }

/** `humanAccess`: the caller acts with the human's own map access — a voice
 *  conversation's agent (Voice Interface REQ-020 c10, INV-08 amended). It reads
 *  and edits every map the human can, with no `map_join`; human-only and
 *  owner-only verbs keep the agent's own rules. */
export type MapCaller = import('./boards').BoardCaller & { humanAccess?: boolean }
export type MapApplyOp =
  | { op: 'add'; parent: string | null; title: string; body?: string; after?: string | null }
  | { op: 'edit'; id: string; title?: string; body?: string; ifVersion?: string }
  | { op: 'move'; id?: string; ids?: string[]; parent?: string | null; position?: import('./boards').BoardPosition; after?: string | null; ifVersion?: string; ifVersions?: Record<string, string> }
  | { op: 'comment'; id: string; text: string }
  | { op: 'uncomment'; id: string; index: number; timestamp?: string; author?: string; text?: string }
  | { op: 'link'; a: string; b: string; note?: string }
  | { op: 'unlink'; a: string; b: string }
  | { op: 'archive' | 'restore'; id: string }
type Context = { map?: string }
type ReadOptions = Context & { archived?: boolean }
export interface MapOperationMap {
  create: { name: string; at?: string; visibility?: MapConfig['visibility']; description?: string }
  list: { archived?: boolean }
  show: ReadOptions & { depth?: number }
  open: { path: string }
  read: ReadOptions & { id?: string; from?: string; depth?: number }
  search: ReadOptions & { query: string }
  add: Context & Omit<Extract<MapApplyOp, { op: 'add' }>, 'op'>
  edit: Context & Omit<Extract<MapApplyOp, { op: 'edit' }>, 'op'>
  move: Context & Omit<Extract<MapApplyOp, { op: 'move' }>, 'op'>
  comment: Context & { id: string; text: string }
  uncomment: Context & { id: string; index: number; timestamp?: string; author?: string; text?: string }
  link: Context & { a: string; b: string; note?: string }
  unlink: Context & { a: string; b: string }
  archive: Context & { id: string }
  restore: Context & { id: string }
  delete: Context & { id: string }
  apply: Context & { ops: MapApplyOp[] }
  changes: Context & { since?: string; limit?: number }
  release: Context & { to?: string; note?: string; role?: string; model?: string }
  seen: Context & { id: string }
  export: ReadOptions
  history: Context & { since?: string; until?: string }
  relocate: { map: string; path: string; visibility?: MapConfig['visibility'] }
  rename: Context & { name: string }
  settings: Context & { visibility?: MapConfig['visibility']; unarchive?: boolean; description?: string }
  archiveMap: Context
  deleteMap: Context
  invite: Context & { actor: string }
  remove: Context & { actor: string }
  join: Context & { narrative: string }
}
export type MapOperation = keyof MapOperationMap
export type MapOperationRequest = { [K in MapOperation]: { operation: K; args: MapOperationMap[K] } }[MapOperation]
/** Derived read fields are never serialized into node frontmatter. */
export interface MapNodeView extends MapNodeRecord {
  version: string; path: string; depth: number; hidden: boolean; child_count: number
  author?: string; actor_count: number; firstUnreadIndex: number | null
  related: Array<{ id: string; title: string; path: string; note?: string }>
}
export interface MapSnapshot { map: MapRecord; nodes: MapNodeView[]; actorCount: number; history: MapHistoryEvent[]; archivedMatches?: number; handoff?: import('./handoff').HandoffState }
