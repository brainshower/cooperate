import { expect, test } from 'vitest'
import { cardTiming, columnPosition, elapsedMinutes } from './presentation'
import { board, card } from './fixtures.test-support'
test('T-U-5.1.47 timing sums work and blocked intervals across days, freezes elapsed at terminal entry', () => {
  const c = card({ id: 'c', status: 'done', created_at: '2026-09-12T23:50:00Z', work_started_at: '2026-09-12T23:55:00Z', entered_column_at: '2026-09-14T00:05:00Z' })
  const history = [
    { ts: '2026-09-12T23:55:00Z', actor: 'a', card: 'c', action: 'card-moved' as const, from: 'todo', to: 'flight' },
    { ts: '2026-09-13T00:05:00Z', actor: 'a', card: 'c', action: 'blocked-set' as const, blocked_on: 'human' },
    { ts: '2026-09-13T00:15:00Z', actor: 'a', card: 'c', action: 'blocked-cleared' as const },
    { ts: '2026-09-14T00:05:00Z', actor: 'a', card: 'c', action: 'card-moved' as const, from: 'flight', to: 'done' },
  ]
  const now = Date.parse('2026-09-15T00:00:00Z')
  expect(cardTiming(c, board.columns, history, now)).toStrictEqual({ inflight: 1450, blocked: 10 })
  expect(elapsedMinutes(c, true, now)).toBe(1450)
  expect(elapsedMinutes(card(), false, now)).toBeNull()
})
test('T-U-5.1.47 respects creation status and blocking, then restored destination', () => {
  const c = card({ id: 'c', status: 'todo', created_at: '2026-09-14T10:00:00Z' })
  const history = [
    { ts: '2026-09-14T10:00:00Z', actor: 'a', card: 'c', action: 'card-created' as const, status: 'flight', blocked_on: 'human' },
    { ts: '2026-09-14T10:05:00Z', actor: 'a', card: 'c', action: 'blocked-cleared' as const },
    { ts: '2026-09-14T10:08:00Z', actor: 'a', card: 'c', action: 'card-restored' as const, to: 'todo' },
  ]
  expect(cardTiming(c, board.columns, history, Date.parse('2026-09-14T10:10:00Z'))).toStrictEqual({ inflight: 8, blocked: 5 })
})
test('T-U-028 columnPosition maps a gap in a column or swimlane cell to the 1-based position in the whole column', () => {
  const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map(id => card({ id }))
  const column = [a, b, c, d, e]
  // Columns layout: the cell is the whole column.
  expect(columnPosition(column, column, 0)).toBe(1)
  expect(columnPosition(column, column, 2)).toBe(3)
  expect(columnPosition(column, column, 5)).toBe(6)
  // Swimlane cell holding b and d of the column.
  const cell = [b, d]
  expect(columnPosition(cell, column, 0)).toBe(2)
  expect(columnPosition(cell, column, 1)).toBe(4)
  expect(columnPosition(cell, column, 2)).toBe(5)
  expect(columnPosition([], column, 0)).toBe(6)
  expect(columnPosition([], [], 0)).toBe(1)
  // A dragged card is left out of both the cell and the column.
  expect(columnPosition(column, column, 4, 'b')).toBe(4)
  expect(columnPosition(cell, column, 1, 'b')).toBe(3)
  expect(columnPosition([b], column, 1, 'b')).toBe(5)
  expect(columnPosition([b], column, 0, 'b')).toBe(5)
})
