// The main-log hook and the update failure, through a real JournalWriter: what reaches the
// journal file is what T-U-24.1.36 checks, after the envelope has cut and redacted it.
// Test Plan: optimization-capture §4.3.6

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
import type { JournalInput } from './envelope'

const state = vi.hoisted(() => ({
  hooks: [] as Array<(...args: unknown[]) => unknown>,
  record: undefined as undefined | ((event: JournalInput) => boolean),
}))
vi.mock('../logger', () => ({ default: { hooks: state.hooks, info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('./captureRuntime', () => ({ optimizationCaptureActive: () => true, recordJournalEvent: (event: JournalInput) => state.record?.(event) }))

import { JournalWriter } from './journalWriter'
import { journalRunFiles, journalRunLines } from './runRecovery'
import { registerJournalLogIngest, updateFailureEvent } from './logIngest'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'

let dir: string
let journal: string
let writer: JournalWriter

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'journal-log-ingest-')))
  journal = path.join(dir, 'journal')
  await fs.mkdir(journal)
  writer = new JournalWriter({ userData: dir, build: {
    build: 'test', version: 'synthetic', commit: 'synthetic', electron: 'synthetic', node: '22', os: 'synthetic',
    pi: 'synthetic', computer: 'fixture', role: 'computer',
  }, onFailure: () => {} })
  await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: journal })
  expect(writer.status).toBe('recording')
  state.record = event => writer.record(event)
  state.hooks.length = 0
  registerJournalLogIngest()
})
afterEach(async () => {
  state.record = undefined
  await writer.stop('quit')
  await fs.rm(dir, { recursive: true, force: true })
})

async function written(kind: string) {
  await writer.flush()
  const events = []
  for await (const { file } of journalRunFiles(journal)) {
    for await (const event of journalRunLines(file)) if (event?.kind === kind) events.push(event)
  }
  return events
}

const logLine = (level: string, ...data: unknown[]) => {
  for (const hook of state.hooks) hook({ level, data, date: new Date('2026-12-12T10:00:00.000Z') }, {}, 'file')
}

test('T-U-24.1.36 cuts a long logged stack to fit the line and marks the event truncated, keeping its message whole', async () => {
  const failure = new Error('Synthetic deep failure')
  failure.stack = ['Error: Synthetic deep failure', ...Array.from({ length: 80 }, (_, index) => `    at syntheticFrame${index} (/synthetic/app/module${index}.js:${index}:1)`)].join('\n')
  logLine('error', '[synthetic] task failed', failure)
  const [event] = await written('log.error')
  expect(event).toMatchObject({ level: 'error', srcTs: '2026-12-12T10:00:00.000Z', tags: ['truncated'] })
  const data = event.data as { message: string; stack: string }
  expect(data.message).toContain('Synthetic deep failure')
  expect(data.stack.startsWith('Error: Synthetic deep failure\n    at syntheticFrame0')).toBe(true)
  expect(data.stack.length).toBeLessThanOrEqual(500)
  expect(data.stack.length).toBeLessThan(failure.stack.length)
})

test('T-U-24.1.36 writes nothing for info lines or for the journal\'s own warnings, so its own failures never loop', async () => {
  logLine('info', '[synthetic] routine line')
  logLine('warn', '[journal] synthetic write failure')
  logLine('warn', '[synthetic] kept warning')
  await expect(written('log.warn')).resolves.toStrictEqual([expect.objectContaining({ data: expect.objectContaining({ message: '[synthetic] kept warning' }) })])
  await expect(written('log.error')).resolves.toStrictEqual([])
})

test('T-U-24.1.36 records a failed update as app.update.error with its reason', async () => {
  writer.record(updateFailureEvent('net::ERR_INTERNET_DISCONNECTED'))
  await expect(written('app.update.error')).resolves.toStrictEqual([expect.objectContaining({ level: 'error', src: 'app', data: { error: 'net::ERR_INTERNET_DISCONNECTED' } })])
})

test('T-U-24.1.36 an update failure naming the release feed keeps only its host (REQ-028)', async () => {
  writer.record(updateFailureEvent('Cannot download "https://updates.fixture.test/releases/private-channel/latest-mac.yml?build=fixture-token#part": HttpError: 404, then file:///Users/fixture/Library/Caches/update.zip'))
  const [event] = await written('app.update.error')
  expect(event.data).toStrictEqual({ error: 'Cannot download "https://updates.fixture.test": HttpError: 404, then file:' })
  for (const hidden of ['releases', 'private-channel', 'latest-mac', 'fixture-token', 'Library']) expect(JSON.stringify(event), hidden).not.toContain(hidden)
})

test('T-U-24.1.36 an update failure naming an address with parentheses, an apostrophe or a data body keeps none of its path (REQ-028)', async () => {
  writer.record(updateFailureEvent('Cannot download https://updates.fixture.test/a_(b)/private-channel/latest.yml or https://updates.fixture.test/it\'s/private-channel from data:text/html,<h1>private-body</h1>'))
  const [event] = await written('app.update.error')
  expect(event.data).toStrictEqual({ error: 'Cannot download https://updates.fixture.test or https://updates.fixture.test from data:>' })
  expect(JSON.stringify(event)).not.toContain('private')
})
