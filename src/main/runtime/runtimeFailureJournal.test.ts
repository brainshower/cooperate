// Runtime failures reach the journal as `ws.runtime.fail` through the real RuntimeManager
// paths (REQ-030 AC1, REQ-053 AC7): a server that can't be reached, a daemon request that
// failed with the daemon's stack, and a live connection that dropped. The in-process server
// is TestServerTransport's RpcServer, so the daemon's error reply is the real one.
// Test Plan: optimization-capture §4.2.12, optimization-capture §4.2.14, optimization-capture §4.3.5

import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { JournalInput } from '../journal/envelope'

const capture = vi.hoisted(() => ({ active: true, record: vi.fn<(event: JournalInput) => boolean>(() => true) }))
vi.mock('../journal/captureRuntime', () => ({ optimizationCaptureActive: () => capture.active, recordJournalEvent: capture.record }))
const open = vi.hoisted(() => ({ workspaces: [] as Array<{ id: string; rootPath: string }> }))
vi.mock('../workspaceManager', () => ({ listWorkspaces: () => open.workspaces }))

import { RuntimeManager } from './runtimeManager'
import { TestServerTransport } from './testServerTransport'
import { formatLocator } from '../../shared/runtimeLocator'
import { RUNTIME_VERSION } from '../../runtime/version'
import type { Runtime } from './types'
import type { RuntimeTransport } from './transports/transport'

const RUNTIME = 'srv_journal'
let manager: RuntimeManager

beforeEach(() => {
  capture.active = true
  capture.record.mockClear()
  open.workspaces = [
    { id: 'workspace-one', rootPath: formatLocator({ runtimeId: RUNTIME, path: '/home/fixture/one' }) },
    { id: 'workspace-two', rootPath: formatLocator({ runtimeId: RUNTIME, path: '/home/fixture/two' }) },
    { id: 'workspace-elsewhere', rootPath: formatLocator({ runtimeId: 'srv_other', path: '/home/fixture/other' }) },
  ]
  manager = new RuntimeManager()
})
afterEach(async () => { manager.cancelReconnect(RUNTIME); await manager.disposeConnection(RUNTIME) })

const failures = () => capture.record.mock.calls.map(([event]) => event).filter(event => event.kind === 'ws.runtime.fail')

test('T-U-24.1.35 records a server that can\'t be reached once per workspace on it, with its network code', async () => {
  const refused = Object.assign(new Error('connect ECONNREFUSED 192.0.2.1:22'), { code: 'ECONNREFUSED' })
  await expect(manager.connect(RUNTIME, new TestServerTransport({ probeError: refused }))).rejects.toThrow('ECONNREFUSED')
  await vi.waitFor(() => expect(failures()).toHaveLength(2))
  expect(failures().map(event => event.ws)).toStrictEqual(['workspace-one', 'workspace-two'])
  expect(failures()[0].data).toMatchObject({ code: 'econnrefused', message: 'connect ECONNREFUSED 192.0.2.1:22', error: {
    code: 'econnrefused', layer: 'connection', connection: { networkCode: 'ECONNREFUSED' }, timing: { phase: 'connect' },
    exception: { message: 'connect ECONNREFUSED 192.0.2.1:22', stack: expect.stringContaining('ECONNREFUSED') },
  } })
})

test('T-U-24.1.35 leaves the layer out of a connect failure no network code explains, and records nothing while capture is off', async () => {
  open.workspaces = []
  await expect(manager.connect(RUNTIME, new TestServerTransport({ probeError: new Error('Synthetic probe failure') }))).rejects.toThrow()
  await vi.waitFor(() => expect(failures()).toHaveLength(1))
  expect(failures()[0].ws).toBeUndefined()
  expect(failures()[0].data?.error).not.toHaveProperty('layer')
  capture.active = false
  capture.record.mockClear()
  await expect(new RuntimeManager().connect('srv_quiet', new TestServerTransport({ probeError: new Error('Quiet failure') }))).rejects.toThrow()
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(capture.record).not.toHaveBeenCalled()
})

test('T-U-24.1.35 records a daemon request that failed with the daemon\'s stack and reference, but not a coded answer', async () => {
  const api = {
    validatePathStrict: async (file: string) => {
      if (file === '/missing') throw new Error('ENOENT: no such file or directory, stat \'/missing\'')
      throw new Error('Synthetic daemon failure')
    },
  } as unknown as Runtime
  const runtime = await manager.connect(RUNTIME, new TestServerTransport({ api }))
  await expect(runtime.validatePathStrict('/missing')).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(runtime.validatePathStrict('/fixture')).rejects.toThrow('Synthetic daemon failure')
  await vi.waitFor(() => expect(failures()).toHaveLength(2))
  expect(failures().map(event => event.ws)).toStrictEqual(['workspace-one', 'workspace-two'])
  expect(failures()[0]).toMatchObject({ runtime: RUNTIME_VERSION, data: { code: 'runtime-rpc-failed', message: 'Synthetic daemon failure', error: {
    layer: 'runtime-rpc', reference: expect.stringMatching(/^[A-Za-z0-9_-]{4,64}$/), request: { action: 'validatePathStrict' },
    exception: { stack: expect.stringContaining('Synthetic daemon failure') }, timing: { phase: 'rpc' },
  } } })
  // The daemon's own stack (its frames run in the daemon's dispatch), not the app's rejection.
  expect(String((failures()[0].data?.error as { exception: { stack: string } }).exception.stack)).toMatch(/rpcServer/)
})

test('T-U-24.1.35 records a live drop against the workspaces on the runtime, never with the runtime id as the workspace', async () => {
  const transport = new TestServerTransport()
  await manager.connect(RUNTIME, transport)
  capture.record.mockClear()
  transport.drop(137)
  await vi.waitFor(() => expect(failures()).toHaveLength(2))
  expect(failures().map(event => event.ws)).toStrictEqual(['workspace-one', 'workspace-two'])
  expect(failures()[0]).toMatchObject({ runtime: RUNTIME_VERSION, data: {
    code: 'connection-closed', message: expect.stringMatching(/\S/),
    error: { code: 'connection-closed', layer: 'connection', process: { exitCode: 137 } },
  } })
  expect(capture.record.mock.calls.some(([event]) => event.ws === RUNTIME)).toBe(false)
})

test('T-U-24.1.56 keeps the daemon\'s own exit as the cause when its output is added to a failed start', async () => {
  open.workspaces = []
  // A daemon that prints why it can't start, then exits, before any handshake.
  const transport: RuntimeTransport = {
    kind: 'server',
    bootstrap: async () => {},
    dispose: async () => {},
    launch: async () => {
      let stderr: (chunk: string) => void = () => {}
      let close: (info: { code: number | null }) => void = () => {}
      setTimeout(() => { stderr('node: not found\n'); close({ code: 127 }) }, 5)
      return { write: () => {}, onData: () => {}, onStderr: cb => { stderr = cb }, onClose: cb => { close = cb }, kill: () => {} }
    },
  }
  await expect(manager.connect(RUNTIME, transport)).rejects.toThrow('node: not found')
  await vi.waitFor(() => expect(failures()).toHaveLength(1))
  expect(failures()[0].data?.error).toMatchObject({ code: 'runtime-process-exited', exception: {
    message: expect.stringContaining('node: not found'),
    causes: [expect.objectContaining({ code: 'runtime-process-exited', message: expect.not.stringContaining('node: not found') })],
  } })
})

test('T-U-24.1.35 a runtime failing the same way 2,719 times writes its first 20 failures and then one summary with the repeats', async () => {
  const { JournalWriter } = await import('../journal/journalWriter')
  const { journalRunFiles, journalRunLines } = await import('../journal/runRecovery')
  const { DEFAULT_OPTIMIZATION_CAPTURE } = await import('../../shared/optimizationCapture')
  const fs = await import('node:fs/promises')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'runtime-failure-flood-')))
  const journal = path.join(dir, 'journal')
  await fs.mkdir(journal)
  const writer = new JournalWriter({ userData: dir, build: {
    build: 'test', version: 'synthetic', commit: 'synthetic', electron: 'synthetic', node: '22', os: 'synthetic',
    pi: 'synthetic', computer: 'fixture', role: 'computer',
  }, onFailure: () => {} })
  try {
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: journal })
    capture.record.mockImplementation(event => writer.record(event))
    open.workspaces = open.workspaces.slice(0, 1)
    const api = { validatePathStrict: async () => { throw new Error('Synthetic stale runtime failure') } } as unknown as Runtime
    const runtime = await manager.connect(RUNTIME, new TestServerTransport({ api }))
    for (let call = 0; call < 2719; call++) await runtime.validatePathStrict('/fixture').catch(() => {})
    await writer.stop('quit')
    const written = []
    for await (const { file } of journalRunFiles(journal)) {
      for await (const event of journalRunLines(file)) if (event?.kind === 'ws.runtime.fail') written.push(event)
    }
    expect(written).toHaveLength(21)
    expect(written.slice(0, 20).every(event => !(event.data as { repeats?: number }).repeats)).toBe(true)
    expect(written[20]).toMatchObject({ ws: 'workspace-one', data: { code: 'runtime-rpc-failed', repeats: 2699 } })
  } finally {
    capture.record.mockReturnValue(true)
    await writer.stop('quit')
    await fs.rm(dir, { recursive: true, force: true })
  }
}, 30_000)

/** The agent's tool failing on the host's `{ error: 'internal', reference }` reply, thrown as a
 *  pack throws a refusal (`cooperate-data` `hostToolResult`), so Pi gives the reply's JSON as the
 *  tool's text with empty details (pi-agent-core `createErrorToolResult`). */
async function agentToolFailure(endpointReference: string) {
  const { AgentJournal } = await import('../../agent/main/agentJournal')
  const events: JournalInput[] = []
  const journal = new AgentJournal({ ws: 'workspace-one', actor: 'fixture-actor', panel: () => 'fixture-panel',
    write: event => { events.push(event); return true }, recording: () => true, now: () => 0 })
  journal.start({ sessionId: 'fixture-session', transcript: '/synthetic/session.jsonl', model: 'faux', role: 'main', title: 'Synthetic', goal: '', guidanceHash: '' })
  journal.observe({ type: 'tool_execution_start', toolName: 'data_read', toolCallId: 'call-1', args: { item: 'fixture' } })
  journal.observe({ type: 'tool_execution_end', toolName: 'data_read', toolCallId: 'call-1', isError: true,
    result: { content: [{ type: 'text', text: JSON.stringify({ error: 'internal', reference: endpointReference }) }], details: {} } })
  return events.find(event => event.kind === 'agent.tool.error')
}

test('T-U-24.1.56 an agent tool that failed over the runtime carries the daemon\'s stack and the reference of its ws.runtime.fail', async () => {
  const { reverseEndpointFailureEvent } = await import('../journal/logIngest')
  const api = { validatePathStrict: async () => { throw new Error('Synthetic daemon failure') } } as unknown as Runtime
  const runtime = await manager.connect(RUNTIME, new TestServerTransport({ api }))
  const thrown = await runtime.validatePathStrict('/fixture').catch((error: unknown) => error)
  await vi.waitFor(() => expect(failures()).toHaveLength(2))
  const daemonReference = (failures()[0].data?.error as { reference: string }).reference
  // The handler rethrew the daemon's error as the cause of its own; the reverse endpoint answered
  // the tool with its own reference and wrote app.internal, as cateApiReverse does.
  const endpointReference = 'endpoint-reference-0001'
  const internal = reverseEndpointFailureEvent({ ws: 'workspace-one' }, endpointReference, new Error('Couldn\'t read the item', { cause: thrown }))
  expect(internal.data?.error).toMatchObject({ layer: 'host', reference: endpointReference })

  const toolError = await agentToolFailure(endpointReference)
  expect(toolError?.data?.error).toMatchObject({
    code: 'tool-error', layer: 'runtime-rpc', reference: daemonReference, timing: { phase: 'rpc' },
    exception: { message: 'Synthetic daemon failure', stack: expect.stringMatching(/rpcServer/) },
  })
  // Joined once: a second failure naming the same reference has nothing left to join.
  expect((await agentToolFailure(endpointReference))?.data?.error).toStrictEqual({ code: 'tool-error' })
})

test('T-U-24.1.56 a host failure that is not the runtime\'s, and an older runtime with no error record, give the tool error no runtime record', async () => {
  const { reverseEndpointFailureEvent } = await import('../journal/logIngest')
  reverseEndpointFailureEvent({ ws: 'workspace-one' }, 'endpoint-reference-0002', new Error('Synthetic handler failure'))
  expect((await agentToolFailure('endpoint-reference-0002'))?.data?.error).toStrictEqual({ code: 'tool-error' })

  // A daemon from before `error.record`: the app reads the message only, with no reference or daemon stack.
  const api = { validatePathStrict: async () => { throw new Error('Synthetic older daemon failure') } } as unknown as Runtime
  const runtime = await manager.connect(RUNTIME, new TestServerTransport({ api, hello: { features: ['clock'] } }))
  const thrown = await runtime.validatePathStrict('/fixture').catch((error: unknown) => error)
  expect(thrown).toMatchObject({ message: 'Synthetic older daemon failure' })
  expect(thrown).not.toHaveProperty('runtimeDiagnostic')
  await vi.waitFor(() => expect(failures()).toHaveLength(2))
  const error = failures()[0].data?.error as { reference?: string; exception: { stack?: string } }
  expect(failures()[0].data).toMatchObject({ message: 'Synthetic older daemon failure', error: { layer: 'runtime-rpc' } })
  expect(error.reference).toBeUndefined()
  expect(error.exception.stack).toBeUndefined()
  reverseEndpointFailureEvent({ ws: 'workspace-one' }, 'endpoint-reference-0003', thrown)
  expect((await agentToolFailure('endpoint-reference-0003'))?.data?.error).toStrictEqual({ code: 'tool-error' })
})

test('T-U-24.1.52 an app whose runtime did not offer error.record ignores a diagnostic in the reply and reads the message only', async () => {
  const { RuntimeRpcClient } = await import('./rpcClient')
  const { serializeFrame } = await import('../../runtime/jsonl')
  const sent: string[] = []
  const reply = async (features: string[] | undefined) => {
    const client = new RuntimeRpcClient(line => { sent.push(String(line)) })
    client.handleChunk(serializeFrame({ t: 'hello', runtimeVersion: 'fixture', protocolVersion: 1,
      node: { version: 'fixture', modules: 1 }, os: { platform: 'linux', arch: 'x64', libc: 'glibc' }, ...(features && { features }) }))
    await client.ready
    const call = client.call('validatePathStrict', ['/fixture']).catch((error: unknown) => error)
    const id = JSON.parse(sent.at(-1)!).id
    client.handleChunk(serializeFrame({ t: 'res', id, ok: false, error: 'Synthetic daemon failure',
      diagnostic: { reference: 'daemon-reference-01', stack: 'Error: Synthetic daemon failure\n    at dispatch (rpcServer.ts:1:1)' } } as never))
    return call
  }
  for (const features of [undefined, ['clock']]) {
    const error = await reply(features)
    expect(error, String(features)).toMatchObject({ message: 'Synthetic daemon failure' })
    expect(error, String(features)).not.toHaveProperty('runtimeDiagnostic')
  }
  await expect(reply(['error.record'])).resolves.toHaveProperty('runtimeDiagnostic', { reference: 'daemon-reference-01', stack: expect.stringContaining('rpcServer') })
})
