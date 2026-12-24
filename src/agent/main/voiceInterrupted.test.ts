// Test Plan: voice-interface §4.3.14
import { expect, vi, test } from 'vitest'
import type { Chat, VoiceChatRecord } from '../../shared/types'
import { voiceTurnStarted } from '../../shared/voiceChat'
import { deriveInterrupted, isPromptLine, markInterrupted, markInterruptedAtQuit, unsettledTurn } from './voiceInterrupted'

const voice = (patch: Partial<VoiceChatRecord> = {}): VoiceChatRecord => ({
  model: { provider: 'google', id: 'gemini-3.6-flash' }, thinkingLevel: 'low', createdVia: 'key', lastActiveAt: 10, overviewAutoOpened: false, ...patch,
})
const chat = (id: string, patch: Partial<Chat> = {}): Chat => ({ id, title: id, createdAt: 1, updatedAt: 1, voice: voice(), ...patch })
const line = (role: string, extra: Record<string, unknown> = {}, timestamp = '2026-09-29T10:00:00.000Z') =>
  JSON.stringify({ type: 'message', id: Math.random().toString(36).slice(2), timestamp, message: { role, ...extra } })
const header = JSON.stringify({ type: 'session', id: 's', cwd: '/w', timestamp: '2026-09-29T09:59:00.000Z' })
const user = (text: string, timestamp?: string) => line('user', { content: [{ type: 'text', text }] }, timestamp)
const assistant = (stopReason: string) => line('assistant', { content: [{ type: 'text', text: 'reply' }], stopReason })

test('T-U-097 voice.interrupted is set at quit for a working voice chat, and only for it', () => {
  const chats = [chat('working'), chat('finished'), chat('typed', { voice: undefined })]
  const marked = markInterrupted(chats, [{ chatId: 'working', lastUserMessage: 'Add a bugs child' }, { chatId: 'typed', lastUserMessage: 'typed turn' }], 500)
  expect(marked[0].voice?.interrupted).toStrictEqual({ at: 500, lastUserMessage: 'Add a bugs child' })
  expect(marked[1].voice?.interrupted).toBeUndefined()
  expect(marked[2].voice).toBeUndefined()
  expect(marked[1]).toBe(chats[1])
})

test('T-U-097 the quit path marks each local root through the chats write queue, and only working chats', async () => {
  const lists = new Map<string, Chat[]>([['/w', [chat('working'), chat('idle')]]])
  const markChats = vi.fn(async (root: string, mark: (chats: Chat[]) => Chat[]) => {
    if (!lists.has(root)) throw new Error('ENOENT')
    lists.set(root, mark(lists.get(root)!))
  })
  await markInterruptedAtQuit([
    { rootPath: '/w', chatId: 'working', lastUserMessage: 'Add a bugs child' },
    { rootPath: 'cooperate-runtime://ssh-box/remote', chatId: 'remote', lastUserMessage: 'x' },
    { rootPath: '/missing', chatId: 'none', lastUserMessage: 'x' },
  ], markChats, 900)
  expect(markChats.mock.calls.map(([root]) => root)).toStrictEqual(['/w', '/missing'])
  expect(lists.get('/w')![0].voice?.interrupted).toStrictEqual({ at: 900, lastUserMessage: 'Add a bugs child' })
  expect(lists.get('/w')![1].voice?.interrupted).toBeUndefined()
})

test('T-U-097 at start-up the marker is derived when the last persisted turn has no settle record', async () => {
  const at = Date.parse('2026-09-29T10:00:05.000Z')
  // A crash mid-turn: prompt recorded, a tool round in flight, nothing after.
  expect(unsettledTurn([header, user('first'), assistant('stop'), user('Add a bugs child', '2026-09-29T10:00:05.000Z'), assistant('toolUse'), line('toolResult', { content: [] })].join('\n')))
    .toStrictEqual({ at, lastUserMessage: 'Add a bugs child' })
  expect(unsettledTurn([header, user('only the prompt', '2026-09-29T10:00:05.000Z')].join('\n'))).toStrictEqual({ at, lastUserMessage: 'only the prompt' })
  // Settled turns, however they ended.
  for (const reason of ['stop', 'length', 'error', 'aborted']) expect(unsettledTurn([header, user('q'), assistant('toolUse'), line('toolResult'), assistant(reason)].join('\n')), reason).toBeNull()
  expect(unsettledTurn(header)).toBeNull()
  expect(unsettledTurn('')).toBeNull()
  expect(unsettledTurn('not json\n' + user('q', '2026-09-29T10:00:05.000Z'))).toStrictEqual({ at, lastUserMessage: 'q' })

  const sessions: Record<string, string> = {
    '/s/crashed.jsonl': [header, user('Add a bugs child', '2026-09-29T10:00:05.000Z'), assistant('toolUse')].join('\n'),
    '/s/done.jsonl': [header, user('q'), assistant('stop')].join('\n'),
    '/s/live.jsonl': [header, user('still running', '2026-09-29T10:00:05.000Z')].join('\n'),
  }
  const readSession = vi.fn(async (file: string) => { if (!(file in sessions)) throw new Error('ENOENT'); return sessions[file] })
  const chats = [
    chat('crashed', { sessionFile: '/s/crashed.jsonl' }),
    chat('done', { sessionFile: '/s/done.jsonl' }),
    chat('live', { sessionFile: '/s/live.jsonl' }),
    chat('marked', { sessionFile: '/s/done.jsonl', voice: voice({ interrupted: { at: 1, lastUserMessage: 'kept' } }) }),
    chat('typed', { sessionFile: '/s/crashed.jsonl', voice: undefined }),
    chat('gone', { sessionFile: '/s/gone.jsonl' }),
    chat('new'),
  ]
  const derived = await deriveInterrupted(chats, { isLive: id => id === 'live', readSession })
  expect(derived.map(item => [item.id, item.voice?.interrupted?.lastUserMessage])).toStrictEqual([
    ['crashed', 'Add a bugs child'], ['done', undefined], ['live', undefined], ['marked', 'kept'], ['typed', undefined], ['gone', undefined], ['new', undefined],
  ])
  expect(readSession.mock.calls.map(([file]) => file)).toStrictEqual(['/s/crashed.jsonl', '/s/done.jsonl', '/s/gone.jsonl'])
})

test('T-U-097 the marker clears when the next turn starts', () => {
  const started = voiceTurnStarted(voice({ interrupted: { at: 1, lastUserMessage: 'q' }, summary: 'kept' }), 700)
  expect(started.interrupted).toBeUndefined()
  expect('interrupted' in started).toBe(false)
  expect(started).toMatchObject({ lastActiveAt: 700, summary: 'kept', createdVia: 'key' })
})

test('T-U-097 saved chats are looked at one at a time', async () => {
  let reading = 0, most = 0
  const readSession = async () => { most = Math.max(most, ++reading); await new Promise(resolve => setTimeout(resolve, 1)); reading--; return '' }
  await deriveInterrupted(['a', 'b', 'c'].map(id => chat(id, { sessionFile: `/s/${id}.jsonl` })), { isLive: () => false, readSession })
  expect(most).toBe(1)
})

test('T-U-097 a chat from its last prompt on tells the same as the whole of it', () => {
  for (const rest of [[], [assistant('toolUse')], [assistant('toolUse'), line('toolResult')], [assistant('stop')]]) {
    const lines = [header, user('first'), assistant('stop'), user('last', '2026-09-29T10:00:05.000Z'), ...rest]
    const from = lines.map(isPromptLine).lastIndexOf(true)
    expect(unsettledTurn(lines.slice(from).join('\n'))).toStrictEqual(unsettledTurn(lines.join('\n')))
  }
  expect([header, assistant('stop'), 'not json', ''].some(isPromptLine)).toBe(false)
})
