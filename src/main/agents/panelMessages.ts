import { englishT } from '../../shared/i18n'
import { createHash } from 'node:crypto'
import { formatLocator, isRuntimeLocator, parseLocator } from '../../shared/runtimeLocator'
import type { Chat } from '../../shared/types'
import type { PanelMessage, PanelMessagesOptions, PanelMessagesResult } from '../../shared/panelMessages'

export interface LivePanelConversation {
  sessionKey: string
  actorId: string
  state: string
  read(): Promise<{ sessionFile?: string; messages?: unknown[] }>
}
interface Dependencies {
  chats(workspaceId: string): Promise<Chat[]>
  live(workspaceId: string, panelId: string): LivePanelConversation[]
  transcript(sessionFile: string): Promise<string>
}
const fail = (code: string, message: string) => Object.assign(new Error(message), { code })
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Tool arguments may embed media; expose useful metadata without serializing its bytes. */
function safeToolArgument(value: unknown): unknown {
  if (typeof value === 'string' && /^data:[^,]+;base64,/i.test(value)) return '[attachment omitted]'
  if (Array.isArray(value)) return value.map(safeToolArgument)
  if (!value || typeof value !== 'object') return value
  const input = value as Record<string, unknown>
  const media = ['image', 'audio', 'file'].includes(String(input.type)) || /^(image|audio|video|application)\//.test(String(input.mimeType))
  return Object.fromEntries(Object.entries(input)
    .filter(([key]) => !['base64', 'bytes'].includes(key) && !(media && key === 'data'))
    .map(([key, nested]) => [key, safeToolArgument(nested)]))
}

function projectMessage(value: unknown, id: string, includeTools: boolean, timestamp?: unknown): PanelMessage[] {
  const message = object(value)
  if (!['user', 'assistant', 'toolResult'].includes(String(message.role))) return []
  if (message.role === 'toolResult' && !includeTools) return []
  const blocks = Array.isArray(message.content) ? message.content.map(object) : []
  const text = typeof message.content === 'string' ? message.content : blocks.filter(block => block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('')
  const attachments = blocks.filter(block => ['image', 'audio', 'file'].includes(String(block.type))).map(block => ({
    type: String(block.type),
    ...(typeof block.mimeType === 'string' ? { mimeType: block.mimeType } : {}),
    ...(typeof block.name === 'string' ? { name: block.name } : {}),
  }))
  const time = timestamp ?? message.timestamp
  const common = typeof time === 'string' || typeof time === 'number' ? { timestamp: time } : {}
  const result: PanelMessage[] = []
  if (text || attachments.length || message.role === 'user' || message.role === 'toolResult') result.push({
    id, role: message.role === 'toolResult' ? 'tool_result' : message.role as 'user' | 'assistant', text, ...common,
    ...(attachments.length ? { attachments } : {}),
    ...(message.role === 'toolResult' ? {
      ...(typeof message.toolName === 'string' ? { name: message.toolName } : {}),
      ...(typeof message.toolCallId === 'string' ? { toolCallId: message.toolCallId } : {}),
      isError: message.isError === true,
    } : {}),
  })
  if (includeTools && message.role === 'assistant') blocks.forEach((block, index) => {
    if (block.type !== 'toolCall') return
    result.push({ id: `${id}:tool:${index}`, role: 'tool_call', text: JSON.stringify(safeToolArgument(block.arguments ?? {})), ...common,
      ...(typeof block.name === 'string' ? { name: block.name } : {}),
      ...(typeof block.id === 'string' ? { toolCallId: block.id } : {}),
    })
  })
  return result.flatMap(message => {
    const parts = Math.max(1, Math.ceil(message.text.length / 16000))
    if (parts === 1) return [message]
    return Array.from({ length: parts }, (_, index) => ({ ...message, id: `${message.id}:part:${index + 1}`,
      text: message.text.slice(index * 16000, (index + 1) * 16000), part: index + 1, parts }))
  })
}

/** Follow the persisted leaf's ancestry, retaining pre-compaction entries. */
export function parseConversationTranscript(raw: string, includeTools = false): { sessionId?: string; messages: PanelMessage[] } {
  const lines = raw.trimEnd().split('\n')
  const entries: Record<string, unknown>[] = []
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue
    try { entries.push(object(JSON.parse(line))) }
    catch {
      // Pi may be appending its final line while a read is in flight.
      if (index !== lines.length - 1 || !entries.length || raw.endsWith('\n')) throw fail('transcript-unavailable', englishT('agent:panelMessages.invalidTranscriptEntry'))
    }
  }
  if (!entries.length) throw fail('transcript-unavailable', englishT('agent:panelMessages.transcriptUnavailable'))
  const header = entries.find(entry => entry.type === 'session')
  let branch = entries
  const leaf = [...entries].reverse().find(entry => typeof entry.id === 'string' && entry.type !== 'session')
  if (leaf && 'parentId' in leaf) {
    const byId = new Map(entries.filter(entry => entry.type !== 'session').map(entry => [entry.id, entry]))
    branch = []
    const seen = new Set<unknown>()
    let current: Record<string, unknown> | undefined = leaf
    while (current && !seen.has(current.id)) {
      seen.add(current.id); branch.push(current)
      current = byId.get(current.parentId)
    }
    branch.reverse()
  }
  return { ...(typeof header?.id === 'string' ? { sessionId: header.id } : {}),
    messages: branch.flatMap((entry, index) => entry.type === 'message'
      ? projectMessage(entry.message, typeof entry.id === 'string' ? entry.id : `entry:${index}`, includeTools, entry.timestamp) : []) }
}

export async function readPanelMessages(deps: Dependencies, workspaceId: string, panelId: string, rawOptions: unknown): Promise<PanelMessagesResult> {
  const options = object(rawOptions) as PanelMessagesOptions
  const limit = options.limit ?? 50
  if (!Number.isInteger(limit) || limit < 1 || limit > 100
    || (options.includeTools !== undefined && typeof options.includeTools !== 'boolean')
    || (options.chatId !== undefined && (typeof options.chatId !== 'string' || !options.chatId))
    || (options.cursor !== undefined && (typeof options.cursor !== 'string' || !options.cursor))) throw fail('bad-args', englishT('agent:panelMessages.invalidOptions'))
  const live = deps.live(workspaceId, panelId)
  const chats = (await deps.chats(workspaceId)).filter(chat => chat.hostPanelId === panelId)
  const candidates = chats.map(chat => ({ chat, live: live.find(session => session.sessionKey === `cate-direct:${chat.id}` || session.sessionKey === chat.id || session.actorId === chat.workerIdentity?.actorId) }))
  for (const session of live) {
    if (!candidates.some(candidate => candidate.live === session)) candidates.push({
      chat: { id: session.sessionKey, title: englishT('agent:panelMessages.conversationLabel'), createdAt: 0, updatedAt: 0 }, live: session,
    })
  }
  if (!candidates.length) throw fail('no-conversation', englishT('agent:panelMessages.noConversation'))
  if (!options.chatId && candidates.length > 1) throw Object.assign(fail('ambiguous-chat', englishT('agent:panelMessages.chooseChatId', { chatIds: String(candidates.map(({ chat }) => `${chat.id} (${chat.title})`).join(', ')) })), {
    chats: candidates.map(({ chat }) => ({ chatId: chat.id, title: chat.title })),
  })
  const candidate = options.chatId ? candidates.find(({ chat }) => chat.id === options.chatId) : candidates[0]
  if (!candidate) throw fail('no-such-chat', englishT('agent:panelMessages.conversationMissing'))
  const { chat, live: session } = candidate
  let source: 'transcript' | 'live' = 'transcript'
  let messages: PanelMessage[]
  let sourceId: string | undefined
  try {
    const snapshot = await session?.read()
    const file = session ? snapshot?.sessionFile : chat.sessionFile
    if (file) {
      const transcript = parseConversationTranscript(await deps.transcript(file), options.includeTools)
      messages = transcript.messages
      sourceId = `${file}:${transcript.sessionId ?? ''}`
    } else if (snapshot?.messages) {
      source = 'live'
      sourceId = session!.sessionKey
      messages = snapshot.messages.flatMap((message, index) => projectMessage(message, `live:${index}`, options.includeTools === true))
    } else throw new Error(englishT('agent:panelMessages.noSavedSession'))
  } catch (error) {
    throw fail('transcript-unavailable', englishT('agent:panelMessages.conversationUnreadable', { detail: String(error instanceof Error ? error.message : String(error)) }))
  }
  const identity = digest([workspaceId, panelId, chat.id, sourceId, options.includeTools === true])
  let offset = 0
  if (options.cursor) {
    let cursor: Record<string, unknown>
    try { cursor = object(JSON.parse(Buffer.from(options.cursor, 'base64url').toString())) } catch { throw fail('invalid-cursor', englishT('agent:panelMessages.invalidCursor')) }
    if (!Number.isSafeInteger(cursor.offset) || Number(cursor.offset) < 0 || Number(cursor.offset) > messages.length
      || cursor.identity !== identity || cursor.prefix !== digest(messages.slice(0, Number(cursor.offset)))) throw fail('invalid-cursor', englishT('agent:panelMessages.staleCursor'))
    offset = Number(cursor.offset)
  }
  const end = Math.min(offset + limit, messages.length)
  const hasMore = end < messages.length
  return { ok: true, panelId, chatId: chat.id, title: chat.title,
    ...(session?.actorId || chat.workerIdentity?.actorId ? { actorId: session?.actorId ?? chat.workerIdentity?.actorId } : {}),
    state: session?.state ?? 'inactive', source, includeTools: options.includeTools === true, messages: messages.slice(offset, end), hasMore,
    ...(hasMore ? { nextCursor: Buffer.from(JSON.stringify({ identity, offset: end, prefix: digest(messages.slice(0, end)) })).toString('base64url') } : {}),
  }
}

/** Authorization and panel visibility are checked by the shared invoke gate. */
export async function getPanelMessages(workspaceId: string, panelId: string, options: unknown): Promise<PanelMessagesResult> {
  const [{ codingManager }, { loadChats }, { getWorkspaceInfo }, { readSessionFile }] = await Promise.all([
    import('../../agent/main/codingManager'), import('../projectChatsStore'), import('../workspaceManager'), import('../../agent/main/sessionFiles'),
  ])
  return readPanelMessages({
    chats: async id => {
      const root = getWorkspaceInfo(id)?.rootPath
      if (!root) return []
      const { runtimeId } = parseLocator(root)
      return (await loadChats(root)).map(chat => ({ ...chat,
        ...(chat.sessionFile && !isRuntimeLocator(chat.sessionFile)
          ? { sessionFile: formatLocator({ runtimeId, path: chat.sessionFile }) } : {}),
      }))
    },
    live: (id, panel) => codingManager.panelConversationSessions(id, panel),
    transcript: file => readSessionFile(file, { scopeId: workspaceId }),
  }, workspaceId, panelId, options)
}
