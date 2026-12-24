// The sidebar's chat list: voice conversations and typed chats together. Mixed,
// it is Pinned then Recents; grouped by kind, Voice then Chats with each
// group's pins first. Workers nest one level under the chat that started them;
// a worker whose parent is gone (deleted) is listed on its own. The current
// voice conversation (the one the voice key continues) is marked in place.
import type { Chat } from '../../shared/types'
import type { ChatGrouping } from '../../shared/navSidebar'
import { nativeActorId } from '../../shared/nativeActorId'
import { chatListOrder } from '../../shared/chatListOrder'
import { isVoiceChat } from '../../shared/voiceChat'
import { matchesSearch } from './chatSearch'

export interface ChatRow {
  chat: Chat
  /** Workers at any depth below this chat, newest first. */
  workers: Chat[]
  kind: 'voice' | 'typed'
  /** The voice conversation the voice key continues. */
  current: boolean
}

export interface MixedChatRows { mode: 'mixed'; pinned: ChatRow[]; recents: ChatRow[] }
export interface KindChatRows { mode: 'kind'; voice: ChatRow[]; typed: ChatRow[] }
export type ChatRowsResult = MixedChatRows | KindChatRows

export interface ChatRowsOptions {
  /** Ignored while searching: results are always one mixed list. */
  grouping?: ChatGrouping
  /** The watched voice conversation's id, if any. */
  currentId?: string | null
}

/** A chat matches by its title; a voice conversation also by its summary,
 *  which is never shown. */
function matchesChat(chat: Chat, query: string): boolean {
  return matchesSearch({ title: chat.title, summary: chat.voice?.summary }, query)
}

export function chatRows(chats: readonly Chat[], workspaceId: string, query?: string, options?: ChatRowsOptions & { grouping?: 'mixed' }): MixedChatRows
export function chatRows(chats: readonly Chat[], workspaceId: string, query: string, options: ChatRowsOptions): ChatRowsResult
export function chatRows(chats: readonly Chat[], workspaceId: string, query = '', options: ChatRowsOptions = {}): ChatRowsResult {
  chats = chats.filter(chat => !chat.attachedToPanelId && !chat.quick && !chat.archivedAt)
  const byActor = new Map(chats.map(chat => [nativeActorId(workspaceId, chat), chat]))
  const topOf = (chat: Chat): Chat => {
    let current = chat
    const seen = new Set<string>()
    while (current.workerIdentity?.parentActorId && !seen.has(current.id)) {
      seen.add(current.id)
      const parent = byActor.get(current.workerIdentity.parentActorId)
      if (!parent) break
      current = parent
    }
    return current
  }
  const workersByTop = new Map<string, Chat[]>()
  const tops: Chat[] = []
  for (const chat of chats) {
    const top = topOf(chat)
    if (top === chat) tops.push(chat)
    else workersByTop.set(top.id, [...(workersByTop.get(top.id) ?? []), chat])
  }
  const searching = query.trim().length > 0
  const { pinned, recents } = chatListOrder(tops)
  const toRows = (list: Chat[]): ChatRow[] => list.flatMap((chat) => {
    const workers = chatListOrder(workersByTop.get(chat.id) ?? []).recents
    const row = { kind: chat.voice ? 'voice' as const : 'typed' as const, current: !!options.currentId && chat.id === options.currentId && isVoiceChat(chat) && !chat.hostPanelId }
    if (matchesChat(chat, query)) return [{ chat, workers, ...row }]
    // A search that matches only a worker still shows it, under its parent.
    const hits = workers.filter(worker => matchesChat(worker, query))
    return hits.length ? [{ chat, workers: hits, ...row }] : []
  })
  const pinnedRows = toRows(pinned)
  const recentRows = toRows(recents)
  if (searching || options.grouping !== 'kind') return { mode: 'mixed', pinned: pinnedRows, recents: recentRows }
  const ofKind = (kind: ChatRow['kind']) => [...pinnedRows, ...recentRows].filter(row => row.kind === kind)
  return { mode: 'kind', voice: ofKind('voice'), typed: ofKind('typed') }
}
