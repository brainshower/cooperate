// Test Plan: optimization-capture §4.2
import { expect, test } from 'vitest'
import { cliJournalEvents } from './cliJournal'

test('T-U-24.1.24 maps marked CLI replies without attributing an unverified tool call', () => {
  const context = { ws: 'synthetic', method: 'cate.search.find', actor: 'actor-1', panel: 'panel-1', requestStart: 5, terminal: false, toolCall: 'bogus' }
  expect(cliJournalEvents(context, 200, { result: { ok: false, code: 'missing-key', message: 'A key is required.' } }, 10)).toStrictEqual([
    { kind: 'cli.call', ws: 'synthetic', actor: 'actor-1', panel: 'panel-1', tags: ['unverified-tool-call'], data: { method: 'cate.search.find', ms: 5, code: 'missing-key' } },
    { kind: 'cli.error', ws: 'synthetic', actor: 'actor-1', panel: 'panel-1', tags: ['unverified-tool-call'], data: { method: 'cate.search.find', message: 'A key is required.', code: 'missing-key', error: { code: 'missing-key' } } }
  ])
  expect(cliJournalEvents({ ...context, terminal: true }, 403, {}, 11)[0]).toMatchObject({
    tags: ['session-level'], data: { code: 'http-403' }
  })
  expect(cliJournalEvents({ ...context, toolContext: { ref: { toolCall: 'one' }, parent: 'spn_one' } }, 200, { result: null }, 12)).toStrictEqual([
    expect.objectContaining({ ref: { toolCall: 'one' }, parent: 'spn_one', tags: [], data: expect.objectContaining({ code: 'ok' }) })
  ])
})

test('T-U-24.1.56 keeps the HTTP status and reply of a failed CLI call', () => {
  const events = cliJournalEvents({
    ws: 'workspace-fixture', method: 'cate.panel.list', requestStart: 2, terminal: false,
  }, 502, { error: 'Synthetic bad gateway' }, 12)
  expect(events).toStrictEqual([
    expect.objectContaining({ kind: 'cli.call', data: { method: 'cate.panel.list', code: 'http-502', ms: 10 } }),
    expect.objectContaining({
      kind: 'cli.error',
      data: { method: 'cate.panel.list', code: 'http-502', message: 'Synthetic bad gateway', error: {
        code: 'http-502', layer: 'transport', upstream: { httpStatus: 502 },
      } },
    }),
  ])
})

test('T-U-24.1.56 keeps the cause when an authenticated CLI request reaches the host and downstream connection fails', () => {
  const refusal = Object.assign(new Error('Synthetic refused connection'), { code: 'ECONNREFUSED' })
  expect(cliJournalEvents({
    ws: 'workspace-fixture', method: 'cate.panel.list', requestStart: 2, terminal: false,
  }, 500, { error: 'internal', reference: 'fixture-reference' }, 12, new Error('Host request failed', { cause: refusal }))[1]).toMatchObject({
    kind: 'cli.error', data: { message: 'Synthetic refused connection', error: {
      reference: 'fixture-reference', layer: 'connection', upstream: { httpStatus: 500 }, connection: { networkCode: 'ECONNREFUSED' },
    } },
  })
})

test('T-U-24.1.52 records a CLI argument refusal as the caller\'s (model-args) with its validation, whatever the HTTP status', () => {
  const context = { ws: 'synthetic', method: 'cate.panel.show', requestStart: 1, terminal: false }
  const reply = { result: { ok: false, code: 'bad-args', message: 'A line number needs a file.' } }
  for (const status of [200, 400]) {
    expect(cliJournalEvents(context, status, reply, 2)[1]).toMatchObject({ kind: 'cli.error', data: { code: 'bad-args', error: {
      code: 'bad-args', layer: 'model-args', validation: { message: 'A line number needs a file.' },
    } } })
  }
  expect(cliJournalEvents(context, 403, { result: { ok: false, code: 'approval-refused', message: 'Refused.' } }, 2)[1].data?.error)
    .toMatchObject({ layer: 'policy', validation: { rule: 'User approval required' }, upstream: { httpStatus: 403 } })
})

test('T-U-24.1.24 records a plain error reply with the code `error` and no guessed layer', () => {
  const [call, failure] = cliJournalEvents({ ws: 'synthetic', method: 'cate.panel.list', requestStart: 1, terminal: false },
    200, { error: { message: 'Synthetic failure without a code' } }, 3)
  expect(call.data).toMatchObject({ code: 'error' })
  expect(failure.data).toStrictEqual({ method: 'cate.panel.list', code: 'error', message: 'Synthetic failure without a code', error: { code: 'error' } })
})
