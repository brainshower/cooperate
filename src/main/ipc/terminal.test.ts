// Terminal IPC — terminals started, typed into, shown, moved between windows and ended through main's terminal handlers
// Test Plans: phase-2-actors-and-ownership §4.1, phase-2-actors-and-ownership §4.3, phase-2-actors-and-ownership §4.5, phase-5-multi-agent-research §4.2, always-on-server §4.2.2, always-on-server §4.2.3, always-on-server §4.5.2, always-on-server-fixes §4.6.2, cooperate-rename §4.1.7, cooperate-rename §4.2.2, remote-connection §4.5.1, settings-reorg §4.2.9, settings-reorg §4.3.8
// NO-TRACE: moving a terminal between windows, instant-exit diagnostics, scrollback and logs, the
// clipboard, the joined-workspace CLI rules (Always-On Server T-I-23.2.25 is an integration case),
// worker hosts, the agent-name-taken notice under the registry swap, the hook attribution context
// (its AUX-4.1.61 is in no plan), the E2E plain-shell switch, and actor starter attribution (the
// T-I-013 it carried resolves to no plan), the 64 KiB limit on output held during a move, a running
// terminal's size, visibility and working folder, WebGL grants, and shutdown
// have no plan case of their own here: no requirement names them.
//
// Real: the actor store and capability store (saved in a temp folder standing for the app's data
// folder), actor operations, window panels, terminal logs (in that folder), workspace config, the
// workspace terminal hub, the coding-agent run book, runtime locators and the joined-runtime check
// (installed as the app installs it). Faked: Electron (IPC, the clipboard, the data folder), the
// logger, the window registry and the runtime manager (process edges: windows, and the PTYs a
// runtime's process host starts), the workspace manager (a workspace only enters it by being
// opened), the workspace CLI endpoint (`../extensions/workspaceHostApi` starts an HTTP listener),
// the reverse API's worker-host claim (`../extensions/extensionHostReverse`: its registry is proven in
// its own tests) and the skills mirror (`../../skills/main/skillsMirror` copies skills through the
// runtime's file host).
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PANEL_TRANSFER_ACK,
  TERMINAL_ATTACH,
  TERMINAL_CLIPBOARD_READ,
  TERMINAL_CLIPBOARD_WRITE,
  TERMINAL_CREATE,
  TERMINAL_DATA,
  TERMINAL_EXIT,
  TERMINAL_KILL,
  TERMINAL_LOG_READ,
  TERMINAL_SCROLLBACK_SAVE,
  TERMINAL_GET_CWD,
  TERMINAL_RESIZE,
  TERMINAL_SET_VISIBILITY,
  TERMINAL_WRITE,
  WEBGL_RELEASE_GRANT,
  WEBGL_REQUEST_GRANT,
} from '../../shared/ipc-channels'
import { ENV_NAMES } from '../../shared/processEnvNames'
import { formatLocator } from '../../shared/runtimeLocator'
import type { CodingAgentLaunch } from '../../shared/codingAgentRuns'
import type { Actor } from '../../shared/types'
import { swappedBrandModule } from '../../test/brandSwap'
import { makeTestTemp } from '../../test/testTempFolder'

type Handler = (event: unknown, ...args: unknown[]) => unknown
interface FakePty {
  id: string
  options: Record<string, unknown>
  onData: (id: string, data: string) => void
  onExit: (id: string, code: number, reason?: 'connectionClosed') => void
}

const state = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  userData: '',
  clipboard: '',
  /** Every message main sent to a window, in order. */
  sent: [] as Array<{ windowId: number, channel: string, args: unknown[] }>,
  windowClosed: [] as Array<(windowId: number) => void>,
  warnings: [] as string[],
  /** What happened at the process edges, in order. */
  log: [] as string[],
  /** The next shells the runtime starts (an Error fails the start); otherwise `pty-<n>`. */
  next: [] as Array<{ id: string, shell?: string, shellFallback?: { requested: string, path: string } } | Error>,
  /** Each start the runtime was asked for, failed ones included. */
  starts: [] as Array<Record<string, unknown>>,
  ptys: [] as Array<{
    id: string
    options: Record<string, unknown>
    onData: (id: string, data: string) => void
    onExit: (id: string, code: number, reason?: 'connectionClosed') => void
  }>,
  writes: [] as Array<[string, string]>,
  kills: [] as string[],
  resizes: [] as Array<[string, number, number]>,
  visibility: [] as Array<[string, boolean]>,
  /** Each shell's working folder, as its runtime reports it. */
  cwds: new Map<string, string>(),
  /** A joined server's answer to showing a running terminal; absent, the runtime can't attach. */
  attach: null as null | ((
    request: { panelId: string },
    onData: (id: string, data: string) => void,
    onExit: (id: string, code: number, reason?: 'connectionClosed') => void,
  ) => Promise<{ id: string, replay: string } | null>),
  endpoint: null as null | { port: number, token: string },
  endpointAsked: [] as string[],
  workspaces: new Map<string, { rootPath: string, connection?: { kind: 'server', serverId: string } }>(),
  claims: [] as Array<[string, string, unknown]>,
  claimFails: null as null | Error,
  skillSyncs: [] as Array<[string, string]>,
  skillSyncFails: false,
}))

vi.mock(import('electron'), () => ({
  app: { getPath: () => state.userData },
  ipcMain: { handle: (channel: string, handler: Handler) => { state.handlers.set(channel, handler) } },
  clipboard: {
    writeText: (text: string) => { state.clipboard = text },
    readText: () => state.clipboard,
  },
}) as unknown as typeof import('electron'))
vi.mock(import('../logger'), () => ({
  default: {
    warn: (...args: unknown[]) => { state.warnings.push(args.map(String).join(' ')) },
    info: () => {},
    error: () => {},
    debug: () => {},
  },
}) as unknown as typeof import('../logger'))
vi.mock(import('../windowRegistry'), () => ({
  sendToWindow: (windowId: number, channel: string, ...args: unknown[]) => {
    state.sent.push({ windowId, channel, args })
    return true
  },
  windowFromEvent: (event: { senderWindow?: { id: number } }) => event?.senderWindow ?? null,
  onWindowClosed: (listener: (windowId: number) => void) => { state.windowClosed.push(listener); return () => {} },
  getWindowType: () => 'main',
  getWindow: (id: number) => ({ id, isDestroyed: () => false }),
  broadcastToAll: () => {},
  focusWindow: () => {},
}) as unknown as typeof import('../windowRegistry'))
vi.mock(import('../runtime/runtimeManager'), () => {
  const runtime = {
    validatePathStrict: async (p: string) => p,
    process: {
      create: async (options: Record<string, unknown>, onData: FakePty['onData'], onExit: FakePty['onExit']) => {
        state.log.push('start')
        state.starts.push(options)
        const next = state.next.shift() ?? { id: `pty-${state.starts.length}` }
        if (next instanceof Error) throw next
        state.ptys.push({ id: next.id, options, onData, onExit })
        return { id: next.id, pid: 1, shell: next.shell ?? '/bin/sh', ...(next.shellFallback ? { shellFallback: next.shellFallback } : {}) }
      },
      write: (id: string, data: string) => { state.writes.push([id, data]) },
      kill: (id: string) => { state.kills.push(id) },
      resize: (id: string, cols: number, rows: number) => { state.resizes.push([id, cols, rows]) },
      setVisibility: (id: string, visible: boolean) => { state.visibility.push([id, visible]) },
      getCwd: async (id: string) => state.cwds.get(id) ?? null,
      get attach() { return state.attach ?? undefined },
    },
  }
  return { runtimes: { resolve: () => runtime, isConnected: () => false, disposeAll: async () => {} } } as unknown as typeof import('../runtime/runtimeManager')
})
vi.mock(import('../workspaceManager'), () => ({
  getWorkspaceInfo: (id: string) => state.workspaces.get(id),
  workspaceUsingRoot: () => undefined,
}) as unknown as typeof import('../workspaceManager'))
vi.mock(import('../extensions/workspaceHostApi'), () => ({
  workspaceCateApi: {
    ensureEndpoint: async (workspaceId: string) => { state.endpointAsked.push(workspaceId); return state.endpoint },
  },
}) as unknown as typeof import('../extensions/workspaceHostApi'))
vi.mock(import('../extensions/extensionHostReverse'), () => ({
  claimWorkerHost: (workspaceId: string, panelId: string, parent: unknown) => {
    state.log.push('claim')
    if (state.claimFails) throw state.claimFails
    state.claims.push([workspaceId, panelId, parent])
  },
}) as unknown as typeof import('../extensions/extensionHostReverse'))
vi.mock(import('../../skills/main/skillsMirror'), () => ({
  syncWorkspaceSkills: async (base: string, checkout: string) => {
    if (state.skillSyncFails) throw new Error('mirror unavailable')
    state.skillSyncs.push([base, checkout])
  },
}) as unknown as typeof import('../../skills/main/skillsMirror'))

const JOINED = 'srv_home'
const joinedPath = (folder: string): string => formatLocator({ runtimeId: JOINED, path: folder })
const fromWindow = (id: number) => ({ senderWindow: { id }, sender: { mainFrame: 'main' }, senderFrame: 'main' })
const codexLaunch = (runId: string, prompt = 'Work'): CodingAgentLaunch => ({ runId, agentId: 'codex', ownerPanelId: 'supervisor-1', prompt }) as CodingAgentLaunch

let terminal: typeof import('./terminal')
let store: typeof import('../actorStore').actorStore
let capabilities: typeof import('../actorCapabilityStore').actorCapabilityStore
let human: Actor

/** A fresh app: its own actor and capability stores, terminal records and handlers. */
async function startApp(options: { person?: boolean } = {}): Promise<void> {
  vi.resetModules()
  state.handlers.clear()
  state.windowClosed.length = 0
  terminal = await import('./terminal')
  store = (await import('../actorStore')).actorStore
  capabilities = (await import('../actorCapabilityStore')).actorCapabilityStore
  const { installJoinedRuntimeCheck } = await import('../serve/joinedRuntimes')
  installJoinedRuntimeCheck(() => false, (runtimeId) => runtimeId === JOINED)
  terminal.registerHandlers()
  if (options.person !== false) human = store.initializeProcess('ana')
}

const call = async (channel: string, event: unknown, ...args: unknown[]) => await state.handlers.get(channel)!(event, ...args)

/** Start a terminal through TERMINAL_CREATE from window `windowId`; the shell the runtime started. */
async function open(options: Record<string, unknown> = {}, windowId = 1): Promise<FakePty> {
  await call(TERMINAL_CREATE, fromWindow(windowId), { cols: 80, rows: 24, ...options })
  return state.ptys.at(-1)!
}

/** The terminal output main sent to windows. */
const dataSent = (ptyId?: string) => state.sent
  .filter((sent) => sent.channel === TERMINAL_DATA && (ptyId === undefined || sent.args[0] === ptyId))
  .map((sent) => ({ windowId: sent.windowId, data: sent.args[1] }))
const exitsSent = (ptyId: string) => state.sent
  .filter((sent) => sent.channel === TERMINAL_EXIT && sent.args[0] === ptyId)
  .map((sent) => ({ windowId: sent.windowId, args: sent.args.slice(1) }))

beforeEach(async () => {
  // The stores save, and terminal output is batched, on timers: held here, advanced by each test.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  state.userData = fs.realpathSync(makeTestTemp('terminal-'))
  state.clipboard = ''
  state.sent.length = 0
  state.warnings.length = 0
  state.log.length = 0
  state.next.length = 0
  state.starts.length = 0
  state.ptys.length = 0
  state.writes.length = 0
  state.kills.length = 0
  state.resizes.length = 0
  state.visibility.length = 0
  state.cwds.clear()
  state.attach = null
  state.endpoint = null
  state.endpointAsked.length = 0
  state.workspaces.clear()
  state.claims.length = 0
  state.claimFails = null
  state.skillSyncs.length = 0
  state.skillSyncFails = false
  await startApp()
})

// A store write already on its way when a test ends lands in that test's folder, not the next
// one's: the folders are removed once the file is done.
const folders: string[] = []
afterEach(() => {
  terminal.killAllTerminals()
  store.flushSync()
  vi.useRealTimers()
  folders.push(state.userData)
})
afterAll(() => {
  for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true })
})

describe('moving a terminal to another window', () => {
  it('a cross-window drop holds its output until the target acknowledges, then sends it there', async () => {
    const pty = await open({}, 100)

    terminal.handleCrossWindowDropTerminalTransfer(pty.id, 200)
    pty.onData(pty.id, 'held')
    await vi.advanceTimersByTimeAsync(16)
    expect(dataSent(pty.id), 'held while the move is in flight').toStrictEqual([])
    await call(PANEL_TRANSFER_ACK, {}, pty.id)
    pty.onData(pty.id, 'after')
    await vi.advanceTimersByTimeAsync(16)

    expect(dataSent(pty.id)).toStrictEqual([{ windowId: 200, data: 'held' }, { windowId: 200, data: 'after' }])
    expect(terminal.getTerminalOwner(pty.id)).toBe(200)
  })

  it('an acknowledgement with no move begun changes nothing: output keeps going to its window', async () => {
    const pty = await open({}, 100)

    await call(PANEL_TRANSFER_ACK, {}, pty.id)
    pty.onData(pty.id, 'still here')
    await vi.advanceTimersByTimeAsync(16)

    expect(dataSent(pty.id)).toStrictEqual([{ windowId: 100, data: 'still here' }])
  })

  it('a detach given its target window later completes to that window when no acknowledgement comes', async () => {
    const pty = await open({}, 100)
    terminal.beginTerminalBuffering(pty.id)
    pty.onData(pty.id, 'held')
    await vi.advanceTimersByTimeAsync(3000)

    terminal.setTerminalTransferTarget(pty.id, 200)
    // The detach's own 5 s fallback would have handed the output back to window 100 here.
    await vi.advanceTimersByTimeAsync(2500)
    expect(dataSent(pty.id), 'the detach fallback no longer runs').toStrictEqual([])
    await vi.advanceTimersByTimeAsync(2500)

    expect(dataSent(pty.id)).toStrictEqual([{ windowId: 200, data: 'held' }])
    expect(terminal.getTerminalOwner(pty.id)).toBe(200)
  })

  it('a detach that never gets a target ignores a stray acknowledgement and hands the output back after 5 s', async () => {
    const pty = await open({}, 100)
    terminal.beginTerminalBuffering(pty.id)
    pty.onData(pty.id, 'held')

    await call(PANEL_TRANSFER_ACK, {}, pty.id)
    await vi.advanceTimersByTimeAsync(4999)
    expect(dataSent(pty.id), 'still held').toStrictEqual([])
    await vi.advanceTimersByTimeAsync(1)

    expect(dataSent(pty.id)).toStrictEqual([{ windowId: 100, data: 'held' }])
    expect(terminal.getTerminalOwner(pty.id)).toBe(100)
  })

  it('an aborted move hands the held output back to its window at once', async () => {
    const pty = await open({}, 100)
    terminal.beginTerminalBuffering(pty.id)
    pty.onData(pty.id, 'held')

    terminal.abortTerminalTransfer(pty.id)
    pty.onData(pty.id, 'after')
    await vi.advanceTimersByTimeAsync(16)

    expect(dataSent(pty.id)).toStrictEqual([{ windowId: 100, data: 'held' }, { windowId: 100, data: 'after' }])
  })

  it('when the source window closes mid-move, the terminal and its held output go to the target', async () => {
    const pty = await open({}, 100)
    terminal.beginTerminalTransfer(pty.id, 200)
    pty.onData(pty.id, 'held')

    for (const closed of state.windowClosed) closed(100)

    expect(dataSent(pty.id)).toStrictEqual([{ windowId: 200, data: 'held' }])
    expect(terminal.getTerminalOwner(pty.id)).toBe(200)
  })

  it('when the target window closes mid-move, the held output goes back to the source', async () => {
    const pty = await open({}, 100)
    terminal.beginTerminalTransfer(pty.id, 200)
    pty.onData(pty.id, 'held')

    for (const closed of state.windowClosed) closed(200)
    await call(PANEL_TRANSFER_ACK, {}, pty.id)

    expect(dataSent(pty.id)).toStrictEqual([{ windowId: 100, data: 'held' }])
    expect(terminal.getTerminalOwner(pty.id)).toBe(100)
  })

  it('when the source window closes before a detach has a target, the held output is dropped with it', async () => {
    const pty = await open({}, 100)
    terminal.beginTerminalBuffering(pty.id)
    pty.onData(pty.id, 'held')

    for (const closed of state.windowClosed) closed(100)
    await vi.advanceTimersByTimeAsync(5000)

    expect(dataSent(pty.id)).toStrictEqual([])
  })
})

describe('the output held during a move is limited to 64 KiB', () => {
  it('drops the oldest output once more than 64 KiB is held, and sends the rest in order', async () => {
    const pty = await open({}, 100)
    terminal.beginTerminalTransfer(pty.id, 200)
    const [first, second, third] = ['a', 'b', 'c'].map((letter) => letter.repeat(30 * 1024))

    pty.onData(pty.id, first)
    pty.onData(pty.id, second)
    pty.onData(pty.id, third)
    await call(PANEL_TRANSFER_ACK, {}, pty.id)

    expect(dataSent(pty.id)).toStrictEqual([{ windowId: 200, data: second }, { windowId: 200, data: third }])
  })

  it('keeps all of exactly 64 KiB', async () => {
    const pty = await open({}, 100)
    terminal.beginTerminalTransfer(pty.id, 200)
    const [first, second] = ['a', 'b'].map((letter) => letter.repeat(32 * 1024))

    pty.onData(pty.id, first)
    pty.onData(pty.id, second)
    await call(PANEL_TRANSFER_ACK, {}, pty.id)

    expect(dataSent(pty.id)).toStrictEqual([{ windowId: 200, data: first }, { windowId: 200, data: second }])
  })

  it('counts the held output in bytes, not characters', async () => {
    const pty = await open({}, 100)
    terminal.beginTerminalTransfer(pty.id, 200)
    // 20 Ki characters of two bytes each: 40 KiB a chunk, 80 KiB together.
    const [first, second] = ['é', 'è'].map((letter) => letter.repeat(20 * 1024))

    pty.onData(pty.id, first)
    pty.onData(pty.id, second)
    await call(PANEL_TRANSFER_ACK, {}, pty.id)

    expect(dataSent(pty.id)).toStrictEqual([{ windowId: 200, data: second }])
  })

  it('keeps a single chunk larger than 64 KiB whole', async () => {
    const pty = await open({}, 100)
    terminal.beginTerminalTransfer(pty.id, 200)
    const large = 'x'.repeat(100 * 1024)

    pty.onData(pty.id, large)
    await call(PANEL_TRANSFER_ACK, {}, pty.id)

    expect(dataSent(pty.id)).toStrictEqual([{ windowId: 200, data: large }])
  })
})

describe('instant-exit diagnostics (#401)', () => {
  it('warns, naming the shell, when a fresh terminal exits 0 within a second with no output', async () => {
    state.next.push({ id: 'pty-x', shell: '/bin/zsh' })
    const pty = await open()

    pty.onExit(pty.id, 0)

    expect(state.warnings).toStrictEqual([expect.stringMatching(/pty-x .*\/bin\/zsh/)])
  })

  it('does not warn when the shell printed output before exiting 0', async () => {
    const pty = await open()
    pty.onData(pty.id, 'prompt$ ')

    pty.onExit(pty.id, 0)

    expect(state.warnings).toStrictEqual([])
  })

  it('does not warn for a non-zero exit code', async () => {
    const pty = await open()

    pty.onExit(pty.id, 1)

    expect(state.warnings).toStrictEqual([])
  })

  it('does not warn when the shell ran for a second before exiting 0', async () => {
    const pty = await open()
    await vi.advanceTimersByTimeAsync(1000)

    pty.onExit(pty.id, 0)

    expect(state.warnings).toStrictEqual([])
  })
})

describe('scrollback and logs', () => {
  it('saves a terminal\'s scrollback and reads it back, making the log folder when needed', async () => {
    await call(TERMINAL_SCROLLBACK_SAVE, {}, 'pty-scrollback', 'line one\nline two\n\x1b[31mred\x1b[0m\n')

    await expect(call(TERMINAL_LOG_READ, {}, 'pty-scrollback')).resolves.toBe('line one\nline two\n\x1b[31mred\x1b[0m\n')
  })

  it('reads null for a terminal with no scrollback and no log', async () => {
    await expect(call(TERMINAL_LOG_READ, {}, 'pty-never-saved')).resolves.toBeNull()
  })

  it('reads a running terminal\'s log when no scrollback was saved', async () => {
    const pty = await open({ cwd: '/repo' })
    pty.onData(pty.id, 'from here')

    await expect(call(TERMINAL_LOG_READ, {}, pty.id)).resolves.toBe('from here')
  })

  it.for(['../escape', 'a/b', 'a\\b', '.', '..', ''])('refuses the unsafe terminal id %j: nothing saved, nothing read', async (id) => {
    await call(TERMINAL_SCROLLBACK_SAVE, {}, id, 'content')

    await expect(call(TERMINAL_LOG_READ, {}, id)).resolves.toBeNull()
    expect(fs.existsSync(path.join(state.userData, 'TerminalLogs')), 'no log folder was made').toBe(false)
  })
})

// Always-On Server (Q-13, GAP-032): a joined workspace's terminal output is the server's: none of
// it goes in this computer's TerminalLogs/, from any window.
describe('logs of a terminal in a workspace joined to a server app', () => {
  it('writes a joined terminal\'s output to no log here; a local terminal\'s is logged', async () => {
    const joined = await open({ cwd: joinedPath('/srv/project') })
    const local = await open({ cwd: '/repo' })

    joined.onData(joined.id, 'from the server')
    local.onData(local.id, 'from here')
    terminal.flushAllLoggers()

    expect(fs.readdirSync(path.join(state.userData, 'TerminalLogs'))).toStrictEqual([`${local.id}.log`])
  })

  it('saves nothing here for a joined panel, and reads nothing back; a local panel\'s round-trips', async () => {
    const { setWindowPanels } = await import('../windowPanels')
    state.workspaces.set('ws-joined', { rootPath: joinedPath('/srv/project'), connection: { kind: 'server', serverId: 'srv-id' } })
    state.workspaces.set('ws-1', { rootPath: '/repo' })
    setWindowPanels(1, [
      { panelId: 'panel-joined', type: 'terminal', title: 'Joined', workspaceId: 'ws-joined' },
      { panelId: 'panel-local', type: 'terminal', title: 'Local', workspaceId: 'ws-1' },
    ])
    const logDir = path.join(state.userData, 'TerminalLogs')
    fs.mkdirSync(logDir)
    fs.writeFileSync(path.join(logDir, 'panel-joined.scrollback'), 'left from before')

    await call(TERMINAL_SCROLLBACK_SAVE, {}, 'panel-joined', 'server output')
    await call(TERMINAL_SCROLLBACK_SAVE, {}, 'panel-local', 'local output')

    expect(fs.readFileSync(path.join(logDir, 'panel-joined.scrollback'), 'utf-8')).toBe('left from before')
    await expect(call(TERMINAL_LOG_READ, {}, 'panel-joined')).resolves.toBeNull()
    await expect(call(TERMINAL_LOG_READ, {}, 'panel-local')).resolves.toBe('local output')
  })
})

describe('the terminal clipboard', () => {
  it('writes the text a terminal copied to the system clipboard, and reads it back for a window\'s main frame', async () => {
    await call(TERMINAL_CLIPBOARD_WRITE, {}, 'copied from remote tmux')

    await expect(call(TERMINAL_CLIPBOARD_READ, fromWindow(1))).resolves.toBe('copied from remote tmux')
  })

  it('ignores a clipboard write that is not text', async () => {
    state.clipboard = 'kept'

    await call(TERMINAL_CLIPBOARD_WRITE, {}, { text: 'not a string' })

    expect(state.clipboard).toBe('kept')
  })

  it.for([
    { name: 'no window sent it', event: { sender: { mainFrame: 'main' }, senderFrame: 'main' } },
    { name: 'a subframe sent it', event: { ...fromWindow(1), senderFrame: 'iframe' } },
  ])('reads an empty clipboard when $name', async ({ event }) => {
    state.clipboard = 'secret'

    await expect(call(TERMINAL_CLIPBOARD_READ, event)).resolves.toBe('')
  })
})

describe('who a terminal starts as (the spawn gate)', () => {
  // Requirement: REQ-034: When the person opens a canvas terminal, the terminal open shall check spawn on the person's own actor.
  it('AUX-2.3.13 resolves the human process actor for a canvas terminal open', async () => {
    capabilities.revokeCapability(human.id, 'spawn')
    await expect(open({ callerActorId: 'human:process' }), 'the person\'s capabilities are the ones asked').rejects.toMatchObject({ code: 'capability-missing' })
    capabilities.grantCapability(human.id, 'spawn')

    await open({ callerActorId: 'human:process' })

    expect(state.starts).toHaveLength(1)
  })

  it('refuses a terminal while this app has no person, before starting a process', async () => {
    await startApp({ person: false })

    await expect(open()).rejects.toMatchObject({ code: 'no-actor-binding' })
    expect(state.starts).toStrictEqual([])
  })

  // Covers: T-U-23.2.09
  // Requirement: REQ-008: When a terminal panel made by another app's person (another `human:` creator) starts, the terminal shall start as this app's person.
  it('a terminal saved with another app\'s human creator starts as this app\'s human', async () => {
    capabilities.revokeCapability(human.id, 'spawn')
    await expect(open({ callerActorId: 'human:minted-by-another-app' }), 'the person\'s capabilities are the ones asked').rejects.toMatchObject({ code: 'capability-missing' })
    capabilities.grantCapability(human.id, 'spawn')

    await open({ callerActorId: 'human:minted-by-another-app' })

    expect(state.starts).toHaveLength(1)
  })

  // Covers: T-U-2.3.11
  // Requirement: REQ-034: When an actor without spawn opens a terminal, the terminal open shall be rejected with capability-missing.
  it('AUX-2.3.14 rejects a terminal open by an agent without spawn before creating a process', async () => {
    const caller = store.registerTerminalAgent('codex', 'caller-session', 'Caller')

    await expect(open({ callerActorId: caller.id })).rejects.toMatchObject({ code: 'capability-missing' })
    expect(state.starts).toStrictEqual([])
  })

  it('a native agent without spawn may open an ordinary terminal but not start an agent in one', async () => {
    const child = store.registerPi('ws', 'child', 'Researcher')

    await open({ callerActorId: child.id })
    expect(state.starts).toHaveLength(1)
    await expect(open({ callerActorId: child.id, spawnedAgent: true })).rejects.toMatchObject({ code: 'capability-missing' })
    expect(state.starts).toHaveLength(1)
  })

  // Requirement: REQ-034: When a caller without terminate on a terminal's bound agent closes that terminal, the close shall be rejected with capability-missing.
  it('AUX-2.3.28 rejects a bound terminal close before killing its process', async () => {
    state.workspaces.set('ws-1', { rootPath: path.join(state.userData, 'repo') })
    const pty = await open({ workspaceId: 'ws-1', codingAgentLaunch: codexLaunch('run-1') })
    const caller = store.registerTerminalAgent('codex', 'caller-session', 'Caller')

    await expect(call(TERMINAL_KILL, {}, pty.id, caller.id)).rejects.toMatchObject({ code: 'capability-missing' })
    expect(state.kills, 'still running').toStrictEqual([])
    await call(TERMINAL_KILL, {}, pty.id)
    expect(state.kills, 'the person may close it').toStrictEqual([pty.id])
  })
})

// Requirement: REQ-008: When a terminal in a workspace joined to a server app is restored with an agent of the server's as its creator, the terminal shall start as this screen's person; an unknown agent creator shall still be refused for a local terminal and for a joined one that starts an agent.
describe('T-U-23.3.35 a restored terminal whose creator is an agent this computer doesn\'t know', () => {
  it('starts a joined terminal as this screen\'s person', async () => {
    await open({ cwd: joinedPath('/srv/project'), callerActorId: 'cate-agent:server-agent:cate-direct:chat' })

    expect(state.starts).toHaveLength(1)
  })

  it.for([
    { name: 'a local terminal', options: { cwd: '/repo' } },
    { name: 'a joined terminal that starts a spawned agent', options: { cwd: joinedPath('/srv/project'), spawnedAgent: true } },
    { name: 'a joined terminal that launches a coding agent', options: { cwd: joinedPath('/srv/project'), codingAgentLaunch: codexLaunch('run-j') } },
  ])('refuses $name', async ({ options }) => {
    await expect(open({ ...options, callerActorId: 'cate-agent:unknown' })).rejects.toMatchObject({ code: 'no-actor-binding' })
    expect(state.starts).toStrictEqual([])
  })
})

// The CLI env a terminal gets: COOPERATE_API/TOKEN, its CLI session and that session's actor
// credential, only for a terminal of a workspace whose CLI endpoint is up (fail closed otherwise).
describe('the CLI env a new terminal gets', () => {
  it('gets the endpoint, token, a CLI session and that session\'s credential when the workspace endpoint is up', async () => {
    state.endpoint = { port: 9876, token: 'tok-abc' }

    const pty = await open({ workspaceId: 'ws-1' })

    const env = pty.options.env as Record<string, string>
    expect(state.endpointAsked).toStrictEqual(['ws-1'])
    expect(env).toStrictEqual({
      [ENV_NAMES.API]: 'http://127.0.0.1:9876',
      [ENV_NAMES.TOKEN]: 'tok-abc',
      [ENV_NAMES.ACTOR_TOKEN]: expect.any(String),
      [ENV_NAMES.CLI_SESSION_ID]: expect.any(String),
    })
    expect(store.sessionForCredential(env[ENV_NAMES.ACTOR_TOKEN])).toBe(env[ENV_NAMES.CLI_SESSION_ID])
  })

  it.for([
    { name: 'its panel id', options: { panelId: 'panel-123' }, extra: { [ENV_NAMES.PANEL_ID]: 'panel-123' } },
    { name: 'its placement group', options: { placementGroupId: 'group-1' }, extra: { [ENV_NAMES.PLACEMENT_GROUP]: 'group-1' } },
  ])('carries $name', async ({ options, extra }) => {
    state.endpoint = { port: 9876, token: 'tok-abc' }

    const pty = await open({ workspaceId: 'ws-1', ...options })

    expect(pty.options.env).toStrictEqual({
      [ENV_NAMES.API]: 'http://127.0.0.1:9876',
      [ENV_NAMES.TOKEN]: 'tok-abc',
      [ENV_NAMES.ACTOR_TOKEN]: expect.any(String),
      [ENV_NAMES.CLI_SESSION_ID]: expect.any(String),
      ...extra,
    })
  })

  // Requirement: REQ-007: When a new terminal is started under a registry swap, its env shall carry the variable names built from the configured prefix and none with the old prefix.
  it('T-U-20.1.15 a new terminal is handed the env names built from the configured prefix', async () => {
    state.endpoint = { port: 9876, token: 'tok-abc' }
    vi.doMock(import('../../shared/brand'), () => swappedBrandModule() as unknown as typeof import('../../shared/brand'))
    try {
      await startApp()

      const pty = await open({ workspaceId: 'ws-1', panelId: 'panel-123', placementGroupId: 'group-1' })

      expect(pty.options.env).toStrictEqual({
        ZZ_API: 'http://127.0.0.1:9876',
        ZZ_TOKEN: 'tok-abc',
        ZZ_ACTOR_TOKEN: expect.any(String),
        ZZ_CLI_SESSION_ID: expect.any(String),
        ZZ_PANEL_ID: 'panel-123',
        ZZ_PLACEMENT_GROUP: 'group-1',
      })
    } finally {
      vi.doUnmock('../../shared/brand')
    }
  })

  it('gets no CLI, and no endpoint is asked for, with no workspace', async () => {
    state.endpoint = { port: 9876, token: 'tok-abc' }

    const pty = await open()

    expect(state.endpointAsked).toStrictEqual([])
    expect(pty.options.env).toBeUndefined()
  })

  it('gets no CLI when the workspace endpoint is off', async () => {
    const pty = await open({ workspaceId: 'ws-1' })

    expect(state.endpointAsked).toStrictEqual(['ws-1'])
    expect(pty.options.env).toBeUndefined()
  })

  // Requirement: REQ-028: When a terminal starts in one of a workspace's worktrees, the terminal shall get its parent workspace's terminal-agent settings and folder.
  it('T-I-091 a terminal in a worktree gets the base workspace\'s hook settings and folder, after its skills are mirrored', async () => {
    const base = path.join(state.userData, 'base')
    const checkout = path.join(state.userData, 'worktree')
    fs.mkdirSync(base)
    const { saveWorkspaceConfig } = await import('../workspaceConfigStore')
    await saveWorkspaceConfig(base, { version: 1, terminalAgents: { status: { codex: 'off' } } })
    state.workspaces.set('ws-1', { rootPath: base })

    const pty = await open({ cwd: checkout, workspaceId: 'ws-1' })

    expect(state.skillSyncs).toStrictEqual([[base, checkout]])
    expect(pty.options).toMatchObject({ cwd: checkout, scopeId: 'ws-1', workspaceBaseCwd: base, agentHookConfig: { codex: 'off' } })
  })

  it('a worktree terminal still starts when mirroring its skills fails', async () => {
    const base = path.join(state.userData, 'base')
    fs.mkdirSync(base)
    state.workspaces.set('ws-1', { rootPath: base })
    state.skillSyncFails = true

    const pty = await open({ cwd: path.join(state.userData, 'worktree'), workspaceId: 'ws-1' })

    expect(pty.options.workspaceBaseCwd).toBe(base)
    expect(state.warnings).toStrictEqual([expect.stringContaining('worktree skill sync failed')])
  })
})

// Always-On Server T-I-23.2.25 (REQ-026 AC5, GAP-032): a terminal of a workspace joined to a
// server app runs on the server, under the server's rules. The attack case: terminal agents are
// on here (an endpoint is ready); the shell on the server gets nothing that reaches this app.
describe('a terminal of a workspace joined to a server app gets no CLI from this computer', () => {
  beforeEach(() => { state.endpoint = { port: 9876, token: 'tok-here' } })

  it('a joined shell gets no endpoint, token, session or agent credential of this computer', async () => {
    const pty = await open({ cwd: joinedPath('/srv/project'), workspaceId: 'ws-joined', panelId: 'panel-1' })

    expect(state.endpointAsked).toStrictEqual([])
    expect(pty.options.env).toBeUndefined()
  })

  it('joined by its connection record alone (no cwd): still none', async () => {
    state.workspaces.set('ws-joined', { rootPath: joinedPath('/srv/project'), connection: { kind: 'server', serverId: 'srv-id' } })

    const pty = await open({ workspaceId: 'ws-joined' })

    expect(state.endpointAsked).toStrictEqual([])
    expect(pty.options.env).toBeUndefined()
  })

  it('a coding agent started in a joined workspace is handed to the server and registered as none of this computer\'s agents', async () => {
    const pty = await open({ cwd: joinedPath('/srv/project'), workspaceId: 'ws-joined', codingAgentLaunch: codexLaunch('run-j') })

    expect(pty.options.codingAgentId).toBe('codex')
    expect(store.listActiveActors().map((actor) => actor.id)).toStrictEqual([human.id])
  })

  it('closing a joined terminal asks none of this computer\'s capabilities; the server decides', async () => {
    const pty = await open({ cwd: joinedPath('/srv/project'), workspaceId: 'ws-joined' })
    const caller = store.registerTerminalAgent('codex', 'caller-session', 'Caller')

    await call(TERMINAL_KILL, {}, pty.id, caller.id)

    expect(state.kills).toStrictEqual([pty.id])
  })

  it('a local workspace\'s terminal still gets this computer\'s CLI', async () => {
    const pty = await open({ cwd: '/repo', workspaceId: 'ws-1' })

    expect(state.endpointAsked).toStrictEqual(['ws-1'])
    expect((pty.options.env as Record<string, string>)[ENV_NAMES.API]).toBe('http://127.0.0.1:9876')
  })
})

// Always-On Server T-I-23.2.25 (REQ-026 AC5, GAP-032): the server app's side. A terminal a joined
// screen starts in one of this app's workspaces gets this app's own CLI under this app's
// terminal-agents setting and capabilities; with them off it gets none. A coding agent it starts
// is one of this app's agents, so a worker wait finds it bound here; ending one asks this app's
// capabilities.
describe('the CLI this app gives a terminal a joined screen starts', () => {
  beforeEach(() => { state.endpoint = { port: 5555, token: 'server-token' } })

  it('terminal agents on: the endpoint, token, a session with its credential, and the panel; the credential ends with the shell', async () => {
    const cli = await terminal.screenTerminalCli({ workspaceId: 'ws-server', panelId: 'panel-s' })
    const session = cli!.env[ENV_NAMES.CLI_SESSION_ID]
    const credential = cli!.env[ENV_NAMES.ACTOR_TOKEN]
    expect(cli!.env).toStrictEqual({
      [ENV_NAMES.API]: 'http://127.0.0.1:5555', [ENV_NAMES.TOKEN]: 'server-token',
      [ENV_NAMES.CLI_SESSION_ID]: session, [ENV_NAMES.ACTOR_TOKEN]: credential, [ENV_NAMES.PANEL_ID]: 'panel-s',
    })
    expect(store.sessionForCredential(credential)).toBe(session)

    cli!.started('pty-screen-cli')
    cli!.ended('pty-screen-cli')

    expect(store.sessionForCredential(credential)).toBeUndefined()
  })

  it('terminal agents off: a plain shell gets nothing, issued or registered', async () => {
    state.endpoint = null

    await expect(terminal.screenTerminalCli({ workspaceId: 'ws-server', panelId: 'panel-s' })).resolves.toBeNull()
    expect(store.listActiveActors().map((actor) => actor.id)).toStrictEqual([human.id])
  })

  it('terminal agents off (GAP-048): a coding agent the screen starts is still this app\'s agent, bound, with no CLI env; its session ends with the shell', async () => {
    state.endpoint = null
    const cli = await terminal.screenTerminalCli({ workspaceId: 'ws-server', panelId: 'panel-off', codingAgentId: 'codex' })
    expect(cli!.env).toStrictEqual({})

    cli!.started('pty-off')
    const worker = await terminal.waitForTerminalWorker('ws-server', 'panel-off')
    expect(worker).toMatchObject({ terminalId: 'pty-off', actor: { id: `agent:codex:${worker.sessionKey}`, startedBy: { kind: 'actor', actorId: human.id } } })
    cli!.ended('pty-off')

    expect(store.actorForSession(worker.sessionKey)).toBeUndefined()
    expect(store.getActor(worker.actor.id)?.endedAt).toStrictEqual(expect.any(String))
  })

  it('refuses a coding agent when the person may not start agents, registering nothing', async () => {
    capabilities.revokeCapability(human.id, 'spawn')

    await expect(terminal.screenTerminalCli({ workspaceId: 'ws-server', panelId: 'panel-s', codingAgentId: 'codex' })).rejects.toMatchObject({ code: 'capability-missing' })
    expect(store.listActiveActors().map((actor) => actor.id)).toStrictEqual([human.id])
  })

  it('a coding agent the screen starts is this app\'s agent, started by this app\'s person; a worker wait for its panel finds it bound', async () => {
    const cli = await terminal.screenTerminalCli({ workspaceId: 'ws-server', panelId: 'panel-agent', codingAgentId: 'codex' })
    const session = cli!.env[ENV_NAMES.CLI_SESSION_ID]

    cli!.started('pty-agent')

    await expect(terminal.waitForTerminalWorker('ws-server', 'panel-agent')).resolves.toMatchObject({
      terminalId: 'pty-agent', sessionKey: session,
      actor: { id: `agent:codex:${session}`, host: 'terminal', workspaceId: 'ws-server', startedBy: { kind: 'actor', actorId: human.id } },
    })
  })

  it('an agent id this app doesn\'t know is no agent: a plain shell\'s CLI', async () => {
    const cli = await terminal.screenTerminalCli({ workspaceId: 'ws-server', codingAgentId: 'rm -rf' })

    expect(cli!.env[ENV_NAMES.API]).toBe('http://127.0.0.1:5555')
    expect(store.listActiveActors().map((actor) => actor.id)).toStrictEqual([human.id])
  })

  it('ending it asks this app\'s capabilities when an agent is bound to it', async () => {
    const cli = await terminal.screenTerminalCli({ workspaceId: 'ws-server', panelId: 'panel-end', codingAgentId: 'codex' })
    cli!.started('pty-end')
    const other = store.registerTerminalAgent('claude-code', 'other-session', 'Other')

    expect(() => terminal.requireTerminalEnd('pty-end', other.id)).toThrow(expect.objectContaining({ code: 'capability-missing' }))
    expect(() => terminal.requireTerminalEnd('pty-end', 'agent:nobody')).toThrow(expect.objectContaining({ code: 'no-actor-binding' }))
    expect(() => terminal.requireTerminalEnd('pty-end')).not.toThrow()
  })
})

describe('coding agents and named agents in terminals', () => {
  beforeEach(() => {
    state.endpoint = { port: 9876, token: 'tok-abc' }
    state.next.push({ id: 'pty-worker', shell: 'codex' })
  })
  const sessionOf = (pty: FakePty) => (pty.options.env as Record<string, string>)[ENV_NAMES.CLI_SESSION_ID]

  // Requirement: REQ-007: When the app launches a coding agent in a terminal, the app shall bind the agent's actor on that terminal's CLI session before the process starts.
  it('T-U-2.1.17 binds a terminal-launched agent on its COOPERATE_CLI_SESSION_ID', async () => {
    const pty = await open({ workspaceId: 'ws-1', panelId: 'worker-panel', cwd: '/repo', codingAgentLaunch: codexLaunch('run-1', '--dangerously-looking task; touch /tmp/nope') })

    expect(pty.options.command).toStrictEqual({
      executable: 'codex',
      args: ['Complete this coding task:\n\n--dangerously-looking task; touch /tmp/nope'],
    })
    expect(store.actorForSession(sessionOf(pty))).toMatchObject({
      id: `agent:codex:${sessionOf(pty)}`, host: 'terminal', workspaceId: 'ws-1', startedBy: { kind: 'actor', actorId: human.id },
    })
    expect(store.sessionForCredential((pty.options.env as Record<string, string>)[ENV_NAMES.ACTOR_TOKEN])).toBe(sessionOf(pty))
  })

  // Requirement: REQ-007: If a coding agent's process fails to start, then the app shall remove the agent's binding and credential.
  it('AUX-2.1.05 removes the binding and credential when agent process creation fails', async () => {
    state.next.splice(0, 1, new Error('spawn failed'))

    await expect(open({ workspaceId: 'ws-1', codingAgentLaunch: codexLaunch('run-fail') })).rejects.toThrow('spawn failed')

    const env = state.starts[0].env as Record<string, string>
    expect(store.actorForSession(env[ENV_NAMES.CLI_SESSION_ID])).toBeUndefined()
    expect(store.sessionForCredential(env[ENV_NAMES.ACTOR_TOKEN])).toBeUndefined()
  })

  // Requirement: REQ-007: While an ordinary terminal has no detected agent, its CLI session shall have no actor binding; when an authenticated hook detects an agent there, the app shall bind that agent on the same session.
  it('AUX-2.1.04 keeps an ordinary PTY fail-closed until a hand-launched agent is detected', async () => {
    const pty = await open({ workspaceId: 'ws-1', panelId: 'detected-panel' })
    expect(store.actorForSession(sessionOf(pty)), 'unbound until detected').toBeUndefined()

    terminal.bindDetectedTerminalAgent(pty.id, 'claude-code')

    expect(store.actorForSession(sessionOf(pty))).toMatchObject({
      id: `agent:claude-code:${sessionOf(pty)}`, host: 'terminal', workspaceId: 'ws-1', startedBy: { kind: 'actor', actorId: human.id },
    })
  })

  // Covers: T-U-2.5.12
  // Requirement: REQ-047: When an agent is detected in a terminal spawned with an agent name, the agent's actor shall be registered with that name.
  it('applies a terminal spawn\'s agent name when the agent is detected', async () => {
    const pty = await open({ workspaceId: 'ws-1', requestedActorName: 'Researcher' })

    expect(terminal.bindDetectedTerminalAgent(pty.id, 'codex')?.displayName).toBe('Researcher')
  })

  it('claims a worker host for its parent before starting the worker\'s shell', async () => {
    const release = terminal.prepareTerminalWorker('ws-1', 'OwnedWorker', { parentActorId: 'parent', host: 'terminal' }, 'parent-session')

    await open({ workspaceId: 'ws-1', panelId: 'owned-worker-panel', spawnedAgent: true, requestedActorName: 'OwnedWorker' })

    expect(state.log).toStrictEqual(['claim', 'start'])
    expect(state.claims).toStrictEqual([['ws-1', 'owned-worker-panel', { actorId: 'parent', sessionKey: 'parent-session' }]])
    release()
  })

  it('starts no worker, and ends its session, when the parent claim fails', async () => {
    const release = terminal.prepareTerminalWorker('ws-1', 'OwnedWorker', { parentActorId: 'parent', host: 'terminal' }, 'parent-session')
    state.claimFails = new Error('Parent ended')

    await expect(open({ workspaceId: 'ws-1', panelId: 'owned-worker-panel', spawnedAgent: true, requestedActorName: 'OwnedWorker' })).rejects.toThrow('Parent ended')

    expect(state.starts).toStrictEqual([])
    expect(store.listActiveActors().map((actor) => actor.displayName)).not.toContain('OwnedWorker')
    release()
  })

  it('starts no worker when its parent\'s session is unknown', async () => {
    const release = terminal.prepareTerminalWorker('ws-1', 'Orphan', { parentActorId: 'parent', host: 'terminal' })

    await expect(open({ workspaceId: 'ws-1', panelId: 'orphan-panel', spawnedAgent: true, requestedActorName: 'Orphan' })).rejects.toThrow(/parent/i)

    expect(state.starts).toStrictEqual([])
    expect(store.listActiveActors().map((actor) => actor.displayName)).not.toContain('Orphan')
    release()
  })

  // D-118: an explicitly spawned agent shell binds before its PTY starts.
  // Requirement: REQ-027: When a terminal is spawned as an agent shell with a requested name, the app shall bind its agent under that name before the shell starts and reuse it when an agent is detected there; if the name is taken, the shell shall start under a default name and its window shall be told the name it was given.
  describe('T-U-5.2.57 a spawned agent shell gets its agent when it is made', () => {
    it('binds a spawned shell\'s agent eagerly, finds it by panel, and detection reuses it', async () => {
      const pty = await open({ workspaceId: 'ws-1', panelId: 'worker-panel', spawnedAgent: true, requestedActorName: 'Worker1' })
      const bound = store.actorForSession(sessionOf(pty))
      expect(bound).toMatchObject({ id: `agent:pi:${sessionOf(pty)}`, displayName: 'Worker1' })

      expect(terminal.terminalActorForPanel('ws-1', 'worker-panel')).toStrictEqual(bound)
      expect(terminal.terminalActorForPanel('elsewhere', 'worker-panel')).toBeUndefined()
      expect(terminal.bindDetectedTerminalAgent(pty.id, 'codex')).toStrictEqual(bound)
    })

    it('a spawned shell whose agent name is taken binds a default-named agent and tells its window', async () => {
      store.registerTerminalAgent('codex', 'holder-session', 'Worker1')

      const pty = await open({ workspaceId: 'ws-1', spawnedAgent: true, requestedActorName: 'Worker1' })

      const bound = store.actorForSession(sessionOf(pty))!
      expect(bound.displayName).not.toBe('Worker1')
      expect(dataSent(pty.id)).toStrictEqual([{ windowId: 1, data: expect.stringContaining(`Agent name 'Worker1' is already taken. Registered as '${bound.displayName}'.`) }])
    })
  })

  // Covers: T-U-20.1.32
  // Requirement: REQ-016: While the pseudo-locale is on, the agent-name-taken notice shall render in English from the CLI resources, while UI text is pseudo-localized.
  it('the agent-name-taken notice is English from the CLI resources under the pseudo-locale, while UI text is pseudo-localized', async () => {
    vi.stubEnv('CATE_I18N_PSEUDO', '1')
    await startApp()
    const { BRAND } = await import('../../shared/brand')
    const { t } = await import('../../shared/i18n')
    store.registerTerminalAgent('codex', 'holder-session', 'Worker1')

    const pty = await open({ workspaceId: 'ws-1', spawnedAgent: true, requestedActorName: 'Worker1' })

    expect(t('main:quit.confirm')).toBe(`⟦Quit ${BRAND.name}?⟧`)
    const registered = store.actorForSession(sessionOf(pty))!.displayName
    expect(dataSent(pty.id)).toStrictEqual([{
      windowId: 1,
      data: `\r\n[${BRAND.name}] Agent name 'Worker1' is already taken. Registered as '${registered}'. Use '${BRAND.pinned.cliCommand} agent name <label>' to rename.\r\n`,
    }])
  })

  it('under the registry swap the agent-name-taken notice names the configured command', async () => {
    vi.doMock(import('../../shared/brand'), () => swappedBrandModule() as unknown as typeof import('../../shared/brand'))
    try {
      await startApp()
      store.registerTerminalAgent('codex', 'holder-session', 'Worker1')

      const pty = await open({ workspaceId: 'ws-1', spawnedAgent: true, requestedActorName: 'Worker1' })

      expect(dataSent(pty.id)).toStrictEqual([{ windowId: 1, data: expect.stringContaining('Use \'zzcmd agent name <label>\' to rename.') }])
      expect(String(dataSent(pty.id)[0].data)).not.toMatch(/\bcate\b/)
    } finally {
      vi.doUnmock('../../shared/brand')
    }
  })

  // Covers: T-I-2.5.06
  // Requirement: REQ-047: If an agent's requested name is taken by the time it is detected, then the app shall register it under a default name, bind it, and tell its window once.
  it('a name taken before the agent is detected falls back, binds, and tells its window once', async () => {
    const pty = await open({ workspaceId: 'ws-1', requestedActorName: 'Researcher' })
    store.registerTerminalAgent('claude-code', 'holder-session', 'Researcher')

    const detected = terminal.bindDetectedTerminalAgent(pty.id, 'codex')!
    const again = terminal.bindDetectedTerminalAgent(pty.id, 'codex')

    expect(store.actorForSession(sessionOf(pty))).toStrictEqual(detected)
    expect(detected.displayName).not.toBe('Researcher')
    expect(again).toStrictEqual(detected)
    expect(dataSent(pty.id)).toStrictEqual([{ windowId: 1, data: expect.stringContaining('\'Researcher\' is already taken') }])
  })

  // Requirement: REQ-056: When an agent is terminated, the app shall end its terminal's process and session and send its window the process-ended line and exit, leaving the panel open.
  it('T-U-2.5.27 terminates an actor process while leaving its terminal renderer alive for inspection', async () => {
    const pty = await open({ workspaceId: 'ws-1', panelId: 'terminal-panel' }, 3)
    const target = terminal.bindDetectedTerminalAgent(pty.id, 'codex')!

    expect(terminal.terminateTerminalActorProcess(target.id)).toBe(true)

    expect(state.kills).toStrictEqual([pty.id])
    expect(store.actorForSession(sessionOf(pty))).toBeUndefined()
    expect(state.sent.filter((sent) => sent.args[0] === pty.id)).toStrictEqual([
      { windowId: 3, channel: TERMINAL_DATA, args: [pty.id, '\r\n[Process ended]\r\n'] },
      { windowId: 3, channel: TERMINAL_EXIT, args: [pty.id, -1] },
    ])
  })

  it('terminating an actor with no terminal finds nothing to end', async () => {
    await open({ workspaceId: 'ws-1', panelId: 'terminal-panel' })

    expect(terminal.terminateTerminalActorProcess('agent:codex:nobody')).toBe(false)
    expect(state.kills).toStrictEqual([])
  })

  it('starts a restored run as a normal shell when no one-shot launch is present', async () => {
    // Persisted codingAgentRun metadata deliberately is not a terminal-create option:
    // its absence is the restart guarantee, so no task is replayed.
    const pty = await open({ workspaceId: 'ws-1', panelId: 'restored-worker-panel', cwd: '/repo' })

    expect(pty.options.command).toBeUndefined()
  })
})

describe('terminal hook attribution context', () => {
  it('knows a terminal\'s workspace and panel from its spawn, across a window move, until it exits', async () => {
    const pty = await open({ workspaceId: 'ws-context', panelId: 'physical-panel' })
    terminal.reassignTerminalWindow(pty.id, 99)
    expect(terminal.getTerminalContext(pty.id)).toStrictEqual({ workspaceId: 'ws-context', panelId: 'physical-panel' })
    expect(terminal.getTerminalContext('unknown')).toBeUndefined()

    pty.onExit(pty.id, 0)

    expect(terminal.getTerminalContext(pty.id)).toBeUndefined()
  })
})

// Requirement: REQ-011: When a terminal's connection closes, the app shall send its window TERMINAL_EXIT with the connection reason and clear the terminal's records, so typing into it reaches no shell; a normal exit carries no reason.
describe('T-U-23.1.24 a terminal on a closed connection (phase 23 REQ-011, REQ-012)', () => {
  it('gets TERMINAL_EXIT with the connection reason, and its runtime, owner and context records are cleared', async () => {
    const pty = await open({ workspaceId: 'ws-remote', panelId: 'panel-remote' }, 7)
    await call(TERMINAL_WRITE, {}, pty.id, 'a')
    expect(state.writes, 'typing reaches the live shell').toStrictEqual([[pty.id, 'a']])

    pty.onExit(pty.id, -1, 'connectionClosed')

    expect(exitsSent(pty.id)).toStrictEqual([{ windowId: 7, args: [-1, 'connectionClosed'] }])
    expect(terminal.getTerminalIds()).not.toContain(pty.id)
    expect(terminal.getRuntimeForTerminal(pty.id)).toBeNull()
    expect(terminal.getTerminalOwner(pty.id)).toBeUndefined()
    expect(terminal.getTerminalContext(pty.id)).toBeUndefined()
    await call(TERMINAL_WRITE, {}, pty.id, 'b')
    expect(state.writes, 'typing reaches no shell').toStrictEqual([[pty.id, 'a']])
  })

  it('a normal exit sends TERMINAL_EXIT with no reason', async () => {
    const pty = await open({}, 8)

    pty.onExit(pty.id, 2)

    expect(exitsSent(pty.id)).toStrictEqual([{ windowId: 8, args: [2] }])
  })
})

// Phase 23 sub-phase 2 (Always-On Server), REQ-008 AC2: a terminal that runs on with no window
// (closed, or started by the agent with none) is shown again in a window that opens later: its
// recent output, then live output, to that window.
// Covers: T-U-23.2.10
// Requirement: REQ-008: When a screen shows a terminal that ran while nobody watched, the app shall give it the terminal's recent output, then live output, with no gap and no doubled line.
describe('a window shows a terminal that ran while no window had it', () => {
  let project: string
  beforeEach(() => {
    project = path.join(state.userData, 'project')
    state.workspaces.set('ws-1', { rootPath: project })
  })

  it('the replay holds what it printed with nobody watching; from then on its output goes to the new window only, once', async () => {
    // Started with no window (as the agent does with nobody there): owner -1.
    await call(TERMINAL_CREATE, {}, { cols: 80, rows: 24, workspaceId: 'ws-1', panelId: 'panel-away', cwd: project })
    const pty = state.ptys.at(-1)!
    pty.onData(pty.id, 'while nobody watched\r\n')
    await vi.advanceTimersByTimeAsync(16)
    state.sent.length = 0

    const shown = await call(TERMINAL_ATTACH, fromWindow(7), 'ws-1', 'panel-away')
    pty.onData(pty.id, 'live\r\n')
    await vi.advanceTimersByTimeAsync(16)

    expect(shown).toStrictEqual({ ptyId: pty.id, replay: 'while nobody watched\r\n' })
    expect(dataSent()).toStrictEqual([{ windowId: 7, data: 'live\r\n' }])
  })

  it.for([
    { name: 'another panel', folder: 'project', panelId: 'panel-other' },
    { name: 'the same panel id in another folder', folder: 'elsewhere', panelId: 'panel-away' },
  ])('has nothing to show for $name', async ({ folder, panelId }) => {
    await open({ workspaceId: 'ws-1', panelId: 'panel-away', cwd: project })
    state.workspaces.set('ws-1', { rootPath: path.join(state.userData, folder) })

    await expect(call(TERMINAL_ATTACH, fromWindow(7), 'ws-1', panelId)).resolves.toBeNull()
  })

  it('a joined screen\'s terminal shown again in the same window (a rebuild of its layout) sends its output once', async () => {
    const { terminalHub } = await import('../workspaceModel/terminals')
    // Started by a joined screen: this app's hub holds it, its own records don't.
    terminalHub.open('pty-screen')
    terminalHub.place('pty-screen', { folder: project, panelId: 'panel-screen' })
    terminalHub.output('pty-screen', 'before\r\n')

    const first = await call(TERMINAL_ATTACH, fromWindow(7), 'ws-1', 'panel-screen')
    const again = await call(TERMINAL_ATTACH, fromWindow(7), 'ws-1', 'panel-screen')
    terminalHub.output('pty-screen', 'live\r\n')
    await vi.advanceTimersByTimeAsync(16)

    expect([first, again]).toStrictEqual([{ ptyId: 'pty-screen', replay: 'before\r\n' }, { ptyId: 'pty-screen', replay: 'before\r\n' }])
    expect(dataSent()).toStrictEqual([{ windowId: 7, data: 'live\r\n' }])
    terminalHub.exit('pty-screen', 0)
  })

  it('a terminal that has exited, or a workspace with no folder, has nothing to show', async () => {
    const pty = await open({ workspaceId: 'ws-1', panelId: 'panel-done', cwd: project })
    await expect(call(TERMINAL_ATTACH, fromWindow(7), 'ws-1', 'panel-done'), 'shown while it runs').resolves.toStrictEqual({ ptyId: pty.id, replay: '' })

    pty.onExit(pty.id, 0)

    await expect(call(TERMINAL_ATTACH, fromWindow(7), 'ws-1', 'panel-done')).resolves.toBeNull()
    state.workspaces.clear()
    await expect(call(TERMINAL_ATTACH, fromWindow(7), 'ws-1', 'panel-done')).resolves.toBeNull()
  })

  it('shows nothing when no window asks', async () => {
    await open({ workspaceId: 'ws-1', panelId: 'panel-away', cwd: project })

    await expect(call(TERMINAL_ATTACH, {}, 'ws-1', 'panel-away')).resolves.toBeNull()
  })

  describe('in a workspace joined to a server app, asked of the server', () => {
    beforeEach(() => {
      state.workspaces.set('ws-joined', { rootPath: joinedPath('/srv/project'), connection: { kind: 'server', serverId: 'srv-id' } })
    })

    it('output that arrives before the server\'s answer follows the replay, in order; live output then goes to the window once', async () => {
      let output: (id: string, data: string) => void = () => {}
      state.attach = async (_request, onData) => {
        output = onData
        onData('pty-remote', 'early one\r\n')
        onData('pty-remote', 'early two\r\n')
        return { id: 'pty-remote', replay: 'before\r\n' }
      }

      const shown = await call(TERMINAL_ATTACH, fromWindow(7), 'ws-joined', 'panel-remote')
      output('pty-remote', 'live\r\n')
      await vi.advanceTimersByTimeAsync(16)

      expect(shown).toStrictEqual({ ptyId: 'pty-remote', replay: 'before\r\nearly one\r\nearly two\r\n' })
      expect(dataSent()).toStrictEqual([{ windowId: 7, data: 'live\r\n' }])
    })

    it('a terminal that exits before the server\'s answer has nothing to show and is not taken into this app\'s records', async () => {
      state.attach = async (_request, _onData, onExit) => {
        onExit('pty-remote', 0)
        return { id: 'pty-remote', replay: 'before\r\n' }
      }

      const shown = await call(TERMINAL_ATTACH, fromWindow(7), 'ws-joined', 'panel-remote')

      expect(shown).toBeNull()
      expect(terminal.getTerminalIds()).toStrictEqual([])
    })

    it('a terminal that exits after the answer tells its window, with the reason, and is forgotten', async () => {
      let exit: (id: string, code: number, reason?: 'connectionClosed') => void = () => {}
      state.attach = async (_request, _onData, onExit) => {
        exit = onExit
        return { id: 'pty-remote', replay: '' }
      }
      await call(TERMINAL_ATTACH, fromWindow(7), 'ws-joined', 'panel-remote')
      expect(terminal.getTerminalIds(), 'taken in while it runs').toStrictEqual(['pty-remote'])

      exit('pty-remote', -1, 'connectionClosed')

      expect(exitsSent('pty-remote')).toStrictEqual([{ windowId: 7, args: [-1, 'connectionClosed'] }])
      expect(terminal.getTerminalIds()).toStrictEqual([])
    })

    it.for([
      { name: 'a server that cannot show a running terminal', attach: null },
      { name: 'a server whose answer fails', attach: async () => { throw new Error('connection gone') } },
      { name: 'a server with no terminal for the panel', attach: async () => null },
    ])('has nothing to show for $name', async ({ attach }) => {
      state.attach = attach

      await expect(call(TERMINAL_ATTACH, fromWindow(7), 'ws-joined', 'panel-remote')).resolves.toBeNull()
    })
  })
})

describe('the E2E plain-shell switch for coding agents', () => {
  it.for([
    { env: { CATE_E2E: '1', CATE_E2E_AGENT_SHELL: '1' }, plain: true },
    { env: { CATE_E2E_AGENT_SHELL: '1' }, plain: false },
    { env: { CATE_E2E: '0', CATE_E2E_AGENT_SHELL: '1' }, plain: false },
    { env: { CATE_E2E: '1' }, plain: false },
  ])('starts a coding agent as a plain shell only in an E2E run with the switch set: $env', ({ env, plain }) => {
    expect(terminal.e2eAgentShell(env)).toBe(plain)
  })
})

// Always-On Server REQ-020: main's half of the typing gate.
describe('a person\'s keys while another screen is in control', () => {
  // Requirement: REQ-020: While another screen is in control, a person's typing into a terminal of that workspace on this screen shall change nothing, and the agent's typing shall still go through.
  it('T-U-23.2.38 drops keys a person typed when the gate refuses the terminal\'s workspace; the agent\'s writes, and the person\'s once in control, go through', async () => {
    const pty = await open({ workspaceId: 'ws-watched', panelId: 'panel-watched' })
    terminal.setPersonTypingGate((workspaceId) => workspaceId !== 'ws-watched')
    const write = (data: string, byPerson?: boolean) => call(TERMINAL_WRITE, {}, pty.id, data, byPerson)

    await write('typed by a person', true)
    await write('typed by the agent')
    terminal.setPersonTypingGate(() => true)
    await write('in control', true)

    expect(state.writes).toStrictEqual([[pty.id, 'typed by the agent'], [pty.id, 'in control']])
  })
})

describe('a running terminal\'s size, visibility and working folder', () => {
  it('resizes a terminal\'s shell to the size its window asks for', async () => {
    const pty = await open()

    await call(TERMINAL_RESIZE, {}, pty.id, 120, 40)

    expect(state.resizes).toStrictEqual([[pty.id, 120, 40]])
  })

  it('tells a terminal\'s shell when its window hides it and shows it again', async () => {
    const pty = await open()

    await call(TERMINAL_SET_VISIBILITY, {}, pty.id, false)
    await call(TERMINAL_SET_VISIBILITY, {}, pty.id, true)

    expect(state.visibility).toStrictEqual([[pty.id, false], [pty.id, true]])
  })

  it('answers a terminal\'s working folder from its shell', async () => {
    const pty = await open()
    state.cwds.set(pty.id, '/repo/src')

    await expect(call(TERMINAL_GET_CWD, {}, pty.id)).resolves.toBe('/repo/src')
  })

  it('asks a terminal that has ended nothing: no resize, no visibility change and no working folder', async () => {
    const pty = await open()
    state.cwds.set(pty.id, '/repo/src')
    pty.onExit(pty.id, 0)

    await call(TERMINAL_RESIZE, {}, pty.id, 120, 40)
    await call(TERMINAL_SET_VISIBILITY, {}, pty.id, false)
    const cwd = await call(TERMINAL_GET_CWD, {}, pty.id)

    expect(state.resizes).toStrictEqual([])
    expect(state.visibility).toStrictEqual([])
    expect(cwd).toBeNull()
  })
})

// The budget itself (12 grants, idempotent re-grant) is proven in src/main/webglBudget.test.ts;
// these prove the IPC: whose grant it is, and what frees it.
describe('WebGL grants for terminals', () => {
  /** Use the whole budget from window `windowId`. */
  async function fillBudget(windowId: number): Promise<void> {
    const { GLOBAL_MAX_WEBGL_TERMINALS } = await import('../webglBudget')
    for (let panel = 0; panel < GLOBAL_MAX_WEBGL_TERMINALS; panel++) await call(WEBGL_REQUEST_GRANT, fromWindow(windowId), `panel-${panel}`)
  }

  it('grants a terminal\'s panel until the shared budget is used, then refuses another window\'s panel', async () => {
    await expect(call(WEBGL_REQUEST_GRANT, fromWindow(1), 'panel-first'), 'granted with the budget free').resolves.toBe(true)
    await fillBudget(1)

    await expect(call(WEBGL_REQUEST_GRANT, fromWindow(2), 'panel-other')).resolves.toBe(false)
  })

  it('a released grant frees a place for another panel; a release from another window frees nothing', async () => {
    await fillBudget(1)
    await call(WEBGL_RELEASE_GRANT, fromWindow(2), 'panel-0')
    await expect(call(WEBGL_REQUEST_GRANT, fromWindow(2), 'panel-other'), 'window 2 holds no panel-0').resolves.toBe(false)

    await call(WEBGL_RELEASE_GRANT, fromWindow(1), 'panel-0')

    await expect(call(WEBGL_REQUEST_GRANT, fromWindow(2), 'panel-other')).resolves.toBe(true)
  })

  it('a closed window\'s grants are freed for other windows', async () => {
    await fillBudget(1)

    for (const closed of state.windowClosed) closed(1)

    await expect(call(WEBGL_REQUEST_GRANT, fromWindow(2), 'panel-other')).resolves.toBe(true)
  })

  it('closing a window frees only its own grants', async () => {
    await fillBudget(2)

    for (const closed of state.windowClosed) closed(1)

    await expect(call(WEBGL_REQUEST_GRANT, fromWindow(3), 'panel-other')).resolves.toBe(false)
  })

  it.for([
    { name: 'no window asks', event: {}, panelId: 'panel-1' },
    { name: 'the panel id is not text', event: fromWindow(1), panelId: 42 },
    { name: 'the panel id is empty', event: fromWindow(1), panelId: '' },
  ])('refuses a grant when $name', async ({ event, panelId }) => {
    await expect(call(WEBGL_REQUEST_GRANT, event, panelId)).resolves.toBe(false)
  })
})

describe('terminals after the app shuts them down', () => {
  it('keeps none of a shell\'s output that arrives after shutdown, in its log or its replay', async () => {
    const { terminalHub } = await import('../workspaceModel/terminals')
    const pty = await open({ cwd: '/repo' })
    pty.onData(pty.id, 'before')

    terminal.killAllTerminals()
    pty.onData(pty.id, 'late')
    terminal.flushAllLoggers()

    expect(fs.readFileSync(path.join(state.userData, 'TerminalLogs', `${pty.id}.log`), 'utf-8')).toBe('before')
    expect(terminalHub.get(pty.id)?.output.buffer.text()).toBe('before')
  })

  it('a shell that exits after shutdown ends no agent session', async () => {
    state.endpoint = { port: 9876, token: 'tok-abc' }
    state.workspaces.set('ws-1', { rootPath: path.join(state.userData, 'repo') })
    const pty = await open({ workspaceId: 'ws-1', panelId: 'agent-panel', codingAgentLaunch: codexLaunch('run-1') })
    const session = (pty.options.env as Record<string, string>)[ENV_NAMES.CLI_SESSION_ID]

    terminal.killAllTerminals()
    pty.onExit(pty.id, 0)

    expect(store.actorForSession(session)?.id).toBe(`agent:codex:${session}`)
  })

  it('sends no output held for a move that was in flight at shutdown', async () => {
    const pty = await open({}, 100)
    terminal.beginTerminalTransfer(pty.id, 200)
    pty.onData(pty.id, 'held')

    terminal.killAllTerminals()
    await vi.advanceTimersByTimeAsync(5000)

    expect(dataSent(pty.id)).toStrictEqual([])
  })
})

// Requirement: REQ-016: Given the Default shell is not on the computer when a terminal starts, the terminal shall start the system's default shell instead and print one line naming the shell asked for and the one used; given the shell asked for starts, no line shall be printed.
describe('T-U-062 the fallback-shell notice', () => {
  it('tells the terminal\'s window when its shell was unavailable and another was started', async () => {
    state.next.push({ id: 'pty-fallback', shell: '/bin/zsh', shellFallback: { requested: '/opt/fish', path: '/bin/zsh' } })

    await open({ shell: '/opt/fish' }, 4)

    expect(dataSent('pty-fallback')).toStrictEqual([{ windowId: 4, data: 'Shell "/opt/fish" unavailable; using /bin/zsh\r\n' }])
  })

  it('sends no notice when the shell asked for started', async () => {
    state.next.push({ id: 'pty-asked', shell: '/bin/zsh' })

    await open({ shell: '/bin/zsh' }, 4)

    expect(dataSent('pty-asked')).toStrictEqual([])
  })
})

// Requirement: REQ-007: When a coding agent's terminal starts, prints and ends, main shall keep the agent's run record in step with it, whoever started it and with no renderer present, so the run is there when a screen next shows the workspace; a shell started in the panel of a run restored from a saved window shall take that run up.
describe('T-U-23.2.39 the coding-agent run records a terminal keeps', () => {
  beforeEach(() => {
    state.workspaces.set('ws-1', { rootPath: path.join(state.userData, 'repo') })
  })

  it('records a coding agent\'s run when its terminal starts, with what it prints', async () => {
    const { codingAgentRunBook } = await import('../workspaceModel/codingAgentRuns')
    const pty = await open({ workspaceId: 'ws-1', panelId: 'agent-panel', cwd: '/repo', codingAgentLaunch: codexLaunch('run-1', 'Fix the bug') })

    pty.onData(pty.id, 'working on it\r\n')

    expect(codingAgentRunBook.get('ws-1', 'run-1')).toMatchObject({
      run: { id: 'run-1', agentId: 'codex', panelId: 'agent-panel', prompt: 'Fix the bug' },
      cwd: '/repo', ptyId: pty.id, alive: true, output: 'working on it\r\n',
    })
  })

  it('records the run\'s end and exit code when its terminal exits', async () => {
    const { codingAgentRunBook } = await import('../workspaceModel/codingAgentRuns')
    const pty = await open({ workspaceId: 'ws-1', panelId: 'agent-panel', cwd: '/repo', codingAgentLaunch: codexLaunch('run-1') })

    pty.onExit(pty.id, 3)

    expect(codingAgentRunBook.get('ws-1', 'run-1')).toMatchObject({ run: { endedAt: expect.any(Number), exitCode: 3 }, alive: false })
  })

  it('a shell started in a restored run\'s panel takes the run up, and its output is the run\'s', async () => {
    const { codingAgentRunBook } = await import('../workspaceModel/codingAgentRuns')
    codingAgentRunBook.hydrate('ws-1', [{ run: { id: 'run-saved', agentId: 'codex', panelId: 'agent-panel', ownerPanelId: 'supervisor-1', prompt: 'Work', createdAt: 1, background: true }, cwd: '/repo' }])

    const pty = await open({ workspaceId: 'ws-1', panelId: 'agent-panel', cwd: '/repo' })
    pty.onData(pty.id, 'resumed\r\n')

    expect(codingAgentRunBook.get('ws-1', 'run-saved')).toMatchObject({ ptyId: pty.id, alive: true, output: 'resumed\r\n' })
  })

  it('a plain shell in a panel with no run records none', async () => {
    const { codingAgentRunBook } = await import('../workspaceModel/codingAgentRuns')

    const pty = await open({ workspaceId: 'ws-1', panelId: 'plain-panel', cwd: '/repo' })
    pty.onData(pty.id, 'hello\r\n')

    expect(codingAgentRunBook.list('ws-1')).toStrictEqual([])
  })
})

// These test the actor store and the coding manager, not terminal.ts (finding: move them to
// those modules' test files).
describe('starter attribution survives actor re-registration', () => {
  it.for(['terminal', 'pi'] as const)('preserves the first starter for active and restarted %s actors', (host) => {
    const register = (startedBy: NonNullable<Actor['startedBy']>) => host === 'terminal'
      ? store.registerTerminalAgent('codex', 'session', undefined, { startedBy })
      : store.registerPi('workspace', 'panel', undefined, { startedBy })
    const first = register({ kind: 'extension' })

    const active = register({ kind: 'actor', actorId: 'human:later' })
    store.bind('session', first.id)
    store.endSession('session')
    const restarted = register({ kind: 'background' })

    expect([active.startedBy, restarted.startedBy, store.getActor(first.id)?.startedBy]).toStrictEqual([{ kind: 'extension' }, { kind: 'extension' }, { kind: 'extension' }])
  })

  it('marks an extension\'s background launch with its actual extension starter', async () => {
    const { CodingManager } = await import('../../agent/main/codingManager')
    const manager = new CodingManager({ setOnChange: () => {}, listAvailableModels: async () => [] } as never)
    const create = vi.spyOn(manager, 'create').mockRejectedValue(new Error('launch boundary'))

    await expect(manager.openForExtension({
      workspaceId: 'workspace', locator: '/repo', extensionId: 'test-extension', sender: {} as never,
    })).rejects.toThrow('launch boundary')

    expect(create.mock.calls[0][0]).toMatchObject({ actorMetadata: { startedBy: { kind: 'extension' } } })
  })
})
