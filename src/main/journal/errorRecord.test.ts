// Test Plan: optimization-capture §4.2.11, optimization-capture §4.2.14
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Ajv2020 from 'ajv/dist/2020'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import { MessageError } from '../../shared/i18n/messageError'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import type { ToolRecord } from '../../shared/externalTools/types'
import { AgentJournal } from '../../agent/main/agentJournal'
import { cliJournalEvents } from './cliJournal'
import { makeJournalEvent, type JournalEvent, type JournalInput } from './envelope'
import { exceptionRecord } from './errorRecord'
import { captureExtensionLogs } from './extensionEvents'
import { JournalWriter } from './journalWriter'
import { buildSchema, ERROR_LAYERS, FAILURE_KINDS, LAYER_EVIDENCE } from './kinds'
import { reverseEndpointFailureEvent } from './logIngest'
import { mcpErrorRecord, mcpFailureEvent, mcpServerExitEvent, rememberMcpCallFailure, takeMcpCallFailure } from './mcpJournal'
import { createJournalRedactor } from './redact'
import { runtimeConnectFailureEvent, runtimeFailureEvent } from './runtimeEvents'
import { JournalTimeline } from './timeline'
import { readEvent } from './provenanceEvents'

vi.mock(import('../workspaceFileRuntime'), () => ({}))
vi.mock(import('../workspaceManager'), () => ({}))
vi.mock(import('./captureRuntime'), () => ({}))

test('T-U-24.1.52 preserves the wrapped cause and stops at five distinct causes', () => {
  const leaf = new Error('synthetic leaf')
  let cause = leaf
  for (let i = 0; i < 7; i++) cause = new Error('synthetic cause ' + i, { cause })
  const error = new MessageError({ key: 'workspace:runtime.errors.connectionIsClosed' }, 'synthetic-error', cause)
  expect(error.cause).toBe(cause)
  const encoded = exceptionRecord(error)
  expect(encoded).toMatchObject({ code: 'synthetic-error', stack: expect.any(String) })
  expect(encoded.causes?.map(entry => entry.message)).toStrictEqual([
    'synthetic cause 6', 'synthetic cause 5', 'synthetic cause 4', 'synthetic cause 3', 'synthetic cause 2'
  ])
  const cyclic = new Error('loop')
  cyclic.cause = cyclic
  expect(exceptionRecord(cyclic)).not.toHaveProperty('causes')
})

// ── T-U-24.1.49: the error record, its layers, evidence and side files ──

const ajv = new Ajv2020({ strictTypes: false, keywords: ['x-cooperate'] })
const validEvent = ajv.compile(buildSchema())
const fixtureHome = '/home/fixture-person'
const connectionCredential = 'fixture-connection-credential-7Qm2'
const bearerToken = 'Fx7_bearer-Token.Value9'
const apiToken = 'Qk3v_Z8-fixtureApiToken_W1x2Y3z4A5b6C7d8E9f0'
const keyLike = 'sk-fixture0123456789abcdef'
const secrets = [connectionCredential, bearerToken, apiToken, keyLike]

function stamped(input: JournalInput): JournalEvent {
  return makeJournalEvent(new JournalTimeline().stamp(), input, createJournalRedactor({ home: fixtureHome, secrets: [] }))
}

const fixtureTool = (overrides: Partial<ToolRecord> = {}): ToolRecord => ({
  id: 'fixture-mail', name: 'Fixture Mail', kind: 'web', signIn: 'key', enabled: true, actions: {},
  url: `https://mcp.fixture.test/v1/rpc?api_key=${connectionCredential}&region=north#part`,
  credentialQuery: ['api_key'],
  headers: { Authorization: { secret: true, value: 'Bearer ' + bearerToken }, 'X-Fixture-Key': { secret: true, value: connectionCredential } },
  env: { FIXTURE_TOKEN: { secret: true, value: apiToken } },
  ...overrides,
} as ToolRecord)

function failureEvents(): Record<string, JournalInput> {
  const events: Record<string, JournalInput> = {}
  const agent = new AgentJournal({
    ws: 'fixture-ws', actor: 'actor-1', panel: () => 'panel-1',
    write: event => { if (event.kind === 'agent.tool.error') events[event.kind] = event; return true },
    recording: () => true, now: () => 0,
  })
  agent.start({ sessionId: 'fixture-session', transcript: '/fixture/session.jsonl', model: 'faux-1', role: 'composer', title: 'Fixture', goal: '', guidanceHash: '' })
  agent.observe({ type: 'tool_execution_start', toolName: 'bash', toolCallId: 'one', args: { command: 'exit 7' } })
  agent.observe({ type: 'tool_execution_end', toolName: 'bash', toolCallId: 'one', isError: true,
    result: { content: [{ type: 'text', text: 'Command exited with code 7' }], details: { shell: { exitCode: 7, ms: 5, outcome: 'failure' } } } })

  const [cliError] = cliJournalEvents({ ws: 'fixture-ws', method: 'browser.open', requestStart: 0, terminal: false },
    500, { error: 'Synthetic handler failure', reference: 'ref_fixture1' }, 10).filter(event => event.kind === 'cli.error')
  events['cli.error'] = cliError
  events['ws.runtime.fail'] = runtimeFailureEvent('fixture-ws', 'file.read', Object.assign(new Error('Synthetic runtime failure'), { code: 'runtime-request-timeout' }), '1.0.0')
  captureExtensionLogs({
    subscribe: listener => {
      listener('fixture-extension', { at: '2026-12-11T12:00:00.000Z', level: 'error', message: 'Synthetic console failure', source: { kind: 'panel', panelId: 'panel-1' } } as never, undefined)
      return () => {}
    },
  }, () => [{ panelId: 'panel-1', extensionId: 'fixture-extension', workspaceId: 'fixture-ws', type: 'extension' } as never],
  event => { if (event.kind === 'ext.error') events[event.kind] = event })
  events['app.internal'] = reverseEndpointFailureEvent({ ws: 'fixture-ws' }, 'ref_fixture2', new Error('Synthetic endpoint failure'))
  events['mcp.server.exit'] = mcpServerExitEvent('fixture-mail', 3, null, 'Synthetic stderr tail')
  events['mcp.fail'] = mcpFailureEvent(fixtureTool(), { stage: 'initialize', kind: 'network', reference: 'ref_fixture3', networkCode: 'ECONNREFUSED' },
    new Error('Synthetic connect failure'), secrets, fixtureHome).event
  events['provenance.record.fail'] = readEvent({
    kind: 'provenance.record.fail', tool: 'browser_read', error: new Error('https://fixture.invalid/private'),
  }, 'fixture-session')
  return events
}

test('T-U-24.1.49 every failure kind carries a structured record and keeps permitted text in data.message', () => {
  const events = failureEvents()
  expect(Object.keys(events).sort()).toStrictEqual([...FAILURE_KINDS].sort())
  for (const kind of FAILURE_KINDS) {
    const event = stamped(events[kind])
    expect(validEvent(event), `${kind}: ${ajv.errorsText(validEvent.errors)}`).toBe(true)
    const error = event.data?.error as Record<string, unknown>
    expect(error, kind).toStrictEqual(expect.objectContaining({ code: expect.any(String) }))
    if (kind === 'provenance.record.fail') {
      expect(event.data).not.toHaveProperty('message')
      expect(JSON.stringify(event)).not.toContain('fixture.invalid')
    } else expect(event.data?.message).toBeTypeOf('string')
    expect(error, kind).not.toHaveProperty('message')
  }
  // A record carrying a field outside the record, or its text as data.error, is refused.
  const event = stamped(events['mcp.fail'])
  expect(validEvent({ ...event, data: { ...event.data, error: { ...(event.data?.error as object), message: 'Synthetic' } } })).toBe(false)
  expect(validEvent({ ...event, data: { ...event.data, error: 'Synthetic connect failure' } })).toBe(false)
})

test('T-U-24.1.49 every layer passes the journal tool with any one of its evidence alternatives, and without them is reported as missing that evidence', async () => {
  const { diagnosisGap } = await import('../../../scripts/harness-journal.mjs') as unknown as { diagnosisGap: (event: unknown) => string | null }
  const sample: Record<string, unknown> = {
    validation: { argument: 'to', rule: 'required' }, exception: { name: 'Error', message: 'Synthetic' }, timing: { phase: 'rpc' },
    'exception.stack': 'Error: Synthetic\n    at fixture', 'connection.networkCode': 'ECONNREFUSED', 'diagnostic.networkCode': 'ECONNRESET',
    'upstream.httpStatus': 502, 'connection.refreshFailure': 'invalid_grant', 'upstream.jsonrpcCode': -32603,
    'upstream.serverText': 'Synthetic server text', 'process.exitCode': 1, 'process.signal': 'SIGTERM', 'timing.timedOutSide': 'server',
    'upstream.outputSchemaFailed': true, 'upstream.message': 'Synthetic provider text',
  }
  const withPath = (record: Record<string, unknown>, dotted: string, value: unknown) => {
    const keys = dotted.split('.')
    let target = record
    for (const key of keys.slice(0, -1)) target = (target[key] ??= {}) as Record<string, unknown>
    target[keys.at(-1)!] = value
    return record
  }
  const failure = (error: unknown) => ({ kind: 'mcp.fail', data: { code: 'mcp-fixture', error } })
  expect(Object.keys(LAYER_EVIDENCE).sort()).toStrictEqual([...ERROR_LAYERS].sort())
  for (const [layer, alternatives] of Object.entries(LAYER_EVIDENCE) as Array<[string, string[]]>) {
    for (const evidence of alternatives) {
      expect(evidence in sample, evidence).toBe(true)
      expect(diagnosisGap(failure(withPath({ code: 'fixture', layer }, evidence, sample[evidence]))), `${layer} with ${evidence}`).toBeNull()
    }
    expect(diagnosisGap(failure({ code: 'fixture', layer })), layer).toBe(`layer ${layer} without its evidence (${alternatives.join(' or ')})`)
  }
  expect(diagnosisGap(failure({ code: 'fixture' }))).toBe('the record names no layer')
})

test('T-U-24.1.49 a site that cannot tell the layer leaves it out, and a timeout is a timed-out side, never a layer', () => {
  const unknown = stamped(mcpFailureEvent(fixtureTool(), { stage: 'call', kind: 'unknown', reference: 'ref_fixture4' }, new Error('Synthetic'), [], fixtureHome).event)
  expect(JSON.parse(JSON.stringify(unknown.data?.error))).not.toHaveProperty('layer')
  const console = failureEvents()['ext.error']
  expect(console.data?.error).toStrictEqual({ code: 'console-error' })
  const connect = runtimeConnectFailureEvent('fixture-ws', new Error('Synthetic connect failure'))
  expect(JSON.parse(JSON.stringify(connect.data?.error))).not.toHaveProperty('layer')

  for (const [stage, layer, side] of [['call', 'server', 'server'], ['initialize', 'connection', 'connection'], ['refresh', 'auth', 'server']] as const) {
    const record = mcpErrorRecord({ stage, kind: 'timeout', reference: 'ref_fixture5' }, 'mcp-timeout', {})
    expect(record, stage).toMatchObject({ layer, timing: { timedOutSide: side } })
  }
  const runtime = runtimeFailureEvent('fixture-ws', 'file.read', Object.assign(new Error('Synthetic'), { code: 'runtime-request-timeout' }))
  expect(runtime.data?.error).toMatchObject({ layer: 'runtime-rpc', timing: { phase: 'rpc', timedOutSide: 'runtime' } })
  for (const record of [runtime.data?.error, ...(['call', 'initialize', 'refresh'] as const).map(stage => mcpErrorRecord({ stage, kind: 'timeout', reference: 'ref_fixture5' }, 'mcp-timeout', {}))]) {
    expect(ERROR_LAYERS).toContain((record as { layer: string }).layer)
    expect((record as { layer: string }).layer).not.toBe('timeout')
  }
})

test('T-U-24.1.49 the request keeps the URL without its query and only the names of query keys and headers', () => {
  rememberMcpCallFailure({
    tool: fixtureTool(), diagnostic: { stage: 'call', kind: 'tool', reference: 'ref_fixture6' }, action: 'send',
    args: { to: 'fixture' }, credentials: secrets, home: fixtureHome, reused: true, healthAfter: 'connected',
  })
  const evidence = takeMcpCallFailure('ref_fixture6')
  expect(evidence?.error.request).toStrictEqual({
    tool: 'fixture-mail', action: 'send', args: { to: 'fixture' }, url: 'https://mcp.fixture.test/v1/rpc',
    query: ['api_key', 'region'], headers: ['Authorization', 'X-Fixture-Key'], environment: ['FIXTURE_TOKEN'],
  })
  const text = JSON.stringify(evidence)
  for (const secret of [...secrets, 'north']) expect(text).not.toContain(secret)
  expect(takeMcpCallFailure('ref_fixture6')).toBeUndefined()
})

describe('T-U-24.1.49 side files', () => {
  const day = '2026-12-11'
  const clock = { wall: () => Date.parse(`${day}T12:00:00.000Z`), mono: () => 0, offset: () => 0 }
  const build = { version: '1.0', commit: 'synthetic', build: 'test', pi: '1.0', computer: 'synthetic', electron: '1.0', node: '22', os: 'fixture', role: 'computer' } as const
  let root: string
  let folder: string
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'journal-error-record-'))
    folder = path.join(root, 'journal')
    await mkdir(folder)
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  // A failed MCP call with a 40 KB reply, recorded the way the agent records it: the event
  // with the record, and the full evidence handed to the writer as the side file's content.
  function recordLargeFailure(writer: JournalWriter, reference: string) {
    const reply = `Synthetic upstream failure. Authorization: Bearer ${bearerToken}; X-Api: Bearer ${apiToken}; {"token":"${apiToken}"}; key ${keyLike}; credential ${connectionCredential}. ` + 'synthetic reply line\n'.repeat(2_000)
    rememberMcpCallFailure({
      tool: fixtureTool(), diagnostic: { stage: 'call', kind: 'tool', reference }, action: 'send', args: { to: 'fixture' },
      credentials: [connectionCredential], home: fixtureHome, reused: false, healthAfter: 'connected',
      upstream: { message: reply, data: { echo: reply } },
      exit: { exitCode: 1, signal: null, stderrTail: `fatal: Bearer ${bearerToken} rejected; COOPERATE_API_TOKEN=${apiToken}; ${keyLike}; ${connectionCredential}` },
    })
    const agent = new AgentJournal({
      ws: 'fixture-ws', actor: 'actor-1', panel: () => 'panel-1',
      write: (event, details) => writer.record(event, details), recording: () => true, now: () => 0,
    })
    agent.start({ sessionId: 'fixture-session', transcript: '/fixture/session.jsonl', model: 'faux-1', role: 'composer', title: 'Fixture', goal: '', guidanceHash: '' })
    agent.observe({ type: 'tool_execution_start', toolName: 'fixture_mail_send', toolCallId: reference, args: { to: 'fixture' } })
    agent.observe({ type: 'tool_execution_end', toolName: 'fixture_mail_send', toolCallId: reference, isError: true,
      result: { content: [{ type: 'text', text: 'Synthetic upstream failure' }], details: { externalTool: { outcome: 'failed', diagnostic: { stage: 'call', kind: 'tool', reference } } } } })
  }

  async function journalLines(): Promise<Array<{ text: string; event: JournalEvent }>> {
    const runs = path.join(folder, 'runs', day)
    const [name] = await readdir(runs)
    return (await readFile(path.join(runs, name), 'utf8')).trimEnd().split('\n').map(text => ({ text, event: JSON.parse(text) }))
  }

  it('a 40 KB reply goes to details/<local day>/<event id>.json, named in side, with the line under 2 KB and no secret anywhere', async () => {
    const writer = new JournalWriter({ userData: root, clock, build, home: fixtureHome, secrets: () => [connectionCredential], onFailure: () => {} })
    try {
      await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
      recordLargeFailure(writer, 'ref_fixture7')
      await writer.flush()
      const failure = (await journalLines()).find(line => line.event.kind === 'agent.tool.error')!
      const error = failure.event.data?.error as Record<string, unknown>
      expect(error.side).toBe(`details/${day}/${failure.event.id}.json`)
      expect(Buffer.byteLength(failure.text) + 1).toBeLessThan(2048)
      expect(validEvent(failure.event), ajv.errorsText(validEvent.errors)).toBe(true)
      const side = await readFile(path.join(folder, String(error.side)), 'utf8')
      expect(side.length).toBeGreaterThan(40_000)
      expect(JSON.parse(side)).toMatchObject({ upstream: { message: expect.stringContaining('synthetic reply line\n'.repeat(50)) }, process: { exitCode: 1 } })
      for (const secret of secrets) {
        expect(failure.text, secret).not.toContain(secret)
        expect(side, secret).not.toContain(secret)
      }
    } finally {
      await writer.stop('quit')
    }
  })

  it('a side file that cannot be written leaves the event without side, reported once', async () => {
    const failures: string[] = []
    const writer = new JournalWriter({ userData: root, clock, build, home: fixtureHome, onFailure: code => failures.push(code) })
    try {
      await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
      await writeFile(path.join(folder, 'details', day), 'not a folder')
      recordLargeFailure(writer, 'ref_fixture8')
      recordLargeFailure(writer, 'ref_fixture9')
      await writer.flush()
      const errors = (await journalLines()).filter(line => line.event.kind === 'agent.tool.error')
      expect(errors).toHaveLength(2)
      for (const line of errors) {
        expect(line.event.data?.error).not.toHaveProperty('side')
        expect(Buffer.byteLength(line.text) + 1).toBeLessThan(2048)
      }
      expect(failures).toStrictEqual(['side'])
      expect(writer.status).toBe('recording')
    } finally {
      await writer.stop('quit')
    }
  })

  it('with capture off no side file is written', async () => {
    const writer = new JournalWriter({ userData: root, clock, build, home: fixtureHome, onFailure: () => {} })
    try {
      await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder })
      recordLargeFailure(writer, 'ref_fixture10')
      await writer.flush()
      await expect(readdir(folder)).resolves.toStrictEqual([])
    } finally {
      await writer.stop('quit')
    }
  })
})
