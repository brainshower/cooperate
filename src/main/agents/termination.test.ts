// Test Plan: phase-5-multi-agent-research §4.2
import { describe, expect, it, vi, test } from 'vitest'
import type { Actor } from '../../shared/types'
import type { SpawnCaller } from '../../shared/teams'
import { createTeamTerminator } from './termination'
import { createWorkerResults } from './workerResults'

function fixture() {
  const actors = new Map(['lead', 'child', 'grandchild', 'sibling', 'outsider'].map(id => [id, { id, displayName: id, kind: 'agent', ...(id === 'child' || id === 'sibling' ? { parentActorId: 'lead' } : id === 'grandchild' ? { parentActorId: 'child' } : {}) } as Actor]))
  const caller: SpawnCaller = { actor: actors.get('lead')!, workspaceId: 'workspace', sessionKey: 'session' }
  const events: string[] = []
  const results = createWorkerResults({
    actor: id => actors.get(id), cards: async () => [], now: () => 1000,
    disposition: async run => ({ cardsReleased: [`card-${run.worker.actorId}`], panelsKept: ['shared', `private-${run.worker.actorId}`] }),
    persist: (id, result) => { actors.set(id, { ...actors.get(id)!, outcome: result.outcome, endedAt: 'ended' }) },
    deliver: async () => {}, escalate: async () => {},
  })
  for (const id of ['child', 'grandchild', 'sibling']) results.registerWorker(caller, {
    role: 'researcher', task: 'Read', goal: 'Complete task', taskText: 'Read', host: 'pi', lifetime: 'one-shot', tools: ['read'], grants: [], systemPrompt: 'Rules',
  }, { actorId: id, panelId: `panel-${id}`, displayName: id })
  const descendants = (id: string): Actor[] => { const actor = actors.get(id); return actor ? [actor, ...[...actors.values()].filter(item => item.parentActorId === id).flatMap(item => descendants(item.id))] : [] }
  const deps = {
    actor: (id: string) => actors.get(id), descendants,
    requireTerminate: vi.fn(),
    settle: vi.fn(async (id: string) => { events.push(`settle:${id}`); return results.has(id) ? results.settleWorker(id, { classification: 'aborted' }) : undefined }),
    stop: vi.fn(async (id: string) => { events.push(`stop:${id}`); actors.set(id, { ...actors.get(id)!, endedAt: 'ended' }) }),
    closeUnshared: vi.fn(async (_caller: SpawnCaller, _ended: string[]) => ['shared']),
    log: vi.fn(),
  }
  return { terminate: createTeamTerminator(deps), caller, actors, deps, events, results }
}

describe('scoped worker termination', () => {
  it('T-U-5.2.37 hides external targets before capability checks and leaves every actor intact', async () => {
    const f = fixture()
    for (const id of ['outsider', 'missing', 'lead']) await expect(f.terminate(f.caller, id)).rejects.toMatchObject({ code: 'no-such-actor' })
    expect(f.deps.requireTerminate).not.toHaveBeenCalled()
    expect(f.deps.stop).not.toHaveBeenCalled()
    expect([...f.actors.values()].every(actor => actor.endedAt === undefined)).toBe(true)
  })

  it('T-U-5.2.37 uses descendant authority before ending one worker, preserves children and resolves its wait as aborted', async () => {
    const f = fixture()
    const waiting = f.results.waitForWorkers(f.caller, ['child'])
    const result = await f.terminate(f.caller, 'child')
    expect(f.deps.requireTerminate).not.toHaveBeenCalled()
    expect(result).toStrictEqual({ ended: ['child'], cardsReleased: ['card-child'], panelsKept: ['shared', 'private-child'] })
    await expect(waiting).resolves.toStrictEqual([expect.objectContaining({ actorId: 'child', outcome: 'aborted' })])
    expect(f.actors.get('child')?.endedAt).toBeDefined()
    expect(f.actors.get('grandchild')).toMatchObject({ parentActorId: 'child' })
    expect(f.actors.get('grandchild')?.endedAt).toBeUndefined()
    expect(f.actors.get('sibling')?.endedAt).toBeUndefined()
    expect(f.deps.closeUnshared).not.toHaveBeenCalled()
    expect(f.events).toStrictEqual(['settle:child', 'stop:child'])
    const denied = fixture()
    denied.deps.requireTerminate.mockImplementation(() => { throw Object.assign(new Error('Denied'), { code: 'capability-missing' }) })
    await expect(denied.terminate({ ...denied.caller, actor: { ...denied.caller.actor, kind: 'human' } }, 'child')).rejects.toMatchObject({ code: 'capability-missing' })
    expect(denied.deps.settle).not.toHaveBeenCalled()
    expect(denied.deps.stop).not.toHaveBeenCalled()
  })

  it('T-U-5.2.37 / T-U-5.2.38 cascades deepest-first and returns the actual closure seam survivors and released cards', async () => {
    const f = fixture()
    const result = await f.terminate(f.caller, 'child', true)
    expect(result).toStrictEqual({ ended: ['grandchild', 'child'], panelsKept: ['shared'], cardsReleased: ['card-grandchild', 'card-child'] })
    expect(f.events).toStrictEqual(['settle:grandchild', 'stop:grandchild', 'settle:child', 'stop:child'])
    expect(f.deps.closeUnshared).toHaveBeenCalledWith(f.caller, ['grandchild', 'child'])
    expect(f.deps.requireTerminate).not.toHaveBeenCalled()
    expect(f.actors.get('sibling')?.endedAt).toBeUndefined()
    expect(f.actors.get('outsider')?.endedAt).toBeUndefined()
    expect(f.deps.log).toHaveBeenCalledWith('lead', 'child', true)
  })

  it('permits human targets outside the team and skips already ended descendants', async () => {
    const f = fixture()
    const human = { ...f.caller, actor: { id: 'human', kind: 'human' } as Actor }
    expect((await f.terminate(human, 'outsider')).ended).toStrictEqual(['outsider'])
    f.actors.set('grandchild', { ...f.actors.get('grandchild')!, endedAt: 'already-ended' })
    expect((await f.terminate(f.caller, 'child', true)).ended).toStrictEqual(['child'])
    expect(f.deps.stop).not.toHaveBeenCalledWith('grandchild')
  })
})
test('REQ053 cascade still stops every process if card disposition fails', async () => {
  const f = fixture(); f.deps.settle.mockRejectedValue(new Error('disk unavailable'))
  const result = await f.terminate(f.caller, 'child', true)
  expect(result.ended).toStrictEqual(['grandchild', 'child'])
  expect(result.errors).toHaveLength(2)
  expect(f.deps.stop).toHaveBeenCalledTimes(2)
})

test('T-U-5.2.37 a branching cascade sorts all nodes deepest first and an ancestor may target a grandchild', async () => {
  const f = fixture()
  f.actors.set('deep', { ...f.actors.get('child')!, id: 'deep', parentActorId: 'grandchild' })
  f.actors.set('shallow', { ...f.actors.get('child')!, id: 'shallow', parentActorId: 'child' })
  expect((await f.terminate(f.caller, 'child', true)).ended).toStrictEqual(['deep', 'grandchild', 'shallow', 'child'])
  const second = fixture()
  second.deps.requireTerminate.mockImplementation(() => { throw new Error('No direct grant') })
  expect((await second.terminate(second.caller, 'grandchild')).ended).toStrictEqual(['grandchild'])
})

test.each(['sibling', 'lead'])('T-U-5.2.37 refuses a worker targeting %s before stopping anything', async target => {
  const f = fixture()
  await expect(f.terminate({ ...f.caller, actor: f.actors.get('child')! }, target)).rejects.toMatchObject({ code: 'no-such-actor' })
  expect(f.deps.stop).not.toHaveBeenCalled()
  expect(f.deps.settle).not.toHaveBeenCalled()
  expect(f.deps.requireTerminate).not.toHaveBeenCalled()
})
