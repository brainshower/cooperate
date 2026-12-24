import { beforeEach, expect, vi, test } from 'vitest'
import { __resetReadAheadForTest, CHAT_MAX_BYTES, FILE_MAX_BYTES, keepReadAheadFor, readChatAhead, readFileAhead, REMOTE_CHAT_MAX_BYTES, takeChatReadAhead, takeFileReadAhead, TOTAL_MAX_BYTES } from './readAheadStore'

const version = vi.fn(), load = vi.fn(), readBinary = vi.fn(), readFile = vi.fn()
const yes = () => true
const local = { remote: false, stillWanted: yes }
beforeEach(() => {
  __resetReadAheadForTest()
  for (const mock of [version, load, readBinary, readFile]) mock.mockReset()
  version.mockResolvedValue({ bytes: 10, version: 'v1' }); load.mockResolvedValue(['message'])
  vi.stubGlobal('window', { electronAPI: { agentSessionVersion: version, agentLoadSessionMessages: load, fsReadBinaryUpTo: readBinary, fsReadFile: readFile } })
})

test('gives a chat read ahead once, and only while it is the same', async () => {
  await readChatAhead('p', '/chat', 'ws', local)
  await expect(takeChatReadAhead('/chat', 'ws')).resolves.toStrictEqual({ messages: ['message'] })
  await expect(takeChatReadAhead('/chat', 'ws')).resolves.toBeUndefined()
  await readChatAhead('p', '/chat', 'ws', local)
  version.mockResolvedValue({ bytes: 20, version: 'v2' })
  await expect(takeChatReadAhead('/chat', 'ws')).resolves.toBeUndefined()
})

test('a chat that can no longer be read is not given, and one never read ahead costs nothing', async () => {
  await readChatAhead('p', '/chat', 'ws', local)
  version.mockRejectedValue(new Error('gone'))
  await expect(takeChatReadAhead('/chat', 'ws')).resolves.toBeUndefined()
  version.mockClear()
  await expect(takeChatReadAhead('/other', 'ws')).resolves.toBeUndefined()
  expect(version).not.toHaveBeenCalled()
})

test('a window that opens while its chat is being read waits for that read, and gets nothing if it fails', async () => {
  let answer!: (messages: unknown[]) => void, fail!: (error: Error) => void
  load.mockReturnValueOnce(new Promise((resolve, reject) => { answer = resolve; fail = reject }))
  const read = readChatAhead('p', '/chat', 'ws', local)
  await vi.waitFor(() => expect(answer).toBeDefined())
  const taken = takeChatReadAhead('/chat', 'ws')
  answer(['late']); await read
  await expect(taken).resolves.toStrictEqual({ messages: ['late'] })
  expect(load).toHaveBeenCalledTimes(1)
  fail = undefined!
  load.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
  const failing = readChatAhead('p', '/chat', 'ws', local).catch(() => 'failed')
  await vi.waitFor(() => expect(fail).toBeDefined())
  const none = takeChatReadAhead('/chat', 'ws')
  fail(new Error('unreadable'))
  expect([await failing, await none]).toStrictEqual(['failed', undefined])
})

test('leaves large chats until they are shown, remote ones sooner, and stops when enough waits', async () => {
  const read = async (bytes: number, remote: boolean, name = '/chat') => { version.mockResolvedValue({ bytes, version: 'v' }); load.mockClear(); await readChatAhead(name, name, 'ws', { remote, stillWanted: yes }); return load.mock.calls.length }
  await expect(read(CHAT_MAX_BYTES + 1, false)).resolves.toBe(0)
  await expect(read(REMOTE_CHAT_MAX_BYTES + 1, true)).resolves.toBe(0)
  await expect(read(REMOTE_CHAT_MAX_BYTES, true)).resolves.toBe(1)
  let held = REMOTE_CHAT_MAX_BYTES
  for (let i = 0; held + CHAT_MAX_BYTES <= TOTAL_MAX_BYTES; i++) { await expect(read(CHAT_MAX_BYTES, false, `/${i}`)).resolves.toBe(1); held += CHAT_MAX_BYTES }
  await expect(read(CHAT_MAX_BYTES, false, '/one too many')).resolves.toBe(0)
})

test('keeps nothing for a panel closed while it was being read, or after', async () => {
  let wanted = true
  load.mockImplementation(async () => { wanted = false; return ['message'] })
  await readChatAhead('p', '/chat', 'ws', { remote: false, stillWanted: () => wanted })
  await expect(takeChatReadAhead('/chat', 'ws')).resolves.toBeUndefined()
  load.mockResolvedValue(['message'])
  await readChatAhead('p', '/chat', 'ws', local)
  keepReadAheadFor(() => false)
  await expect(takeChatReadAhead('/chat', 'ws')).resolves.toBeUndefined()
})

test('gives a file to its own panel once, and only for the path it was read from', async () => {
  readBinary.mockResolvedValue(new Uint8Array([1, 2]).buffer); readFile.mockResolvedValue('text')
  await readFileAhead('p', '/a.pdf', 'ws', 'bytes', yes)
  expect(readBinary).toHaveBeenCalledWith('/a.pdf', 'ws', FILE_MAX_BYTES)
  expect(takeFileReadAhead('other', '/a.pdf')).toBeUndefined()
  expect(takeFileReadAhead<Uint8Array>('p', '/a.pdf')).toStrictEqual(new Uint8Array([1, 2]))
  expect(takeFileReadAhead('p', '/a.pdf')).toBeUndefined()
  readBinary.mockResolvedValue(null)
  await readFileAhead('p', '/large.pdf', 'ws', 'bytes', yes)
  expect(takeFileReadAhead('p', '/large.pdf')).toBeUndefined()
  await readFileAhead('p', '/a.md', 'ws', 'text', yes)
  expect(takeFileReadAhead('p', '/renamed.md')).toBeUndefined()
})

test('app.ipc.fail:coding:sessionVersion — a chat with nothing written yet is not read ahead', async () => {
  version.mockResolvedValue({ bytes: 0, version: ' ' })
  await readChatAhead('p', '/new-chat', 'ws', local)
  expect(load).not.toHaveBeenCalled()
  await expect(takeChatReadAhead('/new-chat', 'ws')).resolves.toBeUndefined()
})
