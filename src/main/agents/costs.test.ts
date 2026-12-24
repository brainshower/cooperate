// Test Plans: phase-5-multi-agent-research §4.2, pi-agent-panel §4.3.6, agent-ui-redesign §5.2
import fs from 'node:fs'
import { afterEach, expect, vi, test } from 'vitest'
vi.mock('../actorStore', () => ({ actorStore: { listActors: () => [] } }))
import { createCosts, observeCosts } from './costs'
import type { Actor, CodingSessionStats } from '../../shared/types'
const actor = (id: string, extra = {}) => ({ id, kind: 'agent', parentActorId: 'lead', workspaceId: 'ws', host: 'pi', ...extra }) as Actor
const stats = (total: number, cost?: number) => ({ tokens: { input: total - 2, output: 2, total }, ...(cost !== undefined ? { cost } : {}) }) as CodingSessionStats
afterEach(() => vi.useRealTimers())
test('T-U-5.2.26/T-U-5.2.50 aggregates token snapshots and only pi-supplied cost annotations', () => {
  const costs = createCosts(); const actors = [actor('a'), actor('b')]
  costs.record('a', stats(10)); costs.record('b', stats(20, 0.04))
  expect(costs.sum(actors)).toStrictEqual({ input: 26, output: 4, total: 30, cost: 0.04 })
  costs.record('a', stats(15)); expect(costs.sum(actors).total).toBe(35)
  expect(costs.actor('a')).not.toHaveProperty('cost')
  expect(createCosts().sum(actors)).toStrictEqual({ input: 0, output: 0, total: 0 })
})
test('T-U-5.2.51/T-U-5.2.52 excludes live terminal workers, never counts human/owner as workers, resets live aggregates', () => {
  const costs = createCosts()
  const actors = [actor('t', { host: 'terminal' }), actor('ended', { host: 'terminal', endedAt: 'now' }), actor('human', { kind: 'human', host: 'terminal' }), actor('owner', { host: 'terminal', parentActorId: undefined })]
  expect(costs.unmetered(actors)).toBe(1)
  expect(costs.sum(actors)).not.toHaveProperty('cost')
})
test('T-U-5.2.26 polls working sessions at 30 seconds and settled sessions immediately', async () => {
  vi.useFakeTimers()
  let event: (value: { type: string; actorId: string; panelId: string }) => void = () => {}
  const manager = { subscribeWorkerEvents: vi.fn(callback => { event = callback; return () => {} }), getLifecycle: () => ({ state: 'working' }), getSessionStats: vi.fn(async () => stats(12)) }
  const meter = createCosts()
  const off = observeCosts(manager, { listActors: () => [actor('cate-agent:ws:chat')] }, meter)
  await vi.advanceTimersByTimeAsync(29999); expect(manager.getSessionStats).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1); expect(manager.getSessionStats).toHaveBeenCalledOnce()
  event({ type: 'settled', actorId: 'cate-agent:ws:chat', panelId: 'chat' }); await Promise.resolve()
  expect(manager.getSessionStats).toHaveBeenCalledTimes(2)
  expect(meter.actor('cate-agent:ws:chat')?.total).toBe(12)
  off()
})

test('T-U-5.2.50 structural: metering has no per-token pricing arithmetic or pricing tables', () => {
  const source = fs.readFileSync(new URL('./costs.ts', import.meta.url), 'utf8')
  expect(source).not.toMatch(/(?:tokens\.[a-z]+\s*[*/]|[*/]\s*(?:stats\.)?tokens\.)/i)
  expect(source).not.toMatch(/(?:pricePerToken|inputPrice|outputPrice|pricingTable|costPerToken)/i)
  const meter = createCosts()
  meter.record('worker', stats(987654, 0.0001234567))
  expect(meter.actor('worker')?.cost).toBe(0.0001234567)
})

test('T-U-090 keeps the complete stats and projects cache, known context, counters and persisted final totals', () => {
  const meter = createCosts()
  const raw = { ...stats(40), tokens: { input: 10, output: 5, cacheRead: 20, cacheWrite: 5, total: 40 }, userMessages: 3, assistantMessages: 4, toolCalls: 2, contextUsage: { tokens: 20, contextWindow: 100, percent: 20 } }
  meter.record('a', raw)
  expect(meter.full('a')).toStrictEqual(raw)
  const projected = meter.stats(actor('a'))
  expect(projected).toMatchObject({ tokens: raw.tokens, context: { used: 20, window: 100 }, messages: { user: 3, agent: 4 }, toolCalls: 2 })
  expect(createCosts().stats(actor('a', { finalStats: projected }))).toStrictEqual(projected)
  expect(meter.stats(actor('t', { host: 'terminal' }))).toMatchObject({ notMetered: true })
  expect(meter.stats(actor('t', { host: 'terminal' }))).not.toHaveProperty('tokens')
})
test('T-U-091 sums every descendant and counts retained terminal descendants without fabricating tokens', async () => {
  const { statsTree } = await import('./costs')
  const meter = createCosts()
  const actors = [actor('a', { parentActorId: undefined }), actor('b', { parentActorId: 'a' }), actor('c', { parentActorId: 'b' }), actor('t', { parentActorId: 'c', host: 'terminal', endedAt: 'now' }), actor('other')]
  for (const id of ['a', 'b', 'c', 'other']) meter.record(id, stats(10))
  expect(statsTree('a', actors, meter.stats)).toStrictEqual({ tokens: 30, subAgents: 3, notMetered: 1 })
})
test('T-U-108 never polls a terminal actor even with a Pi-shaped id', async () => {
  vi.useFakeTimers()
  const manager = { subscribeWorkerEvents: () => () => {}, getLifecycle: () => ({ state: 'working' }), getSessionStats: vi.fn() }
  const off = observeCosts(manager, { listActors: () => [actor('cate-agent:ws:terminal', { host: 'terminal' })] })
  await vi.advanceTimersByTimeAsync(30000)
  expect(manager.getSessionStats).not.toHaveBeenCalled()
  off()
})


test('attributes auxiliary naming usage without double counting when working-session snapshots refresh',()=>{
  const meter=createCosts(),a=actor('a')
  meter.recordAuxiliary('a',{input:8,output:2,total:10,cost:0.01})
  meter.record('a',stats(20,0.02))
  expect(meter.sum([a])).toStrictEqual({input:26,output:4,total:30,cost:0.03})
  meter.record('a',stats(30,0.04))
  expect(meter.sum([a])).toStrictEqual({input:36,output:4,total:40,cost:0.05})
  expect(meter.stats(a).tokens?.total).toBe(40)
  const persisted=actor('a',{naming:{source:'generated',status:'complete',usage:{input:8,output:2,total:10,cost:0.01}}})
  expect(createCosts().sum([persisted])).toStrictEqual({input:8,output:2,total:10,cost:0.01})
})

test('persists working totals separately so restored naming usage is included exactly once', () => {
  const meter = createCosts()
  const a = actor('a', { naming: { source: 'generated', status: 'complete', usage: { input: 8, output: 2, total: 10 } } })
  meter.record('a', stats(20))
  const restored = actor('a', { ...a, finalStats: meter.stats(a, false), usage: meter.sessionUsage('a') })
  expect(createCosts().stats(restored).tokens?.total).toBe(30)
  expect(createCosts().actor('a', restored)?.total).toBe(30)
})

test('T-I-26.1.19 adds each timeline request and naming to auxiliary usage',()=>{
  const meter=createCosts()
  for (const total of [2,3,5]) meter.recordAuxiliary('a',{input:total,output:0,total})
  expect(meter.sum([actor('a')]).total).toBe(10)
})
