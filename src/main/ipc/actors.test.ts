// Actor handlers — the Settings actor list, renames and colours, and the human's confirmations to close, release or end an agent's work
// Test Plans: phase-3-attribution §4.1, phase-2-actors-and-ownership §4.1, phase-2-actors-and-ownership §4.2, phase-2-actors-and-ownership §4.5, phase-2-actors-and-ownership §4.6
// NO-TRACE: the refusal envelopes and the confirmation wording of close and force-release (part of
// the E2E cases T-E-2.5.02 and T-E-2.5.03), and the person's own row in the Settings list (it
// carried AUX-2.1.10, a redaction rule REQ-002 dropped on 2026-08-27: finding UNIT-029), have no
// unit case of their own.
//
// Real: the actor store, the capability store (both saved in a temp folder standing for the app's
// data folder), actor operations, actor activity and the window panel list.
// Faked: Electron (the data folder, the dialog), the window registry (windows report their panels),
// the actor lifecycle (it ends terminal and coding-agent processes) and the reverse API's human
// panel entry points (`../extensions/extensionHostReverse`: panel claims are made by agents through the
// reverse API and kept in its registry; its own rules are proven in its tests). The fake keeps a
// current target per actor, as the reverse API does.
import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Actor } from '../../shared/types'
import { makeTestTemp } from '../../test/testTempFolder'

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
type Confirmation = ReturnType<typeof import('../extensions/extensionHostReverse').humanPanelInterruptionConfirmation>
type DialogOptions = { title: string, message: string, detail: string, buttons: string[], cancelId: number }

const electron = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  userData: '',
  response: 0,
  dialogs: [] as Array<{ title: string, message: string, detail: string, buttons: string[], cancelId: number }>,
}))
const reverse = vi.hoisted(() => ({
  targets: new Map<string, string>(),
  confirmation: null as unknown,
  claims: [] as Array<[string, string]>,
  releases: [] as Array<[string, string]>,
}))
const lifecycle = vi.hoisted(() => ({ ended: [] as Array<[string, string, string]> }))

vi.mock(import('electron'), () => ({
  app: { getPath: () => electron.userData },
  ipcMain: { handle: (channel: string, handler: Handler) => { electron.handlers.set(channel, handler) } },
  dialog: {
    showMessageBox: async (options: DialogOptions) => {
      electron.dialogs.push(options)
      return { response: electron.response }
    },
  },
}) as unknown as typeof import('electron'))
vi.mock(import('../windowRegistry'), () => ({
  getWindowType: () => 'main',
  broadcastToAll: () => {},
  sendToWindow: () => {},
  focusWindow: () => {},
  getWindow: (id: number) => ({ id, isDestroyed: () => false }),
  onWindowClosed: () => {},
}) as unknown as typeof import('../windowRegistry'))
vi.mock(import('../actorLifecycle'), () => ({
  terminateActorLifecycle: async (caller: Actor, actorId: string, workspaceId: string) => {
    lifecycle.ended.push([caller.id, actorId, workspaceId])
    return { ok: true as const, actorId, process: 'terminal' as const, alreadyTerminated: false }
  },
}) as unknown as typeof import('../actorLifecycle'))
vi.mock(import('../extensions/extensionHostReverse'), () => ({
  setActorPanelTargetForE2e: (workspaceId: string, actorId: string, panelId: string) => { reverse.targets.set(`${workspaceId}\0${actorId}`, panelId) },
  actorPanelTarget: (workspaceId: string, actorId: string) => reverse.targets.get(`${workspaceId}\0${actorId}`),
  humanPanelInterruptionConfirmation: () => reverse.confirmation as Confirmation,
  claimPanelAsHuman: (workspaceId: string, panelId: string) => {
    reverse.claims.push([workspaceId, panelId])
    return { ok: true, owner: 'the human' }
  },
  forceReleasePanelAsHuman: (workspaceId: string, panelId: string) => {
    reverse.releases.push([workspaceId, panelId])
    return { ok: true }
  },
}) as unknown as typeof import('../extensions/extensionHostReverse'))

const { ACTORS_LIST, ACTOR_CONFIRM_PANEL_CLOSE, ACTOR_CLAIM_PANEL, ACTOR_FORCE_RELEASE_PANEL, ACTOR_TERMINATE, ACTOR_RENAME, ACTOR_RENAME_SELF, ACTOR_SET_COLOR, ACTOR_SELF_ID } = await import('../../shared/ipc-channels')
const { ACCENT_COLORS } = await import('../../shared/colors')
const { messageText } = await import('../../shared/i18n')
const { shownText, taggedRef, untaggedText } = await import('../../shared/i18n/messageError')

const call = (channel: string, ...args: unknown[]) => electron.handlers.get(channel)!({}, ...args)
const listRows = async (...args: unknown[]) => await call(ACTORS_LIST, ...args) as Array<Record<string, unknown>>

let root: string
let store: typeof import('../actorStore').actorStore
let activity: typeof import('../actorActivity').actorActivity
let setActorColor: typeof import('./actors').setActorColor
let setWindowPanels: typeof import('../windowPanels').setWindowPanels

/** A fresh app: its own data folder and its own actor, capability and panel registries. */
async function startApp(): Promise<void> {
  vi.resetModules()
  electron.handlers.clear()
  const actors = await import('./actors')
  store = (await import('../actorStore')).actorStore
  activity = (await import('../actorActivity')).actorActivity
  setWindowPanels = (await import('../windowPanels')).setWindowPanels
  setActorColor = actors.setActorColor
  actors.registerActorHandlers()
}

/** The person's actor, made as the app makes it at start. */
const startHuman = (): Actor => store.initializeProcess('ana')
const startAgent = (clientId: string, name: string): Actor => store.registerTerminalAgent('codex', clientId, name)
const showPanel = (panelId: string, title: string, type: 'browser' | 'terminal' = 'browser') =>
  setWindowPanels(1, [{ panelId, type, title, workspaceId: 'ws-1' }])

beforeEach(async () => {
  // The stores save on a timer; held here, no save can land in a later test's folder.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  root = fs.realpathSync(makeTestTemp('actors-'))
  electron.userData = root
  electron.response = 0
  electron.dialogs = []
  reverse.targets.clear()
  reverse.confirmation = null
  reverse.claims = []
  reverse.releases = []
  lifecycle.ended = []
  await startApp()
})

afterEach(() => {
  vi.useRealTimers()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('the Settings actor list', () => {
  // Requirement: REQ-006: The Settings actor list shall carry each actor's colour on every row, the human's included.
  it('T-U-3.1.24 returns color on every Settings row including the redacted human', async () => {
    startHuman()
    startAgent('one', 'Builder')

    const rows = await listRows()

    expect(rows).toStrictEqual([
      { displayName: 'ana', kind: 'human', color: expect.toBeOneOf(ACCENT_COLORS), isSelf: true },
      { id: 'agent:codex:one', displayName: 'Builder', kind: 'agent', color: expect.toBeOneOf(ACCENT_COLORS), isSelf: false },
    ])
  })

  it('a colour menu that asks for the person\'s own row gets it marked as theirs, by name', async () => {
    const human = startHuman()
    startAgent('one', 'Builder')

    const rows = await listRows('ws-1', human.id)

    expect(rows.map(({ displayName, kind, isSelf }) => ({ displayName, kind, isSelf }))).toStrictEqual([
      { displayName: 'ana', kind: 'human', isSelf: true },
    ])
  })

  // Requirement: REQ-018, REQ-002: Where the person's panels take their creatorActorId from the attribution seam, the seam shall return the person's own persistent actor id, and no id before the person's actor exists.
  it('AUX-2.2.20 returns only the persistent human id through the attribution seam', async () => {
    await expect(call(ACTOR_SELF_ID)).resolves.toBeNull()
    const human = startHuman()

    await expect(call(ACTOR_SELF_ID)).resolves.toBe(human.id)
    store.flushSync()
    await startApp()
    await expect(call(ACTOR_SELF_ID)).resolves.toBe(human.id)
  })
})

describe('renames and colours', () => {
  // Requirement: REQ-002, REQ-012: When the person renames themself or an agent from Settings, the actor store shall rename that actor by its id.
  it('AUX-2.1.11 routes self and override renames through id-based store operations', async () => {
    startHuman()
    startAgent('one', 'Builder')

    await call(ACTOR_RENAME_SELF, 'Ana B')
    await call(ACTOR_RENAME, 'agent:codex:one', 'Researcher')

    expect((await listRows()).map(row => row.displayName)).toStrictEqual(['Ana B', 'Researcher'])
  })

  it('a rename refusal leaves tagged: English for the CLI copy, the same sentence on screen', async () => {
    startHuman()
    startAgent('one', 'Builder')
    startAgent('two', 'Reviewer')

    const rejection = await call(ACTOR_RENAME, 'agent:codex:one', 'Reviewer').then(() => undefined, (error: Error) => error)
    const arrived = `Error invoking remote method 'actor:rename': Error: ${rejection!.message}`

    expect(rejection).toMatchObject({ code: 'name-taken' })
    expect(taggedRef(arrived)).toStrictEqual({ key: 'main:actors.errors.nameTaken', params: { name: 'Reviewer', owner: 'agent:codex:two' } })
    expect(untaggedText(rejection!.message)).toBe("Name 'Reviewer' is already taken by agent:codex:two")
    expect(shownText(arrived)).toBe(`Error invoking remote method 'actor:rename': Error: Name 'Reviewer' is already taken by agent:codex:two`)
  })

  // Requirement: REQ-007: When the person sets an agent's colour, the colour shall persist immediately and be read back on the Settings rows without a restart.
  it('AUX-3.1.03 routes a configured colour through the human IPC path', async () => {
    startHuman()
    startAgent('one', 'Builder')
    const colour = ACCENT_COLORS[3]

    const result = await call(ACTOR_SET_COLOR, 'agent:codex:one', colour)

    expect(result).toMatchObject({ ok: true, actor: { id: 'agent:codex:one', color: colour } })
    expect((await listRows())[1]).toHaveProperty('color', colour)
  })

  it('sets the person\'s own colour when no actor is named', async () => {
    startHuman()
    const colour = ACCENT_COLORS[2]

    await call(ACTOR_SET_COLOR, undefined, colour)

    expect((await listRows())[0]).toHaveProperty('color', colour)
  })

  // Requirement: REQ-007: When the person gives two actors the same colour on purpose, the collision shall be permitted and both shall keep it.
  it('AUX-3.1.04 forwards deliberate explicit colour collisions unchanged', async () => {
    startHuman()
    startAgent('one', 'Builder')
    startAgent('two', 'Reviewer')
    const colour = ACCENT_COLORS[1]

    await call(ACTOR_SET_COLOR, 'agent:codex:one', colour)
    await call(ACTOR_SET_COLOR, 'agent:codex:two', colour)

    expect((await listRows()).slice(1).map(row => row.color)).toStrictEqual([colour, colour])
  })

  // Requirement: REQ-007: When the colour asked for is not one of the palette's workspace colours, the colour handler shall reject it with invalid-color.
  it('AUX-3.1.01 preserves invalid-color through the IPC response envelope', async () => {
    startHuman()
    startAgent('one', 'Builder')
    const before = (await listRows())[1].color

    const result = await call(ACTOR_SET_COLOR, 'agent:codex:one', '#abcdef')

    expect(result).toStrictEqual({ ok: false, code: 'invalid-color', message: expect.stringMatching(/accent/i) })
    expect((await listRows())[1].color).toBe(before)
  })

  // Requirement: REQ-007: When a caller whose session is not the person's asks to set a colour, the colour handler shall reject it with color-not-settable.
  it('AUX-3.1.02 preserves color-not-settable through the IPC response envelope', async () => {
    startHuman()
    startAgent('one', 'Builder')
    store.bind('agent-session', 'agent:codex:one')

    const result = setActorColor('agent-session', 'agent:codex:one', ACCENT_COLORS[3])

    expect(result).toStrictEqual({ ok: false, code: 'color-not-settable', message: expect.stringMatching(/human/i) })
  })
})

describe('panel close, claim and release from a window', () => {
  const active = { actor: { id: 'agent:codex:one', displayName: 'Builder', kind: 'agent' as const }, activity: 'active' as const }

  it('closes a panel an agent is not working in without asking', async () => {
    await expect(call(ACTOR_CONFIRM_PANEL_CLOSE, 'ws-1', 'browser-1')).resolves.toBe(true)
    expect(electron.dialogs).toStrictEqual([])
  })

  it('asks before closing a panel an active agent works in, naming the agent, and Cancel keeps it open', async () => {
    reverse.confirmation = { ...active, currentTarget: { id: 'browser-1', displayName: 'Research', kind: 'browser' } }

    await expect(call(ACTOR_CONFIRM_PANEL_CLOSE, 'ws-1', 'browser-1')).resolves.toBe(false)
    expect(electron.dialogs).toStrictEqual([expect.objectContaining({
      title: 'Interrupt active actor?',
      message: 'Interrupt Builder (agent)?\nActivity: active\nPanel: Research',
      buttons: ['Cancel', 'Continue'],
      cancelId: 0,
    })])
  })

  it('closes the panel when the person continues', async () => {
    reverse.confirmation = active
    electron.response = 1

    await expect(call(ACTOR_CONFIRM_PANEL_CLOSE, 'ws-1', 'browser-1')).resolves.toBe(true)
  })

  it('force-release asks, then releases the panel without closing it', async () => {
    reverse.confirmation = active
    electron.response = 1

    await expect(call(ACTOR_FORCE_RELEASE_PANEL, 'ws-1', 'browser-1')).resolves.toStrictEqual({ ok: true })
    expect(electron.dialogs).toHaveLength(1)
    expect(reverse.releases).toStrictEqual([['ws-1', 'browser-1']])
  })

  it('force-release cancelled releases nothing and says so in English with its message key', async () => {
    reverse.confirmation = active

    const result = await call(ACTOR_FORCE_RELEASE_PANEL, 'ws-1', 'panel-1') as { messageRef: { key: string } }

    expect(result).toStrictEqual({ ok: false, code: 'cancelled', message: 'Cancelled', messageRef: { key: 'main:actors.errors.cancelled' } })
    expect(electron.dialogs).toStrictEqual([expect.objectContaining({ message: 'Interrupt Builder (agent)?\nActivity: active' })])
    expect(reverse.releases).toStrictEqual([])
  })

  // Requirement: REQ-005: When the person claims a panel from a window, the claim shall go through the human's own claim entry point, so the human actor holds it.
  it('AUX-2.6.05 binds panel claim to the persistent human through renderer IPC', async () => {
    await expect(call(ACTOR_CLAIM_PANEL, 'ws-1', 'browser-1')).resolves.toStrictEqual({ ok: true, owner: 'the human' })
    expect(reverse.claims).toStrictEqual([['ws-1', 'browser-1']])
  })
})

describe('ending an agent from Settings', () => {
  // Requirement: REQ-046, REQ-056: When the person ends an active agent from Settings, the app shall ask first, naming the agent and its activity, and then end it through the actor lifecycle.
  it('AUX-2.5.06 human actor termination confirms and reaches the lifecycle entry point', async () => {
    const human = startHuman()
    startAgent('one', 'Builder')
    activity.arm('agent:codex:one', 'active')
    showPanel('terminal-1', 'Build', 'terminal')
    reverse.targets.set('ws-1\0agent:codex:one', 'terminal-1')
    electron.response = 1

    const result = await call(ACTOR_TERMINATE, 'ws-1', 'agent:codex:one')

    expect(result).toStrictEqual({ ok: true, actorId: 'agent:codex:one', process: 'terminal', alreadyTerminated: false })
    expect(electron.dialogs).toStrictEqual([expect.objectContaining({ title: 'End this agent?', message: expect.stringMatching(/^End Builder \(agent\)\?\nActivity: active/) })])
    expect(lifecycle.ended).toStrictEqual([[human.id, 'agent:codex:one', 'ws-1']])
  })

  // Covers: AUX-2.5.06
  // Requirement: REQ-046, REQ-056: When the person ends an active agent from Settings, the confirmation shall name the panel the agent works in.
  it('the end dialog of an active agent names the panel it works in', async () => {
    startHuman()
    startAgent('one', 'Builder')
    activity.arm('agent:codex:one', 'active')
    showPanel('terminal-1', 'Build', 'terminal')
    reverse.targets.set('ws-1\0agent:codex:one', 'terminal-1')
    electron.response = 1

    await call(ACTOR_TERMINATE, 'ws-1', 'agent:codex:one')

    expect(electron.dialogs).toStrictEqual([expect.objectContaining({ message: 'End Builder (agent)?\nActivity: active\nPanel: Build' })])
  })

  it('refuses when the person has no actor yet, in English with its message key', async () => {
    const result = await call(ACTOR_TERMINATE, 'ws-1', 'agent:gone') as { message: string, messageRef: import('../../shared/i18n').MessageRef }

    expect(result).toStrictEqual({ ok: false, code: 'actor-unavailable', message: 'Human actor identity unavailable', messageRef: { key: 'main:actors.errors.humanUnavailable' } })
    expect(messageText(result.messageRef)).toBe(result.message)
  })

  it('refuses an agent that does not exist', async () => {
    startHuman()

    await expect(call(ACTOR_TERMINATE, 'ws-1', 'agent:gone')).resolves.toStrictEqual({
      ok: false, code: 'no-such-actor', message: 'Actor not found', messageRef: { key: 'main:actors.errors.notFound' },
    })
    expect(lifecycle.ended).toStrictEqual([])
  })

  it('refuses, without asking, an agent the person may not end', async () => {
    const human = startHuman()
    startAgent('one', 'Builder')
    ;(await import('../actorCapabilityStore')).actorCapabilityStore.revokeCapability(human.id, 'terminate', 'agent:codex:one')

    const result = await call(ACTOR_TERMINATE, 'ws-1', 'agent:codex:one')

    expect(result).toMatchObject({ ok: false, code: 'capability-missing' })
    expect(electron.dialogs).toStrictEqual([])
    expect(lifecycle.ended).toStrictEqual([])
  })
})

// The person once ended the wrong agent when the Settings rows read "Cate Agent", "Cate Agent 2"
// and nothing else, and ending an idle agent asked nothing.
// Requirement: REQ-036, REQ-046, REQ-056: The Settings actor list shall carry each agent's activity and, where the person can see it, its current panel, so two auto-numbered agents can be told apart; when the person ends an agent from Settings, idle or active, the app shall ask first, naming the agent, its activity and its panel.
describe('AUX-2.5.09 the actor list and the end dialog tell two auto-numbered agents apart', () => {
  beforeEach(() => {
    startHuman()
    startAgent('one', 'Cate Agent')
    startAgent('two', 'Cate Agent 2')
  })

  it('the actor list carries activity and current target so two auto-numbered agents differ', async () => {
    activity.arm('agent:codex:one', 'active')
    showPanel('browser-1', 'Example Domain')
    reverse.targets.set('ws-1\0agent:codex:one', 'browser-1')

    const rows = await listRows('ws-1')

    expect(rows.slice(1)).toStrictEqual([
      expect.objectContaining({ displayName: 'Cate Agent', activity: 'active', currentTarget: { id: 'browser-1', displayName: 'Example Domain', kind: 'browser' } }),
      expect.objectContaining({ displayName: 'Cate Agent 2', activity: 'idle' }),
    ])
    expect(rows[2]).not.toHaveProperty('currentTarget')
  })

  it('a row still shows, with its name only, when the agent\'s status cannot be read', async () => {
    const human = store.actorForSession('human:process')!
    ;(await import('../actorCapabilityStore')).actorCapabilityStore.revokeCapability(human.id, 'observe', 'agent:codex:one')

    const rows = await listRows('ws-1')

    expect(rows[1]).toStrictEqual({ id: 'agent:codex:one', displayName: 'Cate Agent', kind: 'agent', color: expect.any(String), isSelf: false })
    expect(rows[2]).toHaveProperty('activity', 'idle')
  })

  it('ending an idle agent still asks, naming the agent and its panel and saying the panel stays', async () => {
    showPanel('browser-1', 'Example Domain')
    reverse.targets.set('ws-1\0agent:codex:two', 'browser-1')
    electron.response = 1

    await call(ACTOR_TERMINATE, 'ws-1', 'agent:codex:two')

    expect(electron.dialogs).toStrictEqual([expect.objectContaining({
      title: 'End this agent?',
      message: 'End Cate Agent 2 (agent)?\nActivity: idle\nPanel: Example Domain',
      detail: expect.stringContaining('panel and its output stay'),
    })])
    expect(lifecycle.ended).toStrictEqual([[store.actorForSession('human:process')!.id, 'agent:codex:two', 'ws-1']])
  })

  it('cancelling the end of an idle agent leaves it running', async () => {
    const result = await call(ACTOR_TERMINATE, 'ws-1', 'agent:codex:two')

    expect(result).toMatchObject({ ok: false, code: 'cancelled' })
    expect(electron.dialogs).toHaveLength(1)
    expect(lifecycle.ended).toStrictEqual([])
  })
})

// Requirement: REQ-046, REQ-056: When the person closes a panel an active agent works in, the confirmation shall name the panel being closed, and the agent's current panel shall be the one the reverse API records for it.
describe('AUX-2.5.10 the current target is found and named', () => {
  it('the list finds the current panel through the reverse API\'s record, not activity alone', async () => {
    startHuman()
    startAgent('one', 'Cate Agent')
    activity.arm('agent:codex:one', 'active')
    showPanel('browser-9', 'Research')

    const before = await listRows('ws-1')
    reverse.targets.set('ws-1\0agent:codex:one', 'browser-9')
    const after = await listRows('ws-1')

    expect(before[1]).not.toHaveProperty('currentTarget')
    expect(after[1]).toHaveProperty('currentTarget', { id: 'browser-9', displayName: 'Research', kind: 'browser' })
  })

  it('the close dialog names the panel being closed, not the one the agent works in now', async () => {
    reverse.confirmation = {
      actor: { id: 'agent:codex:one', displayName: 'Cate Agent', kind: 'agent' },
      activity: 'active',
      panel: { id: 'browser-1', displayName: 'Example Domain', kind: 'browser' },
      currentTarget: { id: 'browser-2', displayName: 'Where it works now', kind: 'browser' },
    }

    await call(ACTOR_CONFIRM_PANEL_CLOSE, 'ws-1', 'browser-1')

    expect(electron.dialogs).toStrictEqual([expect.objectContaining({ message: 'Interrupt Cate Agent (agent)?\nActivity: active\nPanel: Example Domain' })])
  })
})
