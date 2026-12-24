import type { Actor } from '../../shared/types'
import type { BoardDetailResult, BoardStatePayload } from '../../shared/boardBridge'
import type { BoardRecord, BoardSnapshot, CardSummary } from '../../shared/boards'
import { PROJECT_DIR } from '../../shared/brandFolders'
export const date = '2026-09-14T10:00:00.000Z'
export const now = Date.parse('2026-09-14T10:10:00.000Z')
export const actors = [{ id: 'human:one', kind: 'human', displayName: 'Matt', color: '#5AC8B8' }, { id: 'agent:one', kind: 'agent', displayName: 'Alice', color: '#5AC8B8' }] as Actor[]
export const board: BoardRecord = { id: 'board:one', name: 'Research', slug: 'research', owner: 'agent:one', created_by: 'agent:one', created_at: date, updated_at: date, archived_at: null, visibility: 'private', participants: actors.map(actor => actor.id), stalled_after_minutes: 5, long_running_after_minutes: 60, path: `${PROJECT_DIR}/boards/research`, class: 'scratch', columns: [{ id: 'todo', name: 'To-do', order: 0 }, { id: 'flight', name: 'In-flight', order: 1, wip_limit: 1 }, { id: 'done', name: 'Done', order: 2, terminal: true }] }
export function card(overrides: Partial<CardSummary> = {}): CardSummary {
  return { id: 'card-hidden-id', title: 'Read X', status: 'todo', order: 'a0', assignee: null, blocks: [], waits_for: [], blocked_on: null, linked_interrupts: [], created_at: date, updated_at: date, work_started_at: null, entered_column_at: date, last_activity_at: date, archived_at: null, filename: 'a0-read-x.card.md', comment_count: 0, ...overrides }
}
export function snapshot(cards: CardSummary[] = [card()]): BoardSnapshot { return { board, columns: board.columns.map(column => ({ column, cards: cards.filter(card => card.status === column.id && !card.archived_at) })), archived: cards.filter(card => card.archived_at) } }
export function payload(cards?: CardSummary[]): BoardStatePayload { return { workspaceId: 'ws', actors, humanActorId: 'human:one', boards: [snapshot(cards)] } }
export function detail(overrides: Partial<BoardDetailResult['card']> = {}): BoardDetailResult {
  const { comment_count: _count, ...base } = card()
  return { card: { ...base, description: 'Research notes', comments: [], ...overrides }, history: [], interrupts: [] }
}
