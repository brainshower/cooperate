// Test Plan: pi-agent-panel §4.1.2
import { describe, expect, it } from 'vitest'
import type { Actor } from '../../shared/types'
import { createAgentGoalService } from './agentGoal'

describe('goal authority', () => {
  function fixture() {
    const actors = new Map(['primary', 'child', 'sibling', 'grandchild', 'closed'].map(id => [id, {
      id, kind: 'agent', host: 'pi', goal: 'Original',
      ...(id === 'primary' ? {} : { parentActorId: id === 'grandchild' ? 'child' : 'primary' }),
      ...(id === 'closed' ? { endedAt: '2026-01-01' } : {}),
    } as Actor]))
    const service = createAgentGoalService({ getActor: id => actors.get(id), updateMetadata: (id, metadata) => {
      const actor = { ...actors.get(id)!, ...metadata }; actors.set(id, actor); return actor
    } })
    const records: unknown[] = []; service.subscribe(record => records.push(record))
    return { actors, service, records }
  }
  it('T-U-004 T-U-005 T-U-008 records primary, direct-child and human edits', () => {
    const { service, actors, records } = fixture()
    expect(service.setByAgent(actors.get('primary')!, '  New goal  ')).toStrictEqual({ ok: true, previous: 'Original' })
    service.setByAgent(actors.get('primary')!, 'Child goal', 'child')
    service.setByHuman('child', 'Human goal')
    expect(actors.get('primary')?.goal).toBe('New goal')
    expect(records).toStrictEqual([
      expect.objectContaining({ actorId: 'primary', from: 'Original', to: 'New goal', by: { kind: 'agent', actorId: 'primary' } }),
      expect.objectContaining({ actorId: 'child', by: { kind: 'agent', actorId: 'primary' } }),
      expect.objectContaining({ actorId: 'child', by: { kind: 'human' } }),
    ])
  })
  it('T-U-006 T-U-009 refuses unauthorized, closed and invalid edits without mutation', () => {
    const { service, actors, records } = fixture()
    expect(() => service.setByAgent(actors.get('child')!, 'New')).toThrow("A sub-agent's goal is set by the agent that spawned it.")
    for (const id of ['primary', 'sibling', 'unknown']) expect(() => service.setByAgent(actors.get('child')!, 'New', id)).toThrow('not your direct sub-agent')
    expect(() => service.setByAgent(actors.get('primary')!, 'New', 'grandchild')).toThrow('not your direct sub-agent')
    expect(() => service.setByAgent(actors.get('primary')!, 'New', 'closed')).toThrow('closed')
    for (const goal of ['', '  ', '😀'.repeat(111)]) expect(() => service.setByHuman('child', goal)).toThrow('A goal must be 1–110 characters.')
    expect(() => service.setByHuman('unknown', 'New')).toThrow('Unknown actor')
    expect(records).toStrictEqual([])
    expect([...actors.values()].every(actor => actor.goal === 'Original')).toBe(true)
  })
  it('lets a person rename a chat whose agent has ended', () => {
    const { service, actors, records } = fixture()
    expect(service.setByHuman('closed', '  Old chat, new name  ')).toStrictEqual({ ok: true, previous: 'Original' })
    expect(actors.get('closed')).toMatchObject({ goal: 'Old chat, new name', endedAt: '2026-01-01' })
    expect(records).toStrictEqual([expect.objectContaining({ actorId: 'closed', to: 'Old chat, new name', by: { kind: 'human' } })])
    expect(() => service.setByHuman('closed', '😀'.repeat(111))).toThrow('A goal must be 1–110 characters.')
  })
})
