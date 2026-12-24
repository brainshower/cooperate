// T-I-24.1.09 (REQ-019 AC1-AC6, AC9): who a `cooperate` CLI request is recorded as. The real
// CLI request code sends over real TCP to the reverse endpoint (through bindReverseTunnel, as
// the runtime's listener does), with the real actor store and the real journal writer. Only
// the panel windows, the embedded agents' bash bookkeeping and the dispatch core are stand-ins.
// Test Plan: optimization-capture §4.2.4
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi, test } from 'vitest'

const state = vi.hoisted(() => ({
  dir: '',
  writer: undefined as undefined | import('../journal/journalWriter').JournalWriter,
  windowPanels: [] as Array<{ panelId: string; type: string; workspaceId: string; ownerWindowId?: number }>,
  hosts: new Map<string, string>(), // endpoint panel id → the panel that hosts the chat
  calls: new Map<string, { ref: { session: string; toolCall: string }; parent: string }>(), // `${actor}|${toolCall}` → a running bash call
  dispatchFailure: undefined as Error | undefined, // when set, the dispatch core throws it
}))

vi.mock('../actorStore', async (importOriginal) => {
  const real = await importOriginal<typeof import('../actorStore')>()
  const { createActorCapabilityStore } = await import('../actorCapabilityStore')
  const { mkdtempSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { testTempFolder } = await import('../../test/testTempFolder')
  const dir = mkdtempSync(join(testTempFolder(), 'cli-attribution-actors-'))
  return { ...real, actorStore: real.createActorStore({ dir, capabilityStore: createActorCapabilityStore({ dir }) }) }
})
vi.mock('../journal/captureRuntime', () => ({
  optimizationCaptureActive: () => state.writer !== undefined && state.writer.status !== 'off',
  optimizationCaptureStatus: () => state.writer?.status ?? 'off',
  recordJournalEvent: (input: never, details?: unknown) => state.writer?.record(input, details) ?? false,
  saveJournalFlag: async (...args: Parameters<import('../journal/journalWriter').JournalWriter['saveFlag']>) => await state.writer?.saveFlag(...args) ?? 'unavailable',
}))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: {
  callerForPanel: (panelId: string) => state.hosts.has(panelId) ? { physicalPanelId: state.hosts.get(panelId) } : undefined,
  journalBashContext: (actorId: string, toolCall: string) => state.calls.get(`${actorId}|${toolCall}`),
  disposeWorkersForHost: async () => {},
} }))
vi.mock('./extensionHostHandlers', () => ({
  authorizeCateInvoke: () => null,
  dispatchCateInvoke: async () => { if (state.dispatchFailure) throw state.dispatchFailure; return { version: 'synthetic' } },
  forwardToActiveWindow: async () => ({ error: 'no-host-window' }),
  forwardToOwner: async () => ({ ok: true }),
}))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => state.windowPanels, upsertWindowPanel: () => {}, subscribeWindowPanelRemoved: () => () => {} }))
vi.mock('../windowRegistry', () => ({ getWindow: () => undefined, getWindowType: () => 'main', onWindowClosed: () => {}, broadcastToAll: () => {} }))
vi.mock('../logger', () => ({ default: { info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../actorOperations', () => ({ actorOperations: { requireTerminate: () => {}, destructiveConfirmation: () => {} } }))
vi.mock('../actorLifecycle', () => ({ terminateActorLifecycle: () => {} }))
vi.mock('../agents/spawnAuthorization', () => ({ authorizeTerminalSpawn: async () => {} }))

import { run } from '../../cli/workspaceCli'
import { ENV_NAMES } from '../../shared/processEnvNames'
import { cateAgentEndpointKey } from '../../shared/actorIds'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import { actorStore } from '../actorStore'
import { JournalWriter } from '../journal/journalWriter'
import { journalRunFiles, journalRunLines } from '../journal/runRecovery'
import { LOOPBACK_TOKEN, loopbackEndpoint, type LoopbackSession } from './reverseEndpointLoopback.fixture'
import { makeTestTemp } from '../../test/testTempFolder'

const WS = 'ws-attribution'
let root: string
let folder: string

beforeAll(() => { root = makeTestTemp('cli-attribution-') })
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
beforeEach(async () => {
  // A test build writes only under its own user-data folder.
  const userData = fs.mkdtempSync(path.join(root, 'user-data-'))
  folder = path.join(userData, 'journal')
  fs.mkdirSync(folder)
  state.writer = new JournalWriter({
    userData,
    clock: { wall: () => Date.parse('2026-12-12T12:00:00.000Z'), mono: () => 0, offset: () => 0 },
    build: { build: 'test', version: '1.0', commit: 'synthetic', electron: '1.0', node: '22', pi: '1.0', os: 'synthetic', computer: 'Synthetic Mac', role: 'computer' },
    onFailure: () => {},
  })
  await state.writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder })
  state.windowPanels.length = 0
  state.hosts.clear()
  state.calls.clear()
  state.dispatchFailure = undefined
})
afterEach(async () => { await state.writer?.stop('quit') })

// The CLI as a caller runs it, against one endpoint session; returns its exit code and output.
async function cli(session: LoopbackSession, env: Record<string, string>, argv = ['flag', 'Synthetic note']) {
  const endpoint = await loopbackEndpoint(session)
  const stdout: string[] = [], stderr: string[] = []
  try {
    const code = await run(argv, { fetch: globalThis.fetch, env: { [ENV_NAMES.API]: endpoint.api, [ENV_NAMES.TOKEN]: LOOPBACK_TOKEN, ...env },
      stdout: text => stdout.push(text), stderr: text => stderr.push(text) })
    return { code, stdout: stdout.join(''), stderr: stderr.join('') }
  } finally { endpoint.dispose() }
}

async function written() {
  await state.writer!.stop('quit')
  const events: Array<Record<string, any>> = []
  for await (const file of journalRunFiles(folder)) for await (const event of journalRunLines(file.file)) if (event) events.push(event)
  return events
}

function embeddedAgent(panelId: string, host: string | undefined, { parentActorId }: { parentActorId?: string } = {}) {
  const key = cateAgentEndpointKey(WS, panelId)
  const actor = actorStore.registerPi(WS, panelId, `Synthetic ${parentActorId ? 'worker' : 'agent'} ${panelId.replace(/\W/g, ' ')}`, parentActorId ? { parentActorId } : undefined)
  actorStore.bind(key, actor.id)
  if (host) state.hosts.set(panelId, host)
  return actor
}
function runningBash(actorId: string, toolCall: string, parent = `spn_${toolCall}`) {
  state.calls.set(`${actorId}|${toolCall}`, { ref: { session: `ses_${actorId.length}`, toolCall }, parent })
}
function ok(result: { code: number; stderr: string }) { expect(result.code, result.stderr).toBe(0) }
function terminal(panelId: string) { state.windowPanels.push({ panelId, type: 'terminal', workspaceId: WS, ownerWindowId: 1 }) }

test('T-I-24.1.09 the caller matrix: each caller is recorded with its actor, host panel, tool call and tags', async () => {
  // A local embedded agent, from its bash tool: the agent, the chat's host panel, the call.
  const local = embeddedAgent('chat-local', 'panel-local')
  runningBash(local.id, 'call-local')
  ok(await cli({ workspaceId: WS, caller: 'cate-agent', panelId: 'chat-local' }, { [ENV_NAMES.TOOL_CALL_ID]: 'call-local' }))
  // The same agent on a remote host: its CLI reaches the endpoint through the remote runtime's tunnel.
  const remote = embeddedAgent('chat-remote', 'panel-remote')
  runningBash(remote.id, 'call-remote')
  ok(await cli({ workspaceId: WS, caller: 'cate-agent', panelId: 'chat-remote', runtimeId: 'ssh:synthetic-host' }, { [ENV_NAMES.TOOL_CALL_ID]: 'call-remote' }))
  // A worker: its own actor (whose parent is the local agent), the parent span of its spawn
  // as the runtime reports it for the running call, its own host panel.
  const worker = embeddedAgent('chat-worker', 'panel-worker', { parentActorId: local.id })
  expect(actorStore.getActor(worker.id)?.parentActorId).toBe(local.id)
  expect(worker.id).not.toBe(local.id)
  runningBash(worker.id, 'call-worker', 'spn_spawn-of-worker')
  ok(await cli({ workspaceId: WS, caller: 'cate-agent', panelId: 'chat-worker' }, { [ENV_NAMES.TOOL_CALL_ID]: 'call-worker' }))
  // A composer-started chat: the endpoint key is a chat id; the panel is the chat's host.
  const composer = embeddedAgent('cate-direct:chat-9', 'panel-composer')
  ok(await cli({ workspaceId: WS, caller: 'cate-agent', panelId: 'cate-direct:chat-9' }, {}))
  // A chat whose host panel is not known (no visible host): no panel, never the chat key (GAP-032).
  const hostless = embeddedAgent('chat-hostless', undefined)
  runningBash(hostless.id, 'call-hostless')
  ok(await cli({ workspaceId: WS, caller: 'cate-agent', panelId: 'chat-hostless' }, { [ENV_NAMES.TOOL_CALL_ID]: 'call-hostless' }))
  // A terminal agent (and an app-launched agent terminal): the session's actor, no tool call, session-level.
  terminal('terminal-agent')
  const terminalAgent = actorStore.registerTerminalAgent('claude-code', 'terminal-agent-client')
  actorStore.bind('terminal-agent-session', terminalAgent.id)
  const agentCredential = actorStore.issueCredential('terminal-agent-session')
  ok(await cli({ workspaceId: WS, caller: 'first-party' }, { [ENV_NAMES.ACTOR_TOKEN]: agentCredential, [ENV_NAMES.PANEL_ID]: 'terminal-agent', [ENV_NAMES.TOOL_CALL_ID]: 'not-a-bash-call' }))
  terminal('terminal-launched')
  const launched = actorStore.registerTerminalAgent('codex', 'app-launched-client')
  actorStore.bind('app-launched-session', launched.id)
  ok(await cli({ workspaceId: WS, caller: 'first-party' }, { [ENV_NAMES.ACTOR_TOKEN]: actorStore.issueCredential('app-launched-session'), [ENV_NAMES.PANEL_ID]: 'terminal-launched' }))
  // A person in a terminal they opened: no actor credential, so no actor.
  terminal('terminal-person')
  ok(await cli({ workspaceId: WS, caller: 'first-party' }, { [ENV_NAMES.PANEL_ID]: 'terminal-person' }))
  // A person typing in the agent's terminal after the agent stopped, the session still bound:
  // the session's actor, session-level (OQ-15). The session ends only when the shell exits
  // (cleanupTerminal on the PTY's exit, not the agent's); from then on its credential is gone.
  ok(await cli({ workspaceId: WS, caller: 'first-party' }, { [ENV_NAMES.ACTOR_TOKEN]: agentCredential, [ENV_NAMES.PANEL_ID]: 'terminal-agent' }, ['flag', 'Typed by the person']))
  actorStore.endSession('terminal-agent-session')
  ok(await cli({ workspaceId: WS, caller: 'first-party' }, { [ENV_NAMES.ACTOR_TOKEN]: agentCredential, [ENV_NAMES.PANEL_ID]: 'terminal-agent' }, ['flag', 'After the session ended']))

  const events = await written()
  const calls = events.filter(event => event.kind === 'cli.call')
  const flags = events.filter(event => event.kind === 'user.flag')
  expect(calls).toHaveLength(10)
  expect(flags).toHaveLength(10)
  const row = (event: Record<string, any>) => ({ actor: event.actor ?? null, panel: event.panel ?? null, toolCall: event.ref?.toolCall ?? null, parent: event.parent ?? null, tags: event.tags ?? [] })
  expect(calls.map(row)).toStrictEqual([
    { actor: local.id, panel: 'panel-local', toolCall: 'call-local', parent: 'spn_call-local', tags: [] },
    { actor: remote.id, panel: 'panel-remote', toolCall: 'call-remote', parent: 'spn_call-remote', tags: [] },
    { actor: worker.id, panel: 'panel-worker', toolCall: 'call-worker', parent: 'spn_spawn-of-worker', tags: [] },
    { actor: composer.id, panel: 'panel-composer', toolCall: null, parent: null, tags: [] },
    { actor: hostless.id, panel: null, toolCall: 'call-hostless', parent: 'spn_call-hostless', tags: [] },
    { actor: terminalAgent.id, panel: 'terminal-agent', toolCall: null, parent: null, tags: ['session-level'] },
    { actor: launched.id, panel: 'terminal-launched', toolCall: null, parent: null, tags: ['session-level'] },
    { actor: null, panel: 'terminal-person', toolCall: null, parent: null, tags: [] },
    { actor: terminalAgent.id, panel: 'terminal-agent', toolCall: null, parent: null, tags: ['session-level'] },
    { actor: null, panel: 'terminal-agent', toolCall: null, parent: null, tags: [] },
  ])
  for (const call of calls) expect(call.data).toMatchObject({ method: 'journal.flag', code: 'ok' })
  // The panel is never an endpoint key (REQ-019 AC3).
  for (const event of [...calls, ...flags]) expect(String(event.panel)).not.toMatch(/^chat-|cate-direct:|^ws-attribution/)
  expect(flags.map(flag => flag.panel ?? null)).toStrictEqual(calls.map(call => call.panel ?? null))
  // The flag is the agent's own only when it came from a verified bash call.
  expect(flags.map(flag => flag.src)).toStrictEqual(['agent', 'agent', 'agent', 'user', 'agent', 'user', 'user', 'user', 'user', 'user'])
})

test('T-I-24.1.09 two concurrent calls of one actor keep their own tool calls; an unverified one is tagged and dropped', async () => {
  const agent = embeddedAgent('chat-concurrent', 'panel-concurrent')
  for (const call of ['call-a', 'call-b']) runningBash(agent.id, call)
  const session = { workspaceId: WS, caller: 'cate-agent' as const, panelId: 'chat-concurrent' }
  const results = await Promise.all(['call-a', 'call-b', 'call-a', 'call-b'].map((call, i) =>
    cli(session, { [ENV_NAMES.TOOL_CALL_ID]: call }, ['flag', `note ${i} from ${call}`])))
  results.forEach(ok)
  ok(await cli(session, { [ENV_NAMES.TOOL_CALL_ID]: 'call-not-running' }, ['flag', 'unverified']))
  const flags = (await written()).filter(event => event.kind === 'user.flag')
  for (const flag of flags.filter(event => event.data.note !== 'unverified')) {
    expect(flag.ref?.toolCall, flag.data.note).toBe(/from (call-[ab])$/.exec(flag.data.note)![1])
  }
  const unverified = flags.find(event => event.data.note === 'unverified')!
  expect(unverified.ref?.toolCall).toBeUndefined()
  expect(unverified.src).toBe('user')
})

test('T-I-24.1.09 an internal failure is journalled against the session\'s host panel, and a hostless chat\'s against no panel', async () => {
  state.dispatchFailure = new Error('Synthetic handler failure')
  embeddedAgent('chat-internal-hosted', 'panel-internal-host')
  embeddedAgent('cate-direct:chat-internal-hostless', undefined)
  terminal('terminal-internal')
  const listPanels = ['panel', 'list']
  for (const result of [
    await cli({ workspaceId: WS, caller: 'cate-agent', panelId: 'chat-internal-hosted' }, {}, listPanels),
    await cli({ workspaceId: WS, caller: 'cate-agent', panelId: 'cate-direct:chat-internal-hostless' }, {}, listPanels),
    await cli({ workspaceId: WS, caller: 'first-party' }, { [ENV_NAMES.PANEL_ID]: 'terminal-internal' }, listPanels),
  ]) expect(result.code, result.stdout).not.toBe(0)
  const internal = (await written()).filter(event => event.kind === 'app.internal')
  expect(internal.map(event => ({ panel: event.panel ?? null, where: event.data?.where }))).toStrictEqual([
    { panel: 'panel-internal-host', where: 'reverse-endpoint' },
    { panel: null, where: 'reverse-endpoint' },
    { panel: 'terminal-internal', where: 'reverse-endpoint' },
  ])
  // Never the endpoint or chat key (REQ-019 AC3).
  for (const event of internal) expect(event).not.toHaveProperty('panel', expect.stringMatching(/^chat-|cate-direct:|^ws-attribution/))
})
