import { expect, it } from 'vitest'
import { advanceTimeline, emptyTimeline } from './index'
import { answer, turns } from './fixtures'

it.each([30,42,78,120,240,400])('T-U-26.1.88 replays %i messages', async count => {
  let file = emptyTimeline('synthetic')
  const chat = turns.slice(0,count)
  while (file.sentThrough + 6 <= count) {
    const end = file.sentThrough + 6
    const first = Math.max(1,file.judgedThrough - 1)
    const starts = chat.slice(first-1,end).filter(t => t.n % (3 + count % 5) === 1).map(t => t.n)
    const next = await advanceTimeline(file,chat,async (_,step) => step === 'update' ? answer(end,starts,first) : answer(0,[1]))
    expect(next.sentThrough).toBe(end)
    expect(next.entries.length).toBeLessThanOrEqual(20)
    expect(next.entries[0].start).toBe(1)
    for (const [i,e] of next.entries.entries()) {
      const after = next.entries[i+1]?.start
      if (after) expect(after-e.start).toBeGreaterThanOrEqual(3)
      const old = file.entries.findIndex(x => x.id === e.id)
      if (old >= 0 && after && file.entries[old+1]?.start === after) expect(e).toEqual(file.entries[old])
    }
    file = JSON.parse(JSON.stringify(next))
    expect(file).toEqual(next)
  }
  expect(Object.keys(file.summaries)).toHaveLength(count - count % 6)
})
