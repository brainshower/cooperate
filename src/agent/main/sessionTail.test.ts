import { expect, vi, test } from 'vitest'

vi.mock('../../main/runtime/runtimeManager', () => ({ runtimes: { resolve: vi.fn() } }))
vi.mock('../../main/runtime/withFileAccess', () => ({ withFileAccess: (runtime: unknown) => runtime }))
vi.mock('../../main/logger', () => ({ default: { warn: vi.fn() } }))

import { runtimes } from '../../main/runtime/runtimeManager'
import { readRecentSessionMessages, checkSessionReadable, readSessionFrom, readSessionTail, sessionRange, sessionVersion, type SessionRange } from './sessionTail'
import { PROJECT_DIR, AGENT_DIR } from '../../shared/brandFolders'

/** A file read `span` bytes at a time, however much is asked for; counts what it gave. */
function file(text: string, span = 7) {
  const bytes = Buffer.from(text)
  let given = 0
  const read: SessionRange = async (offset, length) => {
    const data = bytes.subarray(offset, offset + Math.min(length, span))
    given += data.length
    return { data, size: bytes.length }
  }
  return { read, given: () => given, size: bytes.length }
}

test('reads whole lines from a byte on, characters and all, wherever the reads fall', async () => {
  const text = 'one\nnaïve 😀\n\nlast\n'
  for (const span of [1, 2, 3, 5, 100]) {
    const all = await readSessionFrom(file(text, span).read, 0)
    expect(all.lines.map(line => line.text)).toStrictEqual(['one', 'naïve 😀', '', 'last'])
    expect(all.end).toBe(Buffer.byteLength(text))
    expect((await readSessionFrom(file(text, span).read, all.lines[3].at)).lines.map(line => line.text)).toStrictEqual(['last'])
  }
})

test('leaves a line still being written, reads nothing at the end, and takes an empty file', async () => {
  const { lines, end } = await readSessionFrom(file('one\ntw').read, 0)
  expect([lines.map(line => line.text), end]).toStrictEqual([['one'], 4])
  expect((await readSessionFrom(file('one\n').read, 4)).lines).toStrictEqual([])
  await expect(readSessionFrom(file('').read, 0)).resolves.toStrictEqual({ lines: [], end: 0, size: 0 })
})

test('gives the end of a chat from the last line that is enough, reading only the end', async () => {
  const text = 'q1\na1\n' + 'x'.repeat(9_000_000) + '\nq2\na2\n'
  const large = file(text, 8 * 1024 * 1024)
  await expect(readSessionTail(large.read, line => line.startsWith('q'))).resolves.toBe('q2\na2\n')
  expect(large.given()).toBeLessThan(5 * 1024 * 1024)
})

test('goes further back, to the whole chat when nothing is enough', async () => {
  const text = 'q1 é\n' + 'a'.repeat(9_000_000) + '\nb\n'
  await expect(readSessionTail(file(text, 8 * 1024 * 1024).read, line => line.startsWith('q'))).resolves.toBe(text)
  await expect(readSessionTail(file('a\nb\n', 100).read, () => false)).resolves.toBe('a\nb\n')
  await expect(readSessionTail(file('').read, () => true)).resolves.toBe('')
})

test('a saved chat is checked by one byte; one that can\'t be read, or isn\'t a chat, is refused', async () => {
  const saved = `/w/${PROJECT_DIR}/${AGENT_DIR}/sessions/a.jsonl`
  const readRange = vi.fn(async () => ({ data: Buffer.from('{'), size: 70_000_000 }))
  vi.mocked(runtimes.resolve).mockReturnValue({ file: { readRange } } as never)
  await checkSessionReadable(saved, { scopeId: 'ws' })
  expect(readRange.mock.calls).toStrictEqual([[saved, 0, 1]])
  readRange.mockRejectedValueOnce(new Error('ENOENT'))
  await expect(checkSessionReadable(saved, { scopeId: 'ws' })).rejects.toThrow('ENOENT')
  expect(() => sessionRange('/w/notes.jsonl', { scopeId: 'ws' })).toThrow('Not a Pi session file')
})

test('a chat\'s version changes with the chat and with the events beside it, and reads only their ends', async () => {
  const files: Record<string, string> = {}
  let given = 0
  const readRange = vi.fn(async (path: string, offset: number, length: number) => {
    if (!(path in files)) throw Object.assign(new Error(`ENOENT: no such file, open '${path}'`), { code: 'ENOENT' })
    const data = Buffer.from(files[path]).subarray(offset, offset + length)
    given += data.length
    return { data, size: Buffer.byteLength(files[path]) }
  })
  vi.mocked(runtimes.resolve).mockReturnValue({ file: { readRange } } as never)
  const chat = `/w/${PROJECT_DIR}/${AGENT_DIR}/sessions/s/a.jsonl`
  const version = () => sessionVersion(chat, { scopeId: 'w' } as never)
  files[chat] = 'x'.repeat(100_000) + 'one'
  const first = await version()
  expect(first.bytes).toBe(100_003)
  expect(given).toBeLessThan(2_000)
  await expect(version()).resolves.toStrictEqual(first)
  files[chat] = 'x'.repeat(100_000) + 'two'
  expect((await version()).version).not.toBe(first.version)
  files[chat] = 'x'.repeat(100_000) + 'one'
  files[`${chat}.events.jsonl`] = 'event'
  expect((await version()).version).not.toBe(first.version)
})

test('app.ipc.fail:coding:sessionVersion — a new chat whose session file is not written yet has an empty version; other read failures still throw', async () => {
  const files: Record<string, string> = {}
  const readRange = vi.fn(async (path: string, offset: number, length: number) => {
    if (!(path in files)) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' })
    return { data: Buffer.from(files[path]).subarray(offset, offset + length), size: Buffer.byteLength(files[path]) }
  })
  vi.mocked(runtimes.resolve).mockReturnValue({ file: { readRange } } as never)
  const chat = `/w/${PROJECT_DIR}/${AGENT_DIR}/sessions/s/new-chat.jsonl`
  const version = () => sessionVersion(chat, { scopeId: 'w' } as never)
  const empty = await version()
  expect(empty).toStrictEqual({ bytes: 0, version: ' ' })
  files[chat] = '{"type":"session"}\n'
  expect((await version()).version).not.toBe(empty.version)
  readRange.mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }))
  await expect(version()).rejects.toThrow('EACCES')
})

test('bounds starting points even with no useful entries, keeping complete recent tool pairs', async () => {
  const call = { role: 'assistant', content: [{ type: 'toolCall', id: 'c', name: 'map_read', arguments: { map: 'm' } }] }
  const result = { role: 'toolResult', toolCallId: 'c', toolName: 'map_read', isError: false, content: [] }
  const recent = [call, result].map(message => JSON.stringify({ type: 'message', message })).join('\n')
  for (const end of ['', recent]) {
    const large = file('x'.repeat(9_000_000) + '\n' + end, 4 * 1024 * 1024)
    const messages = await readRecentSessionMessages(large.read)
    expect(messages).toMatchObject(end ? [{ type: 'tool', status: 'success', args: { map: 'm' } }] : [])
    expect(large.given()).toBeLessThanOrEqual(256 * 1024)
  }
})
