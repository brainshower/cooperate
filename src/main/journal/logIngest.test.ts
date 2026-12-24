// Test Plans: optimization-capture §4.3.6, journal-improvements §3.1
import { expect, vi, test } from 'vitest'

const { emit, hooks, capture } = vi.hoisted(() => ({ emit: vi.fn(), hooks: [] as Array<(...args: unknown[]) => unknown>, capture: { on: true } }))
vi.mock('./captureRuntime', () => ({ optimizationCaptureActive: () => capture.on, recordJournalEvent: emit }))
vi.mock('../logger', () => ({ default: { hooks } }))

import { performance } from 'node:perf_hooks'
import { journalIpcHandler, recordUnhandledError, registerJournalLogIngest } from './logIngest'
import { recentIpcCalls } from '../stallEvidence'

const date = new Date('2026-12-12T10:00:00.000Z')
function logLine(level: 'info' | 'warn' | 'error', ...data: unknown[]) {
  emit.mockClear()
  for (const hook of hooks) hook({ level, data, date }, {}, 'file')
  return emit.mock.calls.map(([event]) => event)
}

test('T-U-24.1.36 reports unhandled errors and rejected IPC handlers without changing the rejection', async () => {
  const failure = new Error('Synthetic IPC failure')
  const listener = journalIpcHandler('synthetic:test', async () => { throw failure })
  await expect(listener()).rejects.toBe(failure)
  expect(emit).toHaveBeenLastCalledWith({
    kind: 'app.ipc.fail', data: { channel: 'synthetic:test', error: 'Synthetic IPC failure' }
  })

  recordUnhandledError('main', failure)
  expect(emit).toHaveBeenLastCalledWith({
    kind: 'app.unhandled',
    data: { where: 'main', message: 'Synthetic IPC failure', stack: expect.stringContaining('Synthetic IPC failure') }
  })
})

test('T-U-24.1.36 ingests warn and error lines of main.log with their source time, skipping info and the journal\'s own lines', () => {
  registerJournalLogIngest()
  expect(logLine('warn', '[fs] readDir failed for %s', 'synthetic')).toStrictEqual([{
    kind: 'log.warn', srcTs: date.toISOString(), data: { message: '[fs] readDir failed for synthetic', stack: undefined }
  }])
  expect(logLine('error', new Error('Synthetic failure'))[0]).toMatchObject({ kind: 'log.error', data: { stack: expect.stringContaining('Synthetic failure') } })
  expect(logLine('info', 'Synthetic info')).toStrictEqual([])
  expect(logLine('error', '[journal] write failed')).toStrictEqual([])
})

test('T-U-24.1.36 keeps only the host of a page address in an ingested line, never its path or query (REQ-028)', () => {
  hooks.length = 0
  registerJournalLogIngest()
  const [event] = logLine('warn', '[browser] Blocked guest navigation to %s', 'https://user:pw@example.test/private/path/secret?q=1#frag')
  expect(event.data.message).toBe('[browser] Blocked guest navigation to https://example.test')
  const others = logLine('warn', '[artifact] Blocked popup to %s and %s and %s', 'file:///home/synthetic/private.html', 'data:text/html,secret', 'about:blank#x')
  expect(others[0].data.message).toBe('[artifact] Blocked popup to file: and data: and about:')
  const failure = new Error('Blocked navigation to https://example.test/private/path')
  const [withStack] = logLine('error', 'Navigation failed', failure)
  expect(JSON.stringify(withStack.data)).not.toContain('/private/path')
  expect(withStack.data.stack).toMatch(/^Error: Blocked navigation to https:\/\/example\.test\n\s+at /)

  recordUnhandledError('renderer', new Error('Load failed for https://example.test/private/path?x=1'))
  expect(emit).toHaveBeenLastCalledWith({ kind: 'app.unhandled', data: expect.objectContaining({ message: 'Load failed for https://example.test' }) })
  expect(JSON.stringify(emit.mock.lastCall)).not.toContain('/private/path')
})

test('T-U-24.1.36 drops the whole path or body of an address holding parentheses, an apostrophe, brackets, markup or quotes (REQ-028)', () => {
  hooks.length = 0
  registerJournalLogIngest()
  const shapes: Array<[string, string]> = [
    ['https://example.test/a_(b)/secret/path', 'https://example.test'],
    ['https://example.test/it\'s/secret', 'https://example.test'],
    ['https://example.test/list[0]/secret?q=1', 'https://example.test'],
    ['data:text/html,<h1>private</h1>', 'data:>'],
    ['javascript:alert(\'private\')', 'javascript:\')'],
    // An address glued to a preceding word (`url_https://…`) is found from its scheme.
    ['url_https://example.test/secret/path', 'url_https://example.test'],
    // `-` is a scheme character, so `link-https` is an unknown scheme: only the scheme is kept.
    ['link-https://example.test/secret', 'link-https:'],
    // A lead of digits or `+ . -` before the scheme (a diff line, a numbered list) is kept,
    // and the address after it is still reduced.
    ['+https://example.test/secret', '+https://example.test'],
    ['1.https://example.test/secret', '1.https://example.test'],
    ['-https://example.test/secret', '-https://example.test'],
    ['.data:text/html,<p>private</p>', '.data:>'],
  ]
  for (const [address, kept] of shapes) {
    const [event] = logLine('warn', '[browser] Blocked %s more', address)
    expect(event.data.message, address).toBe(`[browser] Blocked ${kept} more`)
    expect(event.data.message, address).not.toMatch(/secret|private/)
  }
  // Closing punctuation of the sentence around the address stays.
  expect(logLine('warn', 'Blocked (https://example.test/a_(b)/secret), then "https://example.test/it\'s/secret": done')[0].data.message)
    .toBe('Blocked (https://example.test), then "https://example.test": done')

  recordUnhandledError('renderer', new Error('Load failed for https://example.test/a_(b)/secret/path and javascript:alert(\'private\')'))
  expect(emit).toHaveBeenLastCalledWith({ kind: 'app.unhandled', data: expect.objectContaining({ message: 'Load failed for https://example.test and javascript:\')' }) })
  expect(JSON.stringify(emit.mock.lastCall)).not.toMatch(/secret|private/)
})

test('T-U-24.3.08 a stall stays in the app\'s own log: its line is never a log.warn event, since a long one is recorded as app.stall', () => {
  hooks.length = 0
  registerJournalLogIngest()
  expect(logLine('warn', '[stall] the main process did not answer for 400 ms')).toStrictEqual([])
  expect(logLine('warn', '[stall] the main process did not answer for 2300 ms (the longest of 3)')).toStrictEqual([])
  expect(logLine('warn', '[busy] the main process ran flat out for 4.0 s')).toHaveLength(1)
})

test('T-U-24.3.08 an IPC call is kept in the rolling list only while capture is on, by channel and never by its arguments', async () => {
  capture.on = false
  const off = journalIpcHandler('synthetic:off', async (value: string) => value)
  await off('synthetic-argument')
  capture.on = true
  const on = journalIpcHandler('synthetic:on', async (value: string) => value)
  await on('synthetic-argument')
  const kept = recentIpcCalls.during(0, performance.now() + 1)
  expect(kept.map(call => call.channel).filter(channel => channel.startsWith('synthetic:o'))).toStrictEqual(['synthetic:on'])
  expect(JSON.stringify(kept)).not.toContain('synthetic-argument')
})
