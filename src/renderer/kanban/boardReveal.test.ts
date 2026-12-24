import { expect, vi, test } from 'vitest'
import { requestBoardReveal, requestBoardRevealConfirmed, takeBoardReveal, takeBoardRevealRequest, subscribeBoardReveal } from './boardReveal'
test('retains a card reveal until a newly mounted board can consume it', () => {
  requestBoardReveal('new-board', 'c1')
  expect(takeBoardReveal('new-board')).toBe('c1')
  expect(takeBoardReveal('new-board')).toBeUndefined()
})
test('confirms only after the mounted view answers, including a request made before mount', async () => {
  const result = requestBoardRevealConfirmed('confirmed-board', 'card')
  const request = takeBoardRevealRequest('confirmed-board')!
  expect(request.itemId).toBe('card')
  request.complete?.(true)
  await expect(result).resolves.toBe(true)
})
test('reports a timeout and discards a request that was never rendered', async () => {
  vi.useFakeTimers()
  try {
    const result = requestBoardRevealConfirmed('never-mounted', 'card', undefined, 100)
    await vi.advanceTimersByTimeAsync(100)
    await expect(result).resolves.toBe(false)
    expect(takeBoardRevealRequest('never-mounted')).toBeUndefined()
  } finally { vi.useRealTimers() }
})
test('reports a superseded request as unconfirmed', async () => {
  const first = requestBoardRevealConfirmed('superseded', 'one')
  const second = requestBoardRevealConfirmed('superseded', 'two')
  await expect(first).resolves.toBe(false)
  takeBoardRevealRequest('superseded')?.complete?.(true)
  await expect(second).resolves.toBe(true)
})
test('delivers repeated reveals to a live board and stops after unmount', () => {
  const cards: string[] = []
  const off = subscribeBoardReveal('open-board', card => cards.push(card))
  requestBoardReveal('open-board', 'c1'); requestBoardReveal('open-board', 'c1')
  expect(cards).toStrictEqual(['c1', 'c1'])
  off(); requestBoardReveal('open-board', 'c2')
  expect(cards).toStrictEqual(['c1', 'c1'])
  expect(takeBoardReveal('open-board')).toBe('c2')
})
