import { describe, expect, it, vi } from 'vitest'
import { readPanelMessages, parseConversationTranscript } from './panelMessages'
import type { Chat } from '../../shared/types'

const chat: Chat = { id: 'chat-1', title: 'Larry', hostPanelId: 'panel-1', createdAt: 1, updatedAt: 1, sessionFile: '/repo/.cooperate/agent/sessions/test.jsonl' }
const raw = [
  { type: 'session', id: 'session-1' },
  { type: 'message', id: 'one', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'What did you find?' }, { type: 'image', mimeType: 'image/png', data: 'SECRET_BASE64' }] } },
  { type: 'message', id: 'two', parentId: 'one', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'PRIVATE_THINKING' }, { type: 'text', text: 'The source confirms it.' }, { type: 'toolCall', id: 'call', name: 'read', arguments: { path: 'source.txt' } }] } },
  { type: 'message', id: 'three', parentId: 'two', message: { role: 'toolResult', toolCallId: 'call', toolName: 'read', content: [{ type: 'text', text: 'source contents' }] } },
  { type: 'compaction', id: 'four', parentId: 'three', summary: 'Earlier context summarized' },
  { type: 'message', id: 'five', parentId: 'four', message: { role: 'user', content: 'Human follow-up: explain it' } },
  { type: 'message', id: 'six', parentId: 'five', message: { role: 'assistant', content: [{ type: 'text', text: 'Human continuation completed' }] } },
].map(value => JSON.stringify(value)).join('\n')
function setup() {
  const deps = {
    chats: async (_workspaceId: string) => [chat],
    live: (_workspaceId: string, _panelId: string) => [] as Array<{ sessionKey: string; actorId: string; state: string; read: () => Promise<{ sessionFile?: string; messages?: unknown[] }> }>,
    transcript: vi.fn(async (_file: string) => raw),
  }
  return { deps, read: (args = {}) => readPanelMessages(deps, 'ws', 'panel-1', args) }
}

describe('read Pi panel conversations', () => {
  it('reads retained human exchanges across compaction, with bounded continuation and no thinking or image data', async () => {
    const { read } = setup()
    const first = await read({ limit: 2 })
    expect(first).toMatchObject({ ok: true, panelId: 'panel-1', chatId: 'chat-1', state: 'inactive', source: 'transcript', hasMore: true })
    expect(first.messages.map(message => message.text)).toStrictEqual(['What did you find?', 'The source confirms it.'])
    expect(first.messages[0].attachments).toStrictEqual([{ type: 'image', mimeType: 'image/png' }])
    const rest = await read({ cursor: first.nextCursor })
    expect(rest.messages.map(message => message.text)).toStrictEqual(['Human follow-up: explain it', 'Human continuation completed'])
    expect(rest.hasMore).toBe(false)
    expect(JSON.stringify([first, rest])).not.toMatch(/PRIVATE_THINKING|SECRET_BASE64/)
  })
  it('includes tool calls and results only when requested', async () => {
    const { read } = setup()
    const result = await read({ includeTools: true })
    expect(result.messages.map(message => message.role)).toStrictEqual(['user', 'assistant', 'tool_call', 'tool_result', 'user', 'assistant'])
    expect(result.messages[2]).toMatchObject({ toolCallId: 'call', name: 'read', text: '{"path":"source.txt"}' })
    expect(result.messages[3]).toMatchObject({ toolCallId: 'call', text: 'source contents' })
  })
  it('keeps attachment metadata but excludes binary payloads nested in tool arguments', async () => {
    const { deps, read } = setup()
    deps.transcript.mockResolvedValue(JSON.stringify({ type: 'message', id: 'tool-image', message: {
      role: 'assistant', content: [{ type: 'toolCall', id: 'image-call', name: 'inspect', arguments: {
        prompt: 'Inspect this', input: [{ type: 'image', mimeType: 'image/png', name: 'capture.png', data: 'SECRET_BASE64' }],
        audio: { mimeType: 'audio/wav', base64: 'SECRET_AUDIO' },
      } }],
    } }))
    const result = await read({ includeTools: true })
    expect(JSON.parse(result.messages[0].text)).toStrictEqual({ prompt: 'Inspect this', input: [{ type: 'image', mimeType: 'image/png', name: 'capture.png' }], audio: { mimeType: 'audio/wav' } })
    expect(JSON.stringify(result)).not.toMatch(/SECRET_BASE64|SECRET_AUDIO/)
  })
  it('requires a chat choice when multiple conversations share a panel', async () => {
    const { deps, read } = setup()
    deps.chats = async () => [chat, { ...chat, id: 'chat-2', title: 'Other' }]
    await expect(read()).rejects.toMatchObject({ code: 'ambiguous-chat', chats: [{ chatId: 'chat-1', title: 'Larry' }, { chatId: 'chat-2', title: 'Other' }] })
    expect((await read({ chatId: 'chat-2' })).chatId).toBe('chat-2')
    await expect(read({ chatId: 'elsewhere' })).rejects.toMatchObject({ code: 'no-such-chat' })
  })
  it('reads the live registry session path and state, never starting or resuming a session', async () => {
    const { deps, read } = setup()
    deps.live = () => [{ sessionKey: 'cate-direct:chat-1', actorId: 'worker', state: 'working', read: async () => ({ sessionFile: 'cooperate-runtime://remote/repo/.cooperate/agent/sessions/current.jsonl' }) }]
    const result = await read()
    expect(result).toMatchObject({ actorId: 'worker', state: 'working', source: 'transcript' })
    expect(deps.transcript).toHaveBeenCalledWith('cooperate-runtime://remote/repo/.cooperate/agent/sessions/current.jsonl')
  })
  it('allows live messages before Pi creates its first persisted transcript', async () => {
    const { deps, read } = setup()
    deps.chats = async () => []
    deps.live = () => [{ sessionKey: 'new-chat', actorId: 'worker', state: 'idle', read: async () => ({ messages: [{ role: 'user', content: 'Hello' }] }) }]
    await expect(read()).resolves.toMatchObject({ source: 'live', chatId: 'new-chat', messages: [{ text: 'Hello' }] })
    expect(deps.transcript).not.toHaveBeenCalled()
  })
  it('distinguishes unavailable transcripts from an empty conversation', async () => {
    const { deps, read } = setup()
    deps.transcript.mockRejectedValueOnce(new Error('offline'))
    await expect(read()).rejects.toMatchObject({ code: 'transcript-unavailable' })
    deps.transcript.mockResolvedValueOnce('{"type":"session","id":"empty"}\n')
    await expect(read()).resolves.toMatchObject({ messages: [], hasMore: false })
    deps.chats = async () => []
    await expect(read()).rejects.toMatchObject({ code: 'no-conversation' })
  })
  it('rejects invalid cursors, changed history, and tool-mode mismatches but accepts appended messages', async () => {
    const { deps, read } = setup()
    const first = await read({ limit: 1 })
    await expect(read({ cursor: 'garbage' })).rejects.toMatchObject({ code: 'invalid-cursor' })
    await expect(read({ cursor: first.nextCursor, includeTools: true })).rejects.toMatchObject({ code: 'invalid-cursor' })
    deps.transcript.mockResolvedValue(raw + '\n' + JSON.stringify({ type: 'message', id: 'seven', parentId: 'six', message: { role: 'user', content: 'Appended' } }))
    expect((await read({ cursor: first.nextCursor })).messages.at(-1)?.text).toBe('Appended')
    deps.transcript.mockResolvedValue(raw.replace('What did you find?', 'Changed'))
    await expect(read({ cursor: first.nextCursor })).rejects.toMatchObject({ code: 'invalid-cursor' })
  })
  it.each([0, -1, 101, 1.5, '10'])('rejects invalid page limit %j', async limit => {
    await expect(setup().read({ limit })).rejects.toMatchObject({ code: 'bad-args' })
  })
  it('splits oversized text into retrievable parts rather than silently truncating it', async () => {
    const { deps, read } = setup()
    const text = 'long '.repeat(10000)
    deps.transcript.mockResolvedValue(JSON.stringify({ type: 'message', id: 'large', message: { role: 'user', content: text } }))
    let result = await read({ limit: 1 })
    let combined = result.messages[0].text
    expect(combined.length).toBeLessThanOrEqual(16000)
    while (result.hasMore) {
      result = await read({ limit: 1, cursor: result.nextCursor })
      combined += result.messages[0].text
    }
    expect(combined).toBe(text)
  })
  it('follows the current persisted branch and tolerates only an incomplete final write', () => {
    const branch = raw + '\n' + JSON.stringify({ type: 'message', id: 'branch', parentId: 'one', message: { role: 'assistant', content: [{ type: 'text', text: 'Replacement answer' }] } })
    expect(parseConversationTranscript(branch + '\n{"type":').messages.map(message => message.text)).toStrictEqual(['What did you find?', 'Replacement answer'])
    expect(() => parseConversationTranscript('broken\n' + raw)).toThrow()
    expect(() => parseConversationTranscript(raw + '\nbroken\n')).toThrow()
  })
})
