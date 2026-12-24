// Test Plan: map-panel §4.3.2, map-panel §4.3.4
import fs from 'fs/promises'
import { readFileSync } from 'fs'
import type { MapOperationMap, MapApplyOp } from '../../shared/maps'
import type { BoardOperationMap } from '../../shared/boards'
import { beforeEach, afterEach, describe, expect, expectTypeOf, it, test } from 'vitest'
import { appendHistory } from './history'
import { actorChanges, batchFromRows, handoffState, recordSeen } from './changes'
import { readChanges } from './cursor'
import { makeTestTemp } from '../../test/testTempFolder'

describe.each(['board', 'map'])('%s actor handoff deltas', kind => {
  let folder: string
  const key = kind === 'map' ? 'node' : 'card'
  const write = (actor: string, action: string, fields = {}) => appendHistory(folder, { actor, action, ...fields }, () => Date.parse('2026-09-16T12:00:00Z'))
  beforeEach(async () => { folder = makeTestTemp('delta-') })
  afterEach(async () => { await fs.rm(folder, { force: true, recursive: true }) })
  it('T-U-5B.3.21 T-U-5B.3.22 uses each released-to actor marker independently', async () => {
    const start = (await readChanges(folder)).cursor
    await write('human:matt', 'comment-added', { [key]: 'one' })
    const middle = (await readChanges(folder)).cursor
    await write('human:matt', 'handoff-released', { to: 'agent:a', marker: start })
    await write('human:matt', 'handoff-released', { to: 'agent:b', marker: middle })
    await write('human:matt', `${kind === 'map' ? 'node' : 'card'}-moved`, { [key]: 'two' })
    expect((await actorChanges(folder, 'agent:a')).events.map(e => e[key])).toStrictEqual(['one', 'two'])
    expect((await actorChanges(folder, 'agent:b')).events.map(e => e[key])).toStrictEqual(['two'])
  })
  it('T-U-5B.3.23 retains both releases while an actor is away; reading never advances', async () => {
    const start = (await readChanges(folder)).cursor
    await write('human:matt', 'comment-added', { [key]: 'one' })
    await write('human:matt', 'handoff-released', { to: 'agent:a', marker: start })
    const middle = (await readChanges(folder)).cursor
    await write('human:matt', 'comment-added', { [key]: 'two' })
    await write('human:matt', 'handoff-released', { to: 'agent:a', marker: middle })
    const delta = await actorChanges(folder, 'agent:a')
    expect(delta.events.map(e => e[key])).toStrictEqual(['one', 'two'])
    await expect(actorChanges(folder, 'agent:a')).resolves.toStrictEqual(delta)
  })
  it('T-U-5B.3.24 starts an unmarked caller at now', async () => {
    await write('human:matt', 'comment-added', { [key]: 'old' })
    await expect(actorChanges(folder, 'agent:new')).resolves.toMatchObject({ events: [], pending: 0, cursor: expect.any(String) })
  })
  it('T-U-5B.3.13 T-U-5B.3.14 T-U-5B.3.25 includes structural edits, every comment, archive and deletion events', async () => {
    const since = (await readChanges(folder)).cursor
    for (const action of ['comment-added', 'comment-added', `${key}-moved`, `${key}-archived`, `${key}-deleted`]) await write('human:matt', action, { [key]: 'one' })
    expect((await actorChanges(folder, 'agent:a', { since })).events.map(e => e.action)).toStrictEqual(['comment-added', 'comment-added', `${key}-moved`, `${key}-archived`, `${key}-deleted`])
  })
  it.each(['seen-first', 'release-first'])('human seen and release cursors clear incoming and outgoing handoffs independently: %s', async order => {
    await write('human:matt', 'comment-added', { [key]: 'one' })
    await write('agent:a', 'comment-added', { [key]: 'one' })
    const records = [{ id: 'one', title: 'First' }]
    const before = await handoffState(folder, 'agent:a', 'human:matt', records)
    expect(before.outgoing?.count).toBe(1); expect(before.incoming?.count).toBe(1)
    const seen = () => recordSeen(folder, 'human:matt', before.incoming!.cursor)
    const release = () => write('human:matt', 'handoff-released', { to: 'agent:a', through: before.outgoing!.cursor, delivery: 'sent' })
    await (order === 'seen-first' ? seen() : release())
    const middle = await handoffState(folder, 'agent:a', 'human:matt', records)
    expect(middle[order === 'seen-first' ? 'incoming' : 'outgoing']).toBeUndefined()
    expect(middle[order === 'seen-first' ? 'outgoing' : 'incoming']).toStrictEqual(before[order === 'seen-first' ? 'outgoing' : 'incoming'])
    await (order === 'seen-first' ? release() : seen())
    await expect(handoffState(folder, 'agent:a', 'human:matt', records)).resolves.toStrictEqual({})
  })
  it('seen acknowledges only the supplied boundary and does not swallow a later arrival', async () => {
    await write('agent:a', 'comment-added', { [key]: 'one' })
    const cursor = (await readChanges(folder)).cursor
    await write('agent:a', 'comment-added', { [key]: 'two' })
    await recordSeen(folder, 'human:matt', cursor)
    expect((await handoffState(folder, 'agent:a', 'human:matt', [{ id: 'one', title: 'First' }, { id: 'two', title: 'Second' }])).incoming?.items.map(i => i.id)).toStrictEqual(['two'])
    await expect(recordSeen(folder, 'human:matt', '2099-01-01:900')).rejects.toMatchObject({ code: 'bad-args' })
  })
})

test('includes blocked-set and blocked-cleared as state edits in board deltas and pending batches', async () => {
  const folder = makeTestTemp('block-delta-')
  try {
    for (const action of ['blocked-set', 'blocked-cleared']) await appendHistory(folder, { actor: 'human:matt', action, card: 'one' })
    expect((await actorChanges(folder, 'agent:a', { since: '0000-00-00:0' })).events.map(row => row.action)).toStrictEqual(['blocked-set', 'blocked-cleared'])
    const outgoing = (await handoffState(folder, 'agent:a', 'human:matt', [{ id: 'one', title: 'First' }])).outgoing
    expect(outgoing?.items).toStrictEqual(Array(2).fill({ id: 'one', title: 'First', verb: 'edited', sections: ['state'] }))
  } finally { await fs.rm(folder, { force: true, recursive: true }) }
})

test('marks the old and new parent Children sections without inflating the mutation summary', () => {
  const batch = batchFromRows([{ cursor: '2026-09-16:1', event: { ts: '', actor: 'agent:a', action: 'node-moved', node: 'child', from: 'old', to: 'new' } }], 'agent:a', [{ id: 'child', title: 'Child' }])
  expect(batch?.count).toBe(1)
  expect(batch?.items).toHaveLength(1)
  expect(batch).toHaveProperty('sectionMarks', { old: ['children'], new: ['children'] })
})

test('T-U-5B.3.14 no comment addressing, recipient, send toggle or private-note argument exists', () => {
  const forbidden = /send_?to_?agent|@(?:pi|agent)\b|address_?to|recipient|private_?note/i
  for (const file of ['../../shared/handoff.ts', '../../shared/maps.ts', '../../shared/boards.ts']) {
    expect(readFileSync(new URL(file, import.meta.url), 'utf8'), file).not.toMatch(forbidden)
  }
  expectTypeOf<keyof MapOperationMap['comment']>().toEqualTypeOf<'map' | 'id' | 'text'>()
  expectTypeOf<MapOperationMap['comment']>().toMatchTypeOf<{ map?: string; id: string; text: string }>()
  expectTypeOf<BoardOperationMap['comment']>().toEqualTypeOf<{ card: string; text: string }>()
  expectTypeOf<Extract<MapApplyOp, { op: 'comment' }>>().toEqualTypeOf<{ op: 'comment'; id: string; text: string }>()
})
