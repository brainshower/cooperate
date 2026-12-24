import { englishT } from '../../shared/i18n'
import type { AgentEnding } from '../../shared/chatEvents'
import { workerResultMarker } from '../../shared/workerResultMarker'
import type { Actor, WorkerOutcome, WorkerUsage } from '../../shared/types'
import type { PendingWorkers, SpawnCaller, SpawnedWorker, WorkerResult } from '../../shared/teams'
import type { ResolvedWorker } from './spawn'
import { teamError } from './spawn'

/** A summary past this many characters is kept, and the reply says it was long. Models can't
 *  count characters, so a long summary is never refused (harness review 2026-12-16). */
export const LONG_SUMMARY = 4000
/** Only a summary far beyond any sensible length is cut to this many characters. */
export const SUMMARY_CAP = 20_000

/** A declared summary as it is kept, and what the reply says about its length. */
export function keptSummary(summary: string): { summary: string; note?: string } {
  const length = [...summary].length
  if (length > SUMMARY_CAP) return { summary: [...summary].slice(0, SUMMARY_CAP).join(''), note: englishT('agent:workerResults.summaryCut', { length, cap: SUMMARY_CAP }) }
  if (length > LONG_SUMMARY) return { summary, note: englishT('agent:workerResults.summaryLong') }
  return { summary }
}

interface WorkerRun { caller: SpawnCaller; spec: ResolvedWorker; worker: SpawnedWorker; startedAt: number; declaration?: { outcome: WorkerOutcome; summary: string; narrative?: string } }
export interface ResultDependencies {
  actor(id: string): Actor | undefined
  cards(run: WorkerRun): Promise<Array<{ id: string; terminal: boolean }>>
  disposition(run: WorkerRun, outcome: WorkerOutcome): Promise<{ cardsReleased: string[]; panelsKept: string[]; panelsClosed?: string[]; deliverables?: string[] }>
  releaseFailed?(run: WorkerRun): Promise<void>
  recordReturn?(result: WorkerResult): Promise<void>
  persist(actorId: string, result: WorkerResult, ending?: AgentEnding | null): void | Promise<void>
  deliver(parentId: string, result: WorkerResult): Promise<void>
  escalate(run: WorkerRun, result: WorkerResult): Promise<void>
  now(): number
}
export function createWorkerResults(deps: ResultDependencies) {
  const runs = new Map<string, WorkerRun>()
  const results = new Map<string, WorkerResult>()
  const settling = new Map<string, Promise<WorkerResult>>()
  const failedSettlements = new Set<string>()
  const listeners = new Set<() => void>()
  const inputs = new Map<string, Set<() => void>>()
  const waits = new Map<string, number>()
  const waitingFor = new Map<string, Map<string, number>>()
  function registerWorker(caller: SpawnCaller, spec: ResolvedWorker, worker: SpawnedWorker) {
    runs.set(worker.actorId, { caller, spec, worker, startedAt: deps.now() })
  }
  function declare(actorId: string, input: { outcome: WorkerOutcome; summary: string; narrative?: string }) {
    if (!input.summary?.trim()) throw teamError('bad-args', englishT('agent:workerResults.summaryRequired'))
    if (!['done', 'incomplete', 'escalate', 'handoff', 'failed'].includes(input.outcome)) throw teamError('bad-args', englishT('agent:workerResults.invalidOutcome'))
    const run = runs.get(actorId)
    if (!run) throw teamError('no-such-actor', englishT('agent:workerResults.workerMissing'))
    const kept = keptSummary(input.summary)
    run.declaration = { ...input, summary: kept.summary, ...(input.narrative ? { narrative: input.narrative.slice(0, 400) } : {}) }
    return [englishT('agent:workerResults.recorded'), kept.note].filter(Boolean).join(' ')
  }
  async function finish(actorId: string, details: { classification?: string; text?: string; error?: string; usage?: WorkerUsage; ending?: AgentEnding | null } = {}): Promise<WorkerResult> {
    const run = runs.get(actorId)
    if (!run) throw teamError('no-such-actor', englishT('agent:workerResults.workerMissing'))
    const cards = await deps.cards(run)
    const abnormal = details.classification === 'aborted' || details.classification === 'failed'
    const outcome: WorkerOutcome = abnormal ? details.classification as 'aborted' | 'failed'
      : run.declaration?.outcome ?? (cards.length && cards.every(card => card.terminal) ? 'done' : 'incomplete')
    const result: WorkerResult = { actorId, panelId: run.worker.panelId, displayName: run.worker.displayName, role: run.spec.role, parentActorId: run.caller.actor.id,
      outcome, outcomeSource: !abnormal && run.declaration ? 'declared' : 'derived',
      summary: keptSummary(details.error ?? run.declaration?.summary ?? details.text ?? '').summary,
      cards: cards.map(card => card.id), cardsReleased: [], panelsKept: [], startedAt: run.startedAt, endedAt: deps.now(),
      ...(run.declaration?.narrative ? { narrative: run.declaration.narrative } : {}), ...(details.usage ? { usage: details.usage } : {}) }
    if (outcome === 'escalate' || outcome === 'handoff') await deps.escalate(run, result)
    Object.assign(result, await deps.disposition(run, outcome))
    if (deps.actor(run.caller.actor.id)?.kind !== 'human') await deps.recordReturn?.(result)
    await deps.persist(actorId, result, details.ending === undefined ? { cause: 'assignment-ended' } : details.ending)
    results.set(actorId, result)
    const consumedByWait = !!waitingFor.get(run.caller.actor.id)?.get(actorId)
    for (const listener of listeners) listener()
    if (!consumedByWait && deps.actor(run.caller.actor.id)?.kind !== 'human') void deps.deliver(run.caller.actor.id, result).catch(() => {})
    return result
  }
  function settleWorker(actorId: string, details?: Parameters<typeof finish>[1]): Promise<WorkerResult> {
    if (results.has(actorId)) return Promise.resolve(results.get(actorId)!)
    const current = settling.get(actorId)
    if (current) return current
    failedSettlements.delete(actorId)
    const pending = finish(actorId, details).catch(async error => {
      failedSettlements.add(actorId)
      const run = runs.get(actorId)
      if (run) await deps.releaseFailed?.(run)
      throw error
    })
    settling.set(actorId, pending)
    void pending.finally(() => settling.delete(actorId)).catch(() => {})
    return pending
  }
  function allowed(caller: SpawnCaller, id: string) {
    const run = runs.get(id)
    if (!run || (caller.actor.kind !== 'human' && run.caller.actor.id !== caller.actor.id)) throw teamError('no-such-actor', englishT('agent:workerResults.workerMissing'))
  }
  function pending(ids: string[]): PendingWorkers { return { pending: true,
    done: ids.flatMap(id => results.has(id) ? [results.get(id)!] : []),
    running: ids.filter(id => !results.has(id)).map(id => { const run = runs.get(id)!; return { actorId: id, panelId: run.worker.panelId, displayName: run.worker.displayName, role: run.spec.role, elapsedMs: deps.now() - run.startedAt } }),
  } }
  async function waitForWorkers(caller: SpawnCaller, ids: string[], timeoutMs = 600000): Promise<WorkerResult[] | PendingWorkers> {
    ids.forEach(id => allowed(caller, id))
    if (ids.every(id => results.has(id))) return ids.map(id => results.get(id)!)
    return new Promise(resolve => {
      let complete = false
      waits.set(caller.actor.id, (waits.get(caller.actor.id) ?? 0) + 1)
      const membership = waitingFor.get(caller.actor.id) ?? new Map<string, number>()
      for (const id of ids) membership.set(id, (membership.get(id) ?? 0) + 1)
      waitingFor.set(caller.actor.id, membership)
      const finishWait = (early = false) => {
        if (complete || (!early && !ids.every(id => results.has(id)))) return
        complete = true; clearTimeout(timer); listeners.delete(check); inputs.get(caller.actor.id)?.delete(interrupt)
        waits.set(caller.actor.id, Math.max(0, (waits.get(caller.actor.id) ?? 1) - 1))
        for (const id of ids) membership.set(id, Math.max(0, (membership.get(id) ?? 1) - 1))
        resolve(ids.every(id => results.has(id)) ? ids.map(id => results.get(id)!) : pending(ids))
      }
      const check = () => finishWait(); const interrupt = () => finishWait(true)
      const timer = setTimeout(interrupt, Math.max(1, timeoutMs)); timer.unref?.()
      listeners.add(check)
      const input = inputs.get(caller.actor.id) ?? new Set(); input.add(interrupt); inputs.set(caller.actor.id, input)
      check()
    })
  }
  return { registerWorker, declare, settleWorker, waitForWorkers,
    discardUnstarted(id: string) { runs.delete(id); results.delete(id); failedSettlements.delete(id) },
    has: (id: string) => runs.has(id), run: (id: string) => runs.get(id), result: (id: string) => results.get(id),
    ownsDisposition: (id: string) => runs.has(id) && !failedSettlements.has(id),
    isWaiting: (id: string) => !!waits.get(id),
    yieldToHuman(id: string) { for (const listener of inputs.get(id) ?? []) listener() },
    reset() { for (const set of inputs.values()) for (const listener of set) listener(); runs.clear(); results.clear(); settling.clear(); failedSettlements.clear() },
  }
}

let hooks: Pick<ResultDependencies, 'disposition' | 'escalate'> = {
  disposition: async (run, outcome) => (await import('./workerDisposition')).workerDisposition(run, outcome),
  escalate: async (run, result) => (await import('./workerEscalation')).escalateWorker(run.worker.actorId, run.caller.workspaceId, result, run.worker.panelId),
}
export function setWorkerResultHooks(next: typeof hooks) { hooks = next }
let singleton: ReturnType<typeof createWorkerResults> | undefined
// Synchronous lookup: actor-ended hooks must not start a competing release.
export function hasWorkerRun(actorId: string): boolean { return singleton?.ownsDisposition(actorId) ?? false }
export async function getWorkerResults() {
  if (singleton) return singleton
  const [{ actorStore }, { getWorkspaceBoards }, { codingManager }] = await Promise.all([import('../actorStore'), import('../boards/boardService'), import('../../agent/main/codingManager')])
  singleton ??= createWorkerResults({ now: Date.now, actor: id => actorStore.getActor(id),
    cards: async run => { const store = await getWorkspaceBoards(run.caller.workspaceId); return store.list().flatMap(board => {
      const snapshot = board.read(); return snapshot.cards.filter(card => card.assignee === run.worker.actorId).map(card => ({ id: card.id, terminal: !!snapshot.board.columns.find(column => column.id === card.status)?.terminal }))
    }) },
    disposition: (run, outcome) => hooks.disposition(run, outcome), escalate: (run, result) => hooks.escalate(run, result),
    releaseFailed: async run => {
      const actor = actorStore.getActor(run.worker.actorId)
      if (!actor) return
      const [{ releaseEndedActorCards }, { getWindowPanels }] = await Promise.all([import('./workerDisposition'), import('../windowPanels')])
      await releaseEndedActorCards((await getWorkspaceBoards(run.caller.workspaceId)).list(),
        [{ ...actor, endedAt: actor.endedAt ?? new Date().toISOString(), outcome: 'failed' }],
        getWindowPanels().filter(panel => panel.workspaceId === run.caller.workspaceId))
      // Phase 12.2 R3: a failed settlement still hands the worker's boards and maps up.
      await (await import('./workerResourcesRuntime')).transferFinishedWorkerResources(run.caller.workspaceId, run.worker.actorId)
    },
    recordReturn: async result => {
      const parent = actorStore.getActor(result.parentActorId)
      if (!parent || parent.kind !== 'agent' || parent.host === 'terminal') return
      const { closedOutcome } = await import('./chatEventRecording')
      const { agentActivity } = await import('./agentActivity')
      const message = await codingManager.appendActorChatEvent(result.parentActorId, { kind: 'return', at: new Date(result.endedAt).toISOString(), actorId: result.actorId, name: result.displayName, outcome: closedOutcome(result.outcome), summary: result.summary, failure: agentActivity.get(result.actorId).failure ?? (result.outcome === 'failed' ? { source: 'reported', text: result.summary } : undefined) })
      actorStore.updateMetadata(result.actorId, { returnEvent: { entryId: message.id } })
    },
    persist: async (id, result, ending) => {
      actorStore.updateMetadata(id, { outcome: result.outcome, outcomeSummary: result.summary, ...(result.usage ? { usage: result.usage } : {}) })
      const stats = await import('./statsRuntime')
      if (ending) await stats.finalStats(id, ending)
      else await stats.persistActorStats(id)
      actorStore.endActor(id)
    },
    deliver: async (parent, result) => { const actor = actorStore.getActor(parent); if (!actor || actor.endedAt || actor.kind === 'human') return; await codingManager.wakeActor(parent, `${workerResultMarker(result.actorId)}\nWorker ${result.displayName} returned: ${JSON.stringify(result)}`) },
  })
  return singleton
}
export async function registerWorker(caller: SpawnCaller, spec: ResolvedWorker, worker: SpawnedWorker) { (await getWorkerResults()).registerWorker(caller, spec, worker) }

const pausedSettlements = new Map<string, { workspaceId: string }>()
let observingResume = false

export async function handleWorkerEvent(event: { type: string; actorId: string; panelId: string; workspaceId: string; text?: string; error?: string; classification?: string; ending?: AgentEnding | null }) {
  const results = await getWorkerResults()
  if (event.type === 'input') { results.yieldToHuman(event.actorId); return }
  if (!results.has(event.actorId) || !['settled', 'exited'].includes(event.type)) return
  const { codingManager } = await import('../../agent/main/codingManager')
  const { pauseStore } = await import('./pauseStore')
  if (!observingResume) {
    observingResume = true
    pauseStore.subscribe(() => {
      for (const [actorId, pending] of pausedSettlements) {
        if (pauseStore.isPaused(actorId, pending.workspaceId)) continue
        pausedSettlements.delete(actorId)
        void codingManager.wakeActor(actorId, 'The team has resumed. Re-read current state and retry work that was refused as paused.').catch(() => {})
      }
    })
  }
  if (event.type === 'settled' && !['aborted', 'failed'].includes(event.classification ?? '') && pauseStore.isPaused(event.actorId, event.workspaceId) && !results.run(event.actorId)?.declaration) {
    pausedSettlements.set(event.actorId, { workspaceId: event.workspaceId })
    return
  }
  pausedSettlements.delete(event.actorId)
  const stats = await codingManager.getSessionStats(event.panelId)
  await results.settleWorker(event.actorId, { ...event,
    classification: event.classification ?? (event.type === 'exited' ? 'failed' : undefined),
    ...(stats ? { usage: { input: stats.tokens.input, output: stats.tokens.output, total: stats.tokens.total, ...(stats.cost !== undefined ? { cost: stats.cost } : {}) } } : {}),
  })
}
