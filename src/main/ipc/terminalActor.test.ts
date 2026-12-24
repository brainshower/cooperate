// Phase 23 sub-phase 2 (Always-On Server), REQ-008 AC1 and AC4, BUG-10.
// Test Plan: always-on-server §4.2.3
import fs from 'fs'
import { afterEach, describe, expect, it } from 'vitest'
import { HUMAN_PROCESS_SESSION_KEY } from '../../shared/actorIds'
import { englishT } from '../../shared/i18n'
import { createActorCapabilityStore } from '../actorCapabilityStore'
import { createActorStore } from '../actorStore'
import { resolveTerminalCaller } from './terminalActor'
import { makeTestTemp } from '../../test/testTempFolder'

const tempDirs: string[] = []

/** A real actor store in a temporary folder, as this app's process would start it. */
function thisApp() {
  const dir = makeTestTemp('terminal-actor-')
  tempDirs.push(dir)
  let sequence = 0
  const store = createActorStore({
    dir,
    now: () => '2026-12-08T12:00:00.000Z',
    uuid: () => `this-app-${++sequence}`,
    capabilityStore: createActorCapabilityStore({ dir }),
  })
  const human = store.initializeProcess('matt')
  return { store, human }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('T-U-23.2.09 a terminal starts for any human creator; agents keep their identity', () => {
  it('T-U-23.2.09 a panel made by another app\'s human starts as this app\'s own human', () => {
    const { store, human } = thisApp()
    const otherAppsHuman = 'human:0b6f1d2e-7c43-4a8e-9b1f-5d2c0e9a7f31'
    expect(store.getActor(otherAppsHuman)).toBeUndefined()

    const caller = resolveTerminalCaller(otherAppsHuman, store)

    expect(caller?.id).toBe(human.id)
    expect(caller?.kind).toBe('human')
  })

  it('T-U-23.2.09 this app\'s own human, the process key and no creator all start as the human', () => {
    const { store, human } = thisApp()
    expect(resolveTerminalCaller(human.id, store)?.id).toBe(human.id)
    expect(resolveTerminalCaller(HUMAN_PROCESS_SESSION_KEY, store)?.id).toBe(human.id)
    expect(resolveTerminalCaller(undefined, store)?.id).toBe(human.id)
  })

  it('T-U-23.2.09 a known agent creator keeps its own identity, never the person', () => {
    const { store, human } = thisApp()
    const agent = store.registerTerminalAgent('codex', 'worker-1', 'Worker')

    const caller = resolveTerminalCaller(agent.id, store)

    expect(caller?.id).toBe(agent.id)
    expect(caller?.id).not.toBe(human.id)
    expect(caller?.kind).toBe('agent')
  })

  it('T-U-23.2.09 an agent creator this app does not know is refused, not run as the person', () => {
    const { store } = thisApp()
    expect(resolveTerminalCaller('agent:codex:unknown-session', store)).toBeNull()
    expect(resolveTerminalCaller('cate-agent:ws:gone', store)).toBeNull()
  })

  it('T-U-23.2.09 a foreign human with no human bound in this process is refused (no person to stand in)', () => {
    const { store } = thisApp()
    store.unbind(HUMAN_PROCESS_SESSION_KEY)
    expect(resolveTerminalCaller('human:from-another-app', store)).toBeNull()
  })

  it('T-U-23.2.09 the refusal message names no internal id or code', () => {
    const message = englishT('main:terminalRequests.spawnRequiresIdentity')
    expect(message.length).toBeGreaterThan(0)
    expect(message).not.toMatch(/human:|agent:|cate-agent:|srv_|no-actor-binding/)
  })
})
