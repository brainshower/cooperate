// Test Plan: optimization-capture §4.2.12
import { expect, test } from 'vitest'
import type { ToolFailureDiagnostic } from '../../shared/externalTools/types'
import { displayServerErrorText, mcpErrorRecord, mcpFailureEvent, safeServerErrorText } from './mcpJournal'

test('T-U-24.1.50 preserves diagnostics and classifies the actual failure layer', () => {
  const samples: Array<[ToolFailureDiagnostic['stage'], ToolFailureDiagnostic['kind'], string | undefined, string]> = [
    ['initialize', 'network', 'connection', 'connect'],
    ['refresh', 'http', 'auth', 'refresh'],
    ['discover', 'http', 'transport', 'list'],
    ['discover', 'protocol', 'protocol', 'list'],
    ['resources', 'response', 'interpretation', 'resources'],
    ['call', 'tool', 'server', 'call'],
    ['call', 'timeout', 'server', 'call'],
    ['call', 'unknown', undefined, 'call']
  ]
  for (const [stage, kind, layer, phase] of samples) {
    const diagnostic = { reference: 'test-ref', kind, stage }
    const record = mcpErrorRecord(diagnostic, 'synthetic-error', {})
    expect(record).toMatchObject({ diagnostic, reference: diagnostic.reference, layer, timing: { phase } })
    if (kind === 'timeout') expect(record.timing.timedOutSide).toBe('server')
  }
})

test('limits server text for the agent after removing both known credentials and token patterns', () => {
  const safe = safeServerErrorText('fixture-secret sk-0123456789abc ' + 'x'.repeat(50_000), ['fixture-secret'], '')
  expect(safe).toMatch(/^\[redacted\] \[redacted\]/)
  expect(displayServerErrorText(safe!).length).toBeLessThanOrEqual(1000)
  expect(displayServerErrorText(safe!)).toMatch(/\[\+\d+ chars\]$/)
})


test('records failed resource listing with its health and scrubs the same evidence in the side file', () => {
  const diagnostic = { reference: 'synthetic-diagnostic', kind: 'http', stage: 'resources', httpStatus: 429, providerCode: 'synthetic-limit' } as const
  const tool = { id: 'fixture', name: 'Fixture', kind: 'web', signIn: 'key', enabled: true, actions: {} } as const
  const { event, details } = mcpFailureEvent(tool, diagnostic, new Error('Remote failure synthetic-secret'), ['synthetic-secret'], '/tmp/fixture')
  expect(event).toMatchObject({
    kind: 'mcp.fail', data: {
      phase: 'resources', message: 'Remote failure [redacted]',
      error: { diagnostic, timing: { phase: 'resources' }, upstream: { httpStatus: 429, providerCode: 'synthetic-limit' },
        connection: { healthAfter: 'not-working' } },
    },
  })
  expect(JSON.stringify(details)).not.toContain('synthetic-secret')
})

test('T-U-24.1.50 maps every stage and kind as REQ-053 AC2 lists, auth only for HTTP or a timeout while refreshing', () => {
  const stages = ['initialize', 'refresh', 'discover', 'resources', 'call'] as const
  const kinds = ['http', 'protocol', 'network', 'response', 'tool', 'timeout', 'unknown'] as const
  const expected: Record<typeof kinds[number], (stage: typeof stages[number]) => string | undefined> = {
    http: stage => stage === 'refresh' ? 'auth' : 'transport',
    protocol: () => 'protocol',
    network: () => 'connection',
    response: () => 'interpretation',
    tool: () => 'server',
    timeout: stage => stage === 'call' ? 'server' : stage === 'refresh' ? 'auth' : 'connection',
    unknown: () => undefined,
  }
  const phase = { initialize: 'connect', refresh: 'refresh', discover: 'list', resources: 'resources', call: 'call' }
  for (const stage of stages) {
    for (const kind of kinds) {
      const record = mcpErrorRecord({ reference: 'fixture-ref', stage, kind }, 'synthetic', {})
      expect({ stage, kind, layer: record.layer, phase: record.timing.phase }).toStrictEqual({ stage, kind, layer: expected[kind](stage), phase: phase[stage] })
      expect({ stage, kind, side: record.timing.timedOutSide }).toStrictEqual({ stage, kind,
        side: kind !== 'timeout' ? undefined : stage === 'call' || stage === 'refresh' ? 'server' : 'connection' })
    }
  }
})
