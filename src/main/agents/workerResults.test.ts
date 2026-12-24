import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import type { Actor } from '../../shared/types'
import type { SpawnCaller } from '../../shared/teams'
import type { ResolvedWorker } from './spawn'
import { createWorkerResults, type ResultDependencies } from './workerResults'
const caller = (id = 'lead', kind: Actor['kind'] = 'agent'): SpawnCaller => ({ actor: { id, kind, displayName: id } as Actor, workspaceId: 'workspace', sessionKey: 'session' })
const spec: ResolvedWorker = { goal: 'Research the assigned sources', role: 'researcher', task: 'Read', host: 'pi', lifetime: 'one-shot', tools: ['read'], grants: [], systemPrompt: 'Rules', taskText: 'Read' }
function fixture() {
  let now = 1000
  const cards = new Map<string, Array<{ id: string; terminal: boolean }>>()
  const persisted = new Map<string, unknown>()
  const deps: ResultDependencies = {
    actor: id => ({ id, kind: 'agent' } as Actor), now: () => now,
    cards: async run => cards.get(run.worker.actorId) ?? [],
    disposition: vi.fn(async () => ({ cardsReleased: [], panelsKept: ['shared-panel'] })),
    persist: vi.fn((id, result) => { persisted.set(id, structuredClone(result)) }),
    deliver: vi.fn(async () => {}), escalate: vi.fn(async () => {}),
  }
  const service = createWorkerResults(deps)
  const register = (id: string, extra: Partial<ResolvedWorker> = {}) => service.registerWorker(caller(), { ...spec, ...extra }, { actorId: id, panelId: `panel-${id}`, displayName: `Worker ${id}` })
  return { service, deps, cards, persisted, register, advance: (ms: number) => { now += ms } }
}
afterEach(() => vi.useRealTimers())

describe('typed worker result and wait lifecycle', () => {
  it('T-U-5.2.39 derives incomplete unless every held card is terminal, and abnormal runs override cards and declarations', async () => {
    for (const [cards, expected] of [
      [[], 'incomplete'], [[{ id: 'c', terminal: false }], 'incomplete'],
      [[{ id: 'c', terminal: true }], 'done'],
      [[{ id: 'c', terminal: true }, { id: 'd', terminal: false }], 'incomplete'],
    ] as const) {
      const f = fixture(); f.register('a'); f.cards.set('a', [...cards])
      const result = await f.service.settleWorker('a', { text: 'Last assistant message' })
      expect(result).toMatchObject({ outcome: expected, outcomeSource: 'derived', summary: 'Last assistant message' })
    }
    for (const classification of ['aborted', 'failed']) {
      const f = fixture(); f.register('a'); f.cards.set('a', [{ id: 'c', terminal: true }])
      f.service.declare('a', { outcome: 'done', summary: 'Claimed success' })
      expect(await f.service.settleWorker('a', { classification, error: 'Stopped unexpectedly' })).toMatchObject({ outcome: classification, outcomeSource: 'derived', summary: 'Stopped unexpectedly' })
    }
  })

  it('T-U-5.2.13 / T-U-5.2.40 stores declarations until settle, requires summary and preserves declared summary verbatim', async () => {
    const f = fixture(); f.register('a')
    for (const summary of ['', ' \n ']) expect(() => f.service.declare('a', { outcome: 'done', summary })).toThrow('report_outcome needs a summary: what you attempted, what you accomplished, what you did not.')
    expect(f.service.result('a')).toBeUndefined()
    expect(f.deps.persist).not.toHaveBeenCalled()
    expect(f.service.declare('a', { outcome: 'done', summary: '  Sources checked.\nNo omissions.  ', narrative: 'Research complete' })).toBe('Outcome recorded; finish your message and stop.')
    expect(f.service.result('a')).toBeUndefined()
    expect(f.deps.deliver).not.toHaveBeenCalled()
    const result = await f.service.settleWorker('a', { text: 'This must not replace the declaration' })
    expect(result).toMatchObject({ outcome: 'done', outcomeSource: 'declared', summary: '  Sources checked.\nNo omissions.  ', narrative: 'Research complete' })
  })

  it('T-U-5.2.12 / T-U-5.2.13 caps summary and narrative, includes cards/disposition/usage, and settles only once', async () => {
    const f = fixture(); f.register('a'); f.cards.set('a', [{ id: 'c', terminal: true }]); f.advance(300)
    f.service.declare('a', { outcome: 'done', summary: 's'.repeat(25_000), narrative: 'n'.repeat(500) })
    const usage = { input: 3, output: 5, total: 8, cost: 0.2 }
    const [first, second] = await Promise.all([f.service.settleWorker('a', { usage }), f.service.settleWorker('a', { classification: 'failed' })])
    expect(first).toBe(second)
    expect(first).toStrictEqual({ actorId: 'a', panelId: 'panel-a', displayName: 'Worker a', role: 'researcher', parentActorId: 'lead', outcome: 'done', outcomeSource: 'declared', summary: 's'.repeat(20_000), narrative: 'n'.repeat(400), cards: ['c'], cardsReleased: [], panelsKept: ['shared-panel'], startedAt: 1000, endedAt: 1300, usage })
    expect(f.deps.disposition).toHaveBeenCalledOnce()
    expect(f.deps.persist).toHaveBeenCalledOnce()
    expect(await f.service.settleWorker('a')).toBe(first)
    const terminal = fixture(); terminal.register('t', { host: 'terminal' })
    expect(await terminal.service.settleWorker('t')).not.toHaveProperty('usage')
  })

  it('a long summary is kept and the reply says it was long; only one far past any sensible length is cut, with a note', async () => {
    const f = fixture(); f.register('a'); f.register('b'); f.register('c')
    expect(f.service.declare('a', { outcome: 'done', summary: 'Short summary.' })).toBe('Outcome recorded; finish your message and stop.')
    const long = 'A paragraph of findings. '.repeat(400)
    expect([...long].length).toBeGreaterThan(4000)
    const reply = f.service.declare('b', { outcome: 'done', summary: long })
    expect(reply).toMatch(/^Outcome recorded; finish your message and stop\. Your summary was long\. It was kept in full/)
    expect((await f.service.settleWorker('b')).summary).toBe(long)
    const huge = 'x'.repeat(30_000)
    expect(f.service.declare('c', { outcome: 'done', summary: huge })).toContain('Your summary was 30000 characters')
    expect((await f.service.settleWorker('c')).summary).toBe('x'.repeat(20_000))
  })

  it('T-U-5.2.14 delivers ordered results only after the last worker and hides them from unrelated actors', async () => {
    const f = fixture(); f.register('a'); f.register('b')
    const waiting = f.service.waitForWorkers(caller(), ['a', 'b'])
    let settled = false; void waiting.then(() => { settled = true })
    await f.service.settleWorker('b')
    expect(settled).toBe(false)
    await f.service.settleWorker('a')
    expect((await waiting as Array<{ actorId: string }>).map(result => result.actorId)).toStrictEqual(['a', 'b'])
    await expect(f.service.waitForWorkers(caller('other'), ['a'])).rejects.toMatchObject({ code: 'no-such-actor' })
    expect(await f.service.waitForWorkers(caller('human', 'human'), ['b', 'a'])).toStrictEqual([f.service.result('b'), f.service.result('a')])
    const fresh = fixture()
    expect(fresh.service.result('a')).toBeUndefined()
    const source = readFileSync(new URL('./workerResults.ts', import.meta.url), 'utf8')
    expect(source).not.toContain('createJsonStateFile')
  })

  it('T-U-5.2.33 yields on human input and the backstop, reports finished/running workers, and resumes without polling', async () => {
    vi.useFakeTimers()
    const f = fixture(); f.register('a'); f.register('b')
    const wait = f.service.waitForWorkers(caller(), ['a', 'b'], 10000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.deps.deliver).not.toHaveBeenCalled()
    expect(f.deps.persist).not.toHaveBeenCalled()
    await f.service.settleWorker('a'); f.advance(500)
    expect(f.service.isWaiting('lead')).toBe(true)
    f.service.yieldToHuman('lead')
    expect(await wait).toStrictEqual({ pending: true, done: [f.service.result('a')], running: [{ actorId: 'b', panelId: 'panel-b', displayName: 'Worker b', role: 'researcher', elapsedMs: 500 }] })
    expect(f.service.isWaiting('lead')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    const resumed = f.service.waitForWorkers(caller(), ['a', 'b'], 100)
    await vi.advanceTimersByTimeAsync(100)
    expect(await resumed).toMatchObject({ pending: true, running: [{ actorId: 'b' }] })
    const final = f.service.waitForWorkers(caller(), ['a', 'b'])
    await f.service.settleWorker('b')
    expect(await final).toStrictEqual([f.service.result('a'), f.service.result('b')])
    expect(vi.getTimerCount()).toBe(0)
    const source = readFileSync(new URL('./workerResults.ts', import.meta.url), 'utf8')
    expect(source).not.toContain('setInterval')
  })

  it('T-U-5.2.34 delivery seam wakes an unwatched parent but does not duplicate a result already consumed by its waiter', async () => {
    const f = fixture(); f.register('a')
    await f.service.settleWorker('a')
    expect(f.deps.deliver).toHaveBeenCalledWith('lead', f.service.result('a'))
    const watched = fixture(); watched.register('b')
    const wait = watched.service.waitForWorkers(caller(), ['b'])
    await watched.service.settleWorker('b'); await wait
    expect(watched.deps.deliver).not.toHaveBeenCalled()
  })

  it('T-U-5.2.37 aborted completion releases a held wait instead of hanging', async () => {
    const f = fixture(); f.register('a')
    const wait = f.service.waitForWorkers(caller(), ['a'])
    await f.service.settleWorker('a', { classification: 'aborted' })
    expect(await wait).toStrictEqual([expect.objectContaining({ outcome: 'aborted', outcomeSource: 'derived' })])
  })

  it('T-U-5.2.42 incomplete only returns to the spawner; explicit escalation and handoff use the escalation hook', async () => {
    for (const outcome of ['incomplete', 'escalate', 'handoff'] as const) {
      const f = fixture(); f.register('a')
      f.service.declare('a', { outcome, summary: 'A source is unavailable' })
      await f.service.settleWorker('a')
      expect(f.deps.deliver).toHaveBeenCalledOnce()
      if (outcome === 'incomplete') expect(f.deps.escalate).not.toHaveBeenCalled()
      else expect(f.deps.escalate).toHaveBeenCalledOnce()
    }
  })
})

it('REQ029 delivers a sibling result even while the parent waits for a different worker', async () => {
  const f = fixture(); f.register('a'); f.register('b')
  const wait = f.service.waitForWorkers(caller(), ['a'])
  await f.service.settleWorker('b', { text: 'B finished' })
  expect(f.deps.deliver).toHaveBeenCalledExactlyOnceWith('lead', expect.objectContaining({ actorId: 'b' }))
  await f.service.settleWorker('a'); await wait
  expect(f.deps.deliver).toHaveBeenCalledTimes(1)
})
it('REQ053 settlement never waits for a paused parent to consume its notification', async () => {
  const f = fixture(); f.register('a')
  f.deps.deliver = vi.fn(() => new Promise<void>(() => {}))
  const result = await f.service.settleWorker('a', { classification: 'aborted' })
  expect(result.outcome).toBe('aborted')
  expect(f.deps.persist).toHaveBeenCalled()
})

it('never delivers an unwatched result to a human parent', async () => {
  const f = fixture(); f.deps.actor = id => ({ id, kind: 'human' } as Actor)
  f.deps.recordReturn = vi.fn(async () => {})
  f.service.registerWorker(caller('human', 'human'), spec, { actorId: 'child', panelId: 'p', displayName: 'Child' })
  await f.service.settleWorker('child')
  expect(f.deps.deliver).not.toHaveBeenCalled()
  expect(f.deps.recordReturn).not.toHaveBeenCalled()
})
it('T-U-115 accepts a declared failed outcome with its explanation', async () => {
  const f = fixture(); f.register('a')
  f.service.declare('a', { outcome: 'failed', summary: 'Source unavailable' })
  expect(await f.service.settleWorker('a')).toMatchObject({ outcome: 'failed', outcomeSource: 'declared', summary: 'Source unavailable' })
})

it('T-U-086 records exactly one return before ending, including agent_wait and ended-parent paths', async () => {
  for (const mode of ['wake', 'wait', 'ended']) {
    const f = fixture(); f.register('a')
    const order: string[] = []
    f.deps.recordReturn = vi.fn(async () => { order.push('return') })
    vi.mocked(f.deps.persist).mockImplementation(() => { order.push('end') })
    if (mode === 'ended') f.deps.actor = id => ({ id, kind: 'agent', endedAt: 'yesterday' } as Actor)
    const waiting = mode === 'wait' ? f.service.waitForWorkers(caller(), ['a'], 1000) : undefined
    await f.service.settleWorker('a', { text: 'Finished' })
    await waiting
    await f.service.settleWorker('a')
    expect(order).toStrictEqual(['return', 'end'])
    expect(f.deps.recordReturn).toHaveBeenCalledOnce()
    if (mode === 'wait') expect(f.deps.deliver).not.toHaveBeenCalled()
  }
})

it('carries silent cleanup and explicit ending causes through settlement without changing worker disposition or delivery', async () => {
  for (const ending of [null, { cause: 'window-closed' as const }, { cause: 'terminated' as const, by: { kind: 'human' as const, name: 'Matt', actorId: 'human' } }]) {
    const f = fixture(); f.register('a')
    const result = await f.service.settleWorker('a', { classification: 'aborted', ending })
    expect(f.deps.persist).toHaveBeenCalledWith('a', result, ending)
    expect(f.deps.disposition).toHaveBeenCalledOnce()
    expect(f.deps.deliver).toHaveBeenCalledOnce()
    expect(await f.service.settleWorker('a')).toBe(result)
    expect(f.deps.persist).toHaveBeenCalledOnce()
  }
  const f = fixture(); f.register('a')
  const result = await f.service.settleWorker('a')
  expect(f.deps.persist).toHaveBeenCalledWith('a', result, { cause: 'assignment-ended' })
})
