import type { BoardColumn, BoardHistoryEvent, CardFrontmatter, CardSummary } from '../../shared/boards'

/**
 * The 1-based position in a whole column for gap `index` of the cards shown in one cell (a
 * swimlane shows only some of a column's cards): just before the cell card below the gap, else
 * just after the cell card above it, else the end of the column. `exclude` is a card being moved,
 * which is not counted where it was. Used by a drop and by Board Inline Add (REQ-005 AC 2).
 */
export function columnPosition(cell: CardSummary[], column: CardSummary[], index: number, exclude?: string): number {
  const rest = column.filter(card => card.id !== exclude)
  const next = cell.slice(index).find(card => card.id !== exclude)
  const previous = cell.slice(0, index).filter(card => card.id !== exclude).at(-1)
  const before = next ? rest.findIndex(card => card.id === next.id) : previous ? rest.findIndex(card => card.id === previous.id) + 1 : rest.length
  return before + 1
}

export function elapsedMinutes(card: CardFrontmatter, terminal: boolean, now: number): number | null {
  return card.work_started_at ? Math.max(0, ((terminal ? Date.parse(card.entered_column_at) : now) - Date.parse(card.work_started_at)) / 60000) : null
}
export function duration(minutes: number): string {
  const value = Math.floor(Math.max(0, minutes))
  return value >= 60 ? `${Math.floor(value / 60)}h ${value % 60}m` : `${value}m`
}
/** Derive intervals from the complete chronological sidecar, including day boundaries. */
export function cardTiming(card: CardFrontmatter, columns: BoardColumn[], history: BoardHistoryEvent[], now: number) {
  const events = history.filter(event => event.card === card.id).sort((a, b) => a.ts.localeCompare(b.ts))
  const first = [...columns].sort((a, b) => a.order - b.order)[0]?.id
  const created = events.find(event => event.action === 'card-created')
  const firstMove = events.find(event => event.action === 'card-moved')
  let status = String(created?.status ?? firstMove?.from ?? card.status)
  let blocked = created?.blocked_on != null
  let previous = Date.parse(card.created_at)
  let inflight = 0
  let blockedTime = 0
  const accumulate = (end: number) => {
    const span = Math.max(0, end - previous)
    if (status !== first && !columns.find(column => column.id === status)?.terminal) inflight += span
    if (blocked) blockedTime += span
    previous = end
  }
  for (const event of events) {
    accumulate(Date.parse(event.ts))
    if ((event.action === 'card-moved' || event.action === 'card-restored') && typeof event.to === 'string') status = event.to
    if (event.action === 'blocked-set') blocked = event.blocked_on != null
    if (event.action === 'blocked-cleared') blocked = false
  }
  accumulate(now)
  return { inflight: inflight / 60000, blocked: blockedTime / 60000 }
}
