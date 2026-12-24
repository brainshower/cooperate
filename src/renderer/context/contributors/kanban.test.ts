// Test Plan: context-service §4.1.4, context-service §4.1.10
import { describe, expect, it } from 'vitest'
import type { BoardSnapshot, CardSummary } from '../../../shared/boards'
import { contributeKanban, relationRefs } from './kanban'

function card(id: string, title: string, extra: Partial<CardSummary> = {}): CardSummary {
  return {
    id, title, order: 'a', created_at: '2026-09-21T09:00:00.000Z', updated_at: '2026-09-21T09:30:00.000Z', archived_at: null,
    status: 'doing', assignee: null, blocked_on: null, blocks: [], waits_for: [], filename: `${id}.md`, comment_count: 0, ...extra,
  } as CardSummary
}

const snapshot: BoardSnapshot = {
  board: { id: 'b-1', name: 'Plan', path: '/p', class: 'scratch' } as BoardSnapshot['board'],
  columns: [
    { column: { id: 'todo', name: 'To do', order: 0 }, cards: [card('k-1', 'First')] },
    { column: { id: 'doing', name: 'Doing', order: 1 }, cards: [
      card('k-73', 'Wire PTT', { assignee: 'agent:alex', blocks: ['k-1', 'k-old', 'k-missing'], waits_for: [] }),
      card('k-74', 'Unrelated', { blocks: [], waits_for: [] }),
    ] },
  ],
  archived: [card('k-old', 'Archived one', { status: 'done' })],
}

describe('kanban contributor', () => {
  it('T-U-012 blocks/waitsFor labels resolve from columns and archived; unknown ids keep the id; both keys present', () => {
    expect(relationRefs(snapshot, ['k-1', 'k-old', 'k-missing'])).toStrictEqual([
      { id: 'k-1', label: 'First' }, { id: 'k-old', label: 'Archived one' }, { id: 'k-missing', label: 'k-missing' },
    ])
    const contribution = contributeKanban({ boardId: 'b-1', title: 'Plan', snapshot, read: { selected: 'k-73', opened: null, comments: null }, selection: null, panelElement: null })
    expect(contribution.levels.at(-1)!.relations).toStrictEqual({
      blocks: [{ id: 'k-1', label: 'First' }, { id: 'k-old', label: 'Archived one' }, { id: 'k-missing', label: 'k-missing' }],
      waitsFor: [],
    })
    // Both keys present when both lists are empty.
    const bare = contributeKanban({ boardId: 'b-1', title: 'Plan', snapshot, read: { selected: 'k-74', opened: null, comments: null }, selection: null, panelElement: null })
    expect(bare.levels.at(-1)!.relations).toStrictEqual({ blocks: [], waitsFor: [] })
    expect(Object.keys(bare.levels.at(-1)!.relations!).sort()).toStrictEqual(['blocks', 'waitsFor'])
  })

  it('T-U-022 nothing selected → board; selected card → board › column › card with detail and stubbed enrichment', async () => {
    const none = contributeKanban({ boardId: 'b-1', title: 'Plan', snapshot, read: { selected: null, opened: null, comments: null }, selection: null, panelElement: null })
    expect(none.levels).toStrictEqual([{ kind: 'board', id: 'b-1', label: 'Plan', detail: { truncated: false } }])

    const fetched: string[] = []
    const selected = contributeKanban({
      boardId: 'b-1', title: 'Plan', snapshot, read: { selected: 'k-73', opened: null, comments: null }, selection: null, panelElement: null,
      fetchDescription: (id) => { fetched.push(id); return Promise.resolve('The full description') },
    })
    expect(selected.levels.map((level) => [level.kind, level.id, level.label])).toStrictEqual([
      ['board', 'b-1', 'Plan'], ['column', 'doing', 'Doing'], ['card', 'k-73', 'Wire PTT'],
    ])
    expect(selected.levels[2].detail).toStrictEqual({ truncated: false, assignee: 'agent:alex', updated_at: '2026-09-21T09:30:00.000Z' })
    expect(selected.enrichField).toBe('description')
    await expect(selected.enrich).resolves.toStrictEqual({ detail: { description: 'The full description' } })
    expect(fetched).toStrictEqual(['k-73'])

    // A selection the snapshot no longer knows falls back to the board.
    const stale = contributeKanban({ boardId: 'b-1', title: 'Plan', snapshot, read: { selected: 'gone', opened: null, comments: null }, selection: null, panelElement: null })
    expect(stale.levels.map((level) => level.kind)).toStrictEqual(['board'])
    // No snapshot yet: identity from the panel record.
    const loading = contributeKanban({ boardId: 'b-9', title: 'Loading', snapshot: undefined, read: undefined, selection: null, panelElement: null })
    expect(loading.levels).toStrictEqual([{ kind: 'board', id: 'b-9', label: 'Loading', detail: { truncated: false } }])
  })
})
