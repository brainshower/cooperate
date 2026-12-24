// Agent hook forwarding — what main does with each hook event an agent CLI sends from a terminal
// Test Plans: phase-2-actors-and-ownership §4.1, phase-2-actors-and-ownership §4.3, phase-4-ask-channel §4.1
// NO-TRACE: the binding-failure, undeliverable-event, reconnect and inspect cases have no plan case:
// no requirement names them; they are the handler's plumbing between the runtimes and the windows.
// Each event binds the terminal's agent, sets its activity signal, keeps the terminal's
// permission record, updates the session stamp, then goes to the window that owns the terminal.
//
// Real: the interrupt store (in a temp folder), actor activity, session stamps, window panels,
// settings and record notification delivery. Faked: Electron, the runtime manager and window
// registry (process edges), the terminal registry (`./terminal`: its terminals and their agent
// bindings only come from spawning a PTY), and `../interrupts/ipcInterrupts`, which only holds
// the app's store and registers its IPC; here it hands out the test's real store.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentHookAgentState, AgentHookEvent } from '../../shared/agentHooks'
import { NEUTRAL_ACTOR_COLOR } from '../../shared/colors'
import { SHELL_AGENT_HOOK_EVENT, SHELL_AGENT_SESSION_UPDATE } from '../../shared/ipc-channels'
import { formatLocator } from '../../shared/runtimeLocator'
import type { Actor } from '../../shared/types'
import type { InterruptStore } from '../interrupts/interruptStore'
import { makeTestTemp } from '../../test/testTempFolder'

const USER_DATA = fs.realpathSync(makeTestTemp('hook-userdata-'))

const BOUND: Actor = { id: 'agent:claude-code:session-1', displayName: 'Claude Code', kind: 'agent', color: '#3a7bd5', createdAt: '2026-08-28T12:00:00.000Z' }

const state = vi.hoisted(() => ({
  userData: '',
  /** What happened, in order: bindings and window sends. */
  log: [] as string[],
  sent: [] as Array<{ windowId: number, channel: string, args: unknown[] }>,
  sendFails: false,
  /** Runs as a send reaches the window, before it is recorded. */
  onSend: (() => {}) as (channel: string) => void,
  /** The terminals main knows: their owner window and, when set, their workspace panel. */
  owners: new Map<string, number>(),
  contexts: new Map<string, { workspaceId: string, panelId: string }>(),
  bind: (() => undefined) as (terminalId: string, agentId: string) => unknown,
  connected: [] as Array<(id: string, runtime: unknown) => void>,
  disconnected: [] as Array<(id: string) => void>,
  resolve: (() => undefined) as (runtimeId: string) => unknown,
  store: undefined as undefined | InterruptStore,
}))

vi.mock(import('electron'), () => ({
  ipcMain: { handle: () => {} },
  app: { getPath: () => state.userData, on: () => {} },
}) as unknown as typeof import('electron'))
vi.mock(import('../runtime/runtimeManager'), () => ({
  runtimes: {
    onConnected: (listener: (id: string, runtime: unknown) => void) => { state.connected.push(listener) },
    onDisconnected: (listener: (id: string) => void) => { state.disconnected.push(listener) },
    resolve: (runtimeId: string) => state.resolve(runtimeId),
  },
}) as unknown as typeof import('../runtime/runtimeManager'))
vi.mock(import('../windowRegistry'), () => ({
  sendToWindow: (windowId: number, channel: string, ...args: unknown[]) => {
    if (state.sendFails) throw new Error('window gone')
    state.onSend(channel)
    state.log.push(`send ${channel}`)
    state.sent.push({ windowId, channel, args })
    return true
  },
  broadcastToAll: () => {},
  onWindowClosed: () => () => {},
  getWindow: () => undefined,
  listWindows: () => [],
}) as unknown as typeof import('../windowRegistry'))
vi.mock(import('./terminal'), () => ({
  getTerminalOwner: (id: string) => state.owners.get(id),
  getTerminalContext: (id: string) => state.contexts.get(id),
  bindDetectedTerminalAgent: (terminalId: string, agentId: string) => {
    state.log.push('bind')
    return state.bind(terminalId, agentId)
  },
}) as unknown as typeof import('./terminal'))
vi.mock(import('../interrupts/ipcInterrupts'), () => ({ getInterruptStore: () => state.store! }) as unknown as typeof import('../interrupts/ipcInterrupts'))

let modules: {
  hooks: typeof import('./agentHookEvents')
  activity: typeof import('../actorActivity')['actorActivity']
  notifications: typeof import('./notifications')
}
let store: InterruptStore
let dir: string

/** A connected runtime whose hook stream the test drives. */
function connectRuntime(runtimeId = 'local') {
  const listeners = new Set<(event: AgentHookEvent) => void>()
  const runtime = {
    agentHooks: {
      subscribe: (listener: (event: AgentHookEvent) => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    process: { getCwd: () => Promise.resolve('/work') },
  }
  for (const listener of state.connected) listener(runtimeId, runtime)
  return {
    listeners,
    emit: (kind: AgentHookEvent['kind'], over: Partial<AgentHookEvent> = {}) => {
      const event: AgentHookEvent = { terminalId: 'pty-1', agentId: 'claude-code', kind, sessionId: null, raw: {}, ...over }
      for (const listener of [...listeners]) listener(event)
      return event
    },
  }
}

function sentOn(channel: string) {
  return state.sent.filter(sent => sent.channel === channel)
}

beforeEach(async () => {
  vi.resetModules()
  state.userData = USER_DATA
  state.log = []
  state.sent = []
  state.sendFails = false
  state.onSend = () => {}
  state.owners = new Map([['pty-1', 7], ['pty-2', 7]])
  state.contexts = new Map([['pty-1', { workspaceId: 'ws', panelId: 'panel:pty-1' }], ['pty-2', { workspaceId: 'ws', panelId: 'panel:pty-2' }]])
  state.bind = () => BOUND
  state.connected = []
  state.disconnected = []
  state.resolve = () => { throw new Error('not connected') }
  dir = fs.realpathSync(makeTestTemp('hook-record-'))
  const { createInterruptStore } = await import('../interrupts/interruptStore')
  modules = {
    hooks: await import('./agentHookEvents'),
    activity: (await import('../actorActivity')).actorActivity,
    notifications: await import('./notifications'),
  }
  store = createInterruptStore({ userData: dir })
  state.store = store
  modules.hooks.registerAgentHookForwarding()
})

afterEach(() => {
  store.dispose()
  fs.rmSync(dir, { recursive: true, force: true })
})

afterAll(() => {
  fs.rmSync(USER_DATA, { recursive: true, force: true })
})

// Requirement: REQ-007: When an authenticated hook arrives from a hand-launched agent's terminal, main shall bind that agent's actor before it forwards the event to the window.
describe('AUX-2.1.06 binding before forwarding', () => {
  it('binds the terminal\'s agent before the event reaches its window', () => {
    const { emit } = connectRuntime()

    const event = emit('session-start', { sessionId: 'session-1' })

    expect(state.log).toStrictEqual(['bind', `send ${SHELL_AGENT_HOOK_EVENT}`])
    expect(sentOn(SHELL_AGENT_HOOK_EVENT)).toStrictEqual([{ windowId: 7, channel: SHELL_AGENT_HOOK_EVENT, args: ['pty-1', event] }])
  })
})

// Requirement: REQ-036: When a bound terminal agent reports a turn signal, its actor's activity shall follow that signal directly: active on a turn start or resume, idle on a turn end, and cleared on a session end; a session start alone shall set nothing.
describe('AUX-2.3.11 activity from turn signals', () => {
  it.each([
    [['session-start'], undefined],
    [['turn-start'], 'active'],
    [['turn-end', 'turn-resume'], 'active'],
    [['turn-start', 'turn-end'], 'idle'],
    [['turn-start', 'session-end'], undefined],
  ] as const)('after %j the actor\'s activity is %s', (kinds, expected) => {
    const { emit } = connectRuntime()

    for (const kind of kinds) emit(kind)

    expect(modules.activity.signal(BOUND.id)).toBe(expected)
  })

  it('sets no activity for a terminal whose agent has no actor', () => {
    state.bind = () => undefined
    const { emit } = connectRuntime()

    emit('turn-start')

    expect(modules.activity.signal(BOUND.id)).toBeUndefined()
  })
})

describe('binding failures', () => {
  it('still stamps the session and forwards the event when the agent\'s name is taken', () => {
    state.bind = () => { throw Object.assign(new Error('taken'), { code: 'name-taken' }) }
    const { emit } = connectRuntime()

    const event = emit('session-start', { agentId: 'codex', sessionId: 'session-1', cwd: '/work' })

    expect(sentOn(SHELL_AGENT_SESSION_UPDATE)).toStrictEqual([{ windowId: 7, channel: SHELL_AGENT_SESSION_UPDATE, args: ['pty-1', { agentId: 'codex', sessionId: 'session-1', cwd: '/work' }] }])
    expect(sentOn(SHELL_AGENT_HOOK_EVENT)).toStrictEqual([{ windowId: 7, channel: SHELL_AGENT_HOOK_EVENT, args: ['pty-1', event] }])
  })

  it('lets any other binding failure through and forwards nothing', () => {
    state.bind = () => { throw new Error('actor store unreadable') }
    const { emit } = connectRuntime()

    expect(() => emit('session-start', { agentId: 'codex', sessionId: 'session-1', cwd: '/work' })).toThrow('actor store unreadable')
    expect(state.sent).toStrictEqual([])
  })
})

describe('events main cannot deliver', () => {
  it('drops an event from a terminal no window owns: no binding, record, stamp or send', () => {
    const { emit } = connectRuntime()

    emit('permission-wait', { terminalId: 'unknown', sessionId: 'session-1', cwd: '/work' })

    expect(state.log).toStrictEqual([])
    expect(store.list()).toStrictEqual([])
  })

  it('does not throw when the owning window is gone', () => {
    state.sendFails = true
    const { emit } = connectRuntime()

    expect(() => emit('turn-start')).not.toThrow()
  })

  it('forwards but keeps no record for a terminal with no workspace panel', () => {
    state.contexts.delete('pty-1')
    const { emit } = connectRuntime()

    emit('permission-wait')

    expect(store.list()).toStrictEqual([])
    expect(sentOn(SHELL_AGENT_HOOK_EVENT)).toHaveLength(1)
  })
})

describe('runtime connections', () => {
  it('drops the old subscription when the same runtime connects again', () => {
    const first = connectRuntime()
    const second = connectRuntime()

    second.emit('turn-start')

    expect(first.listeners.size).toBe(0)
    expect(sentOn(SHELL_AGENT_HOOK_EVENT)).toHaveLength(1)
  })

  it('stops listening when the runtime disconnects, and leaves other runtimes connected', () => {
    const local = connectRuntime('local')
    const server = connectRuntime('srv_joined')

    for (const listener of state.disconnected) listener('local')

    expect(local.listeners.size).toBe(0)
    expect(server.listeners.size).toBe(1)
  })
})

describe('inspectAgentHooks', () => {
  const answer = [{ agentId: 'codex' }] as unknown as AgentHookAgentState[]

  it('asks the owning runtime about the workspace folder', async () => {
    const asked: string[] = []
    state.resolve = runtimeId => ({ agentHooks: { inspectWorkspace: (cwd: string) => { asked.push(`${runtimeId}:${cwd}`); return Promise.resolve(answer) } } })

    await expect(modules.hooks.inspectAgentHooks(formatLocator({ runtimeId: 'srv_joined', path: '/srv/work' }))).resolves.toStrictEqual(answer)
    expect(asked).toStrictEqual(['srv_joined:/srv/work'])
  })

  it.each([
    ['the runtime is not connected', '/work', () => { throw new Error('not connected') }],
    ['the inspection fails', '/work', () => ({ agentHooks: { inspectWorkspace: () => Promise.reject(new Error('unreadable')) } })],
    ['the locator has no folder', '', () => ({ agentHooks: { inspectWorkspace: () => Promise.resolve(answer) } })],
  ])('answers an empty list when %s', async (_case, folder, resolve) => {
    state.resolve = resolve

    await expect(modules.hooks.inspectAgentHooks(folder)).resolves.toStrictEqual([])
  })
})

// Requirement: REQ-014: When a terminal reports permission-wait, main shall keep one pending terminal-hook record for it, answer it on turn-resume or turn-end, cancel it as asker-exit on session-end, and give an unbound terminal a placeholder actor.
describe('T-U-4.1.39 terminal permission records', () => {
  it('creates a pending record for the terminal\'s actor and panel', () => {
    const { emit } = connectRuntime()

    emit('permission-wait')

    expect(store.listPending()).toStrictEqual([{
      id: expect.any(String),
      actor: { id: BOUND.id, displayName: 'Claude Code', kind: 'agent', color: '#3a7bd5' },
      workspaceId: 'ws', askerPanelId: 'panel:pty-1', terminalId: 'pty-1', source: 'terminal-hook', reason: 'authorize',
      blocking: true, reversibility: 'reversible', tier: 'passive', affordances: {},
      payload: { message: 'waiting for permission in the terminal' },
      createdAt: expect.any(Number), state: 'pending',
      firstSurfacedAt: expect.any(Number), // REQ-045 surfaces rows independently of banners.
    }])
  })

  it('reuses the terminal\'s pending record on a second permission-wait', () => {
    const { emit } = connectRuntime()

    emit('permission-wait')
    const [record] = store.list()
    emit('permission-wait')

    expect(store.list()).toStrictEqual([record])
  })

  it.each([
    ['turn-resume', { state: 'answered', resolution: 'accept' }],
    ['turn-end', { state: 'answered', resolution: 'accept' }],
    ['session-end', { state: 'cancelled', resolution: 'cancel', cancelledBy: 'asker-exit' }],
  ] as const)('%s resolves the pending record as %j', (kind, outcome) => {
    const { emit } = connectRuntime()
    emit('permission-wait')
    const [pending] = store.listPending()

    emit(kind)

    expect(store.get(pending.id)).toStrictEqual({ ...pending, ...outcome, resolvedAt: expect.any(Number) })
  })

  it('creates no record for a turn signal with nothing pending', () => {
    const { emit } = connectRuntime()

    emit('turn-start')
    emit('turn-end')

    expect(store.list()).toStrictEqual([])
  })

  it.each([
    ['claude-code', 'Claude Code'],
    ['mystery-cli', 'mystery-cli'],
  ] as const)('gives an unbound %s terminal a placeholder actor named %s', (agentId, displayName) => {
    state.bind = () => undefined
    const { emit } = connectRuntime()

    emit('permission-wait', { agentId: agentId as AgentHookEvent['agentId'] })

    expect(store.listPending()[0].actor).toStrictEqual({ id: 'terminal-hook:pty-1', displayName, kind: 'agent', color: NEUTRAL_ACTOR_COLOR })
  })
})

// Requirement: REQ-001, REQ-014: When a terminal reports permission-wait, main shall save its record before the event reaches the terminal's window, and a resolving signal from that terminal shall resolve only that terminal's terminal-hook record.
describe('AUX-4.1.60 record saved first, resolved per terminal', () => {
  it('has the record on disk when the event reaches the window', () => {
    const file = path.join(dir, 'agent/interrupts.json')
    let savedAtForward: unknown
    state.onSend = (channel) => {
      if (channel === SHELL_AGENT_HOOK_EVENT) savedAtForward = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []
    }
    const { emit } = connectRuntime()

    emit('permission-wait')

    expect(store.listPending()).toHaveLength(1)
    expect(savedAtForward).toStrictEqual(store.listPending())
  })

  it('leaves another terminal\'s record and an ask from the same terminal pending', () => {
    const { emit } = connectRuntime()
    emit('permission-wait', { terminalId: 'pty-2' })
    const [other] = store.listPending()
    const ask = store.create({ actor: other.actor, workspaceId: 'ws', askerPanelId: 'panel:pty-1', terminalId: 'pty-1', source: 'cate-ask', payload: { questions: [{ text: 'Keep this question' }] } })
    emit('permission-wait')

    emit('turn-resume')

    expect(store.listPending().map(record => record.id)).toStrictEqual([other.id, ask.id])
  })
})

describe('terminal-hook records and notifications', () => {
  // Requirement: REQ-014: When main creates a terminal-hook record, record notification delivery shall raise no notification for it.
  it('T-U-4.1.40 raises no notification for a terminal-hook record, while its row still surfaces', () => {
    const shown: unknown[] = []
    modules.notifications.startRecordNotificationDelivery(store, { notificationsEnabled: () => true, showNotification: (...args: unknown[]) => { shown.push(args) }, revealInterrupt: () => {} })
    const { emit } = connectRuntime()

    emit('permission-wait')

    expect(shown).toStrictEqual([])
    // REQ-045: the row surfaces immediately; the passive record still has no banner.
    expect(store.listPending()[0].firstSurfacedAt).toStrictEqual(expect.any(Number))
    // Control: an agent's own question in the same delivery does raise one.
    store.create({ actor: store.listPending()[0].actor, workspaceId: 'ws', askerPanelId: 'panel:pty-1', terminalId: 'pty-1', source: 'cate-ask', payload: { questions: [{ text: 'Which branch?' }] } })
    expect(shown).toHaveLength(1)
  })
})
