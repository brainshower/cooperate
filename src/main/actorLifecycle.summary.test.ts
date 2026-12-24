import { beforeEach, expect, vi, test } from 'vitest'
import type { Actor } from '../shared/types'
const f = vi.hoisted(() => ({ actor: undefined as Actor | undefined, terminate: vi.fn(), final: vi.fn(), update: vi.fn(), end: vi.fn() }))
vi.mock('./actorStore', () => ({ actorStore: { getActor: () => f.actor, updateMetadata: f.update, endActor: f.end } }))
vi.mock('./actorOperations', () => ({ actorOperations: { requireTerminate: vi.fn() } }))
vi.mock('./ipc/terminal', () => ({ terminateTerminalActorProcess: () => false }))
vi.mock('../agent/main/codingManager', () => ({ codingManager: { terminateActor: f.terminate } }))
vi.mock('./extensions/extensionHostReverse', () => ({ discardActorPanelTarget: vi.fn() }))
vi.mock('./agents/statsRuntime', () => ({ finalStats: f.final }))
import { terminateActorLifecycle } from './actorLifecycle'
const human: Actor = { id: 'human', displayName: 'Matt', kind: 'human', color: 'blue', createdAt: '2026-11-03T10:00:00Z' }
beforeEach(() => {
  vi.clearAllMocks()
  f.actor = { ...human, id: 'agent', kind: 'agent', host: 'pi' }
})
test('passes the human or agent initiator from the production termination entry point', async () => {
  f.terminate.mockResolvedValue(true)
  for (const caller of [human, { ...human, kind: 'agent' as const, displayName: 'Lead' }]) {
    await expect(terminateActorLifecycle(caller, 'agent', 'ws')).resolves.toMatchObject({ ok: true, process: 'coding-agent' })
    expect(f.terminate).toHaveBeenLastCalledWith('agent', { cause: 'terminated', by: { kind: caller.kind, actorId: caller.id, name: caller.displayName } })
  }
  expect(f.final).not.toHaveBeenCalled()
})
test('records a known termination reason even when the Pi process is already absent', async () => {
  f.terminate.mockResolvedValue(false)
  await expect(terminateActorLifecycle(human, 'agent', 'ws')).resolves.toMatchObject({ ok: true, process: null })
  expect(f.final).toHaveBeenCalledWith('agent', { cause: 'terminated', by: { kind: 'human', actorId: 'human', name: 'Matt' } }, 'stopped')
  expect(f.end).toHaveBeenCalledWith('agent')
})
