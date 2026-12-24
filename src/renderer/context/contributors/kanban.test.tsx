// jsdom: comment-level addressing from a DOM selection (REQ-010 AC5/AC6).
// Test Plan: context-service §4.1.10
import { describe, expect, it } from 'vitest'
import type { BoardSnapshot, CardComment, CardSummary } from '../../../shared/boards'
import { contributeKanban } from './kanban'

const summary = {
  id: 'k-73', title: 'Wire PTT', order: 'a', created_at: '2026-09-21T09:00:00.000Z', updated_at: '2026-09-21T09:30:00.000Z',
  archived_at: null, status: 'doing', assignee: null, blocked_on: null, blocks: [], waits_for: [], filename: 'k-73.md', comment_count: 2,
} as CardSummary
const other = { ...summary, id: 'k-2', title: 'Second card', status: 'todo', comment_count: 0 } as CardSummary
const snapshot: BoardSnapshot = {
  board: { id: 'b-1', name: 'Plan', path: '/p', class: 'scratch' } as BoardSnapshot['board'],
  columns: [
    { column: { id: 'todo', name: 'To do', order: 0 }, cards: [other] },
    { column: { id: 'doing', name: 'Doing', order: 1 }, cards: [summary] },
  ],
  archived: [],
}
const comments: CardComment[] = [
  { text: 'first', author: 'agent:alex', timestamp: '2026-09-21T09:12:30.000Z' },
  { text: 'second', author: 'human:matt', timestamp: '2026-09-21T09:40:05.000Z' },
  { text: 'third', author: 'agent:sam', timestamp: '2026-09-21T10:00:00.000Z' },
  { text: 'fourth comment body', author: 'agent:alex', timestamp: '2026-09-21T10:05:00.000Z' },
]

function select(element: Element): Selection {
  const range = document.createRange()
  range.selectNodeContents(element)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  return selection
}

describe('kanban comment selection', () => {
  it('T-U-023 a selection inside [data-comment-index="3"] becomes the comment level; outside rows or panels it does not', () => {
    const panel = document.createElement('div')
    panel.setAttribute('data-panel-host', 'p-1')
    panel.innerHTML = comments.map((comment, index) => `<div data-comment-index="${index}"><span class="body">${comment.text}</span></div>`).join('')
      + '<p id="desc">the description text</p>'
    const other = document.createElement('div')
    other.innerHTML = '<div data-comment-index="1"><span class="body">elsewhere</span></div>'
    document.body.append(panel, other)

    const inRow = contributeKanban({
      boardId: 'b-1', title: 'Plan', snapshot, read: { selected: 'k-73', opened: 'k-73', comments },
      selection: select(panel.querySelector('[data-comment-index="3"] .body')!), panelElement: panel,
    })
    expect(inRow.levels.map((level) => level.kind)).toStrictEqual(['board', 'column', 'card', 'comment'])
    expect(inRow.levels[2]).toStrictEqual({ kind: 'card', id: 'k-73', label: 'Wire PTT' })
    const leaf = inRow.levels[3]
    expect(leaf).toMatchObject({ kind: 'comment', id: null, index: 3, author: 'agent:alex', timestamp: '2026-09-21T10:05:00.000Z', detail: { truncated: false, text: 'fourth comment body' } })
    expect(leaf.label.startsWith('agent:alex · ')).toBe(true)
    expect(leaf.label).toMatch(/^agent:alex · \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(inRow.enrich).toBeUndefined()

    // The pane shows k-73 but the arrow keys moved the selection to
    // k-2 — the comment belongs to the OPENED card, so the path names k-73.
    const arrowedAway = contributeKanban({
      boardId: 'b-1', title: 'Plan', snapshot, read: { selected: 'k-2', opened: 'k-73', comments },
      selection: select(panel.querySelector('[data-comment-index="0"] .body')!), panelElement: panel,
    })
    expect(arrowedAway.levels.map((level) => [level.kind, level.id, level.label])).toStrictEqual([
      ['board', 'b-1', 'Plan'], ['column', 'doing', 'Doing'], ['card', 'k-73', 'Wire PTT'], ['comment', null, expect.stringMatching(/^agent:alex · /)],
    ])
    expect(arrowedAway.levels[3]).toMatchObject({ index: 0, author: 'agent:alex', detail: { truncated: false, text: 'first' } })
    // With no pane open, a comment-row selection cannot be a comment: the selected card leads.
    const noPane = contributeKanban({
      boardId: 'b-1', title: 'Plan', snapshot, read: { selected: 'k-2', opened: null, comments: null },
      selection: select(panel.querySelector('[data-comment-index="0"] .body')!), panelElement: panel,
    })
    expect(noPane.levels.map((level) => [level.kind, level.id])).toStrictEqual([['board', 'b-1'], ['column', 'todo'], ['card', 'k-2']])

    const outsideRows = contributeKanban({
      boardId: 'b-1', title: 'Plan', snapshot, read: { selected: 'k-73', opened: 'k-73', comments },
      selection: select(panel.querySelector('#desc')!), panelElement: panel,
    })
    expect(outsideRows.levels.map((level) => level.kind)).toStrictEqual(['board', 'column', 'card'])

    const otherPanel = contributeKanban({
      boardId: 'b-1', title: 'Plan', snapshot, read: { selected: 'k-73', opened: 'k-73', comments },
      selection: select(other.querySelector('.body')!), panelElement: panel,
    })
    expect(otherPanel.levels.map((level) => level.kind)).toStrictEqual(['board', 'column', 'card'])
    panel.remove(); other.remove()
  })
})
