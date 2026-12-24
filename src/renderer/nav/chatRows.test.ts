// Test Plan: provenance-foundations §4.1.1
import { describe, expect, it, test } from 'vitest'
import type { Chat } from '../../shared/types'
import { chatRows } from './chatRows'

const chat = (id: string, patch: Partial<Chat> = {}): Chat => ({ id, title: id, createdAt: 1, updatedAt: 1, lastMessageAt: 1, ...patch })
const worker = (id: string, parentActorId: string, at = 1): Chat => chat(id, { lastMessageAt: at, workerManaged: true, workerIdentity: { actorId: `actor-${id}`, displayName: id, parentActorId } })
const lead = (id: string) => `cate-agent:ws:cate-direct:${id}`
const shape = (rows: { chat: Chat; workers: Chat[] }[]) => rows.map(row => [row.chat.id, row.workers.map(w => w.id)])
const voice = { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 0, overviewAutoOpened: false } as const
const ids = (rows: { chat: Chat }[]) => rows.map(row => row.chat.id)

describe(chatRows, () => {
  it('lists Pinned then Recents, workers nested under their chat at any depth, newest first', () => {
    const rows = chatRows([
      chat('a', { lastMessageAt: 10 }),
      chat('b', { lastMessageAt: 20, pinned: true, pinOrder: 0 }),
      worker('w1', lead('a'), 5),
      worker('w2', 'actor-w1', 9),
      chat('c', { lastMessageAt: 30 }),
    ], 'ws')
    expect(shape(rows.pinned)).toStrictEqual([['b', []]])
    expect(shape(rows.recents)).toStrictEqual([['c', []], ['a', ['w2', 'w1']]])
  })

  it('lists a worker whose parent chat is gone on its own', () => {
    expect(shape(chatRows([worker('orphan', lead('deleted'))], 'ws').recents)).toStrictEqual([['orphan', []]])
  })
  it('keeps an Attached Chat out of recents, pins, and search', () => {
    const chats = [chat('note', { attachedToPanelId: 'editor', pinned: true }), chat('ordinary')]
    expect(ids(chatRows(chats, 'ws').pinned)).toStrictEqual([])
    expect(ids(chatRows(chats, 'ws').recents)).toStrictEqual(['ordinary'])
    expect(ids(chatRows(chats, 'ws', 'note').recents)).toStrictEqual([])
  })

  it('lists voice conversations with typed chats, each row saying its kind', () => {
    const rows = chatRows([chat('v', { voice, lastMessageAt: 2 }), chat('t')], 'ws').recents
    expect(rows.map(row => [row.chat.id, row.kind])).toStrictEqual([['v', 'voice'], ['t', 'typed']])
  })

  it('T-U-1A.1.03 a voice conversation\'s workers nest under it; a worker whose voice parent was deleted is listed alone', () => {
    const rows = chatRows([chat('v', { voice }), worker('w', lead('v'))], 'ws')
    expect(shape(rows.recents)).toStrictEqual([['v', ['w']]])
    expect(shape(chatRows([worker('w', lead('v'))], 'ws').recents)).toStrictEqual([['w', []]])
  })

  it('searches titles, case-insensitively, keeping a matching worker under its parent', () => {
    const chats = [chat('a', { title: 'Refactor notes' }), worker('w', lead('a')), chat('b', { title: 'Pricing' })]
    chats[1].title = 'Benchmark search'
    expect(shape(chatRows(chats, 'ws', 'PRICING').recents)).toStrictEqual([['b', []]])
    expect(shape(chatRows(chats, 'ws', 'benchmark').recents)).toStrictEqual([['a', ['w']]])
    expect(shape(chatRows(chats, 'ws', 'nothing like this').recents)).toStrictEqual([])
  })

  it('survives a parent loop in hand-edited records', () => {
    const rows = chatRows([
      chat('x', { workerIdentity: { actorId: 'ax', displayName: 'x', parentActorId: 'ay' } }),
      chat('y', { workerIdentity: { actorId: 'ay', displayName: 'y', parentActorId: 'ax' } }),
    ], 'ws')
    expect(rows.recents.length).toBeGreaterThan(0)
  })

  it('gives an empty list for no chats', () => {
    expect(chatRows([], 'ws')).toStrictEqual({ mode: 'mixed', pinned: [], recents: [] })
    expect(chatRows([], 'ws', '', { grouping: 'kind' })).toStrictEqual({ mode: 'kind', voice: [], typed: [] })
  })
})

describe('grouped by kind (Voice Chats in Nav REQ-003)', () => {
  const chats = [
    chat('t1', { lastMessageAt: 10 }),
    chat('v1', { voice, lastMessageAt: 20 }),
    chat('t-pin', { pinned: true, pinOrder: 1, lastMessageAt: 1 }),
    chat('v-pin', { voice, pinned: true, pinOrder: 0, lastMessageAt: 2 }),
    chat('v2', { voice, lastMessageAt: 30 }),
    chat('t2', { lastMessageAt: 40 }),
  ]

  it('T-U-1A.1.13 Voice then Chats, each group\'s pins first in pin order, and no row twice', () => {
    const rows = chatRows(chats, 'ws', '', { grouping: 'kind' })
    if (rows.mode !== 'kind') throw new Error('expected the grouped shape')
    expect(ids(rows.voice)).toStrictEqual(['v-pin', 'v2', 'v1'])
    expect(ids(rows.typed)).toStrictEqual(['t-pin', 't2', 't1'])
    const all = ids([...rows.voice, ...rows.typed])
    expect(new Set(all).size).toBe(all.length)
    expect(all).toHaveLength(chats.length)
  })

  it('a search ignores grouping: results are one mixed list', () => {
    expect(chatRows(chats, 'ws', 'v', { grouping: 'kind' }).mode).toBe('mixed')
  })
})

describe('the current voice conversation (Voice Chats in Nav REQ-004)', () => {
  const chats = [
    chat('t-new', { lastMessageAt: 50 }),
    chat('v-new', { voice, lastMessageAt: 40 }),
    chat('v-old', { voice, lastMessageAt: 5 }),
    chat('v-pin', { voice, pinned: true, pinOrder: 0, lastMessageAt: 1 }),
  ]

  it('T-U-1A.1.18 the current conversation stays in activity order, is marked, and is listed once', () => {
    const mixed = chatRows(chats, 'ws', '', { currentId: 'v-old' })
    expect(ids(mixed.recents)).toStrictEqual(['t-new', 'v-new', 'v-old'])
    expect(mixed.recents.map(row => row.current)).toStrictEqual([false, false, true])
    const grouped = chatRows(chats, 'ws', '', { grouping: 'kind', currentId: 'v-old' })
    if (grouped.mode !== 'kind') throw new Error('expected the grouped shape')
    expect(ids(grouped.voice)).toStrictEqual(['v-pin', 'v-new', 'v-old'])
    expect(ids(grouped.typed)).toStrictEqual(['t-new'])
  })

  it('T-U-1A.1.19 a pinned current conversation stays in its pin position, marked', () => {
    const pinned = [...chats, chat('t-pin', { pinned: true, pinOrder: 1 })]
    const rows = chatRows(pinned, 'ws', '', { currentId: 'v-pin' })
    expect(ids(rows.pinned)).toStrictEqual(['v-pin', 't-pin'])
    expect(rows.pinned[0].current).toBe(true)
    expect(ids(rows.recents)).toStrictEqual(['t-new', 'v-new', 'v-old'])
  })

  it('T-U-1A.1.20 a watched id that is a typed chat, is not in this workspace, or is absent marks nothing and moves nothing', () => {
    for (const currentId of ['t-new', 'chat-in-another-workspace', '', null, undefined]) {
      const rows = chatRows(chats, 'ws', '', { currentId })
      expect([...rows.pinned, ...rows.recents].some(row => row.current), String(currentId)).toBe(false)
      expect(ids(rows.recents), String(currentId)).toStrictEqual(['t-new', 'v-new', 'v-old'])
    }
  })
})

describe('search (Voice Chats in Nav REQ-005)', () => {
  const chats = [
    chat('v', { voice: { ...voice, summary: 'Compared competitor PRICING pages' }, title: 'Find rivals' }),
    chat('t', { title: 'Pricing notes' }),
    chat('t2', { title: 'Unrelated' }),
  ]

  it('T-U-1A.1.23 a voice conversation matches by title or by its summary, any case; a typed chat by title only', () => {
    expect(ids(chatRows(chats, 'ws', 'pricing').recents).sort()).toStrictEqual(['t', 'v'])
    expect(ids(chatRows(chats, 'ws', 'RIVALS').recents)).toStrictEqual(['v'])
    expect(ids(chatRows(chats, 'ws', 'competitor').recents)).toStrictEqual(['v'])
    // A typed chat has no summary to match.
    expect(ids(chatRows([chat('x', { title: 'Plain', voice: undefined })], 'ws', 'competitor').recents)).toStrictEqual([])
  })

  it('T-U-1A.1.24 a query that matches nothing lists nothing; a blank query lists everything', () => {
    expect(ids(chatRows(chats, 'ws', 'no such words').recents)).toStrictEqual([])
    expect(ids(chatRows(chats, 'ws', '   ').recents)).toHaveLength(3)
  })
})

test('T-U-25.1.01 excludes quick and archived chats from recents and pins', () => {
  const rows = chatRows([chat('live'),chat('gone',{ archivedAt: 22, pinned: true }),chat('busy',{ quick: true }),chat('old',{ quick: true, archivedAt: 21 })], 'w')
  expect(ids([...rows.pinned,...rows.recents])).toStrictEqual(['live'])
})
