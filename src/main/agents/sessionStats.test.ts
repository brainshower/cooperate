import { expect, test } from 'vitest'
import { statsFromEntries, readStatsEntries } from './sessionStats'
test('T-U-090 exited-session totals include cache and summarization usage without needing a live process', () => {
  expect(statsFromEntries([{ type: 'message', message: { role: 'user' } }, { type: 'message', message: { role: 'assistant', content: [{ type: 'text' }, { type: 'toolCall' }], usage: { input: 10, output: 2, cacheRead: 30, cacheWrite: 4, cost: { total: .25 } } } }, { type: 'compaction', usage: { input: 5, output: 1 } }])).toMatchObject({ tokens: { input: 15, output: 3, cacheRead: 30, cacheWrite: 4, total: 52 }, cost: .25, userMessages: 1, assistantMessages: 1, toolCalls: 1 })
})

test('an allocated but unwritten Pi session has empty durable totals; other read and parse failures propagate', async () => {
  for (const error of [Object.assign(new Error('missing'), { code: 'ENOENT' }), new Error('ENOENT: no such file or directory')]) {
    const entries = await readStatsEntries(async () => { throw error })
    expect(entries).toStrictEqual([])
    expect(statsFromEntries(entries).tokens.total).toBe(0)
  }
  await expect(readStatsEntries(async () => { throw new Error('EACCES: permission denied') })).rejects.toThrow('EACCES')
  await expect(readStatsEntries(async () => 'invalid json')).rejects.toThrow()
})
