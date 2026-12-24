import { englishT } from '../shared/i18n'
import type { Actor, ActorCapability, ActorCapabilityGrant } from '../shared/types'
import { createJsonStateFile } from './jsonStateFile'
import { isPlainObject } from './jsonUtils'
import { requireActorCapability } from './actorCapabilityGate'
export { ActorCapabilityError } from './actorCapabilityGate'

const CAPABILITIES: readonly ActorCapability[] = ['spawn', 'terminate', 'observe', 'task']
const BOOTSTRAP_VERSION = 1

interface ActorCapabilityFile {
  bootstrapVersion: number
  grants: ActorCapabilityGrant[]
  spawnScopes?: Array<{ workspaceId: string; agentKind: string }>
}

export interface CreateActorCapabilityStoreOptions {
  dir?: string
}

function isCapability(value: unknown): value is ActorCapability {
  return typeof value === 'string' && CAPABILITIES.includes(value as ActorCapability)
}

function validTarget(capability: ActorCapability, targetActorId: unknown): boolean {
  return capability === 'spawn'
    ? targetActorId === undefined
    : typeof targetActorId === 'string' && targetActorId.length > 0
}

function isGrant(value: unknown): value is ActorCapabilityGrant {
  if (!isPlainObject(value)) return false
  return typeof value.holderActorId === 'string'
    && value.holderActorId.length > 0
    && isCapability(value.capability)
    && validTarget(value.capability, value.targetActorId)
}

function normalizeCapabilityFile(parsed: unknown): ActorCapabilityFile {
  if (!isPlainObject(parsed)) return { bootstrapVersion: 0, grants: [] }
  const grants = Array.isArray(parsed.grants) ? parsed.grants.filter(isGrant) : []
  return {
    bootstrapVersion: typeof parsed.bootstrapVersion === 'number'
      ? parsed.bootstrapVersion
      : 0,
    grants,
    spawnScopes: Array.isArray(parsed.spawnScopes) ? parsed.spawnScopes.filter((entry): entry is { workspaceId: string; agentKind: string } => isPlainObject(entry) && typeof entry.workspaceId === 'string' && typeof entry.agentKind === 'string') : [],
  }
}

function validateGrant(
  holderActorId: string,
  capability: ActorCapability,
  targetActorId?: string,
): void {
  if (!holderActorId) throw new TypeError(englishT('agent:capabilityStore.holderRequired'))
  if (!isCapability(capability)) throw new TypeError(englishT('agent:capabilityStore.unknownCapability', { capability: String(String(capability)) }))
  if (capability === 'spawn' && targetActorId !== undefined) {
    throw new TypeError(englishT('agent:capabilityStore.spawnNoTarget'))
  }
  if (capability !== 'spawn' && !targetActorId) {
    throw new TypeError(englishT('agent:capabilityStore.targetRequired', { capability: String(capability) }))
  }
}

function sameGrant(
  grant: ActorCapabilityGrant,
  holderActorId: string,
  capability: ActorCapability,
  targetActorId?: string,
): boolean {
  return grant.holderActorId === holderActorId
    && grant.capability === capability
    && grant.targetActorId === targetActorId
}

export function createActorCapabilityStore(options: CreateActorCapabilityStoreOptions = {}) {
  const file = createJsonStateFile<ActorCapabilityFile>({
    filename: 'actor-capabilities.json',
    dir: options.dir,
    defaults: { bootstrapVersion: 0, grants: [] },
    normalize: normalizeCapabilityFile,
  })

  function grantCapability(
    holderActorId: string,
    capability: ActorCapability,
    targetActorId?: string,
  ): ActorCapabilityGrant {
    validateGrant(holderActorId, capability, targetActorId)
    const grant: ActorCapabilityGrant = {
      holderActorId,
      capability,
      ...(targetActorId === undefined ? {} : { targetActorId }),
    }
    file.update((current) => current.grants.some((candidate) => (
      sameGrant(candidate, holderActorId, capability, targetActorId)
    )) ? current : { ...current, grants: [...current.grants, grant] })
    return grant
  }

  function revokeCapability(
    holderActorId: string,
    capability: ActorCapability,
    targetActorId?: string,
  ): void {
    validateGrant(holderActorId, capability, targetActorId)
    file.update((current) => ({
      ...current,
      grants: current.grants.filter((grant) => (
        !sameGrant(grant, holderActorId, capability, targetActorId)
      )),
    }))
  }

  function capabilitiesFor(holderActorId: string): ActorCapabilityGrant[] {
    return file.get().grants.filter((grant) => grant.holderActorId === holderActorId)
  }

  function hasCapability(
    holderActorId: string,
    capability: ActorCapability,
    targetActorId?: string,
  ): boolean {
    return file.get().grants.some((grant) => (
      sameGrant(grant, holderActorId, capability, targetActorId)
    ))
  }

  function requireCapability(holder: Actor, capability: ActorCapability, target?: Actor): void {
    const targetActorId = target?.id
    requireActorCapability(
      holder,
      capability,
      target,
      hasCapability(holder.id, capability, targetActorId),
    )
  }

  function bootstrapFirstRun(humanActorId: string, actors: Actor[]): void {
    if (file.get().bootstrapVersion >= BOOTSTRAP_VERSION) return
    file.update((current) => {
      const next = { ...current, grants: [...current.grants] }
      const add = (capability: ActorCapability, targetActorId?: string): void => {
        if (!next.grants.some((grant) => sameGrant(grant, humanActorId, capability, targetActorId))) {
          next.grants.push({ holderActorId: humanActorId, capability, ...(targetActorId ? { targetActorId } : {}) })
        }
      }
      add('spawn')
      for (const actor of actors) {
        add('terminate', actor.id)
        add('observe', actor.id)
        add('task', actor.id)
      }
      next.bootstrapVersion = BOOTSTRAP_VERSION
      return next
    })
  }

  function wireNewActor(humanActorId: string, created: Actor, existingActors: Actor[]): void {
    for (const capability of ['terminate', 'observe', 'task'] as const) {
      grantCapability(humanActorId, capability, created.id)
    }
    for (const existing of existingActors) {
      grantCapability(created.id, 'observe', existing.id)
      grantCapability(existing.id, 'observe', created.id)
    }
  }

  return {
    hasSpawnScope: (workspaceId: string, agentKind: string) => (file.get().spawnScopes ?? []).some(scope => scope.workspaceId === workspaceId && scope.agentKind === agentKind),
    grantSpawnScope(workspaceId: string, agentKind: string) {
      file.update(current => ({ ...current, spawnScopes: [...(current.spawnScopes ?? []).filter(scope => scope.workspaceId !== workspaceId || scope.agentKind !== agentKind), { workspaceId, agentKind }] }))
    },
    grantCapability,
    revokeCapability,
    capabilitiesFor,
    hasCapability,
    requireCapability,
    bootstrapFirstRun,
    wireNewActor,
    flushSync: () => file.flushPendingWritesSync(),
  }
}

export type ActorCapabilityStore = ReturnType<typeof createActorCapabilityStore>

export const actorCapabilityStore = createActorCapabilityStore()
