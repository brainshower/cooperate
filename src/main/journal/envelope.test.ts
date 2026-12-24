// Test Plan: optimization-capture §4.1.5
import Ajv2020 from 'ajv/dist/2020'
import { expect, test } from 'vitest'
import { makeJournalEvent } from './envelope'
import { buildSchema } from './kinds'
import { createJournalRedactor } from './redact'
import { JournalTimeline } from './timeline'

test('T-U-24.1.07 caps events, preserves transcript ownership and keeps flag notes whole', () => {
  const ajv = new Ajv2020({ strictTypes: false, keywords: ['x-cooperate'] })
  const valid = ajv.compile(buildSchema())
  const timeline = new JournalTimeline()
  const redact = createJournalRedactor({ home: '/home/synthetic', secrets: ['synthetic-secret'] })
  const call = makeJournalEvent(timeline.stamp(), {
    kind: 'agent.tool.call', model: 'synthetic-model', runtime: '1.0',
    ref: { session: 'ses_test', toolCall: 'call_1' },
    data: {
      tool: 'read', ok: true, ms: 20,
      args: { path: '/home/synthetic/note.md', options: { nested: true }, more: [], text: 'x'.repeat(180), count: 3 }
    }
  }, redact)
  expect(call.data?.args).toStrictEqual({
    path: '~/note.md', options: '[object]', more: '[array]', text: expect.stringMatching(/^x+… \[\+\d+ chars\]$/), count: 3
  })
  expect(String((call.data?.args as Record<string, unknown>).text).length).toBeLessThanOrEqual(120)
  expect(call).toMatchObject({ msg: 'A tool call ended.', model: 'synthetic-model', runtime: '1.0', ref: { session: 'ses_test', toolCall: 'call_1' } })
  expect(valid(call), ajv.errorsText(valid.errors)).toBe(true)
  expect(valid({ ...call, data: { ...call.data, code: 'invalid code' } })).toBe(false)

  const message = 'e'.repeat(800)
  const error = makeJournalEvent(timeline.stamp(), {
    kind: 'cli.error', data: { method: 'read', code: 'failed', message, error: { code: 'failed' } }
  }, redact)
  expect(error.data?.message).toBe(message)

  const long = makeJournalEvent(timeline.stamp(), {
    kind: 'log.error', data: { message: 'synthetic-secret ' + 'x'.repeat(6000), stack: '😺'.repeat(2000) }
  }, redact)
  expect(long.tags).toContain('truncated')
  expect(long.data?.message).toMatch(/^\[redacted\]/)
  expect(Buffer.byteLength(JSON.stringify(long) + '\n')).toBeLessThanOrEqual(2048)
  expect(valid(long), ajv.errorsText(valid.errors)).toBe(true)

  for (const character of ['x', '漢']) {
    const note = character.repeat(60000)
    const flag = makeJournalEvent(timeline.stamp(), {
      kind: 'user.flag', data: { via: 'key', note },
      ref: { entries: Array.from({ length: 14 }, (_, n) => String(n)) }
    }, redact)
    expect(flag.data?.note).toBe(note)
    expect(flag.ref?.entries).toHaveLength(10)
    expect(Buffer.byteLength(JSON.stringify(flag) + '\n') <= 65536).toBe(character === 'x')
    expect(valid(flag), ajv.errorsText(valid.errors)).toBe(true)
  }
})

test('T-U-24.1.07 cuts another kind\'s strings at about 500 characters, and an over-long line\'s longest values before dropping any field', () => {
  const ajv = new Ajv2020({ strictTypes: false, keywords: ['x-cooperate'] })
  const valid = ajv.compile(buildSchema())
  const timeline = new JournalTimeline()
  const redact = createJournalRedactor({ home: '/home/synthetic', secrets: [] })
  const warning = makeJournalEvent(timeline.stamp(), { kind: 'ws.watch.fail', data: { code: 'watch-failed', error: 'w'.repeat(900) } }, redact)
  expect(String(warning.data?.error)).toMatch(/^w+… \[\+\d+ chars\]$/)
  expect(String(warning.data?.error).length).toBeLessThanOrEqual(500)
  expect(String(warning.data?.error).length).toBeGreaterThan(450)
  expect(warning.tags).toContain('truncated')

  // 30 arguments at the 120-character limit are over the 2 KB line: each is cut, none is dropped.
  const args = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`arg${i}`, String(i).padEnd(200, 'a')]))
  const call = makeJournalEvent(timeline.stamp(), { kind: 'agent.tool.call', data: { tool: 'bash', ok: true, ms: 5, args } }, redact)
  const kept = call.data?.args as Record<string, string>
  expect(Object.keys(kept)).toStrictEqual(Object.keys(args))
  for (const [name, value] of Object.entries(kept)) expect(value.startsWith(args[name].slice(0, 20))).toBe(true)
  expect(call.data).toMatchObject({ tool: 'bash', ok: true, ms: 5 })
  expect(Buffer.byteLength(JSON.stringify(call) + '\n')).toBeLessThanOrEqual(2048)
  expect(valid(call), ajv.errorsText(valid.errors)).toBe(true)

  // A flag's envelope is cut before the note, which stays whole.
  const note = 'n'.repeat(60_000)
  const envelope = { capturedAt: '2026-12-12T00:00:00.000Z', path: [{ kind: 'workspace', label: 'Synthetic', detail: { text: 'e'.repeat(20_000) } }], rendering: { text: 'r'.repeat(20_000) } }
  const flag = makeJournalEvent(timeline.stamp(), { kind: 'user.flag', data: { via: 'key', note, envelope } }, redact)
  expect(flag.data?.note).toBe(note)
  expect(flag.data?.envelope).toMatchObject({ capturedAt: envelope.capturedAt, path: [{ kind: 'workspace', label: 'Synthetic' }] })
  expect(JSON.stringify(flag.data?.envelope).length).toBeLessThan(5_600)
  expect(Buffer.byteLength(JSON.stringify(flag) + '\n')).toBeLessThanOrEqual(65_536)
  expect(flag.tags).toContain('truncated')
})
