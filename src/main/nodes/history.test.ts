import fs from 'node:fs/promises'
import { expect, test } from 'vitest'
import { appendHistory, readHistory, deriveCardTiming } from './history'
import { ownerHistory } from '../../shared/ownerHistory'
import { ownerPresentation } from '../../shared/ownerPresentation'
import { actors, board, card } from '../../renderer/kanban/fixtures.test-support'
import { makeTestTemp } from '../../test/testTempFolder'
test('T-U-035 column-reordered survives history storage and owner consumers alongside card timing', async () => {
  const folder = makeTestTemp('column-history-')
  try {
    const at = Date.parse(board.created_at)
    const item = card()
    await appendHistory(folder, { actor: actors[0].id, action: 'card-created', card: item.id, status: 'todo' }, () => at)
    await appendHistory(folder, { actor: actors[1].id, action: 'column-reordered', from: ['todo', 'flight', 'done'], to: ['flight', 'todo', 'done'] }, () => at + 1000)
    const events = await readHistory(folder)
    expect(events[1]).toMatchObject({ action: 'column-reordered', from: ['todo', 'flight', 'done'], to: ['flight', 'todo', 'done'] })
    expect(ownerHistory(events, actors)[0].label).toBe('Alice · column reordered')
    expect(ownerPresentation({ kind: 'board', owner: actors[0].id, creator: actors[0].id, actors, worked: events.map(event => event.actor) }).dot?.id).toBe(actors[0].id)
    const config = board
    expect(deriveCardTiming(config, item, events, at + 2000)).toMatchObject({ columnMs: { todo: 2000 }, inFlightMs: 0, blockedMs: 0 })
  } finally { await fs.rm(folder, { recursive: true, force: true }) }
})
