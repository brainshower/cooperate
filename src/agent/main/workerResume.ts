import { englishT } from '../../shared/i18n'
import type { Actor } from '../../shared/types'
import type { WorkerCodingCreateOptions } from './codingManager'
import { assembleRolePrompt, type SpawnRole } from './profileMirror'

/** A human continuation keeps the worker's identity and original restrictions. */
export async function humanWorkerResumeOptions(
  options: WorkerCodingCreateOptions,
  actor: Actor | undefined,
  caller: Actor,
  ownsHost: () => boolean,
  readRole: (name: string) => Promise<SpawnRole>,
): Promise<WorkerCodingCreateOptions> {
  if (options.actorMetadata || !actor?.parentActorId) return options
  if (caller.kind !== 'human' || !options.askerPanelId || !ownsHost()) {
    throw new Error(englishT('agent:resumeWorker.claimFirst'))
  }
  let launch = actor.workerLaunch
  if (!launch) {
    if (!actor.role) throw new Error(englishT('agent:resumeWorker.roleUnavailable'))
    const role = await readRole(actor.role)
    if (role.spawnTools === undefined) throw new Error(englishT('agent:resumeWorker.toolsUnavailable'))
    launch = { systemPrompt: assembleRolePrompt(role), allowedTools: role.spawnTools }
  }
  return {
    ...options,
    ...launch,
    actorDisplayName: actor.displayName,
    actorMetadata: {
      parentActorId: actor.parentActorId, workspaceId: options.workspaceId,
      role: actor.role, lifetime: actor.lifetime, host: actor.host, model: actor.model,
      workerLaunch: launch, goal: actor.goal, goalSetAt: actor.goalSetAt,
    },
  }
}
