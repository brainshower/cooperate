// Test Plan: phase-3-attribution §4.1
import { describe, expect, it } from 'vitest'
import type { Actor } from '../shared/types'
import {
  ACCENT_PALETTE,
  HUMAN_ACTOR_COLOR,
} from '../shared/colors'
import { assignActorColor } from './actorColor'

const createdAt = '2026-09-01T12:00:00.000Z'

function actor(
  id: string,
  color: string,
  options: Partial<Pick<Actor, 'kind' | 'createdAt' | 'endedAt'>> = {},
): Actor {
  return {
    id,
    displayName: id,
    kind: options.kind ?? 'agent',
    color,
    createdAt: options.createdAt ?? createdAt,
    ...(options.endedAt ? { endedAt: options.endedAt } : {}),
  }
}

describe('Phase 3.1 actor colour assignment', () => {
  const palette = ACCENT_PALETTE.map((slot) => slot.workspace)

  it('T-U-3.1.03 always returns a configured palette colour', () => {
    expect(palette).toContain(assignActorColor([], 'agent'))
    expect(palette).toContain(assignActorColor([], 'human'))
    expect(palette).toContain(assignActorColor(
      palette.slice(1).map((color, index) => actor(`agent:${index}`, color)),
      'agent',
    ))
  })

  it('T-U-3.1.06 reuses the slot whose live holder used it least recently', () => {
    const existing = palette.slice(1).map((color, index) => actor(`agent:${index}`, color, {
      createdAt: new Date(Date.parse(createdAt) + (6 - index) * 1000).toISOString(),
    }))
    // The second holder makes palette[7] recent: per-slot recency is the most
    // recent holder, leaving the high-index palette[6] slot as the true LRU.
    existing.push(actor('agent:shared-slot', palette[7], {
      createdAt: new Date(Date.parse(createdAt) + 7000).toISOString(),
    }))
    expect(assignActorColor(existing, 'agent')).toBe(palette[6])
  })

  it('T-U-3.1.07 is deterministic for identical input', () => {
    const existing = [actor('agent:a', palette[1])]
    expect(assignActorColor(existing, 'agent')).toBe(assignActorColor(existing, 'agent'))
  })

  it('T-U-3.1.08 breaks equally-stale slot ties by palette index', () => {
    const existing = palette.slice(1).map((color, index) => actor(`agent:${index}`, color))
    expect(assignActorColor(existing, 'agent')).toBe(palette[1])
  })

  it('T-U-3.1.09 treats an ended actor slot as free', () => {
    const existing = [actor('agent:ended', palette[1], { endedAt: createdAt })]
    expect(assignActorColor(existing, 'agent')).toBe(palette[1])
  })

  it('T-U-3.1.12 never assigns the live human reserved slot to an agent', () => {
    const human = actor('human:one', HUMAN_ACTOR_COLOR, { kind: 'human' })
    expect(assignActorColor([human], 'agent')).not.toBe(HUMAN_ACTOR_COLOR)
    const exhausted = [human, ...palette.slice(1).map((color, index) => actor(`agent:${index}`, color))]
    expect(assignActorColor(exhausted, 'agent')).not.toBe(HUMAN_ACTOR_COLOR)
  })

  it('T-U-3.1.13 makes the reserved slot available after the human moves', () => {
    const movedHuman = actor('human:one', palette[1], { kind: 'human' })
    expect(assignActorColor([movedHuman], 'agent')).toBe(HUMAN_ACTOR_COLOR)
  })
})
