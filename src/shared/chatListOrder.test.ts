import { describe, expect, it } from 'vitest'
import type { Chat } from './types'
import { chatListOrder, pinChanges, pinnedIdsAfter } from './chatListOrder'

const chat = (id: string, extra: Partial<Chat> = {}): Chat => ({ id, title: id, createdAt: 0, updatedAt: 0, ...extra })
const ids = (chats: Chat[]) => chats.map(c => c.id)

describe(chatListOrder, () => {
  it('lists pinned chats first by pin order, then recents newest first by last message', () => {
    const { pinned, recents } = chatListOrder([
      chat('old', { lastMessageAt: 10 }),
      chat('p2', { pinned: true, pinOrder: 2, lastMessageAt: 99 }),
      chat('new', { lastMessageAt: 50 }),
      chat('p1', { pinned: true, pinOrder: 1, lastMessageAt: 1 }),
    ])
    expect(ids(pinned)).toStrictEqual(['p1', 'p2'])
    expect(ids(recents)).toStrictEqual(['new', 'old'])
  })

  it('sorts by last message, not by updatedAt, so opening or closing a window does not reorder', () => {
    const { recents } = chatListOrder([
      chat('a', { lastMessageAt: 20, updatedAt: 1000 }),
      chat('b', { lastMessageAt: 30, updatedAt: 5 }),
    ])
    expect(ids(recents)).toStrictEqual(['b', 'a'])
  })

  it('falls back to updatedAt for chats saved before lastMessageAt existed', () => {
    const { recents } = chatListOrder([chat('a', { updatedAt: 5 }), chat('b', { updatedAt: 9 })])
    expect(ids(recents)).toStrictEqual(['b', 'a'])
  })

  // Voice Chats in Nav REQ-001 c1: one list, one clock.
  const voice = { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 999, overviewAutoOpened: false } as const

  it('T-U-1A.1.01 voice and typed chats interleave in Recents by last message, and pins of both kinds keep pin order', () => {
    const { pinned, recents } = chatListOrder([
      chat('t-old', { lastMessageAt: 10 }),
      chat('v-mid', { voice, lastMessageAt: 20 }),
      chat('t-new', { lastMessageAt: 30 }),
      chat('v-newest', { voice, lastMessageAt: 40 }),
      chat('v-pin', { voice, pinned: true, pinOrder: 1, lastMessageAt: 1 }),
      chat('t-pin', { pinned: true, pinOrder: 0, lastMessageAt: 2 }),
    ])
    expect(ids(pinned)).toStrictEqual(['t-pin', 'v-pin'])
    // voice.lastActiveAt (999) does not decide the order: the last message does.
    expect(ids(recents)).toStrictEqual(['v-newest', 't-new', 'v-mid', 't-old'])
  })

  it('T-U-1A.1.02 a chat with no lastMessageAt sorts by updatedAt, voice or typed', () => {
    const { recents } = chatListOrder([chat('t', { updatedAt: 5 }), chat('v', { voice, updatedAt: 9 }), chat('t2', { lastMessageAt: 7 })])
    expect(ids(recents)).toStrictEqual(['v', 't2', 't'])
  })
})

describe('pins', () => {
  const list = [
    chat('a', { pinned: true, pinOrder: 0 }),
    chat('b', { pinned: true, pinOrder: 1 }),
    chat('c', { pinned: true, pinOrder: 2 }),
    chat('r', { lastMessageAt: 5 }),
  ]

  it('pins a chat last in Pinned', () => {
    expect(pinnedIdsAfter(list, 'r', { pin: true })).toStrictEqual(['a', 'b', 'c', 'r'])
    expect(pinChanges(list, ['a', 'b', 'c', 'r'])).toStrictEqual({ r: { pinned: true, pinOrder: 3 } })
  })

  it('pinning a chat that is already pinned keeps its place', () => {
    expect(pinnedIdsAfter(list, 'b', { pin: true })).toStrictEqual(['a', 'b', 'c'])
    expect(pinChanges(list, ['a', 'b', 'c'])).toStrictEqual({})
  })

  it('unpins a chat and renumbers the rest', () => {
    const next = pinnedIdsAfter(list, 'a', { pin: false })
    expect(next).toStrictEqual(['b', 'c'])
    expect(pinChanges(list, next)).toStrictEqual({ a: { pinned: false, pinOrder: undefined }, b: { pinned: true, pinOrder: 0 }, c: { pinned: true, pinOrder: 1 } })
  })

  it('an unpinned chat goes back to its last-message place in Recents', () => {
    const changed = list.map(c => ({ ...c, ...pinChanges(list, ['b', 'c'])[c.id] }))
    const older = chat('old', { lastMessageAt: 1 })
    expect(ids(chatListOrder([...changed.map(c => c.id === 'a' ? { ...c, lastMessageAt: 3 } : c), older]).recents)).toStrictEqual(['r', 'a', 'old'])
  })

  it('moves a pinned chat to the slot it was dropped on', () => {
    expect(pinnedIdsAfter(list, 'c', { moveTo: 0 })).toStrictEqual(['c', 'a', 'b'])
    expect(pinnedIdsAfter(list, 'a', { moveTo: 2 })).toStrictEqual(['b', 'c', 'a'])
    expect(pinChanges(list, ['c', 'a', 'b'])).toStrictEqual({ c: { pinned: true, pinOrder: 0 }, a: { pinned: true, pinOrder: 1 }, b: { pinned: true, pinOrder: 2 } })
  })

  it('a drop on itself changes nothing', () => {
    expect(pinChanges(list, pinnedIdsAfter(list, 'b', { moveTo: 1 }))).toStrictEqual({})
  })

  it('moving a chat that is not pinned changes nothing', () => {
    expect(pinnedIdsAfter(list, 'r', { moveTo: 0 })).toStrictEqual(['a', 'b', 'c'])
  })

  it('a drop past the end lands last, and a negative slot lands first', () => {
    expect(pinnedIdsAfter(list, 'a', { moveTo: 99 })).toStrictEqual(['b', 'c', 'a'])
    expect(pinnedIdsAfter(list, 'c', { moveTo: -4 })).toStrictEqual(['c', 'a', 'b'])
  })

  it('renumbers gaps and duplicates left by hand edits', () => {
    const messy = [chat('x', { pinned: true, pinOrder: 7 }), chat('y', { pinned: true, pinOrder: 7 })]
    const order = pinnedIdsAfter(messy, 'x', { pin: true })
    expect(Object.values(pinChanges(messy, order)).map(change => change.pinOrder).sort()).toStrictEqual([0, 1])
  })
})
