// The journal methods at the reverse endpoint, reached by the real CLI over real TCP, with the
// real actor store and journal writer: the flag method (T-U-24.1.44; REQ-057 AC6) and the CLI
// marker, which decides only what is journalled, never how a request is handled (REQ-019 AC9).
// Test Plan: optimization-capture §4.2.4, optimization-capture §4.5.4, optimization-capture §4.7.8, optimization-capture §4.7.9
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi, test } from 'vitest'

const state = vi.hoisted(() => ({
  writer: undefined as undefined | import('../journal/journalWriter').JournalWriter,
  folder: '',
  windowPanels: [] as Array<{ panelId: string; type: string; workspaceId: string; ownerWindowId?: number }>,
  calls: new Map<string, { ref: { session: string; toolCall: string }; parent: string }>(),
}))

vi.mock('../actorStore', async (importOriginal) => {
  const real = await importOriginal<typeof import('../actorStore')>()
  const { createActorCapabilityStore } = await import('../actorCapabilityStore')
  const { mkdtempSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { testTempFolder } = await import('../../test/testTempFolder')
  const dir = mkdtempSync(join(testTempFolder(), 'journal-endpoint-actors-'))
  return { ...real, actorStore: real.createActorStore({ dir, capabilityStore: createActorCapabilityStore({ dir }) }) }
})
vi.mock('../journal/captureRuntime', () => ({
  optimizationCaptureActive: () => state.writer !== undefined && state.writer.status !== 'off',
  optimizationCaptureStatus: () => state.writer?.status ?? 'off',
  recordJournalEvent: (input: never, details?: unknown) => state.writer?.record(input, details) ?? false,
  saveJournalFlag: async (...args: Parameters<import('../journal/journalWriter').JournalWriter['saveFlag']>) => await state.writer?.saveFlag(...args) ?? 'unavailable',
}))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: {
  callerForPanel: (panelId: string) => ({ physicalPanelId: `host-of-${panelId}` }),
  journalBashContext: (actorId: string, toolCall: string) => state.calls.get(`${actorId}|${toolCall}`),
  disposeWorkersForHost: async () => {},
} }))
vi.mock('./extensionHostHandlers', () => ({
  authorizeCateInvoke: () => null,
  dispatchCateInvoke: async (_scope: unknown, method: string) => ({ error: 'unsupported', method }),
  forwardToActiveWindow: async () => ({ error: 'no-host-window' }),
  forwardToOwner: async () => ({ ok: true }),
}))
const approveJournalRun = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => 'allow-once'))
vi.mock('./journalRunApproval', () => ({ approveJournalRun }))
vi.mock('../interrupts/ipcInterrupts', () => ({ getInterruptStore: () => ({}) }))
vi.mock('../store', () => ({ getSettingSync: () => ({ enabled: true, folder: state.folder }) }))
vi.mock('../serve/computerName', () => ({ computerNameNow: () => 'Synthetic Mac' }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => state.windowPanels, upsertWindowPanel: () => {}, subscribeWindowPanelRemoved: () => () => {} }))
vi.mock('../windowRegistry', () => ({ getWindow: () => undefined, getWindowType: () => 'main', onWindowClosed: () => {}, broadcastToAll: () => {} }))
vi.mock('../logger', () => ({ default: { info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../actorOperations', () => ({ actorOperations: { requireTerminate: () => {}, destructiveConfirmation: () => {} } }))
vi.mock('../actorLifecycle', () => ({ terminateActorLifecycle: () => {} }))
vi.mock('../agents/spawnAuthorization', () => ({ authorizeTerminalSpawn: async () => {} }))

import { run } from '../../cli/workspaceCli'
import { BRAND } from '../../shared/brand'
import { cliText } from '../../shared/i18n/cliText'
import { ENV_NAMES } from '../../shared/processEnvNames'
import { cateAgentEndpointKey } from '../../shared/actorIds'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import { actorStore } from '../actorStore'
import { JournalWriter } from '../journal/journalWriter'
import { journalRunFiles, journalRunLines } from '../journal/runRecovery'
import { LOOPBACK_TOKEN, loopbackEndpoint, type LoopbackSession } from './reverseEndpointLoopback.fixture'
import { makeTestTemp } from '../../test/testTempFolder'

const WS = 'ws-journal-endpoint'
let root: string
let userData: string

beforeAll(() => { root = makeTestTemp('journal-endpoint-') })
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
beforeEach(() => {
  // A test build writes only under its own user-data folder.
  userData = fs.mkdtempSync(path.join(root, 'user-data-'))
  state.folder = path.join(userData, 'journal')
  fs.mkdirSync(state.folder)
  state.writer = new JournalWriter({
    userData,
    clock: { wall: () => Date.parse('2026-12-12T12:00:00.000Z'), mono: () => 0, offset: () => 0 },
    build: { build: 'test', version: '1.0', commit: 'synthetic', electron: '1.0', node: '22', pi: '1.0', os: 'synthetic', computer: 'Synthetic Mac', role: 'computer' },
    onFailure: () => {},
  })
  state.windowPanels.length = 0
  state.calls.clear()
})
afterEach(async () => { await state.writer?.stop('quit') })

const recording = () => state.writer!.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: state.folder })

async function cli(session: LoopbackSession, env: Record<string, string>, note = 'Synthetic flag') {
  const endpoint = await loopbackEndpoint(session)
  const stdout: string[] = [], stderr: string[] = []
  try {
    const code = await run(['flag', note], { fetch: globalThis.fetch, env: { [ENV_NAMES.API]: endpoint.api, [ENV_NAMES.TOKEN]: LOOPBACK_TOKEN, ...env },
      stdout: text => stdout.push(text), stderr: text => stderr.push(text) })
    return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') }
  } finally { endpoint.dispose() }
}

async function events(folder = state.folder) {
  await state.writer!.flush()
  const out: Array<Record<string, any>> = []
  for await (const file of journalRunFiles(folder)) for await (const event of journalRunLines(file.file)) if (event) out.push(event)
  return out
}

// Every file under a folder, with its bytes, so "nothing written" covers the state file too.
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath, entry.name)
    out[path.relative(dir, file)] = createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  }
  return out
}

function agentChat(panelId: string) {
  const actor = actorStore.registerPi(WS, panelId, `Synthetic ${panelId}`)
  actorStore.bind(cateAgentEndpointKey(WS, panelId), actor.id)
  return actor
}
function boundTerminal(panelId: string, client: string) {
  state.windowPanels.push({ panelId, type: 'terminal', workspaceId: WS, ownerWindowId: 1 })
  const actor = actorStore.registerTerminalAgent('claude-code', client)
  actorStore.bind(`${client}-session`, actor.id)
  return { actor, credential: actorStore.issueCredential(`${client}-session`) }
}

test('T-U-24.1.44 a flag from an agent\'s bash is the agent\'s; from a terminal it is the person\'s, session-level when bound', async () => {
  await recording()
  const agent = agentChat('chat-flag')
  state.calls.set(`${agent.id}|call-flag`, { ref: { session: 'ses_flag', toolCall: 'call-flag' }, parent: 'spn_call-flag' })
  const fromBash = await cli({ workspaceId: WS, caller: 'cate-agent', panelId: 'chat-flag' }, { [ENV_NAMES.TOOL_CALL_ID]: 'call-flag' }, 'From the agent')
  expect(fromBash).toStrictEqual({ code: 0, stdout: cliText('output.flagSaved'), stderr: '' })
  state.windowPanels.push({ panelId: 'terminal-person', type: 'terminal', workspaceId: WS, ownerWindowId: 1 })
  expect((await cli({ workspaceId: WS, caller: 'first-party' }, { [ENV_NAMES.PANEL_ID]: 'terminal-person' }, 'From a person')).code).toBe(0)
  const bound = boundTerminal('terminal-bound', 'bound-client')
  expect((await cli({ workspaceId: WS, caller: 'first-party' }, { [ENV_NAMES.ACTOR_TOKEN]: bound.credential, [ENV_NAMES.PANEL_ID]: 'terminal-bound' }, 'From a bound terminal')).code).toBe(0)

  const flags = (await events()).filter(event => event.kind === 'user.flag')
  expect(flags.map(flag => ({ note: flag.data.note, src: flag.src, actor: flag.actor ?? null, panel: flag.panel, toolCall: flag.ref?.toolCall ?? null, tags: flag.tags ?? [] }))).toStrictEqual([
    { note: 'From the agent', src: 'agent', actor: agent.id, panel: 'host-of-chat-flag', toolCall: 'call-flag', tags: [] },
    { note: 'From a person', src: 'user', actor: null, panel: 'terminal-person', toolCall: null, tags: [] },
    { note: 'From a bound terminal', src: 'user', actor: bound.actor.id, panel: 'terminal-bound', toolCall: null, tags: ['session-level'] },
  ])
  expect(fs.readdirSync(path.join(state.folder, 'flags'))).toHaveLength(1)
})

test('T-U-24.1.44 with capture off, a flag is refused with the off message, nothing is written, and the CLI exits 1', async () => {
  await state.writer!.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: false, folder: state.folder })
  const before = tree(userData)
  const result = await cli({ workspaceId: WS, caller: 'first-party' }, {})
  expect(result).toStrictEqual({ code: 1, stdout: '', stderr: `${BRAND.pinned.cliCommand}: ${cliText('errors.flagOff')}` })
  expect(tree(userData)).toStrictEqual(before)
})

test('T-U-24.1.44 paused (the folder gone), a flag is refused with the unavailable message; nothing is written to any folder or the state file; the CLI exits 1', async () => {
  await recording()
  expect(state.writer!.status).toBe('recording')
  await state.writer!.flush()
  const moved = path.join(root, `moved-${path.basename(userData)}`)
  fs.renameSync(state.folder, moved)
  await state.writer!.checkFolder()
  expect(state.writer!.status).toBe('paused')
  await state.writer!.flush()
  const before = { userData: tree(userData), moved: tree(moved) }
  const agent = agentChat('chat-paused')
  state.calls.set(`${agent.id}|call-paused`, { ref: { session: 'ses_paused', toolCall: 'call-paused' }, parent: 'spn_call-paused' })
  for (const [session, env] of [
    [{ workspaceId: WS, caller: 'first-party' }, {}],
    [{ workspaceId: WS, caller: 'cate-agent', panelId: 'chat-paused' }, { [ENV_NAMES.TOOL_CALL_ID]: 'call-paused' }],
  ] as const) {
    const result = await cli(session, env)
    expect(result).toStrictEqual({ code: 1, stdout: '', stderr: `${BRAND.pinned.cliCommand}: ${cliText('errors.flagUnavailable')}` })
  }
  expect(cliText('errors.flagUnavailable')).toBe("Couldn't flag this moment. The journal folder isn't available. Choose a folder in Global Settings › Advanced › Optimization capture.")
  await state.writer!.flush()
  expect(tree(userData)).toStrictEqual(before.userData)
  expect(tree(moved)).toStrictEqual(before.moved)
  expect(fs.existsSync(state.folder)).toBe(false)
})

// --- the marker (REQ-019 AC9) -------------------------------------------------------------

// A raw request, as any client could send it: with the CLI's marker, without it, or with
// the marker set by a client that is not the CLI (the same bytes: the marker proves nothing).
async function raw(session: LoopbackSession, body: unknown, { marker, actor }: { marker: boolean; actor?: string }) {
  const endpoint = await loopbackEndpoint(session)
  try {
    const response = await fetch(endpoint.api, { method: 'POST', body: JSON.stringify(body), headers: {
      Authorization: `Bearer ${LOOPBACK_TOKEN}`, 'Content-Type': 'application/json',
      ...(marker && { [BRAND.pinned.cliMarkerHeader]: 'cli' }), ...(actor && { [BRAND.pinned.actorHeader]: actor }) } })
    return { status: response.status, body: await response.json() }
  } finally { endpoint.dispose() }
}

test('T-U-24.1.24 T-I-24.1.09 the marker changes nothing in how a journal request is handled; marked requests and every journal.run are journalled', async () => {
  await recording()
  // A person's terminal (an agent's would be asked first, and journal.location needs its grant).
  state.windowPanels.push({ panelId: 'terminal-marker', type: 'terminal', workspaceId: WS, ownerWindowId: 1 })
  const terminalSession = { workspaceId: WS, caller: 'first-party' } as const
  const requests: Array<[string, unknown]> = [
    ['journal.run', { method: 'journal.run', args: { command: 'summary', folders: ['/made-up/Synthetic Journal'], filters: {} } }],
    ['journal.location', { method: 'journal.location', args: {} }],
    ['journal.flag', { method: 'journal.flag', callerPanelId: 'terminal-marker', args: { note: 'Marker check' } }],
    ['journal.flag too long', { method: 'journal.flag', args: { note: 'x'.repeat(60_001) } }],
  ]
  for (const [name, body] of requests) {
    const marked = await raw(terminalSession, body, { marker: true })
    const unmarked = await raw(terminalSession, body, { marker: false })
    expect(unmarked, name).toStrictEqual(marked)
    expect(marked.status, name).toBe(name === 'journal.flag too long' ? 400 : 200)
  }
  expect((await raw(terminalSession, requests[1][1], { marker: false })).body).toStrictEqual({ result: { folder: state.folder, journals: [{ computer: 'Synthetic Mac', folder: state.folder }] } })
  // A session with no first-party caller (an extension's server) is handled the same either way:
  // the journal methods are not its to call, with or without a forged marker.
  for (const [name, body] of requests) {
    const forged = await raw({ workspaceId: WS }, body, { marker: true })
    await expect(raw({ workspaceId: WS }, body, { marker: false }), name).resolves.toStrictEqual(forged)
    expect(JSON.stringify(forged.body), name).not.toMatch(/Synthetic Mac|allowed/)
  }
  const written = await events()
  // Both flags were saved (the handling is the same). Only the marked requests made cli.call,
  // except journal.run, which is recorded marked or not (REQ-064 AC8).
  expect(written.filter(event => event.kind === 'user.flag').map(event => event.data.note)).toStrictEqual(['Marker check', 'Marker check'])
  expect(written.filter(event => event.kind === 'cli.call').map(event => event.data.method)).toStrictEqual(['journal.run', 'journal.run', 'journal.location', 'journal.flag', 'journal.flag'])
})

// --- remote and joined (T-I-24.2.06, T-I-24.2.07; REQ-064 AC5, AC7; REQ-063 AC8) --------------

async function journalRun(session: LoopbackSession, folders: string[] = ['/made-up/Synthetic Journal']) {
  const endpoint = await loopbackEndpoint(session)
  const stdout: string[] = [], stderr: string[] = []
  try {
    const code = await run(['dev', 'journal', 'summary', ...folders, '--last', '2d'], { fetch: globalThis.fetch, env: { [ENV_NAMES.API]: endpoint.api, [ENV_NAMES.TOKEN]: LOOPBACK_TOKEN },
      stdout: text => stdout.push(text), stderr: text => stderr.push(text) })
    return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') }
  } finally { endpoint.dispose() }
}

test('T-I-24.2.06 T-I-24.2.07 an agent on a remote host is asked exactly as a local one, and its run is recorded the same', async () => {
  await recording()
  approveJournalRun.mockClear()
  agentChat('chat-local-run')
  agentChat('chat-remote-run')
  const local = await journalRun({ workspaceId: WS, caller: 'cate-agent', panelId: 'chat-local-run' })
  const remote = await journalRun({ workspaceId: WS, caller: 'cate-agent', panelId: 'chat-remote-run', runtimeId: 'ssh:synthetic-host' })
  // The named folder does not exist here: the run is refused as a usage error after approval.
  expect([local.code, remote.code]).toStrictEqual([2, 2])
  expect(approveJournalRun).toHaveBeenCalledTimes(2)
  const asked = approveJournalRun.mock.calls.map(([, , context, request, commandLine]) => {
    const { actor, panelId, callerKind, workspaceId } = context as Record<string, any>
    return { actor: actor.displayName, panelId, callerKind, workspaceId, request, commandLine }
  })
  expect(asked).toStrictEqual([
    { actor: 'Synthetic chat-local-run', panelId: 'host-of-chat-local-run', callerKind: 'agent', workspaceId: WS,
      request: { command: 'summary', folders: ['/made-up/Synthetic Journal'], filters: expect.objectContaining({ last: '2d' }) }, commandLine: ['summary', '/made-up/Synthetic Journal', '--last', '2d'] },
    { actor: 'Synthetic chat-remote-run', panelId: 'host-of-chat-remote-run', callerKind: 'agent', workspaceId: WS,
      request: { command: 'summary', folders: ['/made-up/Synthetic Journal'], filters: expect.objectContaining({ last: '2d' }) }, commandLine: ['summary', '/made-up/Synthetic Journal', '--last', '2d'] },
  ])
  const runs = (await events()).filter(event => event.kind === 'cli.call' && event.data.method === 'journal.run')
  expect(runs.map(event => ({ panel: event.panel, approval: event.data.journalRun.approval, code: event.data.code }))).toStrictEqual([
    { panel: 'host-of-chat-local-run', approval: 'allow-once', code: 'ok' },
    { panel: 'host-of-chat-remote-run', approval: 'allow-once', code: 'ok' },
  ])
})

test('T-I-24.2.06 a journal location asked through a remote runtime names the known journals, never a folder on this computer as the caller\'s', async () => {
  state.windowPanels.push({ panelId: 'terminal-location', type: 'terminal', workspaceId: WS, ownerWindowId: 1 })
  const local = await raw({ workspaceId: WS, caller: 'first-party' }, { method: 'journal.location', args: {} }, { marker: true })
  const remote = await raw({ workspaceId: WS, caller: 'first-party', runtimeId: 'ssh:synthetic-host' }, { method: 'journal.location', args: {} }, { marker: true })
  expect(local.body).toStrictEqual({ result: { folder: state.folder, journals: [{ computer: 'Synthetic Mac', folder: state.folder }] } })
  expect(remote.body).toStrictEqual({ result: { journals: [{ computer: 'Synthetic Mac', folder: state.folder }] } })
  // The CLI on that host prints the known journals and how to read them there, exit 2.
  const endpoint = await loopbackEndpoint({ workspaceId: WS, caller: 'first-party', runtimeId: 'ssh:synthetic-host' })
  const stderr: string[] = []
  try {
    const code = await run(['dev', 'journal', 'summary'], { fetch: globalThis.fetch, env: { [ENV_NAMES.API]: endpoint.api, [ENV_NAMES.TOKEN]: LOOPBACK_TOKEN }, stdout: () => {}, stderr: text => stderr.push(text) })
    expect(code).toBe(2)
  } finally { endpoint.dispose() }
  expect(stderr.join('\n')).toContain(cliText('errors.journalKnownFolder', { computer: 'Synthetic Mac', folder: state.folder }))
})

// A joined workspace's terminal runs on the server app: the joining computer gives it no
// endpoint of its own (terminal.ts, `joinedTerminal`), and the server app gives it its own,
// resolved to the server's local runtime (screenTerminalCli → ensureEndpoint). Here this
// process is the server app; the joining computer's journal is a second writer's folder.
test('T-U-24.2.32 in a joined workspace, journal.location gives the server\'s folder, and dev journal reads the server\'s journal, never the computer\'s', async () => {
  const computerData = fs.mkdtempSync(path.join(root, 'computer-data-'))
  const computerFolder = path.join(computerData, 'journal')
  fs.mkdirSync(computerFolder)
  const computer = new JournalWriter({
    userData: computerData,
    clock: { wall: () => Date.parse('2026-12-12T12:00:00.000Z'), mono: () => 0, offset: () => 0 },
    build: { build: 'test', version: '1.0', commit: 'synthetic', electron: '1.0', node: '22', pi: '1.0', os: 'synthetic', computer: 'Synthetic Laptop', role: 'computer' },
    onFailure: () => {},
  })
  await state.writer!.stop('quit')
  state.writer = new JournalWriter({
    userData,
    clock: { wall: () => Date.parse('2026-12-12T12:00:00.000Z'), mono: () => 0, offset: () => 0 },
    build: { build: 'test', version: '1.0', commit: 'synthetic', electron: '1.0', node: '22', pi: '1.0', os: 'synthetic', computer: 'Synthetic Mac', role: 'server', serverId: 'srv-synthetic' },
    onFailure: () => {},
  })
  try {
    await computer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: computerFolder })
    await computer.flush()
    await recording()
    await state.writer!.flush()
    const computerBefore = tree(computerData)
    const served = { workspaceId: WS, caller: 'first-party' } as const
    // The server's answer names its own folder as the caller's.
    const location = await raw(served, { method: 'journal.location', args: {} }, { marker: true })
    expect(location.body).toStrictEqual({ result: { folder: state.folder, journals: [{ computer: 'Synthetic Mac', folder: state.folder }] } })
    // The real CLI in that terminal, with no folder named, reads the server's journal.
    const endpoint = await loopbackEndpoint(served)
    const stdout: string[] = [], stderr: string[] = []
    try {
      const code = await run(['dev', 'journal', 'summary', '--format', 'jsonl'], { fetch: globalThis.fetch, env: { [ENV_NAMES.API]: endpoint.api, [ENV_NAMES.TOKEN]: LOOPBACK_TOKEN },
        stdout: text => stdout.push(text), stderr: text => stderr.push(text) })
      expect({ code, stderr }).toStrictEqual({ code: 0, stderr: [] })
    } finally { endpoint.dispose() }
    const summary = JSON.parse(stdout.join(''))
    expect(summary.journals).toStrictEqual([expect.objectContaining({ path: state.folder, computer: 'Synthetic Mac', server: true, runs: 1 })])
    expect(JSON.stringify(summary)).not.toContain(computerFolder)
    expect(JSON.stringify(summary)).not.toContain('Synthetic Laptop')
    await computer.flush()
    expect(tree(computerData)).toStrictEqual(computerBefore)
    // The joining computer's side: its settings name its own folder, and a request reaching it
    // through the joined server's runtime (`srv_…`) gets no folder as the caller's, only the
    // journals it knows. The CLI then exits 2 naming them, and reads nothing there.
    const serverFolder = state.folder
    state.folder = computerFolder
    const viaJoin = { ...served, runtimeId: 'srv_synthetic-server' }
    expect((await raw(viaJoin, { method: 'journal.location', args: {} }, { marker: true })).body)
      .toStrictEqual({ result: { journals: [{ computer: 'Synthetic Mac', folder: computerFolder }] } })
    const joinedEndpoint = await loopbackEndpoint(viaJoin)
    const joinedOut: string[] = [], joinedErr: string[] = []
    try {
      const code = await run(['dev', 'journal', 'summary', '--format', 'jsonl'], { fetch: globalThis.fetch, env: { [ENV_NAMES.API]: joinedEndpoint.api, [ENV_NAMES.TOKEN]: LOOPBACK_TOKEN },
        stdout: text => joinedOut.push(text), stderr: text => joinedErr.push(text) })
      expect(code).toBe(2)
    } finally { joinedEndpoint.dispose() }
    expect(joinedOut).toStrictEqual([])
    expect(joinedErr.join('\n')).toContain(cliText('errors.journalKnownFolder', { computer: 'Synthetic Mac', folder: computerFolder }))
    expect(joinedErr.join('\n')).not.toContain(serverFolder)
    await computer.flush()
    expect(tree(computerData)).toStrictEqual(computerBefore)
  } finally {
    await computer.stop('quit')
  }
})
