// Test Plan: phase-2-actors-and-ownership §4.3, phase-2-actors-and-ownership §4.5
import fs from 'fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { Actor, WindowPanelInfo } from '../shared/types'
import { ACCENT_COLORS, HUMAN_ACTOR_COLOR } from '../shared/colors'
import { createActorActivity } from './actorActivity'
import { createActorCapabilityStore } from './actorCapabilityStore'
import { createActorOperations } from './actorOperations'
import { createPanelVisibility } from './panelVisibility'
import type { PanelWriteHistoryRecord } from './panelWriteHistory'
import { makeTestTemp } from '../test/testTempFolder'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = makeTestTemp('actor-operations-integration-')
  tempDirs.push(dir)
  return dir
}

const createdAt = '2026-08-28T12:00:00.000Z'
const human: Actor = { id: 'human:one', displayName: 'Matt', kind: 'human', color: HUMAN_ACTOR_COLOR, createdAt }
const caller: Actor = { id: 'agent:a', displayName: 'Agent A', kind: 'agent', color: ACCENT_COLORS[1], createdAt }
const target: Actor = { id: 'agent:b', displayName: 'Agent B', kind: 'agent', color: ACCENT_COLORS[2], createdAt }
const actors = [human, caller, target]
const panels = [
  {
    panelId: 'research-1', workspaceId: 'ws', type: 'browser', title: 'Research',
    browserJar: 'research', ownerWindowId: 1, ownerWindowType: 'main',
  },
  {
    panelId: 'auth-1', workspaceId: 'ws', type: 'browser', title: 'Account',
    browserJar: 'authenticated', ownerWindowId: 1, ownerWindowType: 'main',
  },
] as WindowPanelInfo[]

function record(targetId: string): PanelWriteHistoryRecord {
  return {
    actorId: target.id,
    delegatedFrom: null,
    action: 'browser.click',
    targetId,
    targetKind: 'panel',
    timestamp: '2026-08-28T12:00:00.000Z',
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Phase 2.3 actor operations host integration', () => {
  function setup(records: PanelWriteHistoryRecord[] = [], currentTargetId?: string) {
    const capabilityStore = createActorCapabilityStore({ dir: tempDir() })
    const visibility = createPanelVisibility({
      getActor: (actorId) => actors.find((actor) => actor.id === actorId),
      getPanels: () => panels,
    })
    const activity = createActorActivity()
    const operations = createActorOperations({
      capabilityStore,
      getActor: (actorId) => actors.find((actor) => actor.id === actorId),
      listActiveActors: () => actors,
      getPanels: () => panels,
      wouldSee: visibility.wouldSee,
      activitySignal: activity.signal,
      actorHistory: (_workspaceId, actorId) => records.filter((entry) => entry.actorId === actorId),
      currentTargetId: () => currentTargetId,
    })
    return { activity, capabilityStore, operations }
  }

  it('T-I-2.3.01 returns the exact observe grants wired for a new agent', () => {
    const { capabilityStore, operations } = setup()
    capabilityStore.wireNewActor(human.id, caller, [human, target])

    expect(operations.listCapabilities(caller)).toStrictEqual([
      { holderActorId: caller.id, capability: 'observe', targetActorId: human.id },
      { holderActorId: caller.id, capability: 'observe', targetActorId: target.id },
    ])
  })

  it('T-I-2.3.02 derives running human status from the host activity signal', () => {
    const { activity, capabilityStore, operations } = setup()
    capabilityStore.wireNewActor(human.id, caller, [human, target])
    activity.arm(human.id, 'active')

    expect(operations.status(caller, human, 'ws')).toStrictEqual({
      lifecycle: 'running',
      activity: 'active',
    })
  })

  it('T-I-2.3.03 filters authenticated-panel records through real visibility', () => {
    const research = record('research-1')
    const authenticated = record('auth-1')
    const { capabilityStore, operations } = setup([research, authenticated])
    capabilityStore.wireNewActor(human.id, caller, [human, target])

    expect(operations.actorHistory(caller, target, 'ws')).toStrictEqual([research])
  })

  it('T-U-2.5.18 returns a confirmation payload for an active target', () => {
    const { activity, capabilityStore, operations } = setup([], 'research-1')
    capabilityStore.wireNewActor(human.id, target, [human, caller])
    activity.arm(target.id, 'active')

    expect(operations.destructiveConfirmation(human, target, 'ws')).toStrictEqual({
      actor: { id: target.id, displayName: 'Agent B', kind: 'agent' },
      activity: 'active',
      currentTarget: { id: 'research-1', displayName: 'Research', kind: 'browser' },
    })
  })

  it('T-U-2.5.19 returns no confirmation for an idle target', () => {
    const { capabilityStore, operations } = setup([], 'research-1')
    capabilityStore.wireNewActor(human.id, target, [human, caller])

    expect(operations.destructiveConfirmation(human, target, 'ws')).toBeNull()
  })

  it('T-U-2.5.23 names the target, activity, panel override, and visible current target', () => {
    const { activity, capabilityStore, operations } = setup([], 'research-1')
    capabilityStore.wireNewActor(human.id, target, [human, caller])
    activity.arm(target.id, 'active')

    expect(operations.destructiveConfirmation(human, target, 'ws', panels[0])).toStrictEqual({
      actor: { id: target.id, displayName: 'Agent B', kind: 'agent' },
      activity: 'active',
      panel: { id: 'research-1', displayName: 'Research', kind: 'browser' },
      currentTarget: { id: 'research-1', displayName: 'Research', kind: 'browser' },
    })
  })

  it('T-U-2.5.24 omits an authenticated current-target panel from an agent caller', () => {
    const { activity, capabilityStore, operations } = setup([], 'auth-1')
    capabilityStore.wireNewActor(human.id, caller, [human, target])
    capabilityStore.grantCapability(caller.id, 'observe', target.id)
    activity.arm(target.id, 'active')

    expect(operations.destructiveConfirmation(caller, target, 'ws')).toStrictEqual({
      actor: { id: target.id, displayName: 'Agent B', kind: 'agent' },
      activity: 'active',
    })
  })
})
