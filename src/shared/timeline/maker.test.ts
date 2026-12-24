// Test Plan: agent-ui-redesign §5.2
import { expect, vi, test } from 'vitest'
import { advanceTimeline, emptyTimeline, InvalidTimelineAnswer, timelineTurns, truncateTimeline } from './index'
import { absorb, combine, render } from './maker'
import { answer, fileWith, turns } from './fixtures'

test('T-I-26.1.12 T-I-26.1.14 waits for six and catches up in batches', async () => {
  const ask = vi.fn(async () => answer(24, [1, 7, 13, 19]))
  let file = emptyTimeline('chat')
  for (const count of [1,2,3,4,5,6,11,12,20,20]) {
    file = await advanceTimeline(file, turns.slice(0, count), ask)
    expect(ask).toHaveBeenCalledTimes(Math.floor(count / 6))
    expect(file.sentThrough).toBe(Math.floor(count / 6) * 6)
  }
})

test('T-I-26.1.17 T-U-26.1.76 T-U-26.1.77 renders like round3 on synthetic messages', () => {
  const rows = ['user','assistant','tool','assistant','compaction','system','user','user'].map((role,i) => ({
    role, entryId: String(i), timestamp: 0, text: ['# **Hello** [link](url)', 'draft','tool','final','context','note','','<cate-release-brief>'][i],
  }))
  const chat = timelineTurns(rows)
  expect(render(chat)).toBe('U1 [1970-01-01 00:00] Person: Hello link\nA1 Agent: final\n\nU2 [1970-01-01 00:00] CoOperate event: <cate-release-brief\nA2 Agent: (no text reply)')
  const long = render([{ ...chat[0], user: 'x'.repeat(800), reply: 'y'.repeat(500) }])
  expect(long).toContain('x'.repeat(700) + '\n')
  expect(long.endsWith(': ' + 'y'.repeat(450))).toBe(true)
})

test('T-U-26.1.75 sends only last summaries, two context turns, waiting and six fresh', async () => {
  const ask = vi.fn(async (_prompt: string) => answer(18, [1,4,11]))
  let file = await advanceTimeline(emptyTimeline('chat'), turns, ask)
  expect(ask.mock.calls[0][0].match(/^U\d+ /gm)).toStrictEqual(['U1 ','U2 ','U3 ','U4 ','U5 ','U6 '])
  file = await advanceTimeline(file, turns, ask)
  expect(file.judgedThrough).toBe(10)
  file = await advanceTimeline(file, turns, ask)
  const prompt = ask.mock.calls[2][0]
  expect(prompt).toContain('renamed')
  expect(prompt).not.toContain('topic 1')
  expect(prompt.match(/summary \d+/g)).toStrictEqual(['summary 4','summary 5','summary 6','summary 7','summary 8'])
  expect(prompt.match(/^U\d+ /gm)).toStrictEqual(turns.slice(8,18).map(t => 'U' + t.n + ' '))
  expect(file.entries.at(-1)?.start).toBe(11)
})

test('T-U-26.1.78 T-U-26.1.79 takes last object, checks bounds and intent, renames and splits', async () => {
  const file = fileWith(2)
  const a = JSON.parse(answer(18,[1,7,10,13,19]))
  a.messages[9].intent = 'answer'
  a.messages[12].intent = 'change'
  const next = await advanceTimeline(file, turns, async () => '{} reasoning ' + JSON.stringify(a) + ' done')
  expect(next.entries.map(e => e.label)).toStrictEqual(['old 1','renamed','topic 13'])
  expect(next.entries[1].id).toBe(file.entries[1].id)
  await expect(advanceTimeline(file, turns, async () => 'no json')).rejects.toThrow(InvalidTimelineAnswer)
})

test('T-U-26.1.80 T-U-26.1.81 T-U-26.1.82 matches round3 absorb boundaries', () => {
  const entries = fileWith(15,1).entries
  const result = absorb(entries[0], [3,4,7,9,14].map(n => entries[n-1]),15)
  expect(result.kept.map(e => e.start)).toStrictEqual([1,4,9])
  expect(result.judgedThrough).toBe(13)
})

test('T-U-26.1.83 combines only at 24 since last combine or above cap', async () => {
  for (const [count, combined, expected] of [[3,0,1],[3,6,0],[20,120,1],[19,114,0]]) {
    const file = fileWith(count)
    file.combinedThrough = combined
    const ask = vi.fn(async () => answer(file.sentThrough+6,[file.sentThrough+1]))
    const next = await advanceTimeline(file, turns, ask)
    expect(ask).toHaveBeenCalledTimes(1+expected)
    expect(next.combinedThrough).toBe(expected ? next.sentThrough : combined)
  }
})

test('T-U-26.1.84 T-U-26.1.87 matches round3 discarded splits, moves, missing U1 and oversized joins', async () => {
  const file = fileWith(4)
  for (const starts of [[1,4,7,13,19],[1,8,13,19],[7,13,19],[1,19]]) {
    const next = await combine(file, async () => answer(24,starts))
    expect(next.entries).toStrictEqual(file.entries)
    expect(next.failures.count).toBe(0)
    expect(next.combinedThrough).toBe(file.sentThrough)
  }
})

test('T-U-26.1.85 keeps ids and untouched labels', async () => {
  const file = fileWith(4)
  const next = await combine(file, async () => answer(24,[1,13,19]))
  expect(next.entries).toStrictEqual([{ ...file.entries[0], label:'topic 1' }, ...file.entries.slice(2)])
})

test('T-U-26.1.86 caps after valid, discarded and failed combines', async () => {
  for (const count of [18,23]) {
    const file = fileWith(count,8)
    for (const reply of [answer(0,file.entries.map(e => e.start)),answer(0,[2]),null]) {
      const next = await combine(file, async () => { if (!reply) throw Error(); return reply })
      expect(next.entries).toHaveLength(Math.min(count,20))
      if (count === 18) expect(next.entries).toStrictEqual(file.entries)
      else expect(next.entries[1].start).toBe(17)
    }
  }
})

test('T-I-26.1.27 T-I-26.1.28 cuts summaries and cursors and counts six from cut', async () => {
  const file = fileWith(3)
  const cut = truncateTimeline(file,9)
  expect(cut.entries).toStrictEqual(file.entries.slice(0,2))
  expect(Object.keys(cut.summaries)).toHaveLength(9)
  expect([cut.sentThrough,cut.judgedThrough]).toStrictEqual([9,9])
  const ask = vi.fn(async () => answer(15,[10]))
  await advanceTimeline(cut, turns.slice(0,14),ask)
  expect(ask).not.toHaveBeenCalled()
  expect((await advanceTimeline(cut, turns.slice(0,15),ask)).sentThrough).toBe(15)
  const edited = truncateTimeline(fileWith(2),2)
  expect(edited.entries).toStrictEqual([file.entries[0]])
  expect(edited.entries[0].startEntryId).toBe(turns[0].entryId)
})

test('preserves the old subject when a model copies the new label onto both parts', async () => {
  const before = fileWith(1)
  before.entries[0].label = 'Museum names'
  const result = JSON.parse(answer(12,[7],5))
  result.last_label = 'Ferry names'
  result.parts[0].label = 'Ferry names'
  const after = await advanceTimeline(before,turns,async () => JSON.stringify(result))
  expect(after.entries.map(entry => entry.label)).toStrictEqual(['Museum names','Ferry names'])
})

test('ignores a part beginning before the two context messages sent in the batch', async () => {
  const before = fileWith(1)
  before.summaries[4].intent='change'
  const after = await advanceTimeline(before,turns,async()=>answer(12,[4],5))
  expect(after.entries.map(entry=>entry.start)).toStrictEqual([1])
})
