import type { Actor, CodingSessionStats, WorkerUsage } from '../../shared/types'
import type { AgentStats } from '../../shared/agentOverview'
import { actorStore } from '../actorStore'

export function createCosts() {
  const full = new Map<string, CodingSessionStats>()
  const projected = new Map<string, AgentStats>()
  const usage = new Map<string, WorkerUsage>()
  const auxiliary = new Map<string, WorkerUsage>()
  const extraFor = (actor: Actor) => auxiliary.get(actor.id) ?? actor.naming?.usage
  const addUsage = (base: WorkerUsage | undefined, extra: WorkerUsage | undefined): WorkerUsage | undefined => {
    if (!extra) return base
    return { input: (base?.input ?? 0) + extra.input, output: (base?.output ?? 0) + extra.output,
      total: (base?.total ?? 0) + extra.total,
      ...(base?.cost !== undefined || extra.cost !== undefined ? { cost: (base?.cost ?? 0) + (extra.cost ?? 0) } : {}) }
  }
  const listeners = new Set<() => void>()
  return {
    record(actorId: string, stats: CodingSessionStats) {
      full.set(actorId, structuredClone(stats))
      usage.set(actorId, { input: stats.tokens.input, output: stats.tokens.output, total: stats.tokens.total, ...(stats.cost !== undefined ? { cost: stats.cost } : {}) })
      for (const listener of listeners) listener()
    },
    recordAuxiliary(actorId: string, value: WorkerUsage) {
      auxiliary.set(actorId, addUsage(auxiliary.get(actorId), value)!)
      for (const listener of listeners) listener()
    },
    full(actorId: string) { return full.get(actorId) },
    project(actorId: string, stats: AgentStats) { projected.set(actorId, stats); for (const listener of listeners) listener() },
    stats(actor: Actor, includeAuxiliary = true): AgentStats {
      if (actor.host === 'terminal') return { notMetered: true, models: actor.model ? [actor.model] : [], messages: { user: 0, agent: 0 }, toolCalls: 0, startedAt: actor.createdAt }
      const stats = projected.get(actor.id) ?? actor.finalStats
      const extra = includeAuxiliary ? extraFor(actor) : undefined
      const enrich = (value: AgentStats): AgentStats => {
        if (!extra) return value
        const tokens = value.tokens ?? { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 }
        return { ...value, tokens: { ...tokens, input: tokens.input + extra.input, output: tokens.output + extra.output, total: tokens.total + extra.total },
          ...(extra.cost !== undefined && extra.cost > 0 ? { cost: { usd: (value.cost?.usd ?? 0) + extra.cost, estimate: true }, costAbsentReason: undefined, costAbsentProvider: undefined } : {}) }
      }
      if (stats) return enrich(stats)
      const raw = full.get(actor.id)
      return enrich({ ...(raw ? { tokens: raw.tokens, ...(raw.contextUsage?.contextWindow && raw.contextUsage.tokens != null ? { context: { used: raw.contextUsage.tokens, window: raw.contextUsage.contextWindow } } : {}) } : actor.usage ? { tokens: { ...actor.usage, cacheRead: 0, cacheWrite: 0 } } : {}), models: actor.model ? [actor.model] : [], messages: { user: raw?.userMessages ?? 0, agent: raw?.assistantMessages ?? 0 }, toolCalls: raw?.toolCalls ?? 0, startedAt: actor.createdAt })
    },
    sessionUsage(actorId: string) { return usage.get(actorId) },
    actor(actorId: string, actor?: Actor): WorkerUsage | undefined { return addUsage(usage.get(actorId) ?? actor?.usage, actor ? extraFor(actor) : auxiliary.get(actorId)) },
    sum(actors: Actor[]): WorkerUsage {
      let input = 0; let output = 0; let total = 0; let cost: number | undefined
      for (const actor of actors) {
        const value = addUsage(usage.get(actor.id), extraFor(actor))
        if (!value) continue
        input += value.input; output += value.output; total += value.total
        if (value.cost !== undefined) cost = (cost ?? 0) + value.cost
      }
      return { input, output, total, ...(cost !== undefined ? { cost } : {}) }
    },
    unmetered(actors: Actor[]) { return actors.filter(actor => actor.kind === 'agent' && actor.parentActorId && actor.host === 'terminal' && !actor.endedAt).length },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}
export const costs = createCosts()

/** Session-local metering: settled sessions are read once, working ones at 30 s. */
export function observeCosts(manager: {
  subscribeWorkerEvents(listener: (event: { type: string; actorId: string; panelId: string }) => void): () => void
  getLifecycle(panelId: string): { state: string } | undefined
  getSessionStats(panelId: string): Promise<CodingSessionStats | null>
}, source: Pick<typeof actorStore, 'listActors'> = actorStore, meter = costs, enrich?: (actorId: string, stats: CodingSessionStats) => Promise<unknown>) {
  const pending = new Set<string>()
  async function poll(actorId: string, panelId: string) {
    if (pending.has(actorId)) return
    pending.add(actorId)
    try { const stats = await manager.getSessionStats(panelId); if (stats) { meter.record(actorId, stats); await enrich?.(actorId, stats) } } finally { pending.delete(actorId) }
  }
  const off = manager.subscribeWorkerEvents(event => { if (event.type === 'settled') void poll(event.actorId, event.panelId).catch(() => {}) })
  const timer = setInterval(() => {
    for (const actor of source.listActors()) {
      if (actor.endedAt || actor.host === 'terminal' || !actor.id.startsWith('cate-agent:')) continue
      const panelId = actor.id.split(':').slice(2).join(':')
      if (manager.getLifecycle(panelId)?.state === 'working') void poll(actor.id, panelId).catch(() => {})
    }
  }, 30000)
  timer.unref?.()
  return () => { off(); clearInterval(timer) }
}

/** Include every generation once, even when a retained graph contains a cycle. */
export function statsTree(rootId: string, actors: Actor[], getStats: (actor: Actor) => AgentStats) {
  const included = new Set([rootId])
  let added = true
  while (added) { added = false; for (const actor of actors) if (actor.parentActorId && included.has(actor.parentActorId) && !included.has(actor.id)) { included.add(actor.id); added = true } }
  let tokens = 0; let costUsd = 0; let subAgents = 0; let notMetered = 0
  for (const actor of actors) {
    if (!included.has(actor.id)) continue
    const stats = getStats(actor)
    tokens += stats.tokens?.total ?? 0; costUsd += stats.cost?.usd ?? 0
    if (actor.id !== rootId) { subAgents++; if (stats.notMetered) notMetered++ }
  }
  return { tokens, ...(costUsd > 0 ? { costUsd } : {}), subAgents, notMetered }
}
