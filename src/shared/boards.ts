import type { Actor } from './types'

export interface BoardColumn { id: string; name: string; order: number; wip_limit?: number; terminal?: boolean }
export interface BoardConfig {
  temporary?: boolean
  id: string; name: string; slug: string; owner: string; created_by: string
  owner_role?: string | null; owner_model?: string | null
  created_at: string; updated_at: string; archived_at: string | null
  visibility: 'private' | 'workspace'; visibility_explicit?: boolean; participants: string[]
  stalled_after_minutes: number; long_running_after_minutes: number; columns: BoardColumn[]
  /** Phase 12.2 R5: what the board is for. Absent on older boards. */
  description?: string
}
export interface BoardRecord extends BoardConfig { path: string; class: 'scratch' | 'project-tree' }
export type BoardDiscoveryEntry = Pick<BoardRecord, 'id' | 'name' | 'visibility' | 'archived_at'> & { access: 'request-required' }
export type BoardListEntry = BoardDiscoveryEntry | (BoardRecord & { access: 'participant' | 'readable' })
export interface NodeFields {
  id: string; order: string; title: string; created_at: string; updated_at: string; archived_at: string | null
}
export interface MapNodeFrontmatter extends NodeFields { parent: string | null; status?: never; links: Array<{ other: string; note?: string }>; open?: true }
export interface CardFrontmatter extends NodeFields {
  status: string; parent?: never; assignee: string | null; blocks: string[]; waits_for: string[]
  blocked_on: string | null; linked_interrupts: string[]
  work_started_at: string | null; entered_column_at: string; last_activity_at: string
}
export type NodeFrontmatter = CardFrontmatter | MapNodeFrontmatter
export type NodeRecord = NodeFrontmatter & { description: string; comments: CardComment[]; filename: string }
export interface CardComment { text: string; author: string; timestamp: string }
export interface CardRecord extends CardFrontmatter { description: string; comments: CardComment[]; filename: string }
export interface CardSummary extends CardFrontmatter { stalledIdleMinutes?: number; filename: string; comment_count: number }
export interface BoardSnapshot { board: BoardRecord; columns: Array<{ column: BoardColumn; cards: CardSummary[] }>; archived: CardSummary[]; history?: BoardHistoryEvent[]; handoff?: import('./handoff').HandoffState }
export interface BoardShowResult { board: BoardRecord; columns: Array<{ column: BoardColumn; cards: CardSummary[] }> }
export interface BoardCaller { actor: Pick<Actor, 'id' | 'kind' | 'displayName'>; sessionKey: string
  selectedBoard?: (boardId: string, cardId?: string, columnId?: string) => boolean
}
export type BoardPosition = 'top' | 'bottom' | number
export type BoardHistoryAction = 'board-created' | 'board-renamed' | 'board-relocated' | 'board-settings-changed'
  | 'column-added' | 'column-renamed' | 'column-removed' | 'column-reordered' | 'participant-added' | 'participant-removed'
  | 'participant-requested' | 'participant-request-declined' | 'card-created' | 'card-edited' | 'card-moved'
  | 'card-reordered' | 'card-assigned' | 'card-linked' | 'card-unlinked' | 'comment-added' | 'comment-removed' | 'interrupt-raised'
  | 'interrupt-resolved' | 'blocked-set' | 'blocked-cleared' | 'escalation-raised' | 'escalation-resolved'
  | 'card-archived' | 'card-restored' | 'card-deleted' | 'worker-exited' | 'board-archived' | 'board-deleted'
  | 'handoff-released' | 'handoff-applied' | 'seen'
export interface BoardHistoryEvent { ts: string; actor: string; action: BoardHistoryAction; card?: string; [field: string]: unknown }
export type BoardEventInput = Omit<BoardHistoryEvent, 'ts'> & { actor: string; action: BoardHistoryAction }
export interface BoardOperationMap {
  create: { name: string; temporary?: boolean; columns?: string[]; template?: string; at?: string; visibility?: BoardConfig['visibility']; description?: string }
  list: { archived?: boolean }; show: { board: string; column?: string }; open: { path: string }
  add: { board: string; title: string; column?: string; assign?: string; position?: BoardPosition; description?: string }
  edit: { card: string; title?: string; description?: string }
  move: { card?: string; cards?: string[]; column?: string; position?: BoardPosition }; reorder: { card: string; position: BoardPosition }
  assign: { card: string; actor: string | null }; comment: { card: string; text: string }
  uncomment: { card: string; index: number; timestamp?: string; author?: string; text?: string }
  link: { card: string; blocks?: string; waitsFor?: string }; unlink: { card: string; blocks?: string; waitsFor?: string }
  setBlocked: { card: string; blockedOn: string | null }; archive: { card: string }; restore: { card: string }; delete: { card: string }
  next: { board: string; column?: string }; relocate: { board: string; path: string; visibility?: BoardConfig['visibility'] }
  invite: { board: string; actor: string }; remove: { board: string; actor: string }; join: { board: string; narrative: string }
  rename: { board: string; name: string }; columnAdd: { board: string; name: string; after?: string; wip?: number; terminal?: boolean }
  columnReorder: { board: string; columns: string[] }
  columnRename: { board: string; column: string; name: string }; columnRemove: { board: string; column: string }
  settings: { board: string; stalledAfter?: number; longRunningAfter?: number; visibility?: BoardConfig['visibility']; unarchive?: boolean; keep?: boolean; description?: string }
  archiveBoard: { board: string }; deleteBoard: { board: string }
  readCard: { card: string }; history: { board: string; since?: string; until?: string }
  changes: { board: string; since?: string; limit?: number }
  release: { board: string; note?: string; role?: string; model?: string }
  seen: { board: string; id: string }
}
export type BoardOperation = keyof BoardOperationMap
export type BoardOperationRequest = { [K in BoardOperation]: { workspaceId: string; operation: K; args: BoardOperationMap[K] } }[BoardOperation]
/** A refused board or map operation. `message` is English (CLI, agents, logs).
 *  `messageRef` is sent only to the human's UI, for the refusals it can reach:
 *  the renderer shows that resource in the display language. */
export interface BoardFailure { ok: false; code: string; message: string; messageRef?: import('./i18n').MessageRef }
export interface BoardMutationResult { ok: true; board?: BoardRecord; card?: CardRecord | null }

/** Legacy trackers have no lifetime flag. Offer a review only when both the chat
 * and its creation history identify the board. Automatic worker grants use a human actor. */
export function isLegacyTracker(board: BoardRecord, history: BoardHistoryEvent[] | undefined, creator?: Pick<Actor, 'id' | 'kind' | 'todoBoardId'>): boolean {
  return board.temporary === undefined && !board.archived_at && board.class === 'scratch'
    && creator?.kind === 'agent' && creator.id === board.created_by && creator.todoBoardId === board.id
    && board.owner === creator.id && /(?:^|[\\/])todo-[a-f0-9]{10}(?:-[a-f0-9]{6})?$/.test(board.path)
    && !!history?.some(event => event.action === 'board-created' && event.actor === creator.id)
    && !history.some(event => event.actor.startsWith('human:') && !['seen', 'interrupt-resolved'].includes(event.action)
      && !(event.action === 'participant-added' && event.via === 'inherited'))
}
