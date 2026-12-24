import { englishT } from '../../shared/i18n'
import type { Actor } from '../../shared/types'
import type { SpawnCaller, WorkerResult } from '../../shared/teams'
import { teamError } from './spawn'

export function createTeamTerminator(deps: {
  actor(id: string): Actor | undefined; descendants(id: string): Actor[]
  requireTerminate(caller: Actor, target: Actor): void
  settle(id: string): Promise<WorkerResult | undefined>
  stop(id: string): Promise<void>
  closeUnshared(caller: SpawnCaller, ended: string[]): Promise<string[]>
  log(caller: string, target: string, cascade: boolean): void
}) {
  return async (caller: SpawnCaller, id: string, cascade = false) => {
    const target = deps.actor(id)
    const own = deps.descendants(caller.actor.id).some(actor => actor.id === id && id !== caller.actor.id)
    if (!target || (caller.actor.kind !== 'human' && !own)) throw teamError('no-such-actor', englishT('agent:actorTermination.actorMissing'))
    if (caller.actor.kind === 'human') deps.requireTerminate(caller.actor, target)
    const depth = (actor: Actor) => {
      let count = 0; let parent = actor.parentActorId
      const seen = new Set<string>([actor.id])
      while (parent && !seen.has(parent)) { seen.add(parent); count++; parent = deps.actor(parent)?.parentActorId }
      return count
    }
    const targets = cascade ? deps.descendants(id).sort((a, b) => depth(b) - depth(a)) : [target]
    const errors: string[] = []
    const ended: string[] = []; const panelsKept = new Set<string>(); const cardsReleased = new Set<string>()
    for (const actor of targets) {
      if (actor.endedAt) continue
      // Authorization over the subtree derives from the root terminate grant;
      // every target remains inside the already checked descendant boundary.
      let result: WorkerResult | undefined
      try { result = await deps.settle(actor.id) } catch (error) { errors.push(`${actor.id}: ${error instanceof Error ? error.message : String(error)}`) }
      await deps.stop(actor.id)
      ended.push(actor.id)
      result?.panelsKept.forEach(panel => panelsKept.add(panel))
      result?.cardsReleased.forEach(card => cardsReleased.add(card))
    }
    if (cascade) { const surviving = await deps.closeUnshared(caller, ended); panelsKept.clear(); surviving.forEach(panel => panelsKept.add(panel)) }
    deps.log(caller.actor.id, id, cascade)
    return { ended, panelsKept: [...panelsKept], cardsReleased: [...cardsReleased], ...(errors.length ? { errors } : {}) }
  }
}
export async function terminateTeamActor(caller: SpawnCaller, id: string, cascade = false, _reason?: string) {
  const [{ actorStore }, { actorOperations }, { teamStore }, { codingManager }, { terminateTerminalActorProcess }, { getWorkerResults }, { default: log }] = await Promise.all([
    import('../actorStore'), import('../actorOperations'), import('./teamStore'), import('../../agent/main/codingManager'), import('../ipc/terminal'), import('./workerResults'), import('../logger'),
  ])
  const results = await getWorkerResults()
  const ending = { cause: 'terminated' as const, by: { kind: caller.actor.kind, name: caller.actor.displayName, actorId: caller.actor.id } }
  return createTeamTerminator({ actor: actorId => actorStore.getActor(actorId), descendants: actorId => teamStore.teamOf(actorId),
    requireTerminate: (actor, target) => actorOperations.requireTerminate(actor, target),
    settle: async actorId => {
      if (results.has(actorId)) return results.settleWorker(actorId, { classification: 'aborted', text: englishT('agent:actorTermination.workerTerminated'), ending })
      const actor = actorStore.getActor(actorId)
      if (!actor) return undefined
      const { workerDisposition } = await import('./workerDisposition')
      const disposition = await workerDisposition({ caller, worker: { actorId, displayName: actor.displayName } }, 'aborted')
      actorStore.updateMetadata(actorId, { outcome: 'aborted' })
      await (await import('./statsRuntime')).finalStats(actorId, ending, 'stopped')
      return { actorId, displayName: actor.displayName, role: actor.role ?? '', parentActorId: actor.parentActorId ?? '', outcome: 'aborted', outcomeSource: 'derived', summary: englishT('agent:actorTermination.agentTerminated'), cards: disposition.cardsReleased, ...disposition, startedAt: Date.parse(actor.createdAt), endedAt: Date.now() }
    },
    stop: async actorId => { await codingManager.terminateActor(actorId, ending); terminateTerminalActorProcess(actorId); actorStore.endActor(actorId) },
    closeUnshared: async (_actor, _ended) => { const { closeTerminatedPanels } = await import('./workerDisposition'); return closeTerminatedPanels(caller, _ended) },
    log: (actor, target, team) => log.info('[team] agent-terminated caller=%s target=%s cascade=%s', actor, target, team),
  })(caller, id, cascade)
}
