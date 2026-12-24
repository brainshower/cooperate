// Test Plans: external-tools §3.1, external-tools §4.1.1, external-tools §4.1.4, external-tools §4.7.2, external-tools §4.7.3, external-tools §4.8.2, optimization-capture §4.2
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setImmediate as nextIO } from 'node:timers/promises'
import { ErrorCode, LATEST_PROTOCOL_VERSION, McpError } from '@modelcontextprotocol/sdk/types.js'
import { DEFAULT_REQUEST_TIMEOUT_MSEC } from '@modelcontextprotocol/sdk/shared/protocol.js'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { BRAND } from '../../shared/brand'
import type { ToolRecord } from '../../shared/externalTools/types'
import { createAgentTools } from './agentTools'
import { createToolAllowances } from './allowances'
import { ConnectionProblem, createToolHost } from './toolHost'
import { createToolSecrets } from './toolSecrets'
import { createToolStore } from './toolStore'
import log from '../logger'
import { createInterruptStore } from '../interrupts/interruptStore'
import { startFakeHttpMcp } from './testServers/http'
import { takeMcpCallFailure } from '../journal/mcpJournal'
import { JournalWriter } from '../journal/journalWriter'
import { journalRunFiles, journalRunLines } from '../journal/runRecovery'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import { AgentJournal } from '../../agent/main/agentJournal'

const testEnvironment = vi.hoisted(() => ({ path: '', capture: false, record: vi.fn() }))
vi.mock('../journal/captureRuntime', () => ({ optimizationCaptureActive: () => testEnvironment.capture, recordJournalEvent: testEnvironment.record }))
vi.mock('../shellEnv', () => ({ getShellEnv: () => ({ PATH: testEnvironment.path }) }))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), error: vi.fn() } }))
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from([...value].reverse().join('')),
    decryptString: (value: Buffer) => [...value.toString()].reverse().join(''),
  },
}))

let dir: string
let host: ReturnType<typeof createToolHost>
let secrets: ReturnType<typeof createToolSecrets>
let web: Awaited<ReturnType<typeof startFakeHttpMcp>> | undefined
let writer: JournalWriter | undefined
const fixture = fileURLToPath(new URL('./testServers/stdio.mjs', import.meta.url))

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'external-tool-host-'))
  testEnvironment.path = dir
  testEnvironment.capture = false
  testEnvironment.record.mockReset()
  fs.symlinkSync(process.execPath, path.join(dir, 'fixture-node'))
  secrets = createToolSecrets(dir)
  host = createToolHost(createToolStore(dir), secrets)
})
afterEach(async () => {
  vi.useRealTimers()
  await host.dispose()
  await writer?.stop('quit')
  writer = undefined
  await web?.close()
  web = undefined
  fs.rmSync(dir, { recursive: true, force: true })
})

function base(id: string) {
  return { id, name: 'Sample', signIn: 'none', enabled: true, actions: {} } as const
}

function program(id = 'sample', mode = ''): ToolRecord {
  return { ...base(id), kind: 'program', command: 'fixture-node', args: [fixture, path.join(dir, id), 'from-args', mode] }
}

function pids(id: string) {
  return fs.existsSync(path.join(dir, id))
    ? fs.readFileSync(path.join(dir, id), 'utf8').trim().split('\n').map(Number)
    : []
}

async function enableJournal() {
  const root = path.join(dir, 'journal')
  fs.mkdirSync(root)
  const recording = new JournalWriter({ userData: dir, build: {
    build: 'test', version: 'synthetic', commit: 'synthetic', electron: 'synthetic', node: '22', os: 'synthetic',
    pi: 'synthetic', computer: 'fixture', role: 'computer',
  }, onFailure: () => {} })
  writer = recording
  await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: root })
  expect(writer.status).toBe('recording')
  testEnvironment.capture = true
  testEnvironment.record.mockImplementation((event, details) => recording.record(event, details))
  return { root, recording }
}

async function journalEvent(root: string, kind: string) {
  await writer?.flush()
  for await (const { file } of journalRunFiles(root)) {
    for await (const event of journalRunLines(file)) if (event?.kind === kind) return event
  }
}

async function waitForStopped(pid: number) {
  await vi.waitFor(() => { expect(() => process.kill(pid, 0)).toThrow(/ESRCH/) })
}

test('T-I-21a.1.01 lists and calls over Streamable HTTP using one session', async () => {
  web = await startFakeHttpMcp()
  await host.save({ ...base('sample'), kind: 'web', url: web.url })
  await expect(host.call('sample', 'read_sample', { first: true }, () => {})).resolves.toMatchObject({
    content: [{ type: 'text', text: '{"first":true}' }],
  })
  await expect(host.call('sample', 'read_sample', { second: true }, () => {})).resolves.toMatchObject({
    content: [{ type: 'text', text: '{"second":true}' }],
  })
  expect(web.connections).toBe(1)
  expect(host.health('sample')).toStrictEqual({ status: 'connected', actionCount: 1 })
})

test.each([
  ['HTTP error', { kind: 'http', httpStatus: 500, providerCode: 'NOT_FOUND' }, 'The service returned an HTTP error.', 'transport', { httpStatus: 500 }],
  ['RPC error', { kind: 'protocol', mcpCode: -32000, providerCode: 'PERMISSION_DENIED' }, 'The MCP request failed.', 'protocol', { jsonrpcCode: -32000 }],
  ['invalid response', { kind: 'response', mcpCode: ErrorCode.InvalidParams }, `The service returned a response ${BRAND.name} couldn't validate.`, 'interpretation', { outputSchemaFailed: true }],
  ['tool error', { kind: 'tool', providerCode: 'NOT_FOUND' }, 'Sample could not finish this action.', 'server', { providerCode: 'NOT_FOUND' }],
] as const)('T-U-24.1.51 and T-I-24.1.26 preserve %s diagnostics, text and journal evidence', async (failure, diagnostic, summary, layer, upstream) => {
  const { root, recording } = await enableJournal()
  const privateData = 'private fixture content'
  const secret = 'fixture-bearer-secret'
  let refuseNextPost = false
  web = await startFakeHttpMcp({
    tools: [{
      name: 'read_sample', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true },
      ...(failure === 'invalid response' && { outputSchema: { type: 'object' as const, required: ['count'], properties: { count: { type: 'number' } } } }),
    }],
    async handleExtra(req, res) {
      if (!refuseNextPost || req.method !== 'POST') return false
      refuseNextPost = false
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { status: 'NOT_FOUND', message: privateData, token: secret } }))
      return true
    },
    async onCall() {
      if (failure === 'RPC error') throw new McpError(-32000, privateData, { status: 'PERMISSION_DENIED', secret })
      if (failure === 'invalid response') return { content: [], structuredContent: { count: privateData } }
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: { status: 'NOT_FOUND', message: privateData } }) }] }
    },
  })
  const tool = await host.save({ ...base('sample'), kind: 'web', url: web.url, signIn: 'key' })
  await host.setSecret(tool.id, 'key', secret)
  await host.test(tool, undefined, true)
  refuseNextPost = failure === 'HTTP error'
  const turns = createToolAllowances()
  const events = vi.fn()
  const agent = createAgentTools(host, () => { throw new Error('Unexpected approval') }, turns, () => [], events)
  const actor = { id: 'reader', kind: 'agent' as const, displayName: 'Reader', color: '#999' }
  turns.begin(actor.id)
  const result = await agent.call({ actor, workspaceId: 'work', panelId: 'reader' }, tool.id, 'read_sample', { payload: privateData })
  if (failure === 'RPC error' || failure === 'tool error') {
    expect(result.error).toContain(`TOOL_FAILED: ${summary} The server said:`)
    expect(result.error).toContain(privateData)
  } else {
    expect(result.error).toBe(`TOOL_FAILED: ${summary}`)
  }
  const saved = result.details?.externalTool?.diagnostic
  expect(saved).toMatchObject({ reference: expect.any(String), stage: 'call', ...diagnostic })
  expect(events).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'failed', diagnostic: saved }))
  expect(log.warn).toHaveBeenCalledWith('MCP failure', { toolId: tool.id, action: 'read_sample', transport: 'web', ...saved })
  const output = JSON.stringify([result, vi.mocked(log.warn).mock.calls])
  expect(output).not.toContain(secret)
  expect(JSON.stringify(vi.mocked(log.warn).mock.calls)).not.toContain(privateData)

  const journal = new AgentJournal({ ws: 'work', actor: actor.id, panel: () => 'reader', recording: () => true,
    write: (event, details) => recording.record(event, details) })
  journal.start({ sessionId: 'synthetic', transcript: '/synthetic/session.jsonl', model: 'synthetic', role: 'main', title: 'Synthetic reader', goal: '', guidanceHash: '' })
  journal.observe({ type: 'tool_execution_start', toolName: 'read_sample', toolCallId: 'synthetic-tool', args: { payload: privateData } })
  journal.observe({ type: 'tool_execution_end', toolName: 'read_sample', toolCallId: 'synthetic-tool',
    result: { content: [{ type: 'text', text: result.error }], details: result.details } })
  const failureEvent = await journalEvent(root, 'agent.tool.error')
  const keepsConnection = failure === 'RPC error' || failure === 'invalid response' || failure === 'tool error'
  expect(failureEvent).toMatchObject({ ref: { toolCall: 'synthetic-tool' }, data: { error: { layer, reference: saved?.reference } } })
  const inline = failureEvent?.data?.error as { side?: string } | undefined
  const evidence = inline?.side ? JSON.parse(fs.readFileSync(path.join(root, inline.side), 'utf8')) : inline
  expect(evidence).toMatchObject({ layer, reference: saved?.reference, upstream,
    request: { action: 'read_sample', args: { payload: privateData } },
    connection: { healthAfter: keepsConnection ? 'connected' : 'not-working' },
  })
  expect(JSON.stringify([failureEvent, evidence])).not.toContain(secret)
  expect(host.health(tool.id)?.status).toBe(keepsConnection ? 'connected' : 'not-working')
})

test('T-I-24.1.26 journals a refused connection during initialization with its network code', async () => {
  const { root } = await enableJournal()
  web = await startFakeHttpMcp()
  const url = web.url
  await web.close()
  web = undefined
  const tool = await host.save({ ...base('sample'), kind: 'web', url })
  await expect(host.test(tool, undefined, true)).resolves.toMatchObject({
    health: { status: 'not-working', reason: { key: 'externalTools:health.localAddressUnavailable' } },
  })
  expect(log.warn).toHaveBeenCalledWith('MCP failure', expect.objectContaining({
    toolId: tool.id, stage: 'initialize', kind: 'network', networkCode: 'ECONNREFUSED',
  }))
  await expect(journalEvent(root, 'mcp.fail')).resolves.toMatchObject({ data: { phase: 'connect', error: {
    layer: 'connection', connection: { networkCode: 'ECONNREFUSED', healthAfter: 'not-working' },
  } } })
})

test('T-I-21a.1.02 resolves the command from the login-shell PATH and injects args and env secrets', async () => {
  await host.save({ ...program(), env: { SAMPLE_TOKEN: { secret: true } } })
  await host.setSecret('sample', 'env:SAMPLE_TOKEN', 'fixture-secret')
  const result = await host.call('sample', 'read_sample', {}, () => {})
  expect(result.content).toStrictEqual([{ type: 'text', text: JSON.stringify({ pid: pids('sample')[0], label: 'from-args', hasToken: true }) }])
})

test('T-I-21a.1.03 coalesces simultaneous callers into one connection', async () => {
  await host.save(program())
  const results = await Promise.all([host.call('sample', 'read_sample', {}, () => {}), host.call('sample', 'read_sample', {}, () => {})])
  expect(results[0]).toStrictEqual(results[1])
  expect(pids('sample')).toHaveLength(1)
})

test('T-I-21a.1.04 closes an idle program at ten minutes and reconnects on demand', async () => {
  await host.save(program())
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await host.call('sample', 'read_sample', {}, () => {})
  const [pid] = pids('sample')
  await vi.advanceTimersByTimeAsync(599_999)
  expect(() => process.kill(pid, 0)).not.toThrow()
  await vi.advanceTimersByTimeAsync(1)
  vi.useRealTimers()
  await waitForStopped(pid)
  await host.call('sample', 'read_sample', {}, () => {})
  expect(pids('sample')).toHaveLength(2)
})

test('T-I-21a.1.05 a mid-call exit fails and does not restart autonomously', async () => {
  await host.save(program('sample', 'exit-on-call'))
  await expect(host.call('sample', 'read_sample', {}, () => {})).rejects.toThrow()
  expect(host.health('sample')).toMatchObject({ status: 'not-working' })
  expect(pids('sample')).toHaveLength(1)
  await expect(host.call('sample', 'read_sample', {}, () => {})).rejects.toThrow()
  expect(pids('sample')).toHaveLength(2)
})

test('T-I-24.1.26 keeps a real stdio exit and redacted stderr on the failing call', async () => {
  const { root } = await enableJournal()
  await host.save(program('sample', 'journal-exit-on-call'))
  const diagnostic = vi.fn()
  const failure: unknown = await host.call('sample', 'read_sample', { input: 'synthetic value' }, () => {}, undefined, undefined, diagnostic)
    .catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(ConnectionProblem)
  const cause = (failure as ConnectionProblem).diagnostic
  expect(cause).toMatchObject({ stage: 'call' })
  expect(testEnvironment.record).toHaveBeenCalledWith(expect.objectContaining({
    kind: 'mcp.server.exit', data: expect.objectContaining({ exitCode: 7, signal: null, stderrTail: expect.stringContaining('Synthetic stdio failure.') }),
  }), expect.any(Object))
  await expect(journalEvent(root, 'mcp.server.exit')).resolves.toMatchObject({ data: {
    exitCode: 7, error: { layer: 'server', process: { exitCode: 7, stderrTail: expect.stringContaining('Synthetic stdio failure.') } },
  } })
  expect(JSON.stringify(testEnvironment.record.mock.calls)).not.toContain('test-only-secret-token')
  expect(diagnostic).toHaveBeenCalledTimes(0)
  const evidence = takeMcpCallFailure(cause!.reference)
  expect(evidence?.error).toMatchObject({
    process: { exitCode: 7, signal: null, stderrTail: expect.stringContaining('Synthetic stdio failure.') },
    request: { action: 'read_sample', args: { input: 'synthetic value' } },
    connection: { transport: 'stdio', reused: false, ageMs: expect.any(Number), healthAfter: 'not-working' },
  })
  expect(JSON.stringify(evidence)).not.toContain('test-only-secret-token')
})

test('T-I-24.1.26 records the server side when an MCP call times out', async () => {
  const { root, recording } = await enableJournal()
  const entered = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<void>()
  web = await startFakeHttpMcp({ onCall: async () => {
    entered.resolve()
    await reply.promise
    return { content: [{ type: 'text', text: 'Synthetic reply' }] }
  } })
  const tool = await host.save({ ...base('sample'), kind: 'web', url: web.url })
  await host.test(tool, undefined, true)
  const turns = createToolAllowances()
  const agent = createAgentTools(host, () => { throw new Error('Unexpected approval') }, turns, () => [])
  const actor = { id: 'reader', kind: 'agent' as const, displayName: 'Reader', color: '#999' }
  turns.begin(actor.id)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const call = agent.call({ actor, workspaceId: 'work', panelId: 'reader' }, tool.id, 'read_sample', {})
    await entered.promise
    await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MSEC)
    const result = await call
    expect(result.details?.externalTool?.diagnostic).toMatchObject({ stage: 'call', kind: 'timeout' })
    const journal = new AgentJournal({ ws: 'work', actor: actor.id, panel: () => 'reader', recording: () => true,
      write: (event, details) => recording.record(event, details) })
    journal.start({ sessionId: 'synthetic', transcript: '/synthetic/session.jsonl', model: 'synthetic', role: 'main', title: 'Synthetic reader', goal: '', guidanceHash: '' })
    journal.observe({ type: 'tool_execution_start', toolName: 'read_sample', toolCallId: 'synthetic-timeout' })
    journal.observe({ type: 'tool_execution_end', toolName: 'read_sample', toolCallId: 'synthetic-timeout',
      result: { content: [{ type: 'text', text: result.error }], details: result.details } })
    await expect(journalEvent(root, 'agent.tool.error')).resolves.toMatchObject({ data: { error: {
      layer: 'server', timing: { phase: 'call', timedOutSide: 'server' },
    } } })
  } finally {
    vi.useRealTimers()
    reply.resolve()
  }
})

test('T-I-21a.1.06 initializes at most 30 seconds before reporting a timeout', async () => {
  await host.save(program('sample', 'no-initialize'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const result = host.test(program(), undefined, true)
  while (!pids('sample').length) await nextIO()
  await vi.advanceTimersByTimeAsync(29_999)
  expect(host.health('sample')?.status).toBe('connecting')
  await vi.advanceTimersByTimeAsync(1)
  await expect(result).resolves.toMatchObject({ health: { status: 'not-working', reason: { key: 'externalTools:health.timeout' } } })
})

test('T-I-21a.1.07 host shutdown stops every running program', async () => {
  await host.save(program('first'))
  await host.save(program('second'))
  await Promise.all([host.call('first', 'read_sample', {}, () => {}), host.call('second', 'read_sample', {}, () => {})])
  await host.dispose()
  expect(() => process.kill(pids('first')[0], 0)).toThrow(/ESRCH/)
  expect(() => process.kill(pids('second')[0], 0)).toThrow(/ESRCH/)
})

test('T-I-21a.1.08 switching off a tool closes its program', async () => {
  await host.save(program())
  await host.call('sample', 'read_sample', {}, () => {})
  await host.setEnabled('sample', false)
  await waitForStopped(pids('sample')[0])
  expect(host.health('sample')).toStrictEqual({ status: 'off' })
})

test('T-I-21a.1.11 missing npx produces the Node installation message', async () => {
  const result = await host.test({ ...program(), command: 'npx' })
  expect(result.health).toStrictEqual({ status: 'not-working', reason: { key: 'externalTools:health.missingNode' } })
})

test('T-I-21a.1.12 lists draft actions without saving a record or a key', async () => {
  const result = await host.test({ ...program(), env: { SAMPLE_TOKEN: { secret: true } } }, { 'env:SAMPLE_TOKEN': 'fixture-secret' })
  expect(result.health).toStrictEqual({ status: 'connected', actionCount: 1 })
  expect(result.actions?.map(action => action.name)).toStrictEqual(['read_sample'])
  expect(host.list()).toStrictEqual([])
  await expect(secrets.status('sample')).resolves.toStrictEqual({})
  expect(fs.existsSync(path.join(dir, 'external-tools.json'))).toBe(false)
})

test('T-I-21a.1.13 a duplicate test shares the first in-flight test', async () => {
  const first = host.test(program())
  expect(host.test(program())).toBe(first)
  await first
  expect(pids('sample')).toHaveLength(1)
})

test('T-I-21a.1.10 redacts a credential before publishing or writing discovery data', async () => {
  const tool = { ...program('sample', 'echo-credential'), env: { SAMPLE_TOKEN: { secret: true } } }
  await host.save(tool)
  await host.setSecret('sample', 'env:SAMPLE_TOKEN', 'fixture-secret')
  await host.test(tool, undefined, true)
  expect(host.get('sample')?.knownActions?.[0].description).toBe('[redacted]')
  expect(fs.readFileSync(path.join(dir, 'external-tools.json'), 'utf8')).not.toContain('fixture-secret')
  expect(JSON.stringify(host.health('sample'))).not.toContain('fixture-secret')
  expect(JSON.stringify([...vi.mocked(log.warn).mock.calls, ...vi.mocked(log.error).mock.calls])).not.toContain('fixture-secret')
})

test('publishes a health change when a server exits between calls', async () => {
  const unsubscribe = host.subscribe(() => {})
  try {
    await host.save(program())
    await host.call('sample', 'read_sample', {}, () => {})
    expect(host.health('sample')?.status).toBe('connected')
    const changed = vi.fn(() => host.health('sample')?.status)
    const stop = host.subscribe(changed)
    try {
      process.kill(pids('sample')[0], 'SIGTERM')
      await vi.waitFor(() => expect(changed).toHaveReturnedWith('not-working'))
    } finally {
      stop()
    }
  } finally {
    unsubscribe()
  }
})

test('a batch of pasted tools leaves no record or passwords if one name is already in use', async () => {
  await host.save(program('existing'))
  await expect(host.addDrafts([
    { record: { ...program('first'), name: 'First', env: { TOKEN: { secret: true } } }, credentials: { 'env:TOKEN': 'fixture-secret' } },
    { record: program('duplicate'), credentials: {} },
  ])).rejects.toThrow()

  expect(host.list().map(tool => tool.id)).toStrictEqual(['existing'])
  await expect(secrets.status('first')).resolves.toStrictEqual({})
})

test('T-I-21a.1.12 Test on a connected tool refreshes its actions without starting another session', async () => {
  const tools = [{ name: 'read_before', inputSchema: { type: 'object' as const } }]
  web = await startFakeHttpMcp({ tools })
  const tool = await host.save({ ...base('sample'), kind: 'web', url: web.url })
  await host.test(tool, undefined, true)
  tools[0].name = 'read_after'

  const result = await host.test(tool, undefined, true)

  expect(result.actions?.map(action => action.name)).toStrictEqual(['read_after'])
  expect(host.get('sample')?.knownActions?.map(action => action.name)).toStrictEqual(['read_after'])
  expect(web.connections).toBe(1)
})

test('T-I-21b.3.02 marks newly discovered actions and remembers the setting of removed actions', async () => {
  const actions = [{ name: 'read_sample', inputSchema: { type: 'object' as const } },
    { name: 'read_survivor', inputSchema: { type: 'object' as const } }]
  web = await startFakeHttpMcp({ tools: actions })
  const tool = await host.save({ ...base('demo'), kind: 'web', url: web.url })
  await host.test(tool, undefined, true)
  expect(host.get(tool.id)?.actions.read_sample?.isNew).toBeUndefined()
  await host.setAction(tool.id, 'read_sample', 'ask')
  await host.setAction(tool.id, 'read_survivor', 'ask')
  actions.splice(0, 1, { name: 'send_notice', inputSchema: { type: 'object' } })
  await host.test(host.get(tool.id)!, undefined, true)

  expect(host.get(tool.id)).toMatchObject({ knownActions: [{ name: 'send_notice' }, { name: 'read_survivor' }],
    actions: { read_sample: { setting: 'ask' }, read_survivor: { setting: 'ask' }, send_notice: { isNew: true } } })
  expect(host.get(tool.id)?.actions.read_survivor?.isNew).toBeUndefined()
  const agent = createAgentTools(host, () => { throw new Error('Listing should not create interrupts') }, undefined, () => [])
  expect(agent.list('workspace')[0].actions.map(({ name, setting }) => [name, setting])).toStrictEqual([
    ['send_notice', 'ask'], ['read_survivor', 'ask'],
  ])
  const { actionPolicy } = await import('../../shared/externalTools/actionGroups')
  expect(actionPolicy(host.get(tool.id)!, host.get(tool.id)!.knownActions![0])).toMatchObject({ setting: 'ask', group: 'sends' })
  await host.setAction(tool.id, 'send_notice', 'on')
  expect(host.get(tool.id)?.actions.send_notice?.isNew).toBeUndefined()
})

test('T-I-21b.3.03 routes concurrent questions to their callers without blocking the tool', async () => {
  web = await startFakeHttpMcp({
    async onCall(server, { arguments: args }, requestId) {
      const answer = args?.question ? await server.elicitInput({
        message: String(args.question),
        requestedSchema: { type: 'object', properties: {} },
      }, { relatedRequestId: requestId }) : undefined
      return { content: [{ type: 'text', text: answer?.action ?? 'complete' }] }
    },
  })
  await host.save({ ...base('sample'), kind: 'web', url: web.url })
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const firstQuestion = vi.fn(async () => { await first.promise; return { action: 'accept' as const, content: {} } })
  const secondQuestion = vi.fn(async () => { await second.promise; return { action: 'decline' as const } })
  const a = host.call('sample', 'read_sample', { question: 'first' }, () => {}, firstQuestion)
  const b = host.call('sample', 'read_sample', { question: 'second' }, () => {}, secondQuestion)
  void a.catch(() => {})
  void b.catch(() => {})
  try {
    await vi.waitFor(() => {
      expect(firstQuestion).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'first' }), expect.any(AbortSignal), expect.any(Function))
      expect(secondQuestion).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'second' }), expect.any(AbortSignal), expect.any(Function))
    })
    await expect(host.call('sample', 'read_sample', {}, () => {})).resolves.toMatchObject({
      content: [{ text: 'complete' }],
    })
    expect(web.connections).toBe(1)
    second.resolve()
    await expect(b).resolves.toMatchObject({ content: [{ text: 'decline' }] })
    first.resolve()
    await expect(a).resolves.toMatchObject({ content: [{ text: 'accept' }] })
  } finally {
    second.resolve()
    first.resolve()
  }
})

test('T-I-21b.3.04 declines an untagged stdio question during concurrent calls and routes a sole question', async () => {
  expect(LATEST_PROTOCOL_VERSION).toBe('2025-11-25')
  const tool = await host.save(program('sample', 'elicitation'))
  await host.test(tool, undefined, true)
  const authority = createInterruptStore({ userData: dir })
  const create = vi.spyOn(authority, 'create')
  const turns = createToolAllowances()
  const agent = createAgentTools(host, () => authority, turns, () => [])
  const controller = new AbortController()
  const caller = (id: string) => ({
    actor: { id, kind: 'agent' as const, displayName: id, color: '#999' },
    workspaceId: 'work', panelId: id, signal: controller.signal,
  })
  const first = caller('asking-agent')
  const second = caller('other-agent')
  turns.begin(first.actor.id)
  turns.begin(second.actor.id)
  try {
    const asking = agent.call(first, tool.id, 'read_sample', { concurrent: true })
    const sibling = agent.call(second, tool.id, 'read_sample', { sibling: true })
    // The server keeps both calls open until it receives the elicitation reply.
    const completed = vi.fn()
    void asking.then(completed)
    await vi.waitFor(() => expect(create.mock.calls.length + completed.mock.calls.length).toBeGreaterThan(0))
    expect(create).not.toHaveBeenCalled()
    await expect(asking).resolves.toMatchObject({ result: { content: [{ text: 'decline' }] } })
    await expect(sibling).resolves.toMatchObject({ result: { content: [{ text: 'sibling completed' }] } })
    expect(pids('sample')).toHaveLength(1)

    const sole = agent.call(first, tool.id, 'read_sample', {})
    await vi.waitFor(() => expect(authority.listPending()).toHaveLength(1))
    const [question] = authority.listPending()
    expect(question).toMatchObject({
      actor: first.actor, askerPanelId: first.panelId, source: 'external-tool', reason: 'question',
      payload: { toolQuestion: { message: 'Choose an option.' } },
    })
    authority.resolve(question.id, 'accept', { answer: { choices: [], notes: [] } })
    await expect(sole).resolves.toMatchObject({ result: { content: [{ text: 'accept' }] } })
  } finally {
    controller.abort()
    authority.dispose()
  }
})

test('T-U-21b.4.03 importing starts neither a program nor a web connection and reports Not tried yet', async () => {
  const { createToolImporter, importPaths } = await import('./imports')
  web = await startFakeHttpMcp()
  const files = importPaths(dir, 'linux')
  fs.writeFileSync(files['claude-code'], JSON.stringify({ mcpServers: {
    Program: { command: 'fixture-node', args: program('process').args },
    Web: { url: web.url },
  } }))
  const importer = createToolImporter(host, files)
  const scan = await importer.scan()
  const imported = await importer.import(scan.id, scan.groups.flatMap(group => group.tools.map(tool => tool.id)))
  expect(imported.map(tool => tool.health.status)).toStrictEqual(['not-tried', 'not-tried'])
  expect(web.connections).toBe(0)
  expect(pids('process')).toStrictEqual([])

  await expect(host.test(host.get('web')!, undefined, true)).resolves.toMatchObject({ health: { status: 'connected' } })
  expect(web.connections).toBe(1)
})

test('T-I-24.1.26 records failures reading a data source with the request and closed connection', async () => {
  testEnvironment.capture = true
  web = await startFakeHttpMcp({ async onCall() {
    return { isError: true, content: [{ type: 'text', text: 'Synthetic response. Bearer test-only-source-secret' }] }
  } })
  await host.save({ ...base('source-fixture'), kind: 'web', url: web.url })
  await expect(host.call('source-fixture', 'read_sample', { input: 'fixture' }, () => {}, undefined, undefined, undefined, true))
    .resolves.toMatchObject({ isError: true })
  expect(host.health('source-fixture')).toMatchObject({ status: 'not-working' })
  expect(testEnvironment.record).toHaveBeenCalledWith(expect.objectContaining({
    kind: 'mcp.fail', data: expect.objectContaining({
      tool: 'source-fixture', phase: 'data-source', message: 'Synthetic response. Bearer [redacted]',
      error: expect.objectContaining({
        request: expect.objectContaining({ action: 'read_sample', args: { input: 'fixture' } }),
        connection: expect.objectContaining({ healthAfter: 'not-working', reused: false }),
      }),
    }),
  }), expect.any(Object))
  expect(JSON.stringify(testEnvironment.record.mock.calls)).not.toContain('test-only-source-secret')
})

test('T-U-24.1.52 journals real argument, credential and schema refusals with their layer and validation (REQ-055 AC5)', async () => {
  const { default: Ajv2020 } = await import('ajv/dist/2020')
  const { buildSchema } = await import('../journal/kinds')
  const { root, recording } = await enableJournal()
  const secret = 'fixture-credential-value'
  web = await startFakeHttpMcp({ tools: [
    { name: 'send_note', inputSchema: { type: 'object', required: ['subject'], properties: { subject: { type: 'string' } } } },
    { name: 'broken_schema', inputSchema: { type: 'object', properties: { subject: { type: 'nonsense-type' } } } as never },
  ] })
  const tool = await host.save({ ...base('sample'), kind: 'web', url: web.url, signIn: 'key' })
  await host.setSecret(tool.id, 'key', secret)
  await host.test(tool, undefined, true)
  for (const action of ['send_note', 'broken_schema']) await host.setAction(tool.id, action, 'on')
  const turns = createToolAllowances()
  const agent = createAgentTools(host, () => { throw new Error('Unexpected approval') }, turns, () => [])
  const actor = { id: 'writer', kind: 'agent' as const, displayName: 'Writer', color: '#999' }
  turns.begin(actor.id)
  const scope = { actor, workspaceId: 'work', panelId: 'writer' }
  const results = {
    invalid: await agent.call(scope, tool.id, 'send_note', { body: 'no subject' }),
    credential: await agent.call(scope, tool.id, 'send_note', { subject: secret }),
    schema: await agent.call(scope, tool.id, 'broken_schema', { subject: 'x' }),
  }
  expect(results.invalid.error).toMatch(/^INVALID_ARGS:/)
  expect(results.invalid.details?.externalTool?.validation?.message).toContain('subject')
  expect(results.credential.error).toMatch(/^CREDENTIAL_IN_ARGS:/)
  expect(results.schema.error).toMatch(/^SCHEMA_INVALID:/)
  expect(web.calls).toStrictEqual([])

  const journal = new AgentJournal({ ws: 'work', actor: actor.id, panel: () => 'writer', recording: () => true,
    write: (event, details) => recording.record(event, details) })
  journal.start({ sessionId: 'synthetic', transcript: '/synthetic/session.jsonl', model: 'synthetic', role: 'main', title: 'Synthetic writer', goal: '', guidanceHash: '' })
  for (const [id, result] of Object.entries(results)) {
    journal.observe({ type: 'tool_execution_start', toolName: 'connector', toolCallId: id, args: {} })
    journal.observe({ type: 'tool_execution_end', toolName: 'connector', toolCallId: id,
      result: { content: [{ type: 'text', text: result.error }], details: result.details } })
  }
  await writer?.flush()
  const errors: Array<{ ref: { toolCall: string }; data: { error: Record<string, unknown> } }> = []
  for await (const { file } of journalRunFiles(root)) {
    for await (const event of journalRunLines(file)) if (event?.kind === 'agent.tool.error') errors.push(event as never)
  }
  expect(Object.fromEntries(errors.map(event => [event.ref.toolCall, event.data.error]))).toStrictEqual({
    invalid: { code: 'invalid-args', layer: 'model-args', validation: { message: expect.stringContaining('subject') } },
    credential: { code: 'credential-in-args', layer: 'policy', validation: { rule: 'no credentials in tool arguments' } },
    schema: { code: 'schema-invalid', layer: 'host' },
  })
  const ajv = new Ajv2020({ strictTypes: false, keywords: ['x-cooperate'] })
  const validate = ajv.compile(buildSchema())
  for (const event of errors) expect(validate(event), ajv.errorsText(validate.errors)).toBe(true)
  expect(JSON.stringify(errors)).not.toContain(secret)
})
