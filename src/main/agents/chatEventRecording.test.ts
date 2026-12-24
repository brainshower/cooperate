// Test Plan: pi-agent-panel §4.3.3, pi-agent-panel §4.3.4
import { expect, vi, test } from 'vitest'
import type { Actor } from '../../shared/types'
const records = vi.hoisted(() => ({ actors: new Map<string, Actor>(), append: vi.fn(async () => ({ id: 'event' })) }))
vi.mock('../actorStore', () => ({ actorStore: { getActor: (id: string) => records.actors.get(id) } }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: { appendActorChatEvent: records.append } }))
import { goalChatEvents, closedOutcome, recordClose } from './chatEventRecording'
test('T-U-088 T-U-129 spawn goal belongs only to worker; parent changes appear in both chats', () => {
  const actor = { id: 'w', parentActorId: 'p', displayName: 'Worker' } as Actor
  const parent = { id: 'p', displayName: 'Lead' } as Actor
  const record = { actorId: 'w', from: null, to: 'Read', by: { kind: 'agent' as const, actorId: 'p' }, at: 'now' }
  expect(goalChatEvents(record, actor, parent).map(row => row.actorId)).toStrictEqual(['w'])
  const changed = goalChatEvents({ ...record, from: 'Old' }, actor, parent)
  expect(changed.map(row => row.actorId)).toStrictEqual(['w', 'p'])
  expect(changed[1].event).toMatchObject({ subject: 'Worker', by: { name: 'Lead' }, from: 'Old' })
})
test('return outcomes use the specified display words', () => {
  expect(['aborted', 'escalate', 'handoff'].map(value => closedOutcome(value as 'aborted'))).toStrictEqual(['stopped', 'escalated', 'handed-off'])
})

test('T-U-128 close writer preserves human/agent/end attribution and ignores human parents and rolled-back actors', async () => {
  records.actors.set('p', { id: 'p', kind: 'agent', host: 'pi' } as Actor)
  const worker = { id: 'w', parentActorId: 'p', displayName: 'Worker' } as Actor
  records.actors.set('w', worker)
  for (const how of ['window closed by Lead', 'window closed by you', 'ended without returning']) {
    records.append.mockClear()
    await recordClose(worker, how)
    expect(records.append).toHaveBeenCalledExactlyOnceWith('p', expect.objectContaining({ kind: 'close', actorId: 'w', how }))
  }
  records.append.mockClear()
  records.actors.delete('w')
  await recordClose(worker, 'ended without returning')
  expect(records.append).not.toHaveBeenCalled()
  records.actors.set('w', worker)
  records.actors.set('p', { id: 'p', kind: 'human' } as Actor)
  await recordClose(worker, 'window closed by you')
  expect(records.append).not.toHaveBeenCalled()
})

test('T-U-107 refused human and agent goal changes publish no event', async () => {
  const { createAgentGoalService } = await import('./agentGoal')
  const updateMetadata = vi.fn()
  const goals = createAgentGoalService({ getActor: id => records.actors.get(id), updateMetadata })
  const publish = vi.fn(); goals.subscribe(publish)
  const worker = { id: 'child', parentActorId: 'parent', kind: 'agent', host: 'pi' } as Actor
  records.actors.set('child', worker)
  expect(() => goals.setByHuman('child', '')).toThrow()
  expect(() => goals.setByAgent(worker, 'Forbidden self goal')).toThrow()
  expect(publish).not.toHaveBeenCalled(); expect(updateMetadata).not.toHaveBeenCalled()
})

test('new close and goal events carry a code beside the English words', async () => {
  records.actors.set('p', { id: 'p', kind: 'agent', host: 'pi' } as Actor)
  const worker = { id: 'w', parentActorId: 'p', displayName: 'Worker' } as Actor
  records.actors.set('w', worker)
  records.append.mockClear()
  await recordClose(worker, 'window closed by Lead', { code: 'window-closed', by: 'Lead' })
  expect(records.append).toHaveBeenCalledExactlyOnceWith('p', expect.objectContaining({ kind: 'close', how: 'window closed by Lead', cause: { code: 'window-closed', by: 'Lead' } }))
  const record = { actorId: 'w', from: null, to: 'Read', at: 'now' }
  const lead = { id: 'p', displayName: 'Lead' } as Actor
  expect(goalChatEvents({ ...record, by: { kind: 'human' } }, worker)[0].event.by).toStrictEqual({ kind: 'human', name: 'you', who: 'you' })
  expect(goalChatEvents({ ...record, by: { kind: 'agent', actorId: 'w' } }, worker, worker)[0].event.by).toStrictEqual({ kind: 'agent', actorId: 'w', name: 'the agent', who: 'agent' })
  expect(goalChatEvents({ ...record, by: { kind: 'agent', actorId: 'gone' } }, worker)[0].event.by).toStrictEqual({ kind: 'agent', actorId: 'gone', name: 'the agent', who: 'agent' })
  expect(goalChatEvents({ ...record, by: { kind: 'agent', actorId: 'p' } }, worker, lead)[0].event.by).toStrictEqual({ kind: 'agent', actorId: 'p', name: 'Lead' })
})
