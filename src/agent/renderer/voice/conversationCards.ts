// What a conversation card shows (REQ-035): one model for the stack and the
// deck, read from the chat and its agent's overview.
import { useMemo } from 'react'
import type { ActivityKind, AgentOverview } from '../../../shared/agentOverview'
import type { Chat } from '../../../shared/types'
import { interruptedReason } from '../../../shared/voice'
import { t, type AppKey } from '../../../shared/i18n'
import type { AgentFailureCode } from '../../../shared/agentErrorMessage'
import { shownActivity, shownFailureText } from '../../../shared/agentActivity'
import { isVoiceChat, useChatsStore } from '../../../renderer/stores/chatsStore'
import { useAgentOverviews } from '../../../renderer/stores/agentOverviewStore'
import { directAgentKey } from '../directChatSession'
import { conversationTitle } from './conversationTitle'
import { conversationOf, type Conversation } from './stackModel'

export interface CardLine {
  /** What the line is: the activity, the question, or why it failed. */
  kind: 'activity' | 'question' | 'reason'
  text: string
  glyph: ActivityKind | null
}

export interface CardModel {
  chat: Chat
  conversation: Conversation
  /** The goal, or a typed chat's title; null until there is one. */
  title: string | null
  /** Only while it says something live (REQ-035 c2). */
  line: CardLine | null
}

/** The line for the agent host's own failures, by code. A code that is not
 *  here goes by its text, as below: one that reads as written, and the two
 *  whose text ends with the process's own output (`processExited`, `piExited`). */
const CODED_FAILURE: Partial<Record<AgentFailureCode, AppKey>> = {
  modelGone: 'voice:card.failure.modelGone',
  rateLimited: 'voice:card.failure.rateLimit',
  piTimeout: 'voice:card.failure.network',
  processEnded: 'voice:card.failure.stopped',
  piExitedDuringStartup: 'voice:card.failure.stopped',
  noSession: 'voice:card.failure.stopped',
  queuedSessionEnded: 'voice:card.failure.stopped',
  sessionEndedBeforeQueue: 'voice:card.failure.stopped',
}

/** Failure reasons in plain words: never a status code or a response body.
 *  A coded failure is classified by its code; text is read only for a
 *  provider's or tool's own words and for records saved without a code. */
export function plainFailure(text: string | undefined, code?: AgentFailureCode): string {
  const coded = code && CODED_FAILURE[code]
  if (coded) return t(coded)
  const message = (text ?? '').toLowerCase()
  if (/no longer available|model[^.]*(not found|unknown|does not exist)/.test(message)) return t('voice:card.failure.modelGone')
  if (/\b401\b|\b403\b|unauthor|forbidden|api key|invalid.{0,20}key|credential|sign.?in|expired/.test(message)) return t('voice:card.failure.signIn')
  if (/\b429\b|rate.?limit|quota|too many requests|overloaded|capacity/.test(message)) return t('voice:card.failure.rateLimit')
  if (/network|econn|enotfound|fetch failed|socket|timed? ?out|timeout|offline|dns/.test(message)) return t('voice:card.failure.network')
  if (/exited|process ended|session (is )?(gone|ended)|no agent session/.test(message)) return t('voice:card.failure.stopped')
  // Words the agent or a tool wrote are shown as written; a provider's raw
  // error is not.
  if (!message || /\b[1-5]\d\d\b|[{}<>]|error:|exception|stack|trace/.test(message)) return t('voice:card.failure.error')
  return text!.trim()
}

export function actorIdOf(wsId: string, chat: Pick<Chat, 'id' | 'workerIdentity'>): string {
  return chat.workerIdentity?.actorId ?? `cate-agent:${wsId}:${directAgentKey(chat.id)}`
}

/** When this window's run began. */
export const runStartedAt = (): number => typeof performance === 'undefined' ? 0 : performance.timeOrigin

export function cardModel(chat: Chat, overview?: AgentOverview | null, options: { runStartedAt?: number } = {}): CardModel {
  const conversation = conversationOf(chat, overview, options)
  const { display } = conversation
  const activity = shownActivity(overview)?.trim() || null
  // The app's own fallback wording is shown as it is; anything else is put in plain words.
  const failure = overview?.failure
  const reason = (): string => failure?.textRef ? shownFailureText(failure) : plainFailure(failure?.text ?? activity ?? undefined, failure?.code)
  const line: CardLine | null = chat.voice?.interrupted ? { kind: 'reason', text: interruptedReason(), glyph: null }
    : display === 'failed' ? { kind: 'reason', text: reason(), glyph: null }
      : !activity ? null
        : display === 'needs-input' ? { kind: 'question', text: activity, glyph: null }
          : display === 'working' || display === 'waiting-on-sub-agents' ? { kind: 'activity', text: activity, glyph: overview?.activityKind ?? null }
            : null
  return {
    chat, conversation, line,
    title: conversationTitle(chat, overview),
  }
}

export function cardModels(chats: readonly Chat[], overviews: readonly AgentOverview[], wsId: string, options: { runStartedAt?: number } = {}): CardModel[] {
  const byActor = new Map(overviews.map(overview => [overview.actor.id, overview]))
  return chats.filter(isVoiceChat).map(chat => cardModel(chat, byActor.get(actorIdOf(wsId, chat)), options))
}

const NO_CHATS: Chat[] = []
/** Every voice conversation of one workspace (REQ-040 c1). Typed chats are
 *  listed in the left sidebar, not here. */
export function useConversationCards(wsId: string, rootPath: string): CardModel[] {
  const chats = useChatsStore(state => state.chatsByRoot[rootPath] ?? NO_CHATS)
  const overviews = useAgentOverviews(wsId)
  return useMemo(() => cardModels(chats, overviews, wsId, { runStartedAt: runStartedAt() }), [chats, overviews, wsId])
}
