// Test Plan: phase-2-actors-and-ownership §4.3
import fs from 'fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { Actor, ActorCapability } from '../shared/types'
import { ACCENT_COLORS } from '../shared/colors'
import { createActorCapabilityStore } from './actorCapabilityStore'
import { makeTestTemp } from '../test/testTempFolder'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = makeTestTemp('actor-capabilities-')
  tempDirs.push(dir)
  return dir
}

function actor(id: string, kind: Actor['kind'] = 'agent'): Actor {
  return {
    id,
    displayName: id,
    kind,
    color: ACCENT_COLORS[1],
    createdAt: '2026-08-28T12:00:00.000Z',
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Phase 2.3 actor capability store', () => {
  it('T-U-2.3.01 records the grant shape and rejects unknown capability names', () => {
    const store = createActorCapabilityStore({ dir: tempDir() })
    expect(store.grantCapability('human:a', 'spawn')).toStrictEqual({
      holderActorId: 'human:a',
      capability: 'spawn',
    })
    expect(() => store.grantCapability('human:a', 'unknown' as ActorCapability))
      .toThrow("Unknown actor capability 'unknown'")
  })

  it('T-U-2.3.02 requires spawn grants to be workspace-level', () => {
    const store = createActorCapabilityStore({ dir: tempDir() })
    expect(() => store.grantCapability('human:a', 'spawn', 'agent:b'))
      .toThrow("Capability 'spawn' must not name a target actor")
  })

  it('T-U-2.3.03 requires actor targets for terminate observe and task', () => {
    const store = createActorCapabilityStore({ dir: tempDir() })
    for (const capability of ['terminate', 'observe', 'task'] as const) {
      expect(() => store.grantCapability('human:a', capability))
        .toThrow(`Capability '${capability}' requires a target actor`)
    }
  })

  it('T-U-2.3.04 persists capability records across a store restart', () => {
    const dir = tempDir()
    const first = createActorCapabilityStore({ dir })
    first.grantCapability('human:a', 'spawn')
    first.grantCapability('human:a', 'observe', 'agent:b')
    first.flushSync()

    expect(createActorCapabilityStore({ dir }).capabilitiesFor('human:a')).toStrictEqual([
      { holderActorId: 'human:a', capability: 'spawn' },
      { holderActorId: 'human:a', capability: 'observe', targetActorId: 'agent:b' },
    ])
  })

  it('T-U-2.3.05 first-run wiring grants the human workspace spawn', () => {
    const store = createActorCapabilityStore({ dir: tempDir() })
    const human = actor('human:a', 'human')
    store.bootstrapFirstRun(human.id, [human])
    expect(store.hasCapability(human.id, 'spawn')).toBe(true)
  })

  it('T-U-2.3.06 first-run wiring grants human lifecycle capabilities on every existing actor', () => {
    const store = createActorCapabilityStore({ dir: tempDir() })
    const human = actor('human:a', 'human')
    const existing = [human, actor('agent:b'), actor('agent:c')]
    store.bootstrapFirstRun(human.id, existing)

    for (const target of existing) {
      for (const capability of ['terminate', 'observe', 'task'] as const) {
        expect(store.hasCapability(human.id, capability, target.id)).toBe(true)
      }
    }
  })

  it('AUX-2.3.02 first-run bootstrap marker preserves later revocations', () => {
    const store = createActorCapabilityStore({ dir: tempDir() })
    const human = actor('human:a', 'human')
    const target = actor('agent:b')
    store.bootstrapFirstRun(human.id, [human, target])
    store.revokeCapability(human.id, 'observe', target.id)
    store.bootstrapFirstRun(human.id, [human, target])
    expect(store.hasCapability(human.id, 'observe', target.id)).toBe(false)
  })

  it('T-U-2.3.07 actor creation grants the human lifecycle capabilities on the new actor', () => {
    const store = createActorCapabilityStore({ dir: tempDir() })
    const human = actor('human:a', 'human')
    const created = actor('agent:c')
    store.wireNewActor(human.id, created, [human, actor('agent:b')])

    for (const capability of ['terminate', 'observe', 'task'] as const) {
      expect(store.hasCapability(human.id, capability, created.id)).toBe(true)
    }
  })

  it('T-U-2.3.08 actor creation grants the new actor observe on every existing actor', () => {
    const store = createActorCapabilityStore({ dir: tempDir() })
    const human = actor('human:a', 'human')
    const existing = [human, actor('agent:b')]
    const created = actor('agent:c')
    store.wireNewActor(human.id, created, existing)

    expect(existing.map((target) => store.hasCapability(created.id, 'observe', target.id)))
      .toStrictEqual([true, true])
  })

  it('T-U-2.3.09 actor creation grants every existing actor observe on the new actor', () => {
    const store = createActorCapabilityStore({ dir: tempDir() })
    const human = actor('human:a', 'human')
    const existing = [human, actor('agent:b')]
    const created = actor('agent:c')
    store.wireNewActor(human.id, created, existing)

    expect(existing.map((holder) => store.hasCapability(holder.id, 'observe', created.id)))
      .toStrictEqual([true, true])
  })

  it('T-U-2.3.10 actor creation grants no non-human task terminate or spawn defaults', () => {
    const store = createActorCapabilityStore({ dir: tempDir() })
    const human = actor('human:a', 'human')
    const existingAgent = actor('agent:b')
    const created = actor('agent:c')
    store.wireNewActor(human.id, created, [human, existingAgent])

    expect(store.capabilitiesFor(existingAgent.id)).toStrictEqual([
      { holderActorId: existingAgent.id, capability: 'observe', targetActorId: created.id },
    ])
    expect(store.capabilitiesFor(created.id)).toStrictEqual([
      { holderActorId: created.id, capability: 'observe', targetActorId: human.id },
      { holderActorId: created.id, capability: 'observe', targetActorId: existingAgent.id },
    ])
  })
})
