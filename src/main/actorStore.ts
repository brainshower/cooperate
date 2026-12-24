import { englishText, t, type MessageRef, englishT } from '../shared/i18n'
import { randomUUID } from 'crypto'
import os from 'os'
import { AGENTS, type AgentId } from '../shared/agents'
import { cateAgentEndpointKey, HUMAN_PROCESS_SESSION_KEY } from '../shared/actorIds'
import { ACCENT_COLORS } from '../shared/colors'
import type {
  Actor,
  ActorMetadata,
  ActorBinding,
  ActorCapabilityRef,
  ActorWriteHistoryRecord,
} from '../shared/types'
import { createJsonStateFile } from './jsonStateFile'
import { isPlainObject } from './jsonUtils'
import { actorCapabilityStore, type ActorCapabilityStore } from './actorCapabilityStore'
import { actorActivity } from './actorActivity'
import { assignActorColor } from './actorColor'

interface ActorFile {
  actors: Actor[]
  bindings: ActorBinding[]
}

export class ActorStoreError extends Error {
  /** `message` is the fixed English the CLI, agents and logs receive. `ref`,
   *  set on the refusals a person can reach, is what a window shows (`refOf`). */
  constructor(public readonly code: string, message: string, public readonly ref?: MessageRef) {
    super(message)
    this.name = 'ActorStoreError'
  }
}

function refError(code: string, ref: MessageRef): ActorStoreError {
  return new ActorStoreError(code, englishText(ref), ref)
}

export interface CreateActorStoreOptions {
  dir?: string
  now?: () => string
  uuid?: () => string
  capabilityStore?: ActorCapabilityStore
}

type PersistedActor = Omit<Actor, 'color'> & { color?: unknown }

export function isActor(value: unknown): value is PersistedActor {
  if (!isPlainObject(value)) return false
  return typeof value.id === 'string'
    && typeof value.displayName === 'string'
    && (value.kind === 'agent' || value.kind === 'human')
    && typeof value.createdAt === 'string'
    && (value.endedAt === undefined || typeof value.endedAt === 'string')
}

function isActorBinding(value: unknown): value is ActorBinding {
  if (!isPlainObject(value)) return false
  return typeof value.sessionKey === 'string'
    && typeof value.actorId === 'string'
    && typeof value.createdAt === 'string'
}

function normalizeActorFile(parsed: unknown): ActorFile {
  if (!isPlainObject(parsed)) return { actors: [], bindings: [] }
  const persistedActors = Array.isArray(parsed.actors) ? parsed.actors.filter(isActor) : []
  const validActors = persistedActors.filter(
    (actor): actor is Actor => typeof actor.color === 'string' && ACCENT_COLORS.includes(actor.color),
  )
  const healedActors: Actor[] = []
  return {
    actors: persistedActors.map((actor) => {
      if (typeof actor.color === 'string' && ACCENT_COLORS.includes(actor.color)) return actor as Actor
      const healed: Actor = {
        ...actor,
        color: assignActorColor([...validActors, ...healedActors], actor.kind),
      }
      healedActors.push(healed)
      return healed
    }),
    bindings: Array.isArray(parsed.bindings) ? parsed.bindings.filter(isActorBinding) : [],
  }
}

function requireLabel(label: string): string {
  const trimmed = label.trim()
  if (!trimmed) throw refError('invalid-name', { key: 'main:actors.errors.nameEmpty' })
  return trimmed
}

function agentDisplayName(agentKind: AgentId): string {
  const definition = AGENTS.find((agent) => agent.id === agentKind)
  if (!definition) throw new ActorStoreError('invalid-actor-id', englishT('agent:actorStore.unknownAgentKind', { kind: String(agentKind) }))
  return definition.displayName
}

export function createActorStore(options: CreateActorStoreOptions = {}) {
  const now = options.now ?? (() => new Date().toISOString())
  const uuid = options.uuid ?? randomUUID
  const capabilities = options.capabilityStore ?? actorCapabilityStore
  let loadNeededHealing = false
  const file = createJsonStateFile<ActorFile>({
    filename: 'actors.json',
    dir: options.dir,
    defaults: { actors: [], bindings: [] },
    normalize: (parsed) => {
      const normalized = normalizeActorFile(parsed)
      loadNeededHealing = JSON.stringify(normalized) !== JSON.stringify(parsed)
      return normalized
    },
  })
  function readFile(): ActorFile {
    // Keep the singleton lazy: Electron callers can redirect userData during
    // bootstrap (notably isolated E2E launches) before the first actor access.
    const current = file.get()
    if (loadNeededHealing) {
      loadNeededHealing = false
      file.set(current)
      // Migration is part of loading the actor registry. Commit it before the
      // store is returned so a crash or second process cannot observe the old
      // colourless/malformed representation.
      file.flushPendingWritesSync()
    }
    return current
  }
  const history = new Map<string, ActorWriteHistoryRecord[]>()
  // Authentication credentials are deliberately process-local. Persisting them
  // beside actor bindings would turn actors.json into a bearer-token database.
  const credentialSessions = new Map<string, string>()
  const actorEndedListeners = new Set<(actor: Actor) => void>()
  const sessionEndedListeners = new Set<(sessionKey: string) => void>()
  const nameListeners = new Set<(actorId: string, title: string, by: 'agent' | 'person' | 'auto') => void>()

  function emitNameChange(actorId: string, title: string, by: 'agent' | 'person' | 'auto') {
    for (const listener of nameListeners) {
      try { listener(actorId, title, by) } catch { /* A capture failure must not affect the rename. */ }
    }
  }

  function getActor(id: string): Actor | undefined {
    return readFile().actors.find((actor) => actor.id === id)
  }

  function listActors(): Actor[] {
    return [...readFile().actors]
  }

  function listActiveActors(): Actor[] {
    return readFile().actors.filter((actor) => actor.endedAt === undefined)
  }

  function nameOwner(label: string, exceptId?: string): Actor | undefined {
    const folded = label.toLocaleLowerCase()
    return readFile().actors.find(
      (actor) => actor.endedAt === undefined
        && actor.id !== exceptId
        && actor.displayName.toLocaleLowerCase() === folded,
    )
  }

  function availableDefault(base: string): string {
    if (!nameOwner(base)) return base
    let suffix = 2
    while (nameOwner(`${base} ${suffix}`)) suffix++
    return `${base} ${suffix}`
  }

  function register(input: {
    id: string
    kind: Actor['kind']
    displayName?: string
    defaultDisplayName?: string
    metadata?: ActorMetadata
  }): Actor {
    // Ended actors retain their durable grants for possible reactivation, but
    // must not gain fresh mutual-observe edges merely because another actor is
    // created later.
    const existingActors = listActiveActors()
    const existing = getActor(input.id)
    if (existing) {
      // Starter provenance describes the first creation, not the latest launch.
      const metadata = input.metadata ? { ...input.metadata, startedBy: existing.startedBy } : undefined
      if (existing.endedAt === undefined) return metadata ? updateMetadata(existing.id, metadata) : existing
      const displayName = nameOwner(existing.displayName, existing.id)
        ? availableDefault(existing.displayName)
        : existing.displayName
      const reactivated = { ...existing, ...metadata, displayName, endedAt: undefined, finalStatsEvent: undefined,
        ...(existing.naming?.status === 'running' ? { naming: { ...existing.naming, status: 'failed' as const } } : {}) }
      file.update((current) => ({
        ...current,
        actors: current.actors.map((actor) => actor.id === existing.id ? reactivated : actor),
      }))
      return reactivated
    }
    const displayName = input.displayName === undefined
      ? availableDefault(requireLabel(input.defaultDisplayName ?? t('main:actors.defaultName')))
      : requireLabel(input.displayName)
    const collision = nameOwner(displayName)
    if (collision) {
      throw refError('name-taken', { key: 'main:actors.errors.nameTaken', params: { name: displayName, owner: collision.id } })
    }
    const actor: Actor = {
      id: input.id,
      displayName,
      kind: input.kind,
      color: assignActorColor(listActors(), input.kind),
      createdAt: now(),
      ...input.metadata,
    }
    if (actor.goal && !actor.goalSetAt) actor.goalSetAt = actor.createdAt
    file.update((current) => ({ ...current, actors: [...current.actors, actor] }))
    const human = existingActors.find((candidate) => candidate.kind === 'human')
    if (human) capabilities.wireNewActor(human.id, actor, existingActors)
    return actor
  }

  function bootstrapHuman(username = os.userInfo().username): Actor {
    const existing = readFile().actors.find((actor) => actor.kind === 'human')
    return existing ?? register({
      id: `human:${uuid()}`,
      kind: 'human',
      defaultDisplayName: username,
    })
  }

  function initializeProcess(username = os.userInfo().username): Actor {
    const human = bootstrapHuman(username)
    capabilities.bootstrapFirstRun(human.id, listActors())
    for (const actor of listActiveActors()) {
      if (actor.kind === 'agent') actorActivity.clear(actor.id)
    }
    // Bindings describe live processes. Actors persist; stale process bindings do not.
    credentialSessions.clear()
    file.update((current) => ({
      ...current,
      actors: current.actors.map((actor) => (
        actor.kind === 'agent' && actor.endedAt === undefined ? { ...actor, endedAt: now() } : actor
      )),
      bindings: [],
    }))
    bind(HUMAN_PROCESS_SESSION_KEY, human.id)
    return human
  }

  function registerTerminalAgent(agentKind: AgentId, clientId: string, displayName?: string, metadata?: ActorMetadata): Actor {
    return register({
      id: `agent:${agentKind}:${clientId}`,
      kind: 'agent',
      displayName,
      defaultDisplayName: agentDisplayName(agentKind),
      metadata,
    })
  }

  function registerPi(workspaceId: string, panelId: string, displayName?: string, metadata?: ActorMetadata): Actor {
    return register({
      id: cateAgentEndpointKey(workspaceId, panelId),
      kind: 'agent',
      displayName,
      defaultDisplayName: t('agent:name'),
      metadata: { ...metadata, workspaceId },
    })
  }

  function bind(sessionKey: string, actorId: string): ActorBinding {
    if (!getActor(actorId)) throw new ActorStoreError('no-such-actor', englishT('agent:actorStore.actorMissing'))
    const binding: ActorBinding = { sessionKey, actorId, createdAt: now() }
    file.update((current) => ({
      ...current,
      bindings: [...current.bindings.filter((candidate) => candidate.sessionKey !== sessionKey), binding],
    }))
    return binding
  }

  function unbind(sessionKey: string): void {
    file.update((current) => ({
      ...current,
      bindings: current.bindings.filter((binding) => binding.sessionKey !== sessionKey),
    }))
  }

  function endSession(sessionKey: string): void {
    const actor = actorForSession(sessionKey)
    if (actor) actorActivity.clear(actor.id)
    file.update((current) => ({
      actors: current.actors.map((candidate) => (
        actor?.kind === 'agent' && candidate.id === actor.id
          ? { ...candidate, endedAt: candidate.endedAt ?? now() }
          : candidate
      )),
      bindings: current.bindings.filter((binding) => binding.sessionKey !== sessionKey),
    }))
    revokeCredentialsForSession(sessionKey)
    for (const listener of sessionEndedListeners) listener(sessionKey)
    if (actor?.kind === 'agent' && !actor.endedAt) {
      for (const listener of actorEndedListeners) listener(getActor(actor.id)!)
    }
  }

  function endActor(actorId: string): void {
    const actor = getActor(actorId)
    if (!actor || actor.kind !== 'agent' || actor.endedAt !== undefined) return
    const sessionKeys = readFile().bindings
      .filter((binding) => binding.actorId === actorId)
      .map((binding) => binding.sessionKey)
    if (sessionKeys.length === 0) {
      actorActivity.clear(actorId)
      file.update((current) => ({
        ...current,
        actors: current.actors.map((candidate) =>
          candidate.id === actorId ? { ...candidate, endedAt: now() } : candidate,
        ),
      }))
      for (const listener of actorEndedListeners) listener(getActor(actorId)!)
      return
    }
    for (const sessionKey of sessionKeys) endSession(sessionKey)
  }

  function onSessionEnded(listener: (sessionKey: string) => void): () => void {
    sessionEndedListeners.add(listener)
    return () => sessionEndedListeners.delete(listener)
  }

  function issueCredential(sessionKey: string): string {
    const credential = uuid()
    credentialSessions.set(credential, sessionKey)
    return credential
  }

  function sessionForCredential(credential: string): string | undefined {
    return credentialSessions.get(credential)
  }

  function revokeCredentialsForSession(sessionKey: string): void {
    for (const [credential, boundSession] of credentialSessions) {
      if (boundSession === sessionKey) credentialSessions.delete(credential)
    }
  }

  function actorForSession(sessionKey: string): Actor | undefined {
    const binding = readFile().bindings.find((candidate) => candidate.sessionKey === sessionKey)
    return binding ? getActor(binding.actorId) : undefined
  }

  function capabilitiesFor(actorId: string): ActorCapabilityRef[] {
    return capabilities.capabilitiesFor(actorId).map(({ capability, targetActorId }) => ({
      capability,
      ...(targetActorId === undefined ? {} : { targetActorId }),
    }))
  }

  function whoami(sessionKey: string): Actor & { capabilities: ActorCapabilityRef[] } {
    const actor = actorForSession(sessionKey)
    if (!actor) {
      throw new ActorStoreError(
        'no-actor-binding',
        englishT('agent:actorStore.unnamedTerminal'),
      )
    }
    return { ...actor, capabilities: capabilitiesFor(actor.id) }
  }

  function writeRename(actorId: string, targetId: string): void {
    const record: ActorWriteHistoryRecord = {
      actorId,
      delegatedFrom: null,
      action: 'rename',
      targetId,
      targetKind: 'actor',
      timestamp: now(),
    }
    history.set(targetId, [...(history.get(targetId) ?? []), record])
  }

  function rename(caller: Actor, targetId: string, label: string): Actor {
    const target = getActor(targetId)
    if (!target) throw refError('no-such-actor', { key: 'main:actors.errors.notFound' })
    const displayName = requireLabel(label)
    const collision = nameOwner(displayName, target.id)
    if (collision) throw refError('name-taken', { key: 'main:actors.errors.nameTaken', params: { name: displayName, owner: collision.id } })
    const renamed = { ...target, displayName, ...(target.kind === 'agent' ? { naming: { ...target.naming, source: 'user' as const, status: 'complete' as const } } : {}) }
    file.update((current) => ({
      ...current,
      actors: current.actors.map((actor) => actor.id === target.id ? renamed : actor),
    }))
    writeRename(caller.id, target.id)
    if (target.displayName !== displayName) emitNameChange(target.id, displayName, caller.kind === 'human' ? 'person' : 'agent')
    return renamed
  }

  /** Claim a single naming attempt synchronously, before scheduling any inference. */
  function beginAutoName(actorId: string): boolean {
    const actor = getActor(actorId)
    if (!actor || actor.endedAt || actor.naming?.source !== 'default' || actor.naming.status !== 'ready') return false
    updateMetadata(actorId, { naming: { ...actor.naming, status: 'running' } })
    return true
  }

  function finishAutoName(actorId: string, suggestion?: string): void {
    const actor = getActor(actorId)
    if (!actor || actor.endedAt || actor.naming?.source !== 'default' || actor.naming.status !== 'running') return
    const base = suggestion?.trim()
    if (!base) { updateMetadata(actorId, { naming: { ...actor.naming, status: 'failed' } }); return }
    // Inference runs concurrently; uniqueness is resolved here against live actors.
    let displayName = requireLabel(base)
    for (let suffix = 2; nameOwner(displayName, actorId); suffix++) displayName = `${base} ${suffix}`
    file.update(current => ({ ...current, actors: current.actors.map(candidate => candidate.id === actorId
      ? { ...candidate, displayName, naming: { ...actor.naming!, source: 'generated', status: 'complete' } } : candidate) }))
    if (actor.displayName !== displayName) emitNameChange(actorId, displayName, 'auto')
  }

  function renameSelf(sessionKey: string, label: string): Actor {
    const caller = actorForSession(sessionKey)
    if (!caller) throw new ActorStoreError(
      'no-actor-binding',
      englishT('agent:actorStore.unnamedTerminal'),
    )
    return rename(caller, caller.id, label)
  }

  function renameAsHuman(sessionKey: string, targetId: string, label: string): Actor {
    const caller = actorForSession(sessionKey)
    if (sessionKey !== HUMAN_PROCESS_SESSION_KEY || !caller || caller.kind !== 'human') {
      throw new ActorStoreError('first-party-only', englishT('agent:actorStore.renameHumanOnly'))
    }
    return rename(caller, targetId, label)
  }

  function setColorAsHuman(sessionKey: string, targetId: string, color: string): Actor {
    const caller = actorForSession(sessionKey)
    if (sessionKey !== HUMAN_PROCESS_SESSION_KEY || !caller || caller.kind !== 'human') {
      throw new ActorStoreError('color-not-settable', englishT('agent:actorStore.colourHumanOnly'))
    }
    if (!ACCENT_COLORS.includes(color)) {
      throw new ActorStoreError('invalid-color', englishT('agent:actorStore.workspaceAccentRequired'))
    }
    const target = getActor(targetId)
    if (!target) throw refError('no-such-actor', { key: 'main:actors.errors.notFound' })
    const updated = { ...target, color }
    file.update((current) => ({
      ...current,
      actors: current.actors.map((actor) => actor.id === targetId ? updated : actor),
    }))
    // Settings promises immediate persistence; do not leave a human override
    // inside the generic debounce window where an abrupt restart can lose it.
    file.flushPendingWritesSync()
    return updated
  }

  function updateMetadata(actorId: string, metadata: ActorMetadata): Actor {
    const actor = getActor(actorId)
    if (!actor) throw new ActorStoreError('no-such-actor', englishT('agent:actorStore.actorMissing'))
    const updated = { ...actor, ...metadata }
    if (metadata.outcomeSummary !== undefined) updated.outcomeSummary = metadata.outcomeSummary.split(/\r?\n/)[0].slice(0, 200)
    file.update(current => ({ ...current, actors: current.actors.map(candidate => candidate.id === actorId ? updated : candidate) }))
    return updated
  }

  function subscribe(listener: () => void): () => void {
    let previous = readFile().actors
    return file.subscribe(next => {
      if (next.actors === previous) return
      previous = next.actors
      listener()
    })
  }

  function readHistory(actorId: string): ActorWriteHistoryRecord[] {
    return [...(history.get(actorId) ?? [])]
  }

  return {
    getActor,
    subscribe,
    updateMetadata,
    listActors,
    listActiveActors,
    register,
    bootstrapHuman,
    initializeProcess,
    registerTerminalAgent,
    registerPi,
    bind,
    unbind,
    endSession,
    endActor,
    discardUnstarted(actorId: string) {
      // Only the spawn rollback path calls this for a newly-created worker.
      endActor(actorId)
      file.update(current => ({ ...current, actors: current.actors.filter(actor => actor.id !== actorId), bindings: current.bindings.filter(binding => binding.actorId !== actorId) }))
    },
    onSessionEnded,
    onNameChanged(listener: (actorId: string, title: string, by: 'agent' | 'person' | 'auto') => void) { nameListeners.add(listener); return () => { nameListeners.delete(listener) } },
    onActorEnded(listener: (actor: Actor) => void) { actorEndedListeners.add(listener); return () => { actorEndedListeners.delete(listener) } },
    issueCredential,
    sessionForCredential,
    revokeCredentialsForSession,
    actorForSession,
    capabilitiesFor,
    whoami,
    beginAutoName,
    finishAutoName,
    renameSelf,
    renameAsHuman,
    setColorAsHuman,
    readHistory,
    flushSync: () => {
      file.flushPendingWritesSync()
      capabilities.flushSync()
    },
  }
}

export type ActorStore = ReturnType<typeof createActorStore>

export const actorStore = createActorStore({ capabilityStore: actorCapabilityStore })
