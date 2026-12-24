// The stack of conversation cards (REQ-034, REQ-036, REQ-037): who is in it,
// in what order, and what "seen" means. Pure: no store, no clock, no DOM.
import type { AgentOverview } from '../../../shared/agentOverview'
import type { Chat, VoiceChatRecord } from '../../../shared/types'
import { voiceStatus, type VoiceDisplay } from './voiceStatus'

/** A conversation as the stack and the deck see it. */
export interface Conversation {
  chatId: string
  display: VoiceDisplay
  /** When it entered its current state (OQ-16). */
  enteredAt: number
  /** Finished or failed, and the user has seen or cleared it (REQ-036). */
  seen: boolean
  /** A voice conversation. Typed chats are never in the stack (REQ-034 c1). */
  voice: boolean
  /** It has an agent in this run of Cate, or was cut off by a quit. A
   *  conversation that is neither is only in the nav's list (REQ-031 c3). */
  live: boolean
}

/** Seen: marked at or after the last time the conversation was active. A new
 *  turn makes it unseen again. */
export function isSeen(voice: Pick<VoiceChatRecord, 'seenFinishedAt' | 'lastActiveAt'> | undefined | null): boolean {
  return !!voice && voice.seenFinishedAt !== undefined && voice.seenFinishedAt >= voice.lastActiveAt
}

/** The record once the user has seen the conversation, or cleared it with ✓. */
export function markSeen(voice: VoiceChatRecord, at: number): VoiceChatRecord {
  return { ...voice, seenFinishedAt: Math.max(at, voice.lastActiveAt) }
}

/** The record once a turn has settled at `at`. A conversation that finished
 *  while watched is seen (REQ-036 c1); a failure is never seen by watching. */
export function settledRecord(voice: VoiceChatRecord, options: { at: number; finished: boolean; watched: boolean }): VoiceChatRecord {
  const next = { ...voice, lastActiveAt: options.at }
  return options.finished && options.watched ? markSeen(next, options.at) : next
}

/** The record once the user has clicked into the conversation: seen, if it
 *  had finished (REQ-036 c1). */
export function watchedRecord(voice: VoiceChatRecord, display: VoiceDisplay, at: number): VoiceChatRecord {
  return display === 'finished' ? markSeen(voice, at) : voice
}

/** `runStartedAt` is when this run of Cate began. An agent that closed before
 *  then is one a past run left behind: its conversation has no agent now. */
export function conversationOf(chat: Pick<Chat, 'id' | 'voice' | 'updatedAt'>, overview?: Pick<AgentOverview, 'status' | 'outcome' | 'since'> | null, options: { runStartedAt?: number } = {}): Conversation {
  const status = voiceStatus(overview?.status ?? 'idle', { outcome: overview?.outcome, voice: chat.voice })
  const cut = chat.voice?.interrupted
  const since = overview ? Date.parse(overview.since) : Number.NaN
  const gone = !overview || (overview.status === 'closed' && Number.isFinite(since) && since < (options.runStartedAt ?? 0))
  // A closed agent is Finished on a card only when its last turn finished
  // (Requirements §7.6: "closed with success"); one cut off or failed is
  // Failed. A record from before lastOutcome was kept reads as finished.
  const display = status.display === 'closed' ? closedDisplay(chat.voice?.lastOutcome) : status.display
  const enteredAt = cut ? cut.at : !gone && Number.isFinite(since) ? since : chat.voice?.lastActiveAt ?? chat.updatedAt
  return { chatId: chat.id, display, enteredAt, seen: isSeen(chat.voice), voice: !!chat.voice, live: !gone || !!cut }
}

function closedDisplay(lastOutcome: VoiceChatRecord['lastOutcome']): VoiceDisplay {
  return lastOutcome === undefined || lastOutcome === 'finished' ? 'finished' : 'failed'
}

/** REQ-034 c1: the workspace's voice conversations, other than the watched
 *  one, that are working, waiting, asking, failed, or finished and not seen. */
export function inStack(conversation: Conversation, watchedId: string | null | undefined): boolean {
  if (!conversation.voice || !conversation.live || conversation.chatId === watchedId) return false
  switch (conversation.display) {
    case 'working': case 'waiting-on-sub-agents': case 'needs-input': return true
    case 'failed': case 'finished': return !conversation.seen
    default: return false
  }
}

/** Needs you, failed, finished, then working and waiting as one group. */
export function urgency(display: VoiceDisplay): number {
  return display === 'needs-input' ? 0 : display === 'failed' ? 1 : display === 'finished' ? 2 : 3
}

/** The stack from the bottom up: the most urgent first, the newest first
 *  within a group (REQ-034 c2). The deck's front card is the first. */
export function stackOrder(conversations: readonly Conversation[], watchedId: string | null | undefined): Conversation[] {
  return conversations.filter(conversation => inStack(conversation, watchedId))
    .sort((a, b) => (urgency(a.display) - urgency(b.display)) || (b.enteredAt - a.enteredAt) || a.chatId.localeCompare(b.chatId))
}

/** The most edges a deck draws behind its front card. */
export const DECK_EDGES = 3

export interface DeckView {
  front: Conversation
  /** The cards behind the front, nearest first; at most three. */
  edges: Conversation[]
  /** Every card behind the front (Build Spec §E.2 D-5). */
  behind: number
}

/** With two or more others the stack can fold (REQ-037 c2, c4). */
export function canFold(order: readonly Conversation[]): boolean {
  return order.length >= 2
}

export function deckOf(order: readonly Conversation[]): DeckView | null {
  if (!canFold(order)) return null
  return { front: order[0], edges: order.slice(1, 1 + DECK_EDGES), behind: order.length - 1 }
}

/** What is in front of a folded deck: the conversation and its state. */
export function frontKey(order: readonly Conversation[], folded: boolean): string | null {
  const front = folded ? deckOf(order)?.front : undefined
  return front ? `${front.chatId}:${front.display}` : null
}

/** While folded, a card that needs the user and has just come to the front is
 *  marked fresh until the deck is opened (REQ-038 c3). Returns its id.
 *  `previous.key` is null when the deck was not folded a moment ago. */
export function freshFront(previous: { key: string | null; fresh: string | null }, order: readonly Conversation[], folded: boolean): string | null {
  const front = folded ? deckOf(order)?.front : undefined
  if (!front || front.display !== 'needs-input') return null
  if (previous.fresh === front.chatId) return front.chatId
  return previous.key !== null && previous.key !== frontKey(order, folded) ? front.chatId : null
}
