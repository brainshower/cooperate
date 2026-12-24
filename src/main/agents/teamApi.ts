import { englishT } from '../../shared/i18n'
import type { InvokeScope } from '../extensions/extensionHostHandlers'
import type { SpawnCaller, WorkerSpec } from '../../shared/teams'
import type { WorkerOutcome } from '../../shared/types'
import { actorStore } from '../actorStore'
import { getWorkerResults, keptSummary } from './workerResults'
import { teamError } from './spawn'
import { BRAND } from '../../shared/brand'

/** Longest a spawn/wait request blocks before returning `pending`. Agents call
 *  this over HTTP with Node's fetch, whose default headers timeout is 300 s; a
 *  longer wait surfaced as "fetch failed" even though the workers were fine. */
export const MAX_WAIT_MS = 240_000

export async function dispatchTeamMethod(scope: InvokeScope, method: string, raw: unknown): Promise<unknown> {
  try {
    const actor = scope.actorSessionKey ? actorStore.actorForSession(scope.actorSessionKey) : undefined
    // Overview is a read: a human terminal has no actor identity until an agent
    // runs in it, but may still read a named agent in its own workspace.
    if (method === 'cate.agent.overview') {
      const target = (raw as { actor?: string } | null)?.actor
      if (!actor && !target) throw teamError('no-actor', englishT('agent:teamApi.identifyTerminal', { command: String(BRAND.pinned.cliCommand) }))
      const [{ agentOverview }, { resolveOverviewActor }] = await Promise.all([import('./agentOverviewRuntime'), import('./agentOverview')])
      return agentOverview.get(resolveOverviewActor(actorStore.listActors(), scope.workspaceId, actor?.id ?? '', target).id)
    }
    if (!actor || !scope.actorSessionKey) throw teamError('no-actor', englishT('agent:teamApi.actorRequired'))
    if (method === 'cate.agent.setGoal') {
      const { agentGoal } = await import('./agentGoalRuntime')
      const args = raw as { goal?: unknown; actorId?: string } | null
      return agentGoal.setByAgent(actor, args?.goal, args?.actorId)
    }
    const { codingManager } = await import('../../agent/main/codingManager')
    const physicalPanelId = scope.panelId ? codingManager.callerForPanel(scope.panelId)?.physicalPanelId : undefined
    const caller: SpawnCaller = { actor, workspaceId: scope.workspaceId, sessionKey: scope.actorSessionKey, panelId: physicalPanelId ?? scope.panelId }
    const args = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
    if ((method === 'cate.agent.spawn' || method === 'cate.agent.spawnMany') && actor.id.startsWith('cate-agent:')) {
      // Inventory is recorded through the private native RPC bridge, never API arguments.
      const snapshot = codingManager.activeToolsForActor(actor.id)
      if (!Array.isArray(snapshot) || snapshot.some(name => typeof name !== 'string' || !name || name.includes('*'))) {
        throw teamError('tools-unavailable', englishT('agent:teamApi.parentToolsUnavailable'))
      }
      caller.nativeTools = [...snapshot]
    }
    const { getSpawnService, rememberInvocation } = await import('./spawnRuntime')
    rememberInvocation(caller, scope)
    const results = await getWorkerResults()
    if (method === 'cate.agent.spawn') return await getSpawnService().spawnWorker(caller, args as unknown as WorkerSpec)
    if (method === 'cate.agent.spawnMany') {
      const specs = (args.workers as WorkerSpec[])?.map(spec => ({ ...spec, narrative: spec.narrative ?? args.narrative as string | undefined }))
      const toolCallId = typeof args._toolCallId === 'string' ? args._toolCallId : undefined
      const spawned = await getSpawnService().spawnBatch({ ...caller, journalToolCallId: toolCallId }, specs)
      if (toolCallId && actor.kind === 'agent') {
        await codingManager.appendActorChatEvent(actor.id, { kind: 'spawn', at: new Date().toISOString(), toolCallId, workers: spawned.results })
        for (const worker of spawned.workers) actorStore.updateMetadata(worker.actorId, { spawnEvent: { toolCallId } })
      }
      const waited = spawned.workers.length ? await results.waitForWorkers(caller, spawned.workers.map(worker => worker.actorId), typeof args.timeoutMs === 'number' ? Math.min(MAX_WAIT_MS, Math.max(1, args.timeoutMs)) : MAX_WAIT_MS) : []
      if (!toolCallId && !spawned.workers.length && spawned.results.length) return { ok: false, code: spawned.results[0].code ?? 'spawn-failed', message: spawned.commentary ?? spawned.results[0].reason, ...(spawned.results[0].accepted ? { accepted: spawned.results[0].accepted } : {}) }
      if (!toolCallId) return spawned.commentary ? { result: waited, commentary: spawned.commentary } : waited
      return { ...(!Array.isArray(waited) ? waited : {}), result: waited, spawnResults: spawned.results, ...(spawned.commentary ? { commentary: spawned.commentary } : {}) }
    }
    if (method === 'cate.agent.wait') {
      const ids = Array.isArray(args.workerIds) ? args.workerIds as string[] : [String(args.actorId ?? '')]
      const timeout = typeof args.timeoutSeconds === 'number' ? Math.min(60, Math.max(1, args.timeoutSeconds)) * 1000 : typeof args.timeoutMs === 'number' ? Math.min(MAX_WAIT_MS, Math.max(1, args.timeoutMs)) : 60000
      const result = await results.waitForWorkers(caller, ids, timeout)
      return Array.isArray(args.workerIds) ? result : Array.isArray(result) ? { pending: false, result: result[0] } : { pending: true }
    }
    if (method === 'cate.agent.return') {
      const worker = results.has(actor.id)
      const done = args.outcome === 'done'
      if (!worker && !done) {
        if (!['escalate', 'handoff'].includes(String(args.outcome)) || typeof args.summary !== 'string' || !args.summary.trim()) throw teamError('bad-args', englishT('agent:finish.topLevelOutcome'))
        const { escalateWorker } = await import('./workerEscalation')
        await escalateWorker(actor.id, caller.workspaceId, { outcome: args.outcome as WorkerOutcome, summary: args.summary, narrative: typeof args.narrative === 'string' ? args.narrative : undefined }, caller.panelId)
        return [englishT('agent:workerResults.recorded'), keptSummary(args.summary).note].filter(Boolean).join(' ')
      }
      // A clean finish (harness review 2026-12-16, cluster 5): the deliverables are opened, then
      // the panels this agent opened for the work close. The agent is this call's own actor.
      let finish: { deps: import('./finishCleanup').FinishDeps; deliverables: string[] } | undefined
      if (done) {
        if (typeof args.summary !== 'string' || !args.summary.trim()) throw teamError('bad-args', englishT('agent:workerResults.summaryRequired'))
        const [{ finishDepsFor }, { openDeliverables, closeScratchPanels, finishSummary }] = await Promise.all([import('./finishCleanupRuntime'), import('./finishCleanup')])
        const deps = await finishDepsFor(scope, actor)
        const opened = await openDeliverables(deps, actor.id, args.deliverables)
        if (!opened.ok) return opened
        if (!worker) {
          const before = deps.panels()
          const cleanup = await closeScratchPanels(deps, actor.id, opened.panelIds)
          return [englishT('agent:workerResults.recorded'), finishSummary(cleanup, before), keptSummary(args.summary).note].filter(Boolean).join(' ')
        }
        finish = { deps, deliverables: opened.panelIds }
      }
      const { deliverables: _deliverables, ...declared } = args
      const message = results.declare(actor.id, declared as { outcome: WorkerOutcome; summary: string; narrative?: string })
      // A worker's panels close when it settles as done, never when it is stopped after this.
      if (finish) (await import('./finishCleanupRuntime')).holdWorkerFinish(actor.id, finish)
      if (actor.host === 'pi' || actor.id.startsWith('cate-agent:')) return message
      await results.settleWorker(actor.id)
      const note = typeof args.summary === 'string' ? keptSummary(args.summary).note : undefined
      return { ok: true, ...(note ? { note } : {}) }
    }
    if (method === 'cate.agent.terminate') {
      const { terminateTeamActor } = await import('./termination')
      const id = String(args.actorId ?? args.actor ?? '')
      const cascade = args.cascade === true || args.team === true
      const terminate = () => terminateTeamActor(caller, id, cascade, typeof args.reason === 'string' ? args.reason : undefined)
      if (args.closePanel !== true) return await terminate()
      const [{ teamStore }, { panelCloseSnapshot, checkAgentPanelClose }, { terminateAndClose }, { dispatchCateInvoke, authorizeCateInvoke }] = await Promise.all([
        import('./teamStore'), import('./panelClose'), import('./terminateAndClose'), import('../extensions/extensionHostHandlers'),
      ])
      // Check ancestry before inspecting target panels or disclosing their state.
      const target = actorStore.getActor(id)
      if (!target || (actor.kind !== 'human' && (id === actor.id || !teamStore.teamOf(actor.id).some(member => member.id === id)))) {
        throw teamError('no-such-actor', englishT('agent:teamApi.actorMissing'))
      }
      const targets = new Set((cascade ? teamStore.teamOf(id) : [target]).map(member => member.id))
      return await terminateAndClose({
        hosts: async () => (await panelCloseSnapshot(caller.workspaceId, actor, caller.panelId)).panels
          .filter(panel => panel.hostActorIds.some(host => targets.has(host))).map(panel => panel.panelId),
        check: async (panelId, preflight) => {
          const denied = authorizeCateInvoke(scope, 'cate.panel.close', { panelId })
          if (denied) {
            const failure = denied as { code?: string; error?: string; message?: string }
            return { code: failure.code ?? failure.error ?? 'close-denied', message: failure.message ?? englishT('agent:teamApi.panelCloseDenied') }
          }
          return checkAgentPanelClose(caller.workspaceId, actor, panelId, caller.panelId, preflight ? targets : undefined)
        },
        terminate,
        close: panelId => dispatchCateInvoke(scope, 'cate.panel.close', { panelId }),
      })
    }
    throw teamError('bad-args', englishT('agent:teamApi.operationUnknown'))
  } catch (error) {
    const accepted = (error as { accepted?: unknown }).accepted
    return { ok: false, code: (error as { code?: string }).code ?? 'spawn-failed', message: error instanceof Error ? error.message : String(error), ...(Array.isArray(accepted) ? { accepted } : {}) }
  }
}
