import { randomUUID } from 'node:crypto'
import type { SpawnCaller, SpawnedWorker, WorkerSpec } from '../../shared/teams'
import type { SpawnRole } from '../../agent/main/profileMirror'
import { assembleRolePrompt } from '../../agent/main/profileMirror'
import { englishText, type MessageRef, englishT } from '../../shared/i18n'
import { MessageError } from '../../shared/i18n/messageError'
import { resolveWorkerModel, type ServedModel } from './spawnRuntimeHelpers'

export const teamError = (code: string, message: string): Error & { code: string } => Object.assign(new Error(message), { code })
/** A team error a person can also be shown: `message` stays the English that agents and the CLI
 *  receive; `ref` is what a window displays. */
export const teamMessage = (code: string, ref: MessageRef): MessageError & { code: string } => new MessageError(ref, code) as MessageError & { code: string }
export interface ResolvedWorker extends WorkerSpec {
  host: 'pi' | 'terminal'; lifetime: 'one-shot' | 'persistent'; tools: string[]; grants: Array<'spawn'>
  systemPrompt: string; command?: string; taskText: string; approvalSummary?: string
  placementBatch?: { id: string; index: number }
  handoffKind?: 'map' | 'board'
}
export interface SpawnDependencies {
  hasSpawn(caller: SpawnCaller): boolean
  requireSpawn(caller: SpawnCaller): void
  resolveRole(caller: SpawnCaller, name: string): Promise<SpawnRole>
  defaultModel(): string | undefined
  /** The `provider/model` the spawning agent itself runs on: a worker with no model uses it. */
  callerModel?(caller: SpawnCaller): string | undefined
  /** The models connected providers serve, to resolve a model name a spawn gives. */
  servedModels?(): Promise<ServedModel[]>
  prepareTask(caller: SpawnCaller, spec: WorkerSpec): Promise<string>
  preflight(caller: SpawnCaller, spec: ResolvedWorker): Promise<void>
  authorize(caller: SpawnCaller, workers: ResolvedWorker[]): Promise<{ commentary?: string }>
  create(caller: SpawnCaller, spec: ResolvedWorker): Promise<SpawnedWorker>
  assign(caller: SpawnCaller, spec: ResolvedWorker, worker: SpawnedWorker): Promise<void>
  grant(caller: SpawnCaller, worker: SpawnedWorker, grants: Array<'spawn'>): void
  start(caller: SpawnCaller, spec: ResolvedWorker, worker: SpawnedWorker): Promise<void>
  rollback?(caller: SpawnCaller, spec: ResolvedWorker, worker: SpawnedWorker): Promise<void>
  log(callerId: string, actorId: string): void
}
export function validateWorkerSpec(spec: WorkerSpec): void {
  if (!spec || typeof spec !== 'object' || typeof spec.role !== 'string' || !spec.role.trim()) throw teamError('bad-args', englishT('agent:workerSpawn.roleRequired'))
  const goal = typeof spec.goal === 'string' ? spec.goal.trim() : ''
  const length = [...goal].length
  if (!length || length > 110) throw teamError('bad-args', englishT('agent:workerSpawn.goalLength', { worker: String(spec.name ?? spec.role), detail: String(length ? `${length} characters` : 'missing') }))
  // task may be combined with cardIds (written brief + assigned cards); board pulls
  // its own cards, so it stands alone.
  if (spec.task === undefined && spec.cardIds === undefined && spec.board === undefined)
    throw teamError('bad-args', englishT('agent:workerSpawn.workRequired'))
  if (spec.board !== undefined && (spec.task !== undefined || spec.cardIds !== undefined))
    throw teamError('bad-args', englishT('agent:workerSpawn.boardExclusive'))
  if (spec.task !== undefined && (typeof spec.task !== 'string' || !spec.task.trim())) throw teamError('bad-args', englishT('agent:workerSpawn.taskRequired'))
  if (spec.cardIds !== undefined && (!Array.isArray(spec.cardIds) || !spec.cardIds.length || spec.cardIds.some(id => typeof id !== 'string' || !id))) throw teamError('bad-args', englishT('agent:workerSpawn.cardIdsRequired'))
  if (spec.board !== undefined && (typeof spec.board !== 'string' || !spec.board.trim())) throw teamError('bad-args', englishT('agent:workerSpawn.boardRequired'))
  if (spec.grants !== undefined && (!Array.isArray(spec.grants) || spec.grants.some(grant => grant !== 'spawn'))) throw teamError('bad-args', englishT('agent:workerSpawn.grantSpawnOnly'))
  if (spec.name !== undefined && (typeof spec.name !== 'string' || !spec.name.trim())) throw teamError('bad-args', englishT('agent:workerSpawn.nameRequired'))
  if (spec.host !== undefined && !['pi', 'terminal'].includes(spec.host)) throw teamError('bad-args', englishT('agent:workerSpawn.unknownHost'))
  if (spec.lifetime !== undefined && !['one-shot', 'persistent'].includes(spec.lifetime)) throw teamError('bad-args', englishT('agent:workerSpawn.unknownLifetime'))
  if (spec.persona !== undefined && typeof spec.persona !== 'string') throw teamError('bad-args', englishT('agent:workerSpawn.personaText'))
  if (spec.tools !== undefined && (!Array.isArray(spec.tools) || spec.tools.some(tool => typeof tool !== 'string' || !tool))) throw teamError('bad-args', englishT('agent:workerSpawn.toolNames'))
}
/** Intersect exact names or trailing-prefix patterns without widening either set. */
export function restrictTools(baseline: string[], restrictions?: string[]): string[] {
  if (restrictions === undefined) return [...baseline]
  const matches = (pattern: string, name: string) => pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern
  return [...new Set(baseline.flatMap(base => restrictions.flatMap(limit =>
    matches(limit, base) ? [base] : base.endsWith('*') && matches(base, limit) ? [limit] : [])))]
}
export function createSpawnService(deps: SpawnDependencies) {
  async function spawnBatch(caller: SpawnCaller, specs: WorkerSpec[]) {
    if (!Array.isArray(specs) || !specs.length || specs.length > 8) throw teamError('bad-args', englishT('agent:workerSpawn.workerCount'))
    const results = specs.map(spec => ({ name: spec?.name ?? spec?.role ?? englishText({ key: 'context:defaults.workerName' }), role: spec?.role ?? '', goal: spec?.goal ?? '', started: false } as { name: string; role: string; goal: string; started: boolean; actorId?: string; panelId?: string; reason?: string; code?: string; accepted?: string[] }))
    const fail = (index: number, error: unknown) => {
      const { code, accepted } = (error ?? {}) as { code?: string; accepted?: string[] }
      // The spawn card shows this reason from the same resource, by `code`; the tool result keeps the English.
      // A refusal of an unknown or ambiguous model lists the choices (24c REQ-071 AC3).
      Object.assign(results[index], { started: false, code, reason: code === 'spawn-declined' ? englishText({ key: 'context:spawn.reason.declined' }) : error instanceof Error ? error.message : String(error), ...(Array.isArray(accepted) ? { accepted } : {}) })
    }
    let served: ServedModel[] | undefined
    const resolveModel = async (requested: string) => {
      if (!deps.servedModels) return requested
      served ??= await deps.servedModels()
      return resolveWorkerModel(requested, served)
    }
    const workers: SpawnedWorker[] = []
    const resolved: Array<{ spec: ResolvedWorker; index: number }> = []
    const batchId = randomUUID()
    const names = new Set<string>()
    try {
      if (!deps.hasSpawn(caller) && (caller.actor.kind === 'human' || caller.actor.parentActorId)) deps.requireSpawn(caller)
      for (const spec of specs) validateWorkerSpec(spec)
      for (const [index, spec] of specs.entries()) {
          if (spec.name) {
            const name = spec.name.trim().toLowerCase()
            if (names.has(name)) throw teamError('name-taken', englishT('agent:workerSpawn.nameTaken', { name: String(spec.name) }))
            names.add(name)
          }
          const role = await deps.resolveRole(caller, spec.role)
          const host = spec.host ?? role.host ?? 'pi'
          const native = host === 'pi' && (caller.nativeTools !== undefined || caller.actor.kind === 'human')
          const tools = native
            ? restrictTools(restrictTools(caller.nativeTools ?? ['*'], role.spawnTools), spec.tools)
            : spec.tools ?? role.spawnTools ?? role.tools
          if (!native && tools.includes('bash')) throw teamError('bad-args', englishT('agent:workerSpawn.externalBash'))
          // Matt, 2026-12-16: a model name resolves to the one provider serving it; with none
          // given (by the spawn or its role) the worker runs on its spawner's own model.
          const requested = spec.model?.trim() || role.model?.trim()
          const model = requested ? await resolveModel(requested) : deps.callerModel?.(caller) ?? deps.defaultModel()
          const worker: ResolvedWorker = { ...spec, placementBatch: { id: batchId, index }, goal: spec.goal.trim(), tools, grants: spec.grants ?? role.grants ?? [],
            model, host, lifetime: spec.board ? 'persistent' : spec.lifetime ?? role.lifetime ?? 'one-shot',
            command: role.command, systemPrompt: assembleRolePrompt(role, spec.persona), taskText: await deps.prepareTask(caller, spec) }
          if (worker.host === 'terminal' && !worker.command) throw teamError('spawn-host-unavailable', englishT('agent:workerSpawn.terminalRoleCommand', { role: String(spec.role) }))
          await deps.preflight(caller, worker)
          resolved.push({ spec: worker, index })
      }
      if (!resolved.length) return { workers, results }
      const approval = await deps.authorize(caller, resolved.map(item => item.spec))
      deps.requireSpawn(caller)
      for (const { spec, index } of resolved) {
        let worker: SpawnedWorker | undefined
        try {
          if (!spec.model) throw teamError('model-unresolved', englishT('agent:workerSpawn.chooseModel'))
          worker = await deps.create(caller, spec)
          await deps.assign(caller, spec, worker)
          deps.grant(caller, worker, spec.grants)
          await deps.start(caller, spec, worker)
          deps.log(caller.actor.id, worker.actorId)
          workers.push(worker)
          Object.assign(results[index], { started: true, actorId: worker.actorId, panelId: worker.panelId, name: worker.displayName })
        } catch (error) {
          if (worker) await deps.rollback?.(caller, spec, worker).catch(() => {})
          fail(index, error)
        }
      }
      const commentary = [approval.commentary, ...workers.map(worker => worker.notice)].filter(Boolean).join('\n')
      return { workers, results, ...(commentary ? { commentary } : {}) }
    } catch (error) {
      for (let index = 0; index < results.length; index++) if (!results[index].started && !results[index].reason) fail(index, error)
      return { workers, results, commentary: error instanceof Error ? error.message : String(error) }
    }
  }
  return { spawnBatch, async spawnWorker(caller: SpawnCaller, spec: WorkerSpec) {
    const result = await spawnBatch(caller, [spec])
    if (!result.workers.length) throw teamError(result.results[0].code ?? 'spawn-failed', result.results[0].reason ?? englishT('agent:workerSpawn.startFailed'))
    return { ...result.workers[0], ...(result.commentary ? { commentary: result.commentary } : {}) }
  } }

}
export async function spawnWorker(caller: SpawnCaller, spec: WorkerSpec): Promise<SpawnedWorker> {
  const { getSpawnService } = await import('./spawnRuntime')
  return getSpawnService().spawnWorker(caller, spec)
}
