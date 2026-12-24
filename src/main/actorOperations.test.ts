// Test Plans: phase-2-actors-and-ownership §4.3, phase-3-attribution §4.1
import fs from 'fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { Actor } from '../shared/types'
import { ACCENT_COLORS } from '../shared/colors'
import { createActorCapabilityStore } from './actorCapabilityStore'
import { createActorOperations } from './actorOperations'
import type { PanelWriteHistoryRecord } from './panelWriteHistory'
import { makeTestTemp } from '../test/testTempFolder'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = makeTestTemp('actor-operations-')
  tempDirs.push(dir)
  return dir
}

function actor(id: string, displayName: string): Actor {
  return { id, displayName, kind: 'agent', color: ACCENT_COLORS[1], createdAt: '2026-08-28T12:00:00.000Z' }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Phase 2.3 actor capability gates', () => {
  it('AUX-2.3.21 requireSpawn rejects a caller without a workspace grant', () => {
    const capabilityStore = createActorCapabilityStore({ dir: tempDir() })
    const operations = createActorOperations({ capabilityStore })
    const caller = actor('agent:caller', 'Caller')

    expect(() => operations.requireSpawn(caller))
      .toThrow(expect.objectContaining({ code: 'capability-missing' }))
  })

  it('T-U-2.3.12 rejects terminate without the exact target grant', () => {
    const capabilityStore = createActorCapabilityStore({ dir: tempDir() })
    const operations = createActorOperations({ capabilityStore })
    expect(() => operations.requireTerminate(
      actor('agent:caller', 'Caller'),
      actor('agent:target', 'Target'),
    )).toThrow(expect.objectContaining({ code: 'capability-missing' }))
  })

  it('T-U-2.3.13 rejects observe without the exact target grant', () => {
    const capabilityStore = createActorCapabilityStore({ dir: tempDir() })
    const operations = createActorOperations({ capabilityStore })
    expect(() => operations.requireObserve(
      actor('agent:caller', 'Caller'),
      actor('agent:target', 'Target'),
    )).toThrow(expect.objectContaining({ code: 'capability-missing' }))
  })

  it('T-U-2.3.14 exposes a callable task gate before a task verb exists', () => {
    const capabilityStore = createActorCapabilityStore({ dir: tempDir() })
    const operations = createActorOperations({ capabilityStore })
    expect(() => operations.requireTask(
      actor('agent:caller', 'Caller'),
      actor('agent:target', 'Target'),
    )).toThrow(expect.objectContaining({ code: 'capability-missing' }))
  })

  it('T-U-2.3.15 capability rejection names caller capability and target', () => {
    const capabilityStore = createActorCapabilityStore({ dir: tempDir() })
    const operations = createActorOperations({ capabilityStore })
    expect(() => operations.requireTerminate(
      actor('agent:caller', 'Caller'),
      actor('agent:target', 'Target'),
    )).toThrow("Actor Caller does not hold 'terminate' on Target")
  })
})

describe('Phase 2.3 actor read operations', () => {
  const now = Date.parse('2026-08-28T12:00:30.000Z')
  const human = { ...actor('human:a', 'Matt'), kind: 'human' as const }
  const caller = actor('agent:caller', 'Caller')
  const target = actor('agent:target', 'Target')
  const hidden = actor('agent:hidden', 'Hidden')
  const research = {
    panelId: 'research-1', workspaceId: 'ws', type: 'browser', title: 'Research',
    name: 'research', browserJar: 'research', ownerWindowId: 1, ownerWindowType: 'main',
  } as const
  const authenticated = {
    panelId: 'auth-1', workspaceId: 'ws', type: 'browser', title: 'Account',
    name: 'account', browserJar: 'authenticated', ownerWindowId: 1, ownerWindowType: 'main',
  } as const

  function record(actorId: string, targetId: string, secondsAgo: number): PanelWriteHistoryRecord {
    return {
      actorId, delegatedFrom: null, action: 'browser.click', targetId, targetKind: 'panel',
      timestamp: new Date(now - secondsAgo * 1000).toISOString(),
    }
  }

  function setup(options: {
    targetActor?: Actor
    signal?: 'active' | 'idle'
    currentTargetId?: string
    records?: PanelWriteHistoryRecord[]
  } = {}) {
    const capabilityStore = createActorCapabilityStore({ dir: tempDir() })
    const actors = [human, caller, options.targetActor ?? target, hidden]
    const panels = [research, authenticated]
    const records = options.records ?? []
    const operations = createActorOperations({
      capabilityStore,
      getActor: (id) => actors.find((candidate) => candidate.id === id),
      listActiveActors: () => actors.filter((candidate) => candidate.endedAt === undefined),
      getPanels: () => panels as never,
      wouldSee: (actorId, panelId) => panelId !== authenticated.panelId || actorId === human.id,
      activitySignal: () => options.signal,
      actorHistory: (_workspaceId, actorId) => records.filter((entry) => entry.actorId === actorId),
      panelHistory: (_workspaceId, panelId) => records.filter((entry) => entry.targetId === panelId),
      currentTargetId: () => options.currentTargetId,
      now: () => now,
    })
    return { capabilityStore, operations }
  }

  it('T-U-2.3.16 capabilities without an actor returns the caller grants', () => {
    const { capabilityStore, operations } = setup()
    capabilityStore.grantCapability(caller.id, 'spawn')
    expect(operations.listCapabilities(caller)).toStrictEqual([
      { holderActorId: caller.id, capability: 'spawn' },
    ])
  })

  it('T-U-3.1.25 returns colour only for actors already visible to the caller', () => {
    const { capabilityStore, operations } = setup()
    capabilityStore.grantCapability(caller.id, 'observe', target.id)
    const listed = operations.listActors(caller)
    expect(listed.map(({ id, color }) => ({ id, color }))).toStrictEqual([
      { id: caller.id, color: caller.color },
      { id: target.id, color: target.color },
    ])
    expect(listed.some((candidate) => candidate.id === hidden.id)).toBe(false)
  })

  it('T-U-2.3.17 named capabilities requires observe on the holder', () => {
    const { operations } = setup()
    expect(() => operations.listCapabilities(caller, target))
      .toThrow(expect.objectContaining({ code: 'capability-missing' }))
  })

  it('T-U-2.3.18 capabilities omits grants targeting an invisible panel', () => {
    const { capabilityStore, operations } = setup()
    capabilityStore.grantCapability(caller.id, 'observe', target.id)
    capabilityStore.grantCapability(target.id, 'observe', authenticated.panelId)
    expect(operations.listCapabilities(caller, target)).toStrictEqual([])
  })

  it('T-U-2.3.19 capabilities omits grants targeting an unobserved actor', () => {
    const { capabilityStore, operations } = setup()
    capabilityStore.grantCapability(caller.id, 'observe', target.id)
    capabilityStore.grantCapability(target.id, 'task', hidden.id)
    expect(operations.listCapabilities(caller, target)).toStrictEqual([])
  })

  it('T-U-2.3.20 status lifecycle is independent of current-target visibility', () => {
    const ended = { ...target, endedAt: '2026-08-28T12:00:29.000Z' }
    const { capabilityStore, operations } = setup({ targetActor: ended, currentTargetId: authenticated.panelId })
    capabilityStore.grantCapability(caller.id, 'observe', ended.id)
    expect(operations.status(caller, ended, 'ws')).toStrictEqual({ lifecycle: 'terminated', activity: 'idle' })
  })

  it('T-U-2.3.21 activity mirrors an armed signal and otherwise uses recent real writes', () => {
    const armed = setup({ signal: 'idle', records: [record(target.id, research.panelId, 5)] })
    armed.capabilityStore.grantCapability(caller.id, 'observe', target.id)
    expect(armed.operations.status(caller, target, 'ws').activity).toBe('idle')
    const fallback = setup({ records: [record(target.id, research.panelId, 5)] })
    fallback.capabilityStore.grantCapability(caller.id, 'observe', target.id)
    expect(fallback.operations.status(caller, target, 'ws').activity).toBe('active')
  })

  it('T-U-2.3.22 status includes a visible current target identity', () => {
    const { capabilityStore, operations } = setup({ currentTargetId: research.panelId })
    capabilityStore.grantCapability(caller.id, 'observe', target.id)
    expect(operations.status(caller, target, 'ws').currentTarget).toStrictEqual({
      id: research.panelId, displayName: research.name, kind: research.type,
    })
  })

  it('T-U-2.3.23 status omits an invisible current target', () => {
    const { capabilityStore, operations } = setup({ currentTargetId: authenticated.panelId })
    capabilityStore.grantCapability(caller.id, 'observe', target.id)
    expect(operations.status(caller, target, 'ws')).toStrictEqual({ lifecycle: 'running', activity: 'idle' })
  })

  it('T-U-2.3.24 status requires observe on the target actor', () => {
    const { operations } = setup()
    expect(() => operations.status(caller, target, 'ws'))
      .toThrow(expect.objectContaining({ code: 'capability-missing' }))
  })

  it('T-U-2.3.25 panel history uses panel visibility only and returns every actors write', () => {
    const records = [record(caller.id, research.panelId, 4), record(target.id, research.panelId, 3)]
    const { operations } = setup({ records })
    expect(operations.panelHistory(caller, 'ws', research.panelId)).toStrictEqual(records)
  })

  it('T-U-2.3.26 actor history requires observe and filters entries by panel visibility', () => {
    const records = [record(target.id, research.panelId, 4), record(target.id, authenticated.panelId, 3)]
    const { capabilityStore, operations } = setup({ records })
    expect(() => operations.actorHistory(caller, target, 'ws'))
      .toThrow(expect.objectContaining({ code: 'capability-missing' }))
    capabilityStore.grantCapability(caller.id, 'observe', target.id)
    expect(operations.actorHistory(caller, target, 'ws')).toStrictEqual([records[0]])
  })

  it('T-U-2.3.27 actor history is empty when every target panel is hidden', () => {
    const { capabilityStore, operations } = setup({
      records: [record(target.id, authenticated.panelId, 3)],
    })
    capabilityStore.grantCapability(caller.id, 'observe', target.id)
    expect(operations.actorHistory(caller, target, 'ws')).toStrictEqual([])
  })

  it('T-U-2.3.28 fallback is active at 29s and 30s and idle at 31s', () => {
    for (const [seconds, expected] of [[29, 'active'], [30, 'active'], [31, 'idle']] as const) {
      const { capabilityStore, operations } = setup({ records: [record(target.id, research.panelId, seconds)] })
      capabilityStore.grantCapability(caller.id, 'observe', target.id)
      expect(operations.status(caller, target, 'ws').activity, `${seconds}s`).toBe(expected)
    }
  })

  it('T-U-2.3.29 an armed active signal wins without a recent write', () => {
    const { capabilityStore, operations } = setup({ signal: 'active' })
    capabilityStore.grantCapability(caller.id, 'observe', target.id)
    expect(operations.status(caller, target, 'ws').activity).toBe('active')
  })

  it('AUX-2.3.01 a terminated actor that wrote five seconds ago is idle', () => {
    const ended = { ...target, endedAt: '2026-08-28T12:00:29.000Z' }
    const { capabilityStore, operations } = setup({
      targetActor: ended,
      records: [record(ended.id, research.panelId, 5)],
    })
    capabilityStore.grantCapability(caller.id, 'observe', ended.id)
    expect(operations.status(caller, ended, 'ws').activity).toBe('idle')
  })
})
