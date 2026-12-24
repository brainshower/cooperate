import { englishT } from '../shared/i18n'
import type { Actor } from '../shared/types'

export type TerminatedProcessKind = 'terminal' | 'coding-agent'

interface ActorLifecycleDependencies {
  getActor(actorId: string): Actor | undefined
  requireTerminate(caller: Actor, target: Actor): void
  terminateProcess(actorId: string): Promise<TerminatedProcessKind | null>
  recordAborted(actorId: string): void
  endActor(actorId: string): void
  discardCurrentTarget(workspaceId: string, actorId: string): void | Promise<void>
}

type TerminateResult =
  | {
      ok: true
      actorId: string
      process: TerminatedProcessKind | null
      alreadyTerminated: boolean
    }
  | { ok: false; code: 'no-such-actor' | 'capability-missing'; message: string }

export function createActorLifecycle(dependencies: ActorLifecycleDependencies) {
  return {
    async terminate(caller: Actor, actorId: string, workspaceId: string): Promise<TerminateResult> {
      const target = dependencies.getActor(actorId)
      if (!target) return { ok: false, code: 'no-such-actor', message: englishT('agent:actorLifecycle.actorMissing') }

      try {
        dependencies.requireTerminate(caller, target)
      } catch (error) {
        const coded = error as { code?: unknown; message?: unknown }
        if (coded.code === 'capability-missing') {
          return {
            ok: false,
            code: 'capability-missing',
            message: typeof coded.message === 'string' ? coded.message : englishT('agent:actorLifecycle.terminateGrantRequired'),
          }
        }
        throw error
      }

      if (target.endedAt !== undefined) {
        return { ok: true, actorId: target.id, process: null, alreadyTerminated: true }
      }

      dependencies.recordAborted(target.id)
      const process = await dependencies.terminateProcess(target.id)
      dependencies.endActor(target.id)
      await dependencies.discardCurrentTarget(workspaceId, target.id)
      return { ok: true, actorId: target.id, process, alreadyTerminated: false }
    },
  }
}

/** Production entry point kept below the still-unresolved human/confirmation
 * surface. It performs authorization and teardown but makes no claim about
 * which UI or CLI identity is allowed to call it. */
export async function terminateActorLifecycle(
  caller: Actor,
  actorId: string,
  workspaceId: string,
): Promise<TerminateResult> {
  const [actorStoreModule, actorOperationsModule, terminalModule, codingModule, reverseModule] =
    await Promise.all([
      import('./actorStore'),
      import('./actorOperations'),
      import('./ipc/terminal'),
      import('../agent/main/codingManager'),
      import('./extensions/extensionHostReverse'),
    ])
  return createActorLifecycle({
    getActor: (id) => actorStoreModule.actorStore.getActor(id),
    requireTerminate: (holder, target) =>
      actorOperationsModule.actorOperations.requireTerminate(holder, target),
    terminateProcess: async (targetActorId) => {
      if (terminalModule.terminateTerminalActorProcess(targetActorId)) return 'terminal'
      if (await codingModule.codingManager.terminateActor(targetActorId, { cause: 'terminated', by: { kind: caller.kind, actorId: caller.id, name: caller.displayName } })) return 'coding-agent'
      await (await import('./agents/statsRuntime')).finalStats(targetActorId, { cause: 'terminated', by: { kind: caller.kind, actorId: caller.id, name: caller.displayName } }, 'stopped')
      return null
    },
    recordAborted: (id) => actorStoreModule.actorStore.updateMetadata(id, { outcome: 'aborted' }),
    endActor: (id) => actorStoreModule.actorStore.endActor(id),
    discardCurrentTarget: (wsId, id) => reverseModule.discardActorPanelTarget(wsId, id),
  }).terminate(caller, actorId, workspaceId)
}
