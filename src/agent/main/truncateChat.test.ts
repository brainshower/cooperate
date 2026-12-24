import { describe, expect, it, vi } from 'vitest'
import type { Runtime } from '../../main/runtime/types'
import { runtimes } from '../../main/runtime/runtimeManager'
import { PROJECT_DIR, AGENT_DIR } from '../../shared/brandFolders'
import { cutChatHistory, discardPreviousHistory, stageChatHistory } from './truncateChat'

vi.mock('../../main/runtime/runtimeManager', () => ({ runtimes: { resolve: vi.fn() } }))

const at = (second: number) => `2026-12-04T19:00:${String(second).padStart(2, '0')}.000Z`
const msg = (id: string, parentId: string | null, role: string, text: string, second: number, extra = {}) => ({
  type: 'message', id, parentId, timestamp: at(second),
  message: { role, content: [{ type: 'text', text }], ...(role === 'assistant' ? { stopReason: 'stop' } : {}), ...extra },
})
const jsonl = (entries: object[]) => entries.map(entry => JSON.stringify(entry)).join('\n') + '\n'
const header = { type: 'session', id: 'session', version: 3 }
const a = msg('a', null, 'user', 'repeated', 1)
const b = msg('b', 'a', 'assistant', 'first answer', 2)
const c = msg('c', 'b', 'user', 'repeated', 3)
const d = msg('d', 'c', 'assistant', 'second answer', 4)

describe('chat history cut', () => {
  it.each([['a', [a]], ['b', [a, b]], ['c', [a, b, c]]])('keeps the selected entry %s without rebuilding retained messages', (anchor, expected) => {
    const history = jsonl([header, a, b, c, d])
    expect(cutChatHistory(history, '', anchor)?.transcript).toBe(jsonl([header, ...expected]))
  })

  it('keeps a retained compaction and complete tool exchange and rejects a tool call boundary', () => {
    const compacted = { type: 'compaction', id: 'compact', parentId: 'b', firstKeptEntryId: 'b', summary: 'Earlier work' }
    const call = msg('call', 'compact', 'assistant', '', 3, { stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'tool' }] })
    const result = msg('result', 'call', 'toolResult', 'result', 4, { toolCallId: 'tool' })
    const reply = msg('reply', 'result', 'assistant', 'Done', 5)
    const history = jsonl([header, a, b, compacted, call, result, reply, msg('after', 'reply', 'user', 'remove me', 6)])
    expect(cutChatHistory(history, '', 'call')).toBeNull()
    expect(cutChatHistory(history, '', 'reply')?.transcript).toBe(jsonl([header, a, b, compacted, call, result, reply]))
  })

  it('keeps only events associated with the retained path', () => {
    const offPath = msg('branch', 'b', 'assistant', 'alternate reply', 3)
    const before = { id: 'old', timestamp: at(4), beforeEntryId: 'b', data: { kind: 'goal' } }
    const after = { id: 'new', timestamp: at(4), beforeEntryId: 'c', data: { kind: 'goal' } }
    const actual = cutChatHistory(jsonl([header, a, b, offPath, c, d]), jsonl([before, after]), 'b')
    expect(actual?.transcript).toBe(jsonl([header, a, b]))
    expect(actual?.events).toBe(jsonl([before]))
    expect(cutChatHistory(jsonl([header, a, b, offPath, c, d]), '', 'branch')).toBeNull()
  })

  it('retries superseded transcript cleanup and leaves the current copy intact', async () => {
    const old = '/sessions/original.jsonl'
    const current = '/sessions/original-cut-116776aa-279a-43b1-885d-86b8dd1455fa.jsonl'
    const marker = current + '.discard-previous'
    const absent = Object.assign(new Error('gone'), { code: 'ENOENT' })
    const files = new Map([[old, 'old'], [current, 'shortened'], [marker, old]])
    const runtime = { file: {
      readFile: async (key: string) => { if (!files.has(key)) throw absent; return files.get(key) },
      remove: vi.fn(async (key: string) => { if (!files.delete(key)) throw absent }),
    } } as unknown as Runtime
    vi.mocked(runtime.file.remove).mockRejectedValueOnce(new Error('offline'))
    await expect(discardPreviousHistory(runtime, current, { scopeId: 'test' })).rejects.toThrow('offline')
    expect(files.get(marker)).toBe(old)
    await discardPreviousHistory(runtime, current, { scopeId: 'test' })
    expect([...files.entries()]).toStrictEqual([[current, 'shortened']])
  })

  it('app.ipc.fail:coding:sessionVersion — a chat whose session file is not written yet is not cut, even against its empty version', async () => {
    const missing = (key: string) => Object.assign(new Error(`ENOENT: no such file or directory, open '${key}'`), { code: 'ENOENT' })
    const writeFile = vi.fn()
    const runtime = { id: 'local', file: {
      readFile: async (key: string) => { throw missing(key) },
      readRange: async (key: string) => { throw missing(key) },
      writeFile, remove: vi.fn(),
    } } as unknown as Runtime
    vi.mocked(runtimes.resolve).mockReturnValue(runtime)
    const chat = `/w/${PROJECT_DIR}/${AGENT_DIR}/sessions/s/new-chat.jsonl`
    await expect(stageChatHistory(runtime, chat, { scopeId: 'w' } as never, ' ', 'a')).rejects.toThrow('ENOENT')
    expect(writeFile).not.toHaveBeenCalled()
  })
})
