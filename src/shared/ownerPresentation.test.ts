import { describe, expect, it } from 'vitest'
import type { Actor } from './types'
import { ownerPresentation, actorChain } from './ownerPresentation'

const actor = (id: string, parentActorId?: string): Actor => ({ id, displayName: id, kind: id === 'Matt' ? 'human' : 'agent', color: '#123456', createdAt: '', parentActorId })
const actors = [actor('Matt'), actor('Joe', 'Matt'), actor('Scout', 'Joe'), actor('Reader', 'Scout')]
describe('owner presentation', () => {
  it('T-U-006 / T-U-008: user-only and invited-only items have no dot', () => {
    for (const kind of ['board', 'map', 'panel'] as const) expect(ownerPresentation({ kind, actors, owner: 'Matt', creator: 'Matt', worked: [] })).toStrictEqual({ dot: null, invite: kind !== 'panel' })
  })
  it('T-U-007 / T-U-008: recorded work survives a release and actor finish', () => {
    expect(ownerPresentation({ kind: 'board', actors: actors.map(a => ({ ...a, endedAt: 'today' })), creator: 'Scout', worked: ['Scout'] }).dot?.id).toBe('Matt')
  })
  it.each([['Joe', undefined], ['Scout', 'Joe'], ['Reader', 'Scout'], ['Matt', undefined]])('T-U-009 / T-U-011: %s has immediate parent %s', (owner, parent) => {
    const result = ownerPresentation({ kind: 'panel', actors, owner, worked: ['Scout'] })
    expect(result.dot?.id).toBe(owner)
    expect(result.parentDot?.id).toBe(parent)
  })
  it('T-U-012: no session means no dot; ended parents are omitted', () => {
    expect(ownerPresentation({ kind: 'panel', actors, worked: [] }).dot).toBeNull()
    expect(ownerPresentation({ kind: 'panel', actors: actors.map(a => a.id === 'Joe' ? { ...a, endedAt: 'today' } : a), owner: 'Scout' }).parentDot).toBeNull()
  })
  it('T-U-013: pure, cycle-safe chains exclude the human', () => {
    const input = { kind: 'panel' as const, actors, owner: 'Reader' }
    const before = JSON.stringify(input)
    expect(ownerPresentation(input)).toStrictEqual(ownerPresentation(input))
    expect(JSON.stringify(input)).toBe(before)
    expect(actorChain(actors[3], actors)).toBe('Joe › Scout › Reader')
  })
})

it.each([
  ['created only', { creator: 'Scout' }], ['wrote only', { worked: ['Scout'] }], ['proposed only', { worked: ['Reader'] }],
])('T-U-007: %s independently reveals the current human owner', (_label, evidence) => {
  expect(ownerPresentation({ kind: 'board', actors, owner: 'Matt', ...evidence }).dot?.id).toBe('Matt')
})
it.each([
  ["Joe's panel", 'panel', 'Joe', 'Joe', 'Joe', undefined],
  ["Joe's item", 'board', 'Joe', 'Joe', 'Joe', undefined],
  ["Scout's panel", 'panel', 'Scout', 'Scout', 'Scout', 'Joe'],
  ["Scout's browser", 'panel', 'Scout', 'Scout', 'Scout', 'Joe'],
  ['after take-over', 'panel', 'Matt', 'Scout', 'Matt', undefined],
  ['after return', 'panel', 'Scout', 'Scout', 'Scout', 'Joe'],
  ['after Scout finishes', 'panel', 'Joe', 'Scout', 'Joe', undefined],
  ['user-only item', 'board', 'Matt', 'Matt', undefined, undefined],
  ["Reader's item", 'map', 'Reader', 'Reader', 'Reader', 'Scout'],
] as const)('T-U-011: Research example %s', (_label, kind, owner, creator, dot, parent) => {
  const result = ownerPresentation({ kind, actors, owner, creator })
  expect(result.dot?.id).toBe(dot); expect(result.parentDot?.id).toBe(parent)
})
