// =============================================================================
// kanban contributor — board → column → card → comment (REQ-010, REQ-004).
//
// The board snapshot (columns, card summaries, archived cards) comes from the
// board store; the selected card and the opened card's comments come from the
// panel's registered reader. A card's description is not in the snapshot, so
// it is fetched as enrichment from `boardDetail` (REQ-008).
// =============================================================================

import type { BoardSnapshot, CardComment, CardSummary } from '../../../shared/boards'
import type { ContextContribution, ContextLevel, RelationRef } from '../../../shared/contextCapture'
import { useBoardStore } from '../../kanban/boardStore'
import { kanbanSelectionReaders, type KanbanSelectionRead } from '../readers'
import { defineContributor, minuteStamp, rangeWithin, selectedText, selectionAncestor } from './contributor'

export interface KanbanReadInput {
  boardId: string | undefined
  title: string
  snapshot: BoardSnapshot | undefined
  read: KanbanSelectionRead | undefined
  selection: Selection | null
  panelElement: Element | null
  fetchDescription?: (cardId: string) => Promise<string>
}

function findCard(snapshot: BoardSnapshot | undefined, id: string): { card: CardSummary; column: { id: string; name: string } | null } | null {
  if (!snapshot) return null
  for (const entry of snapshot.columns) {
    const card = entry.cards.find((candidate) => candidate.id === id)
    if (card) return { card, column: { id: entry.column.id, name: entry.column.name } }
  }
  const archived = snapshot.archived.find((candidate) => candidate.id === id)
  if (archived) return { card: archived, column: null }
  return null
}

/** Label = the linked card's title from the snapshot (columns or archived); an
 *  unknown id resolves to the id itself (REQ-004 AC3). */
export function relationRefs(snapshot: BoardSnapshot | undefined, ids: string[]): RelationRef[] {
  return ids.map((id) => ({ id, label: findCard(snapshot, id)?.card.title ?? id }))
}

export function commentLevel(comment: CardComment, index: number, text: string): ContextLevel {
  return {
    kind: 'comment',
    id: null,
    label: `${comment.author} · ${minuteStamp(comment.timestamp)}`,
    index,
    author: comment.author,
    timestamp: comment.timestamp,
    detail: { truncated: false, text },
  }
}

export function contributeKanban(input: KanbanReadInput): ContextContribution {
  const { snapshot, read } = input
  const board: ContextLevel = {
    kind: 'board',
    id: snapshot?.board.id ?? input.boardId ?? null,
    label: snapshot?.board.name ?? input.title,
  }
  const columnAndCard = (card: CardSummary, column: { id: string; name: string } | null): [ContextLevel, ContextLevel] => [
    column
      ? { kind: 'column', id: column.id, label: column.name }
      : { kind: 'column', id: card.status || null, label: card.status || 'archived' },
    { kind: 'card', id: card.id, label: card.title },
  ]

  // Comment level: a selection inside a `[data-comment-index]` row of this
  // panel's detail pane. Rows elsewhere, or in another panel, never count.
  // The row belongs to the OPENED card's pane, which the arrow keys can leave
  // behind the keyboard selection (REQ-010 AC5), so the column and card above
  // the comment come from `opened`, never from `selected`.
  const row = selectionAncestor(input.selection, input.panelElement, '[data-comment-index]')
  const text = row ? selectedText(input.selection) : ''
  if (row && text && read?.comments && read.opened) {
    const openedCard = findCard(snapshot, read.opened)
    const index = Number(row.getAttribute('data-comment-index'))
    const comment = read.comments[index]
    if (openedCard && comment) {
      const [columnLevel, cardLevel] = columnAndCard(openedCard.card, openedCard.column)
      return { levels: [board, columnLevel, cardLevel, commentLevel(comment, index, text)] }
    }
  }

  // Smart Agent Replies: text selected in the panel is kept on the card it
  // belongs to — a card face's own card, else the card opened in the pane.
  const paneText = rangeWithin(input.selection, input.panelElement) ? selectedText(input.selection).trim() : ''
  const face = paneText ? selectionAncestor(input.selection, input.panelElement, '[data-card-id]')?.getAttribute('data-card-id') ?? null : null
  const selected = face ?? (paneText && read?.opened ? read.opened : read?.selected ?? null)
  const found = selected ? findCard(snapshot, selected) : null
  if (!selected || !found) return { levels: [{ ...board, detail: { truncated: false } }] }

  const { card, column } = found
  const [columnLevel, cardLevel] = columnAndCard(card, column)

  const leaf: ContextLevel = {
    ...cardLevel,
    detail: { truncated: false, assignee: card.assignee ?? null, updated_at: card.updated_at, ...(paneText ? { text: paneText } : {}) },
    relations: { blocks: relationRefs(snapshot, card.blocks), waitsFor: relationRefs(snapshot, card.waits_for) },
  }
  const contribution: ContextContribution = { levels: [board, columnLevel, leaf], enrichField: 'description' }
  if (input.fetchDescription) {
    contribution.enrich = input.fetchDescription(card.id).then((description) => ({ detail: { description } }))
  }
  return contribution
}

export const kanbanContributor = defineContributor({
  kind: 'board',
  fallbackId: (panel) => panel.boardId ?? null,
  identity: (panel, ctx) => {
    const snapshot = useBoardStore.getState().workspaces[ctx.workspaceId]?.boards.find((entry) => entry.board.id === panel.boardId)
    return { kind: 'board', id: snapshot?.board.id ?? panel.boardId ?? null, label: snapshot?.board.name ?? panel.title }
  },
  deepen: (panel, ctx) => contributeKanban({
    boardId: panel.boardId,
    title: panel.title,
    snapshot: useBoardStore.getState().workspaces[ctx.workspaceId]?.boards.find((entry) => entry.board.id === panel.boardId),
    read: kanbanSelectionReaders.read(panel.id),
    selection: ctx.selection,
    panelElement: ctx.panelElement,
    fetchDescription: (card) => window.electronAPI.boardDetail({ workspaceId: ctx.workspaceId, card }).then((result) => result.card.description),
  }),
})
