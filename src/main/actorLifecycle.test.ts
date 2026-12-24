// Test Plan: phase-2-actors-and-ownership §4.5
import { describe, expect, it, vi } from 'vitest'
import type { Actor } from '../shared/types'
import { ACCENT_COLORS, HUMAN_ACTOR_COLOR } from '../shared/colors'
import { createActorLifecycle } from './actorLifecycle'

const createdAt = '2026-09-01T00:00:00.000Z'
const caller: Actor = { id: 'human:one', displayName: 'Matt', kind: 'human', color: HUMAN_ACTOR_COLOR, createdAt }
const target = (): Actor => ({
  id: 'agent:codex:target', displayName: 'Builder', kind: 'agent', color: ACCENT_COLORS[1], createdAt,
})

describe('actor lifecycle termination machinery', () => {
  it('T-U-2.5.26 terminates the process, ends the actor, releases state, and discards its target', async () => {
    const actor = target()
    const terminateProcess = vi.fn(async () => { expect(actor.outcome).toBe('aborted'); return 'terminal' as const })
    const endActor = vi.fn(() => { actor.endedAt = '2026-09-01T00:01:00.000Z' })
    const discardCurrentTarget = vi.fn()
    const lifecycle = createActorLifecycle({
      recordAborted: () => { actor.outcome = 'aborted' },
      getActor: (id) => id === actor.id ? actor : undefined,
      requireTerminate: vi.fn(),
      terminateProcess,
      endActor,
      discardCurrentTarget,
    })

    await expect(lifecycle.terminate(caller, actor.id, 'ws-1')).resolves.toStrictEqual({
      ok: true, actorId: actor.id, process: 'terminal', alreadyTerminated: false,
    })
    expect(terminateProcess).toHaveBeenCalledWith(actor.id)
    expect(endActor).toHaveBeenCalledWith(actor.id)
    expect(discardCurrentTarget).toHaveBeenCalledWith('ws-1', actor.id)
    expect(actor.endedAt).toBeDefined()
  })

  it('T-U-2.5.28 returns the exact capability rejection without touching the process', async () => {
    const actor = target()
    const terminateProcess = vi.fn()
    const lifecycle = createActorLifecycle({
      getActor: () => actor,
      requireTerminate: () => { throw Object.assign(
        new Error("Actor Matt does not hold 'terminate' on Builder"),
        { code: 'capability-missing' },
      ) },
      terminateProcess,
      recordAborted: vi.fn(),
      endActor: vi.fn(),
      discardCurrentTarget: vi.fn(),
    })

    await expect(lifecycle.terminate(caller, actor.id, 'ws-1')).resolves.toStrictEqual({
      ok: false,
      code: 'capability-missing',
      message: "Actor Matt does not hold 'terminate' on Builder",
    })
    expect(terminateProcess).not.toHaveBeenCalled()
  })

  it('T-U-2.5.29 hides an unknown actor behind no-such-actor', async () => {
    const lifecycle = createActorLifecycle({
      getActor: () => undefined,
      requireTerminate: vi.fn(),
      terminateProcess: vi.fn(),
      recordAborted: vi.fn(),
      endActor: vi.fn(),
      discardCurrentTarget: vi.fn(),
    })
    await expect(lifecycle.terminate(caller, 'missing', 'ws-1')).resolves.toStrictEqual({
      ok: false, code: 'no-such-actor', message: 'Actor not found',
    })
  })

  it('T-U-2.5.30 already-terminated actors succeed idempotently without signalling again', async () => {
    const actor = { ...target(), endedAt: '2026-09-01T00:00:30.000Z' }
    const terminateProcess = vi.fn()
    const lifecycle = createActorLifecycle({
      getActor: () => actor,
      requireTerminate: vi.fn(),
      terminateProcess,
      recordAborted: vi.fn(),
      endActor: vi.fn(),
      discardCurrentTarget: vi.fn(),
    })

    await expect(lifecycle.terminate(caller, actor.id, 'ws-1')).resolves.toStrictEqual({
      ok: true, actorId: actor.id, process: null, alreadyTerminated: true,
    })
    expect(terminateProcess).not.toHaveBeenCalled()
  })
})
