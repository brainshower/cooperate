import type { Actor, WindowPanelInfo } from '../shared/types'
import { actorCapabilityStore, type ActorCapabilityStore } from './actorCapabilityStore'
import { actorStore } from './actorStore'
import { actorActivity, type ActorActivitySignal } from './actorActivity'
import { getWindowPanels } from './windowPanels'
import { wouldSee } from './panelVisibility'
import {
  actorPanelWriteHistory,
  panelWriteHistory,
  type PanelWriteHistoryRecord,
} from './panelWriteHistory'

export interface ActorOperationsDependencies {
  capabilityStore: ActorCapabilityStore
  getActor?: (actorId: string) => Actor | undefined
  listActiveActors?: () => Actor[]
  getPanels?: () => WindowPanelInfo[]
  wouldSee?: (actorId: string | undefined, panelId: string) => boolean
  activitySignal?: (actorId: string) => ActorActivitySignal | undefined
  actorHistory?: (workspaceId: string, actorId: string) => PanelWriteHistoryRecord[]
  panelHistory?: (workspaceId: string, panelId: string) => PanelWriteHistoryRecord[]
  currentTargetId?: (workspaceId: string, actorId: string) => string | undefined
  now?: () => number
}

export function createActorOperations(dependencies: ActorOperationsDependencies) {
  const getActor = dependencies.getActor ?? (() => undefined)
  const getPanels = dependencies.getPanels ?? (() => [])
  const canSee = dependencies.wouldSee ?? (() => false)

  function requireObserve(caller: Actor, target: Actor): void {
    dependencies.capabilityStore.requireCapability(caller, 'observe', target)
  }

  function listCapabilities(caller: Actor, holder: Actor = caller) {
    if (holder.id !== caller.id) requireObserve(caller, holder)
    return dependencies.capabilityStore.capabilitiesFor(holder.id).filter((grant) => {
      if (!grant.targetActorId) return true
      const panel = getPanels().find((candidate) => candidate.panelId === grant.targetActorId)
      if (panel) return canSee(caller.id, panel.panelId)
      const targetActor = getActor(grant.targetActorId)
      if (!targetActor) return false
      return targetActor.id === caller.id
        || dependencies.capabilityStore.hasCapability(caller.id, 'observe', targetActor.id)
    })
  }

  function listActors(caller: Actor): Array<Actor & { isSelf?: true }> {
    return (dependencies.listActiveActors?.() ?? []).flatMap((candidate) => {
      if (candidate.id === caller.id) return [{ ...candidate, isSelf: true as const }]
      return dependencies.capabilityStore.hasCapability(caller.id, 'observe', candidate.id)
        ? [candidate]
        : []
    })
  }

  function status(caller: Actor, target: Actor, workspaceId: string, suppliedTargetId?: string) {
    requireObserve(caller, target)
    const lifecycle = target.endedAt === undefined ? 'running' as const : 'terminated' as const
    const records = dependencies.actorHistory?.(workspaceId, target.id) ?? []
    const latest = records.at(-1)
    const signal = dependencies.activitySignal?.(target.id)
    const now = dependencies.now?.() ?? Date.now()
    const activity = lifecycle === 'terminated'
      ? 'idle' as const
      : signal !== undefined
        ? signal
        : latest && now - Date.parse(latest.timestamp) <= 30_000
          ? 'active' as const
          : 'idle' as const
    const targetId = suppliedTargetId ?? dependencies.currentTargetId?.(workspaceId, target.id)
    const panel = targetId
      ? getPanels().find((candidate) => candidate.workspaceId === workspaceId && candidate.panelId === targetId)
      : undefined
    if (!panel || !canSee(caller.id, panel.panelId)) return { lifecycle, activity }
    return {
      lifecycle,
      activity,
      currentTarget: {
        id: panel.panelId,
        displayName: panel.name ?? panel.title,
        kind: panel.type,
      },
    }
  }

  function readActorHistory(caller: Actor, target: Actor, workspaceId: string) {
    requireObserve(caller, target)
    return (dependencies.actorHistory?.(workspaceId, target.id) ?? [])
      .filter((record) => canSee(caller.id, record.targetId))
  }

  function readPanelHistory(caller: Actor, workspaceId: string, panelId: string) {
    if (!canSee(caller.id, panelId)) return []
    return dependencies.panelHistory?.(workspaceId, panelId) ?? []
  }

  function destructiveConfirmation(
    caller: Actor,
    target: Actor,
    workspaceId: string,
    panel?: WindowPanelInfo,
  ) {
    const targetStatus = status(caller, target, workspaceId)
    if (targetStatus.activity === 'idle') return null
    return {
      actor: { id: target.id, displayName: target.displayName, kind: target.kind },
      activity: targetStatus.activity,
      ...(panel ? {
        panel: { id: panel.panelId, displayName: panel.name ?? panel.title, kind: panel.type },
      } : {}),
      ...('currentTarget' in targetStatus ? { currentTarget: targetStatus.currentTarget } : {}),
    }
  }

  return {
    requireSpawn: (caller: Actor): void => {
      dependencies.capabilityStore.requireCapability(caller, 'spawn')
    },
    requireTerminate: (caller: Actor, target: Actor): void => {
      dependencies.capabilityStore.requireCapability(caller, 'terminate', target)
    },
    requireObserve,
    requireTask: (caller: Actor, target: Actor): void => {
      dependencies.capabilityStore.requireCapability(caller, 'task', target)
    },
    listActors,
    listCapabilities,
    status,
    actorHistory: readActorHistory,
    panelHistory: readPanelHistory,
    destructiveConfirmation,
  }
}

export const actorOperations = createActorOperations({
  capabilityStore: actorCapabilityStore,
  getActor: (actorId) => actorStore.getActor(actorId),
  listActiveActors: () => actorStore.listActiveActors(),
  getPanels: () => getWindowPanels(),
  wouldSee,
  activitySignal: (actorId) => actorActivity.signal(actorId),
  actorHistory: actorPanelWriteHistory,
  panelHistory: panelWriteHistory,
})
