// Test Plan: voice-interface §4.3.15
import { expect, vi, test } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp', getAppPath: () => '/tmp' } }))
vi.mock('../../main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
import { cleanSummary, summaryArgs, summaryDigest, SUMMARY_SYSTEM, VoiceSummaries } from './voiceSummary'

const deferred = <T,>() => { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const request = (chatId = 'c1') => ({ chatId, model: { provider: 'google', model: 'gemini-3.6-flash' }, thinkingLevel: 'low' as const, digest: 'User: add a bugs child\nAssistant: Added Bugs.' })

test('T-U-098 a summary is requested after settle without blocking the next prompt, and lands on voice.summary', async () => {
  const gate = deferred<string>()
  const run = vi.fn((_request: { digest: string }) => gate.promise)
  const store = vi.fn()
  const summaries = new VoiceSummaries({ run, store, warn: vi.fn() })
  const returned = summaries.schedule(request())
  // schedule() hands back nothing to wait on: the caller's next prompt is not held.
  expect(returned).toBeUndefined()
  expect(run).toHaveBeenCalledTimes(1)
  expect(store).not.toHaveBeenCalled()
  gate.resolve('Added a Bugs child under Beta feedback triage.')
  await summaries.idle()
  expect(store).toHaveBeenCalledWith('c1', 'Added a Bugs child under Beta feedback triage.')
})

test('T-U-098 one request per conversation at a time; the latest settle wins', async () => {
  const gates = [deferred<string>(), deferred<string>()]
  const run = vi.fn((_request: { digest: string }) => gates[run.mock.calls.length - 1].promise)
  const store = vi.fn()
  const summaries = new VoiceSummaries({ run, store, warn: vi.fn() })
  summaries.schedule(request())
  summaries.schedule({ ...request(), digest: 'second turn' })
  summaries.schedule({ ...request(), digest: 'third turn' })
  expect(run).toHaveBeenCalledTimes(1)
  gates[0].resolve('first')
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
  expect(run.mock.calls[1][0]).toMatchObject({ digest: 'third turn' })
  gates[1].resolve('third')
  await summaries.idle()
  expect(store.mock.calls).toStrictEqual([['c1', 'first'], ['c1', 'third']])
})

test('T-U-098 a failure keeps the previous summary and is logged; an empty reply stores nothing', async () => {
  const store = vi.fn()
  const warn = vi.fn()
  const failing = new VoiceSummaries({ run: async () => { throw new Error('provider down: sk-secret') }, store, warn })
  failing.schedule(request())
  await failing.idle()
  expect(store).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalledTimes(1)
  const empty = new VoiceSummaries({ run: async () => '  \n ', store, warn })
  empty.schedule(request())
  await empty.idle()
  expect(store).not.toHaveBeenCalled()
})

test('T-U-098 at most 140 characters are stored, on one line', () => {
  const long = 'x'.repeat(200)
  expect(cleanSummary(long)!).toHaveLength(140)
  expect(cleanSummary(long)!.endsWith('…')).toBe(true)
  expect(cleanSummary('  "Added two children under Beta feedback triage."  \nSecond line')).toBe('Added two children under Beta feedback triage.')
  expect(cleanSummary('**Summary:** Split the node')).toBe('Split the node')
  expect(cleanSummary('')).toBeNull()
  expect(cleanSummary('   \n\n')).toBeNull()
})

test('T-U-098 the one-shot is tool-less, extension-less and keeps no session, so it never enters the thread', () => {
  const args = summaryArgs('low')
  for (const flag of ['--no-session', '--no-extensions', '--no-tools', '--no-skills', '--no-context-files', '--no-prompt-templates']) expect(args, flag).toContain(flag)
  expect(args[args.indexOf('--system-prompt') + 1]).toBe(SUMMARY_SYSTEM)
  expect(args[args.indexOf('--thinking') + 1]).toBe('low')
  expect(summaryArgs(null)).not.toContain('--thinking')
  expect(args).not.toContain('--session')
  expect(SUMMARY_SYSTEM).toMatch(/one line/i)
  expect(SUMMARY_SYSTEM).toMatch(/140 characters/)
})

test('T-U-098 the digest is the conversation so far: words only, newest kept when long', () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: '@context[node:n1 "Beta"] Add a bugs child\n\n<cate-context ref="node:n1" capturedAt="t">\nframing\n{"capturedAt":"t","path":[{"kind":"workspace","id":"w","label":"W"}],"rendering":{"panel":null,"location":null}}\n</cate-context>' }] },
    { role: 'assistant', content: [{ type: 'toolCall', name: 'map_apply' }, { type: 'text', text: 'Added Bugs.' }] },
    { role: 'toolResult', content: [{ type: 'text', text: '{"ok":true}' }] },
    { role: 'user', content: 'And a features child' },
  ]
  const digest = summaryDigest(messages)
  expect(digest).toBe('User: @context[node:n1 "Beta"] Add a bugs child\nAssistant: Added Bugs.\nUser: And a features child')
  expect(digest).not.toContain('cate-context')
  const clipped = summaryDigest([{ role: 'user', content: 'a'.repeat(9000) }, { role: 'assistant', content: [{ type: 'text', text: 'the end' }] }], 200)
  expect(clipped.length).toBeLessThanOrEqual(200)
  expect(clipped.endsWith('Assistant: the end')).toBe(true)
})
