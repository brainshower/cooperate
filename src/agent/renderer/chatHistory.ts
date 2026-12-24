import { cutChatMetadata } from '../../shared/chatHistory'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { useVoiceModeStore } from './voice/voiceStore'
import { useCodingStore, type CodingMessage } from './codingStore'

function signature(row: CodingMessage): string | undefined {
  if (row.type === 'user' && !row.transcribing && (!row.delivery || row.delivery === 'delivered')) {
    return JSON.stringify([row.type, row.text, row.images?.length ?? 0])
  }
  if (row.type === 'assistant' && !row.streaming && (row.stopReason === 'stop' || row.stopReason === 'length')) {
    return JSON.stringify([row.type, row.text, row.thinking ?? ''])
  }
}

function bySignature(rows: CodingMessage[]) {
  const groups = new Map<string, Array<Extract<CodingMessage, { type: 'user' | 'assistant' }>>>()
  for (const row of rows) {
    if (row.type !== 'user' && row.type !== 'assistant') continue
    const key = signature(row)
    if (!key) continue
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  return groups
}

/** Match optimistic rows only when every occurrence of that content agrees with Pi. */
export function chatHistoryAnchors(live: CodingMessage[], saved: CodingMessage[]): Record<string, string> {
  const savedGroups = bySignature(saved)
  const savedIds = new Set(saved.flatMap(row => (row.type === 'user' || row.type === 'assistant') && row.entryId && signature(row) ? [row.entryId] : []))
  const anchors: Record<string, string> = {}
  for (const row of live) {
    if ((row.type === 'user' || row.type === 'assistant') && row.entryId && savedIds.has(row.entryId)) anchors[row.id] = row.entryId
  }
  for (const [key, rows] of bySignature(live)) {
    const persisted = savedGroups.get(key)
    if (persisted?.length !== rows.length || rows.some((row, index) => row.entryId && row.entryId !== persisted[index].entryId)) continue
    rows.forEach((row, index) => {
      const id = persisted[index].entryId
      if (id) anchors[row.id] = id
    })
  }
  return anchors
}

export function applyChatHistory(root: string, panelId: string, result: { sessionFile: string; lastMessageAt?: number; messages?: unknown[] }, anchors?: Record<string, string>) {
  const chatId = panelId.slice('cate-direct:'.length)
  useVoiceModeStore.setState(state => {
    const strip = state.strip
    if (!strip) return state
    const target = strip.kind === 'agent' ? strip.chatId : strip.kind === 'speech' || strip.kind === 'cancelled' ? strip.turn.chatId : undefined
    return target === chatId ? { strip: null } : state
  })
  useChatsStore.setState(state => {
    const chats = state.chatsByRoot[root]
    if (!chats?.some(chat => chat.id === chatId)) return state
    return { chatsByRoot: { ...state.chatsByRoot, [root]: chats.map(chat => chat.id === chatId
      ? cutChatMetadata(chat, result.sessionFile, result.lastMessageAt) : chat) } }
  })
  useCodingStore.setState(state => {
    const panel = state.panels[panelId]
    if (!panel || !result.messages) return state
    const ids = new Map(Object.entries(anchors ?? {}).map(([id, entryId]) => [entryId, id]))
    for (const row of panel.messages) {
      if ((row.type === 'user' || row.type === 'assistant') && row.entryId) ids.set(row.entryId, row.id)
    }
    const messages = (result.messages as CodingMessage[]).map(row => {
      if (row.type !== 'user' && row.type !== 'assistant' || !row.entryId) return row
      const id = ids.get(row.entryId)
      return id ? { ...row, id } : row
    })
    return { panels: { ...state.panels, [panelId]: {
      ...panel, sessionFile: result.sessionFile, messages,
      retry: { active: false }, steeringQueue: [], followUpQueue: [],
    } } }
  })
}
