// T-U-24.1.52 (REQ-055 AC3) and T-U-24.1.56 (REQ-053 AC7), on the main side: a reverse-endpoint
// handler that throws, reached over real TCP through bindReverseTunnel. The reply is
// `{ error: 'internal', reference }`, the main.log line carries that reference, and
// `app.internal` is written with layer `host` and the exception. When the handler failed because
// a runtime daemon request failed, the agent tool that made the call gets the daemon's record.
// Test Plan: optimization-capture §4.2.12, optimization-capture §4.2.14
import { format } from 'node:util'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { JournalInput } from '../journal/envelope'

const state = vi.hoisted(() => ({
  thrown: undefined as unknown,
  events: [] as JournalInput[],
  warnings: [] as unknown[][],
}))

vi.mock('../journal/captureRuntime', () => ({
  optimizationCaptureActive: () => true,
  optimizationCaptureStatus: () => 'recording',
  recordJournalEvent: (event: JournalInput) => { state.events.push(event); return true },
  saveJournalFlag: async () => 'unavailable',
}))
vi.mock('./extensionHostHandlers', () => ({
  authorizeCateInvoke: () => null,
  dispatchCateInvoke: async () => { throw state.thrown },
  forwardToActiveWindow: async () => ({ error: 'no-host-window' }),
  forwardToOwner: async () => ({ ok: true }),
}))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => [], upsertWindowPanel: () => {}, subscribeWindowPanelRemoved: () => () => {} }))
vi.mock('../windowRegistry', () => ({ getWindow: () => undefined, getWindowType: () => 'main', onWindowClosed: () => {}, broadcastToAll: () => {} }))
vi.mock('../logger', () => ({ default: { info: () => {}, error: () => {}, warn: (...args: unknown[]) => { state.warnings.push(args) } } }))

import { LOOPBACK_TOKEN, loopbackEndpoint } from './reverseEndpointLoopback.fixture'
import { AgentJournal } from '../../agent/main/agentJournal'

beforeEach(() => { state.events.length = 0; state.warnings.length = 0 })
afterEach(() => { state.thrown = undefined })

async function invoke(thrown: unknown) {
  state.thrown = thrown
  const endpoint = await loopbackEndpoint({ workspaceId: 'ws-internal', caller: 'first-party', panelId: 'terminal-fixture' })
  try {
    const response = await fetch(endpoint.api, { method: 'POST', headers: { Authorization: `Bearer ${LOOPBACK_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'cate.panel.list', args: {} }) })
    return { status: response.status, body: await response.json() as { error?: string; reference?: string } }
  } finally { endpoint.dispose() }
}

test('T-U-24.1.52 a handler that throws is answered internal with a reference that its main.log line and its app.internal event carry', async () => {
  const reply = await invoke(new Error('Synthetic handler failure', { cause: Object.assign(new Error('Synthetic inner failure'), { code: 'EFIXTURE' }) }))
  expect(reply.status).toBe(500)
  expect(reply.body).toStrictEqual({ error: 'internal', reference: expect.stringMatching(/^[0-9a-f-]{36}$/) })
  const reference = reply.body.reference!
  // The main.log line, as electron-log formats it, names the same reference.
  const lines = state.warnings.map(args => format(...args as [string, ...unknown[]]))
  expect(lines.filter(line => line.includes(`reference=${reference}`))).toHaveLength(1)
  const internal = state.events.filter(event => event.kind === 'app.internal')
  expect(internal).toHaveLength(1)
  expect(internal[0]).toMatchObject({ ws: 'ws-internal', data: { where: 'reverse-endpoint', message: 'Synthetic handler failure', error: {
    code: 'internal', layer: 'host', reference,
    exception: { name: 'Error', message: 'Synthetic handler failure', stack: expect.stringContaining('Synthetic handler failure'),
      causes: [{ name: 'Error', message: 'Synthetic inner failure', code: 'EFIXTURE' }] },
  } } })
})

test('T-U-24.1.56 a handler failed by a runtime daemon request gives the agent tool that called it the daemon\'s reference and stack', async () => {
  const daemonFailure = new Error('Synthetic daemon failure')
  Object.defineProperty(daemonFailure, 'runtimeDiagnostic', { value: { reference: 'daemon-reference-0001', stack: 'Error: Synthetic daemon failure\n    at dispatch (rpcServer.ts:1:1)' } })
  const reply = await invoke(new Error('Couldn\'t list the panels', { cause: daemonFailure }))
  expect(reply.body).toMatchObject({ error: 'internal' })
  // app.internal stays the host's own record, with the endpoint's reference.
  expect(state.events.find(event => event.kind === 'app.internal')?.data?.error).toMatchObject({ layer: 'host', reference: reply.body.reference })

  const events: JournalInput[] = []
  const journal = new AgentJournal({ ws: 'ws-internal', actor: 'fixture-actor', panel: () => 'fixture-panel',
    write: event => { events.push(event); return true }, recording: () => true, now: () => 0 })
  journal.start({ sessionId: 'fixture-session', transcript: '/synthetic/session.jsonl', model: 'faux', role: 'main', title: 'Synthetic', goal: '', guidanceHash: '' })
  journal.observe({ type: 'tool_execution_start', toolName: 'data_list', toolCallId: 'call-1', args: {} })
  // A pack that fails the call on the host's reply by throwing it, as packs throw a refusal: Pi
  // gives the thrown text with empty details (pi-agent-core `createErrorToolResult`).
  journal.observe({ type: 'tool_execution_end', toolName: 'data_list', toolCallId: 'call-1', isError: true,
    result: { content: [{ type: 'text', text: JSON.stringify(reply.body) }], details: {} } })
  expect(events.find(event => event.kind === 'agent.tool.error')?.data?.error).toStrictEqual({
    code: 'tool-error', layer: 'runtime-rpc', reference: 'daemon-reference-0001', timing: { phase: 'rpc' },
    exception: { name: 'Error', message: 'Synthetic daemon failure', stack: expect.stringContaining('rpcServer') },
  })
})
