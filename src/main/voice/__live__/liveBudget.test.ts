import { expect, it } from 'vitest'
it('T-U-039 enforces per-service, total, duration and brain budgets and redacts keys', async () => {
  const { LiveBudget } = await import('./liveBudget')
  const budget = new LiveBudget(['secret-key'])
  budget.speech('deepgram', 3000); budget.speech('deepgram', 3000)
  expect(() => budget.speech('deepgram', 3000)).toThrow('budget')
  budget.speech('groq', 3000); budget.speech('groq', 3000)
  expect(() => budget.speech('groq', 3000)).toThrow('budget')
  expect(() => new LiveBudget([]).speech('groq', 4001)).toThrow('budget')
  budget.brain(); budget.brain(); expect(() => budget.brain()).toThrow('budget')
  expect(budget.redact('before secret-key after')).toBe('before [REDACTED] after')
})

// ---- Stage 11.2-A: requests are counted where they are made ------------------
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, vi } from 'vitest'
import { LIVE_CAPS, liveLedgerPath, readLiveLedger, recordLiveRequest } from '../liveLedger'

const folders: string[] = []
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true }) })
function ledger(): { file: string; env: NodeJS.ProcessEnv } {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-ledger-')); folders.push(folder)
  const file = path.join(folder, 'ledger.jsonl')
  return { file, env: { CATE_LIVE_VOICE: '1', CATE_LIVE_VOICE_LEDGER: file } }
}

it('T-U-039 outside a live run nothing is counted and nothing is written', () => {
  const { file } = ledger()
  expect(liveLedgerPath({})).toBeNull()
  expect(liveLedgerPath({ CATE_LIVE_VOICE_LEDGER: file })).toBeNull()
  expect(liveLedgerPath({ CATE_LIVE_VOICE: '1' })).toBeNull()
  for (const env of [{}, { CATE_LIVE_VOICE_LEDGER: file }, { CATE_LIVE_VOICE: '0', CATE_LIVE_VOICE_LEDGER: file }]) {
    for (let index = 0; index < 10; index += 1) recordLiveRequest('deepgram', 'stream', env)
  }
  expect(fs.existsSync(file)).toBe(false)
})

it('T-U-039 a live run counts every request made and refuses the one that would pass the cap', async () => {
  const { LiveBudget } = await import('./liveBudget')
  const { file, env } = ledger()
  recordLiveRequest('deepgram', 'stream', env)
  // The fallback is a request of its own.
  recordLiveRequest('deepgram', 'prerecorded', env)
  expect(() => recordLiveRequest('deepgram', 'stream', env)).toThrow('Voice live speech budget exceeded')
  recordLiveRequest('groq', 'transcription', env); recordLiveRequest('groq', 'transcription', env)
  expect(() => recordLiveRequest('groq', 'transcription', env)).toThrow('budget')
  recordLiveRequest('brain', 'turn', env); recordLiveRequest('brain', 'summary', env)
  expect(() => recordLiveRequest('brain', 'turn', env)).toThrow('Voice live brain budget exceeded')
  // A refused request is not counted.
  expect(readLiveLedger(file).map(request => [request.kind, request.what])).toStrictEqual([
    ['deepgram', 'stream'], ['deepgram', 'prerecorded'], ['groq', 'transcription'], ['groq', 'transcription'], ['brain', 'turn'], ['brain', 'summary'],
  ])
  expect(LIVE_CAPS).toStrictEqual({ deepgram: 2, groq: 2, speech: 4, brain: 2 })
  const budget = new LiveBudget(['secret-key'], file)
  expect(budget.made()).toHaveLength(6)
  expect(() => budget.assertWithin()).not.toThrow()
  // A ledger written past the cap by any other means fails the suite.
  fs.appendFileSync(file, `${JSON.stringify({ kind: 'deepgram', what: 'stream', at: 'now' })}\n`)
  expect(() => budget.assertWithin()).toThrow('Voice live budget exceeded')
  expect(JSON.stringify(budget.made())).not.toContain('secret-key')
})

it('T-U-039 the adapters count inside: a dropped Deepgram stream and its pre-recorded fallback are two requests', async () => {
  const { file, env } = ledger()
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value as string)
  type Handler = (...args: unknown[]) => void
  const sockets: { handlers: Map<string, Handler>; readyState: number }[] = []
  vi.doMock('ws', () => ({ default: class {
    static OPEN = 1; static CLOSED = 3
    readyState = 0; handlers = new Map<string, Handler>()
    constructor() { sockets.push(this) }
    on(event: string, handler: Handler) { this.handlers.set(event, handler) }
    send() {} terminate() { this.readyState = 3 }
  } }))
  const fetched = vi.fn(async () => new Response(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: 'testing one two three' }] }] } }), { status: 200 }))
  vi.stubGlobal('fetch', fetched)
  vi.resetModules()
  const { openDeepgram } = await import('../deepgram')
  const stream = await openDeepgram({ key: 'k', mimeType: 'audio/wav', endpoint: 'http://127.0.0.1:9' })
  expect(readLiveLedger(file).map(request => request.what)).toStrictEqual(['stream'])
  const socket = sockets[0]
  socket.readyState = 1; socket.handlers.get('open')!()
  stream.push(new Uint8Array([1, 2, 3]))
  const result = stream.finalize()
  // The stream drops mid-way: the kept audio goes to the pre-recorded endpoint.
  socket.readyState = 3; socket.handlers.get('error')!(new Error('socket hang up')); socket.handlers.get('close')!(1006)
  expect((await result).transcript).toBe('testing one two three')
  expect(fetched).toHaveBeenCalledTimes(1)
  expect(readLiveLedger(file).map(request => [request.kind, request.what])).toStrictEqual([['deepgram', 'stream'], ['deepgram', 'prerecorded']])
  // The budget is spent: a third Deepgram request is refused before it is sent.
  await expect(openDeepgram({ key: 'k', mimeType: 'audio/wav', endpoint: 'http://127.0.0.1:9' })).rejects.toThrow('budget')
  expect(sockets).toHaveLength(1)
  const { openGroq } = await import('../groq')
  fetched.mockImplementation(async () => new Response(JSON.stringify({ text: 'testing' }), { status: 200 }))
  const groq = await openGroq({ key: 'k', mimeType: 'audio/wav', endpoint: 'http://127.0.0.1:9' })
  groq.push(new Uint8Array([1])); await groq.finalize()
  expect(readLiveLedger(file).filter(request => request.kind === 'groq').map(request => request.what)).toStrictEqual(['transcription'])
  vi.doUnmock('ws'); vi.unstubAllEnvs()
})
