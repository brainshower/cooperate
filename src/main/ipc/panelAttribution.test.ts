// Panel attribution — who owns, made and wrote to a panel, as the panel's attribution card reads it
// Test Plans: phase-3-attribution §4.1, phase-2-actors-and-ownership §4.6
// NO-TRACE: the terminal's own actor and the owner from a live claim have no unit case; the owner
// dot is proven end to end by panel-consistency T-E-004 and T-E-005 (e2e/panel-owner.spec.ts).
//
// The actor store, the panel list, the lock store and the write history are the real modules; the
// actor store keeps its file in a temp folder. Faked: Electron, the window registry (one main
// window), and the terminal registry (`./terminal`), whose terminal actors only come from
// spawning a terminal.
import fs from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Actor } from '../../shared/types'
import { makeTestTemp } from '../../test/testTempFolder'

const electron = vi.hoisted(() => ({ userData: '' }))
const terminalActors = vi.hoisted(() => new Map<string, Actor>())

vi.mock(import('electron'), () => ({
  app: { getPath: () => electron.userData },
  ipcMain: { handle: () => {} },
}) as unknown as typeof import('electron'))
vi.mock(import('../windowRegistry'), () => ({
  getWindowType: () => 'main',
  getActiveMainWindow: () => ({ id: 1 }),
  listWindows: () => [],
  getWindow: () => ({ id: 1 }),
  broadcastToAll: () => {},
  sendToWindow: () => {},
  focusWindow: () => {},
  onWindowClosed: () => () => {},
}) as unknown as typeof import('../windowRegistry'))
vi.mock(import('./terminal'), () => ({
  terminalActorForPanel: (workspaceId: string, panelId: string) => terminalActors.get(`${workspaceId}/${panelId}`),
}))

electron.userData = fs.realpathSync(makeTestTemp('panel-attribution-'))
const { readPanelAttribution } = await import('./panelAttribution')
const { actorStore } = await import('../actorStore')
const { setWindowPanels } = await import('../windowPanels')
const { clearWorkspacePanelWriteHistory, recordPanelWrite } = await import('../panelWriteHistory')
const { getWorkspaceLockStore } = await import('../locks/lockStore')
const { HUMAN_PROCESS_SESSION_KEY } = await import('../../shared/actorIds')

let human: Actor
let agent: Actor

/** The main window reports this one panel in workspace ws-1. */
function showPanel(panel: { panelId: string, type: 'browser' | 'terminal', browserJar?: 'authenticated' | 'research', creatorActorId: string }): void {
  setWindowPanels(1, [{ workspaceId: 'ws-1', title: panel.panelId, ...panel }])
}

beforeAll(() => {
  human = actorStore.initializeProcess('Ana')
  agent = actorStore.registerTerminalAgent('codex', 'a', 'Research Agent')
})

beforeEach(() => {
  actorStore.bind(HUMAN_PROCESS_SESSION_KEY, human.id)
})

afterEach(() => {
  setWindowPanels(1, [])
  getWorkspaceLockStore('ws-1').releaseWhere(() => true)
  clearWorkspacePanelWriteHistory('ws-1')
  terminalActors.clear()
})

afterAll(() => {
  actorStore.flushSync()
  fs.rmSync(electron.userData, { recursive: true, force: true })
})

describe('readPanelAttribution', () => {
  // Requirement: REQ-006: When the attribution card reads a panel, each actor it returns shall carry that actor's stored colour.
  it('T-U-3.1.26 returns each actor with its stored colour', async () => {
    showPanel({ panelId: 'research-1', type: 'browser', browserJar: 'research', creatorActorId: human.id })
    await getWorkspaceLockStore('ws-1').acquire('panel:research-1', { actorId: agent.id, sessionKey: 'test' })

    const result = readPanelAttribution('ws-1', 'research-1')

    expect(result.ok && result.actors.map(({ id, color }) => ({ id, color }))).toStrictEqual([
      { id: agent.id, color: actorStore.getActor(agent.id)!.color },
      { id: human.id, color: actorStore.getActor(human.id)!.color },
    ])
  })

  // Requirement: REQ-026, REQ-052, REQ-013: When the attribution card reads a panel, it shall return the panel's write records exactly as recorded and each actor's current identity from the actor store, including an actor that has ended or been renamed.
  it('AUX-2.6.01 returns the exact write records and each actor as the actor store has it now', async () => {
    showPanel({ panelId: 'research-1', type: 'browser', browserJar: 'research', creatorActorId: human.id })
    await getWorkspaceLockStore('ws-1').acquire('panel:research-1', { actorId: agent.id, sessionKey: 'test' })
    const record = recordPanelWrite('ws-1', 'research-1', agent.id, 'navigate')
    actorStore.renameAsHuman(HUMAN_PROCESS_SESSION_KEY, agent.id, 'Renamed Agent')
    actorStore.endActor(agent.id)

    const result = readPanelAttribution('ws-1', 'research-1')

    expect(result).toStrictEqual({
      ok: true,
      actors: [actorStore.getActor(agent.id), actorStore.getActor(human.id)],
      owner: agent.id,
      creatorActorId: human.id,
      history: [record],
    })
    expect(result.ok && result.actors[0]).toMatchObject({ displayName: 'Renamed Agent', endedAt: expect.any(String) })
  })

  // Requirement: REQ-039: While no person's identity is available, the attribution card shall not find an authenticated browser panel.
  it('AUX-2.6.02 does not find an authenticated panel when no person\'s identity is available', () => {
    showPanel({ panelId: 'auth-1', type: 'browser', browserJar: 'authenticated', creatorActorId: human.id })
    actorStore.unbind(HUMAN_PROCESS_SESSION_KEY)

    expect(readPanelAttribution('ws-1', 'auth-1')).toStrictEqual({ ok: false, code: 'no-such-panel', message: 'Panel not found' })
  })

  it('finds an authenticated panel for the person', () => {
    showPanel({ panelId: 'auth-1', type: 'browser', browserJar: 'authenticated', creatorActorId: human.id })

    expect(readPanelAttribution('ws-1', 'auth-1')).toMatchObject({ ok: true, creatorActorId: human.id })
  })

  it('does not find a panel no window shows', () => {
    expect(readPanelAttribution('ws-1', 'gone')).toStrictEqual({ ok: false, code: 'no-such-panel', message: 'Panel not found' })
  })

  it('names the actor running in a terminal panel, for its team toggle', () => {
    showPanel({ panelId: 'term', type: 'terminal', creatorActorId: human.id })
    terminalActors.set('ws-1/term', agent)

    expect(readPanelAttribution('ws-1', 'term')).toMatchObject({ ok: true, terminalActorId: agent.id })
  })

  it('names no terminal actor for a browser panel', () => {
    showPanel({ panelId: 'research-1', type: 'browser', browserJar: 'research', creatorActorId: human.id })
    terminalActors.set('ws-1/research-1', agent)

    const result = readPanelAttribution('ws-1', 'research-1')

    expect(result.ok).toBe(true)
    expect(result).not.toHaveProperty('terminalActorId')
  })

  it('takes the owner from a live claim, and clears it as soon as the claim is released', async () => {
    showPanel({ panelId: 'term', type: 'terminal', creatorActorId: human.id })
    const locks = getWorkspaceLockStore('ws-1')
    const holder = { actorId: agent.id, sessionKey: 'owner-test' }
    const claim = await locks.acquire('panel:term', holder)
    const claimed = readPanelAttribution('ws-1', 'term')

    locks.release(claim.id, holder)

    expect(claimed).toMatchObject({ ok: true, owner: agent.id })
    expect(readPanelAttribution('ws-1', 'term')).toMatchObject({ ok: true, owner: null })
  })
})
