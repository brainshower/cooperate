import type { HumanSpawnOptions, HumanSpawnRequest, SpawnCaller, SpawnedWorker, WorkerSpec } from '../../shared/teams'
import { teamMessage, validateWorkerSpec } from './spawn'

/** Validate the form's model answer before changing settings or starting work. */
export async function spawnForHuman(caller: SpawnCaller, request: HumanSpawnRequest, deps: {
  options(): Promise<HumanSpawnOptions>
  saveModel(model: { provider: string; model: string }): void
  spawnBatch(caller: SpawnCaller, specs: WorkerSpec[]): Promise<{ workers: SpawnedWorker[] }>
}): Promise<{ workers: SpawnedWorker[] }> {
  if (caller.actor.kind !== 'human') throw teamMessage('first-party-only', { key: 'context:spawn.errors.onlyHuman' })
  if (!Number.isInteger(request.count) || request.count < 1 || request.count > 8) throw teamMessage('bad-args', { key: 'dialogs:spawnWorkers.errors.count' })
  validateWorkerSpec(request.spec)
  const options = await deps.options()
  const role = options.roles.find(role => role.name === request.spec.role)
  if (!role) throw teamMessage('no-such-role', { key: 'context:spawn.errors.roleNotFound' })
  const model = options.models.find(model => `${model.provider}/${model.id}` === request.spec.model)
  if (!model) throw teamMessage('model-unresolved', { key: 'context:spawn.errors.model' })
  if (request.spec.cardIds && request.spec.cardIds.length < request.count) throw teamMessage('bad-args', { key: 'dialogs:spawnWorkers.errors.cards' })
  const specs = Array.from({ length: request.count }, (_, index) => ({
    ...request.spec,
    ...(request.spec.cardIds ? { cardIds: request.spec.cardIds.filter((_, cardIndex) => cardIndex % request.count === index) } : {}),
  }))
  if (!role.model && !options.defaultModel) deps.saveModel({ provider: model.provider, model: model.id })
  return deps.spawnBatch(caller, specs)
}
