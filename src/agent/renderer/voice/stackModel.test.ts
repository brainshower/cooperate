// Voice Interface Test Plan §4.4.1, §4.4.3 — the stack's rules, as pure functions.
import { describe, expect, it } from 'vitest'
import type { AgentOverview, AgentStatus } from '../../../shared/agentOverview'
import type { Chat, VoiceChatRecord } from '../../../shared/types'
import {
  canFold, conversationOf, deckOf, freshFront, frontKey, inStack, isSeen, markSeen, settledRecord, stackOrder, watchedRecord, type Conversation,
} from './stackModel'

const record = (patch: Partial<VoiceChatRecord> = {}): VoiceChatRecord => ({
  model: { provider: 'faux', id: 'faux-1' }, thinkingLevel: 'off', createdVia: 'key', lastActiveAt: 1000, overviewAutoOpened: false, ...patch,
})
const chat = (id: string, voice: VoiceChatRecord | null = record()): Chat => ({ id, title: id, createdAt: 1, updatedAt: 1, ...(voice ? { voice } : {}) })
const overview = (status: AgentStatus, since = 1000, outcome?: AgentOverview['outcome']): Pick<AgentOverview, 'status' | 'since' | 'outcome'> => ({ status, since: new Date(since).toISOString(), outcome })
const entry = (chatId: string, display: Conversation['display'], enteredAt: number, patch: Partial<Conversation> = {}): Conversation => ({ chatId, display, enteredAt, seen: false, voice: true, live: true, ...patch })
const ids = (list: Conversation[]) => list.map(item => item.chatId)

describe('membership (REQ-034 c1)', () => {
  it('T-U-100 working, waiting, needs you, failed and finished-unseen conversations are in the stack', () => {
    const all = [
      conversationOf(chat('working'), overview('working')),
      conversationOf(chat('waiting'), overview('waiting-on-sub-agents')),
      conversationOf(chat('asking'), overview('needs-input')),
      conversationOf(chat('failed'), overview('failed')),
      conversationOf(chat('finished'), overview('idle')),
      conversationOf(chat('done'), overview('closed', 1000, 'done')),
    ]
    expect(all.map(item => item.display)).toStrictEqual(['working', 'waiting-on-sub-agents', 'needs-input', 'failed', 'finished', 'finished'])
    expect(all.every(item => inStack(item, 'watched'))).toBe(true)
    expect(ids(stackOrder(all, 'watched')).sort()).toStrictEqual(['asking', 'done', 'failed', 'finished', 'waiting', 'working'])
  })

  it('T-U-100 never the watched one, whatever its state', () => {
    for (const status of ['working', 'waiting-on-sub-agents', 'needs-input', 'failed', 'idle'] as const) {
      const watched = conversationOf(chat('w'), overview(status))
      expect(inStack(watched, 'w'), status).toBe(false)
      expect(inStack(watched, 'other'), status).toBe(true)
    }
  })

  it('T-U-100 never a finished conversation that has been seen, nor a cleared failure', () => {
    const seen = record({ lastActiveAt: 1000, seenFinishedAt: 1500 })
    expect(inStack(conversationOf(chat('a', seen), overview('idle')), null)).toBe(false)
    expect(inStack(conversationOf(chat('b', seen), overview('failed')), null)).toBe(false)
    // Seen does not hide a conversation that is doing something or asking.
    for (const status of ['working', 'waiting-on-sub-agents', 'needs-input'] as const) expect(inStack(conversationOf(chat('c', seen), overview(status)), null), status).toBe(true)
  })

  it('T-U-100 a typed chat, a stopped agent and a conversation with no agent in this run are not in the stack', () => {
    expect(inStack(conversationOf(chat('typed', null), overview('working')), null)).toBe(false)
    // A closed agent is Finished on a card, never "Closed" (Requirements §7.6)…
    const stopped = conversationOf(chat('stopped'), overview('closed', 5000, 'stopped'), { runStartedAt: 4000 })
    expect(stopped).toMatchObject({ display: 'finished', live: true, enteredAt: 5000 })
    expect(conversationOf(chat('broke'), overview('closed', 5000, 'failed'), { runStartedAt: 4000 }).display).toBe('failed')
    // …and one that closed before this run began is an agent a past run left behind.
    const left = conversationOf(chat('left', record({ lastActiveAt: 900 })), overview('closed', 1000, 'stopped'), { runStartedAt: 4000 })
    expect(left).toMatchObject({ display: 'finished', live: false, enteredAt: 900 })
    expect(inStack(left, null)).toBe(false)
    expect(inStack(conversationOf(chat('left-done'), overview('closed', 1000, 'done'), { runStartedAt: 4000 }), null)).toBe(false)
    // After a restart a finished conversation is in history only (REQ-031 c3)…
    const dormant = conversationOf(chat('dormant'))
    expect(dormant).toMatchObject({ display: 'finished', live: false, enteredAt: 1000 })
    expect(inStack(dormant, null)).toBe(false)
    // …and one that was cut off by the quit is in the stack as failed.
    const cut = conversationOf(chat('cut', record({ interrupted: { at: 2000, lastUserMessage: 'Go on' } })))
    expect(cut).toMatchObject({ display: 'failed', live: true, enteredAt: 2000 })
    expect(inStack(cut, null)).toBe(true)
  })
})

describe('order (REQ-034 c2)', () => {
  it('T-U-101 from the bottom up: needs you, failed, finished, then working and waiting as one group', () => {
    const order = stackOrder([
      entry('working', 'working', 50), entry('finished', 'finished', 10), entry('waiting', 'waiting-on-sub-agents', 60),
      entry('failed', 'failed', 20), entry('asking', 'needs-input', 5),
    ], null)
    expect(ids(order)).toStrictEqual(['asking', 'failed', 'finished', 'waiting', 'working'])
  })

  it('T-U-101 the newest is lowest within a group, by the time it entered its state', () => {
    const order = stackOrder([
      entry('ask-old', 'needs-input', 100), entry('ask-new', 'needs-input', 300),
      entry('fin-old', 'finished', 100), entry('fin-new', 'finished', 200),
      // Working and waiting are one group: only the time orders them.
      entry('work-old', 'working', 100), entry('wait-mid', 'waiting-on-sub-agents', 200), entry('work-new', 'working', 300),
    ], null)
    expect(ids(order)).toStrictEqual(['ask-new', 'ask-old', 'fin-new', 'fin-old', 'work-new', 'wait-mid', 'work-old'])
  })

  it('T-U-101 the time is the state\'s, not the conversation\'s last activity', () => {
    const early = conversationOf(chat('early', record({ lastActiveAt: 9000 })), overview('working', 100))
    const late = conversationOf(chat('late', record({ lastActiveAt: 1 })), overview('working', 200))
    expect(ids(stackOrder([early, late], null))).toStrictEqual(['late', 'early'])
  })

  it('T-U-101 an empty stack leaves the watched conversation the whole view', () => {
    expect(stackOrder([entry('w', 'working', 1)], 'w')).toStrictEqual([])
    expect(deckOf([])).toBeNull()
  })
})

describe('seen, and leaving the stack (REQ-036)', () => {
  it('T-U-104 a conversation that finished while watched is seen; one that finished in the background is not', () => {
    const base = record({ lastActiveAt: 1000 })
    const watched = settledRecord(base, { at: 2000, finished: true, watched: true })
    expect(watched).toMatchObject({ lastActiveAt: 2000, seenFinishedAt: 2000 })
    expect(isSeen(watched)).toBe(true)
    const background = settledRecord(base, { at: 2000, finished: true, watched: false })
    expect(background.seenFinishedAt).toBeUndefined()
    expect(isSeen(background)).toBe(false)
    // A failure is not seen by being watched: only ✓ clears it.
    expect(isSeen(settledRecord(base, { at: 2000, finished: false, watched: true }))).toBe(false)
  })

  it('T-U-104 clicking into a conversation after it finished marks it seen; clicking into a working one does not', () => {
    const finished = record({ lastActiveAt: 2000 })
    expect(isSeen(watchedRecord(finished, 'finished', 3000))).toBe(true)
    for (const display of ['working', 'waiting-on-sub-agents', 'needs-input', 'failed'] as const) expect(isSeen(watchedRecord(finished, display, 3000)), display).toBe(false)
  })

  it('T-U-104 a seen conversation leaves when the user moves on, and is never a card while watched', () => {
    const background = settledRecord(record(), { at: 2000, finished: true, watched: false })
    const before = conversationOf(chat('a', background), overview('idle', 2000))
    expect(inStack(before, 'other')).toBe(true)
    // The user clicks into it: watched, so not a card, and now seen.
    const clicked = conversationOf(chat('a', watchedRecord(background, 'finished', 3000)), overview('idle', 2000))
    expect(inStack(clicked, 'a')).toBe(false)
    // The user moves to another conversation: it has left the stack.
    expect(inStack(clicked, 'other')).toBe(false)
  })

  it('T-U-104 ✓ removes a finished or failed card at once, without opening it', () => {
    for (const status of ['idle', 'failed'] as const) {
      const before = conversationOf(chat('a'), overview(status))
      expect(inStack(before, 'watched'), status).toBe(true)
      const cleared = conversationOf(chat('a', markSeen(record(), 5000)), overview(status))
      expect(inStack(cleared, 'watched'), status).toBe(false)
    }
    const cut = record({ lastActiveAt: 1000, interrupted: { at: 2000, lastUserMessage: 'Go on' } })
    expect(inStack(conversationOf(chat('cut', markSeen(cut, 3000))), 'watched')).toBe(false)
  })

  it('T-U-104 a new turn makes a seen conversation unseen again', () => {
    const seen = markSeen(record({ lastActiveAt: 1000 }), 1500)
    expect(isSeen(seen)).toBe(true)
    expect(isSeen({ ...seen, lastActiveAt: 4000 })).toBe(false)
    // A mark never predates the activity it marks.
    expect(markSeen(record({ lastActiveAt: 1000 }), 10).seenFinishedAt).toBe(1000)
  })

  it('T-U-104 seen changes only the stack: the conversation itself is untouched, so it stays in history', () => {
    const voice = record({ summary: 'Split triage into bugs and features', lastActiveAt: 1000 })
    const { seenFinishedAt, ...rest } = markSeen(voice, 2000)
    expect(seenFinishedAt).toBe(2000)
    expect(rest).toStrictEqual(voice)
  })
})

describe('the deck (REQ-037 c2, c4; REQ-038 c3)', () => {
  const order = [entry('ask', 'needs-input', 9), entry('fail', 'failed', 8), entry('fin', 'finished', 7), entry('work', 'working', 6), entry('wait', 'waiting-on-sub-agents', 5)]

  it('T-U-105 the front card is the most urgent, with up to three edges and a count of every card behind it', () => {
    expect(deckOf(order)).toMatchObject({ front: { chatId: 'ask' }, behind: 4 })
    expect(ids(deckOf(order)!.edges)).toStrictEqual(['fail', 'fin', 'work'])
    expect(ids(deckOf(order.slice(0, 3))!.edges)).toStrictEqual(['fail', 'fin'])
    expect(deckOf(order.slice(0, 3))!.behind).toBe(2)
    expect(deckOf(order.slice(0, 2))).toMatchObject({ front: { chatId: 'ask' }, behind: 1 })
  })

  it('T-U-105 with exactly one other conversation there is nothing to fold', () => {
    expect(canFold(order.slice(0, 1))).toBe(false)
    expect(deckOf(order.slice(0, 1))).toBeNull()
    expect(canFold(order.slice(0, 2))).toBe(true)
  })

  it('T-U-106 while folded, an event that outranks the front card moves to the front and is marked fresh', () => {
    const quiet = [entry('fin', 'finished', 7), entry('work', 'working', 6)]
    const key = frontKey(quiet, true)
    expect(key).toBe('fin:finished')
    expect(freshFront({ key: null, fresh: null }, quiet, true)).toBeNull()
    // The working one asks: it outranks the finished front card.
    const asked = stackOrder([entry('fin', 'finished', 7), entry('work', 'needs-input', 10)], null)
    expect(frontKey(asked, true)).toBe('work:needs-input')
    expect(freshFront({ key, fresh: null }, asked, true)).toBe('work')
    // It stays fresh while it is in front and asking.
    expect(freshFront({ key: 'work:needs-input', fresh: 'work' }, asked, true)).toBe('work')
    // A finish does not outrank a question: the front card is unchanged.
    const finished = stackOrder([...asked, entry('late', 'finished', 20)], null)
    expect(frontKey(finished, true)).toBe('work:needs-input')
  })

  it('T-U-106 nothing is fresh in an open stack, on the first fold, or for a front card that does not ask', () => {
    const asked = [entry('ask', 'needs-input', 9), entry('work', 'working', 6)]
    expect(freshFront({ key: 'x:working', fresh: null }, asked, false)).toBeNull()
    expect(frontKey(asked, false)).toBeNull()
    expect(freshFront({ key: null, fresh: null }, asked, true)).toBeNull()
    const failed = [entry('fail', 'failed', 9), entry('work', 'working', 6)]
    expect(freshFront({ key: 'work:working', fresh: null }, failed, true)).toBeNull()
  })
})

describe('Fix round 1', () => {
  it('T-U-100 a conversation that never ran a turn is not in the stack; its first turn puts it there', () => {
    // As + makes it: seen at creation, with an idle agent in this run.
    const created = record({ lastActiveAt: 5000, seenFinishedAt: 5000 })
    const idle = conversationOf(chat('plus', created), overview('idle', 5000))
    expect(idle).toMatchObject({ display: 'finished', live: true, seen: true })
    expect(inStack(idle, 'other')).toBe(false)
    // Its first turn settles: active again, so unseen — a Finished card when not watched.
    const settled = settledRecord(created, { at: 9000, finished: true, watched: false })
    expect(inStack(conversationOf(chat('plus', settled), overview('idle', 9000)), 'other')).toBe(true)
  })

  it('T-U-100 a closed agent is Finished on its card only when its last turn finished; otherwise Failed', () => {
    const closed = (lastOutcome?: VoiceChatRecord['lastOutcome']) => conversationOf(chat('c', record({ lastOutcome })), overview('closed', 5000, 'stopped'), { runStartedAt: 4000 }).display
    expect(closed('finished')).toBe('finished')
    for (const outcome of ['running', 'failed', 'needs-input', 'cancelled'] as const) expect(closed(outcome), outcome).toBe('failed')
    // A record from before lastOutcome was kept reads as it did.
    expect(closed(undefined)).toBe('finished')
  })
})
