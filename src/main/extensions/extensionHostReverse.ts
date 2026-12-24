import { cliText } from '../../shared/i18n/cliText'
import { reverseEndpointFailureEvent } from '../journal/logIngest'
import { personEditEvent } from '../journal/interventions'
import { optimizationCaptureActive, optimizationCaptureStatus, recordJournalEvent, saveJournalFlag } from '../journal/captureRuntime'
import { cliJournalEvents } from '../journal/cliJournal'
import { voiceSelection } from '../voice/voiceSelection'
import { basename } from 'node:path'
import { SOURCE_WAIT_HEADER } from '../../shared/actionSchema'
import { terminalContextForSession } from '../ipc/terminal'
import { NEUTRAL_ACTOR_COLOR } from '../../shared/colors'
import { t, englishT } from '../../shared/i18n'
import { getSettingSync } from '../store'
import { computerNameNow } from '../serve/computerName'
import { LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'
import { isJournalRunRequest, journalRunAllowed, JOURNAL_LOCATION_METHOD, JOURNAL_RUN_METHOD, type JournalRunDecision, type JournalRunRequest } from '../../shared/journalRun'
import { approveJournalRun } from './journalRunApproval'
import { toolAllowances } from '../externalTools/allowances'
import { keepToolReplyOpen } from '../externalTools/approvalReply'
import { consumePanelNotice } from '../agents/takeOver'
// =============================================================================
// CATE_API reverse endpoint — the server half of Phase 3C. A server-backed
// extension's server process runs on the daemon host and can't reach the client
// directly, so the daemon opens a 127.0.0.1 listener there, injects
// env.CATE_API='http://127.0.0.1:<port>', and tunnels inbound connections BACK
// over the runtime pipe (mirror of 3B's forward tunnel).
//
// This module owns the MAIN-PROCESS side: a non-listening http.Server whose
// request handler validates `Authorization: Bearer <token>` and dispatches the
// `cate.*` method via the shared dispatch core (cateApiHandlers.dispatchCateInvoke).
// `feedConnection(connId)` wraps an already-accepted reverse-tunnel connection in
// a Duplex and feeds it to the http.Server via emit('connection'), so Node parses
// requests off the tunneled socket. The manager pushes inbound bytes into the
// returned duplex.
// =============================================================================

import http from 'http'
import { randomUUID } from 'crypto'
import { Duplex } from 'stream'
import type { WebContents } from 'electron'
import log from '../logger'
import type { Runtime } from '../runtime/types'
import { getWindowPanels, subscribeWindowPanelRemoved, upsertWindowPanel } from '../windowPanels'
import { getWindow } from '../windowRegistry'
import { actorStore } from '../actorStore'
import { getWorkspaceLockStore, releaseSessionLocks, LockError } from '../locks/lockStore'
import { actorOperations } from '../actorOperations'
import { authorizeTerminalSpawn } from '../agents/spawnAuthorization'
import { terminateActorLifecycle } from '../actorLifecycle'
import { cateAgentEndpointKey, HUMAN_PROCESS_SESSION_KEY } from '../../shared/actorIds'
import { BRAND } from '../../shared/brand'
import { FLUSH_WINDOW_PANEL_REPORT } from '../../shared/ipc-channels'
import {
  authorizeCateInvoke,
  dispatchCateInvoke,
  forwardToActiveWindow,
  forwardToOwner,
  forwardTimeoutMs,
  type InvokeScope,
} from './extensionHostHandlers'
import { completeAgentFailure } from './agentFailureReply'
import { reverseDuplex } from './serverTunnel'
import {
  clearPanelWriteHistory,
  clearWorkspacePanelWriteHistory,
  panelWriteHistory,
  recordPanelWrite,
} from '../panelWriteHistory'
import {
  actorWouldSeePanel,
  findVisiblePanelByName,
} from '../panelVisibility'
import {
  knownPanels,
  panelAccessForInvoke,
  panelGateError,
  resolvePanelAccess as resolveSharedPanelAccess,
  visiblePanelMatches,
  withPanelAccessProof,
  type PanelGateError,
} from './panelAccess'
import { toActorTriple, type Actor } from '../../shared/types'
import { MEDIA_OPENING_METHODS } from '../../shared/media/mediaTypes'

export { toActorTriple } from '../../shared/types'

const MAX_BODY_BYTES = 1 * 1024 * 1024
/** Node lower-cases incoming header names. */
const ACTOR_HEADER = BRAND.pinned.actorHeader.toLowerCase()
const CLI_MARKER_HEADER = BRAND.pinned.cliMarkerHeader.toLowerCase()
const TOOL_CALL_HEADER = BRAND.pinned.toolCallHeader.toLowerCase()

interface PanelClaim {
  actorId: string
  sessionKey: string
  clearOwner: () => void
}

// Process-local by design: claims, default targets, and write history all reset
// when Cate restarts. Keys include the workspace so panel ids never cross
// workspace boundaries.
// Only projection callbacks live here; lockStore is the ownership authority.
const claimProjections = new Map<string, { key: string; actorId: string; clearOwner: () => void }>()
const subscribedClaimWorkspaces = new Set<string>()
function claimStore(workspaceId: string) {
  const store = getWorkspaceLockStore(workspaceId)
  if (!subscribedClaimWorkspaces.has(workspaceId)) {
    subscribedClaimWorkspaces.add(workspaceId)
    store.subscribe((locks, change) => {
      for (const lock of change?.forceReleased ?? []) {
        if (lock.resource.startsWith('panel:')) {
          forceReleasedActors.set(panelClaimKey(workspaceId, lock.resource.slice(6)), lock.holderActorId)
          takenBackPanels.add(panelClaimKey(workspaceId, lock.resource.slice(6)))
        }
      }
      const alive = new Set(locks.map((lock) => lock.id))
      for (const [lockId, projection] of claimProjections) {
        if (!projection.key.startsWith(`${workspaceId}\0`) || alive.has(lockId)) continue
        claimProjections.delete(lockId)
        automaticallyTransferredWorkerHosts.delete(projection.key)
        projection.clearOwner()
        const panelId = projection.key.slice(workspaceId.length + 1)
        const targetKey = panelTargetKey(workspaceId, projection.actorId)
        if (panelTargets.get(targetKey) === panelId) panelTargets.delete(targetKey)
      }
    })
  }
  return store
}
function splitClaimKey(key: string) { const index = key.indexOf('\0'); return [key.slice(0, index), key.slice(index + 1)] }
function getPanelClaim(key: string): PanelClaim | undefined {
  const [workspaceId, panelId] = splitClaimKey(key)
  const lock = claimStore(workspaceId).list({ resource: `panel:${panelId}` })[0]
  return lock && { actorId: lock.holderActorId, sessionKey: lock.sessionKey, clearOwner: claimProjections.get(lock.id)?.clearOwner ?? (() => undefined) }
}
function setPanelClaim(key: string, claim: PanelClaim): void {
  explicitlyReleasedWorkerHosts.delete(key)
  takenBackPanels.delete(key)
  const [workspaceId, panelId] = splitClaimKey(key)
  const store = claimStore(workspaceId)
  const actor = actorStore.getActor(claim.actorId)
  const holder = { actorId: claim.actorId, sessionKey: claim.sessionKey, displayName: actor?.displayName, kind: actor?.kind }
  let lock
  try { lock = store.acquire(`panel:${panelId}`, holder) } catch (error) {
    // Phase 2 explicit re-claim acknowledges a human release; writes report it.
    if (!(error instanceof LockError) || error.code !== 'lock-released-by-human') throw error
    lock = store.acquire(`panel:${panelId}`, holder)
  }
  if (lock instanceof Promise) throw new Error(englishT('extensions:transport.nonBlockingClaim'))
  claimProjections.set(lock.id, { key, actorId: claim.actorId, clearOwner: claim.clearOwner })
}
function deletePanelClaim(key: string, force = false, projectOwner = true, forcingActorId?: string): void {
  const [workspaceId, panelId] = splitClaimKey(key)
  const store = claimStore(workspaceId)
  const lock = store.list({ resource: `panel:${panelId}` })[0]
  if (!lock) return
  if (!projectOwner) {
    const projection = claimProjections.get(lock.id)
    if (projection) projection.clearOwner = () => undefined
  }
  if (force) store.forceRelease(lock.resource)
  else store.release(lock.id, { actorId: lock.holderActorId, sessionKey: lock.sessionKey })
  if (force && forcingActorId) recordPanelWrite(workspaceId, panelId, forcingActorId, 'force-released', { previousOwner: lock.holderActorId, nextOwner: null })
}
function panelClaimEntries(): Array<[string, PanelClaim]> {
  return [...subscribedClaimWorkspaces].flatMap((workspaceId) => claimStore(workspaceId).list()
    .filter((lock) => lock.resource.startsWith('panel:'))
    .map((lock): [string, PanelClaim] => [`${workspaceId}\0${lock.resource.slice(6)}`, { actorId: lock.holderActorId, sessionKey: lock.sessionKey, clearOwner: claimProjections.get(lock.id)?.clearOwner ?? (() => undefined) }]))
}
const panelTargets = new Map<string, string>()
const terminalClaimsRequiringApproval = new Set<string>()
const reservedPanelNames = new Map<string, string>()
const panelReservedNames = new Map<string, string>()
const forceReleasedActors = new Map<string, string>()
/** Panels taken back from their holder (a person's take-back, a force-release): never claimed
 *  again for their creator without an explicit claim (`browser_open`, `cooperate panel claim`). */
const takenBackPanels = new Set<string>()

function panelClaimKey(workspaceId: string, panelId: string): string {
  return `${workspaceId}\0${panelId}`
}

function panelNameKey(workspaceId: string, name: string): string {
  return `${workspaceId}\0${name.toLocaleLowerCase()}`
}

function nameCollision(workspaceId: string, panelId: string, name: string): string | undefined {
  const key = panelNameKey(workspaceId, name)
  const reservedBy = reservedPanelNames.get(key)
  if (reservedBy && reservedBy !== panelClaimKey(workspaceId, panelId)) return reservedBy.split('\0')[1]
  return getWindowPanels().find((candidate) =>
    candidate.workspaceId === workspaceId
      && candidate.panelId !== panelId
      && typeof candidate.name === 'string'
      && candidate.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
  )?.panelId
}

function reservePanelName(workspaceId: string, panelId: string, name: string): () => void {
  const panelKey = panelClaimKey(workspaceId, panelId)
  const nameKey = panelNameKey(workspaceId, name)
  reservedPanelNames.set(nameKey, panelKey)
  return () => {
    if (reservedPanelNames.get(nameKey) === panelKey) reservedPanelNames.delete(nameKey)
  }
}

function finishPanelNameReservation(workspaceId: string, panelId: string, name: string): void {
  const panelKey = panelClaimKey(workspaceId, panelId)
  const nameKey = panelNameKey(workspaceId, name)
  const previous = panelReservedNames.get(panelKey)
  if (previous && previous !== nameKey && reservedPanelNames.get(previous) === panelKey) {
    reservedPanelNames.delete(previous)
  }
  reservedPanelNames.set(nameKey, panelKey)
  panelReservedNames.set(panelKey, nameKey)
}

function dropPanelState(workspaceId: string, panelId: string): void {
  const key = panelClaimKey(workspaceId, panelId)
  takenBackPanels.delete(key)
  terminalClaimsRequiringApproval.delete(key)
  deletePanelClaim(key, false, false)
  workerHostParents.delete(key)
  automaticallyTransferredWorkerHosts.delete(key)
  forceReleasedActors.delete(key)
  clearPanelWriteHistory(workspaceId, panelId)
  const reservedName = panelReservedNames.get(key)
  if (reservedName && reservedPanelNames.get(reservedName) === key) reservedPanelNames.delete(reservedName)
  panelReservedNames.delete(key)
  for (const [targetKey, targetPanelId] of panelTargets) {
    if (targetPanelId === panelId && targetKey.startsWith(`${workspaceId}\0`)) panelTargets.delete(targetKey)
  }
}

function closePanelState(workspaceId: string, panelId: string): void {
  const key = panelClaimKey(workspaceId, panelId)
  takenBackPanels.delete(key)
  terminalClaimsRequiringApproval.delete(key)
  deletePanelClaim(key, false, false)
  const reservedName = panelReservedNames.get(key)
  if (reservedName && reservedPanelNames.get(reservedName) === key) reservedPanelNames.delete(reservedName)
  panelReservedNames.delete(key)
  for (const [targetKey, targetPanelId] of panelTargets) {
    if (targetPanelId === panelId && targetKey.startsWith(`${workspaceId}\0`)) panelTargets.delete(targetKey)
  }
}

async function disposeWorkerHostSessions(workspaceId: string, panelId: string): Promise<void> {
  const { codingManager } = await import('../../agent/main/codingManager')
  await codingManager.disposeWorkersForHost(workspaceId, panelId)
}

subscribeWindowPanelRemoved((panel) => {
  dropPanelState(panel.workspaceId, panel.panelId)
  if (panel.type === 'cateAgent') void disposeWorkerHostSessions(panel.workspaceId, panel.panelId)
    .catch(error => log.warn('[team] removed worker host cleanup failed: %O', error))
})

export function panelTargetKey(workspaceId: string, actorId: string): string {
  return `${workspaceId}\0${actorId}`
}

export function setActorPanelTargetForE2e(
  workspaceId: string,
  actorId: string,
  panelId: string,
): void {
  panelTargets.set(panelTargetKey(workspaceId, actorId), panelId)
}

export function discardActorPanelTarget(workspaceId: string, actorId: string): void {
  panelTargets.delete(panelTargetKey(workspaceId, actorId))
}

/** An actor's current target panel, for callers outside this endpoint.
 *  `actorOperations`' singleton has no `currentTargetId` dependency — only the
 *  per-request scope built inside `createCateApiReverse` supplies one — so
 *  `status()` called from the main-process IPC layer could never resolve a
 *  current target, and every UI surface built on it silently omitted the panel
 *  (GAP-065). Callers pass this to `status()` as its `suppliedTargetId`. */
export function actorPanelTarget(workspaceId: string, actorId: string): string | undefined {
  return panelTargets.get(panelTargetKey(workspaceId, actorId))
}

function rejection(code: string, message: string): { ok: false; code: string; message: string } {
  return { ok: false, code, message }
}

function resolveActorForTermination(reference: string): Actor | undefined {
  const actors = actorStore.listActors()
  const exactId = actors.find((actor) => actor.id === reference)
  if (exactId) return exactId

  const normalized = reference.toLocaleLowerCase()
  const named = actors.filter((actor) => actor.displayName.toLocaleLowerCase() === normalized)
  return named.find((actor) => actor.endedAt === undefined) ?? named.at(-1)
}

function releaseClaimsWhere(predicate: (claim: PanelClaim, key: string) => boolean): void {
  for (const [key, claim] of panelClaimEntries()) {
    if (!predicate(claim, key)) continue
    deletePanelClaim(key)
    const separator = key.indexOf('\0')
    const workspaceId = key.slice(0, separator)
    const panelId = key.slice(separator + 1)
    const targetKey = panelTargetKey(workspaceId, claim.actorId)
    if (panelTargets.get(targetKey) === panelId) panelTargets.delete(targetKey)
  }
}

/** Phase 12 D4: the browser an agent already has — its current target if
 *  that is a browser it holds or created, else one it holds, else the newest
 *  it created. */
function ownBrowserPanel(workspaceId: string, actorId: string, currentTarget: string | undefined) {
  const mine = getWindowPanels().filter((panel) => panel.workspaceId === workspaceId && panel.type === 'browser'
    && (panel.creatorActorId === actorId || getPanelClaim(panelClaimKey(workspaceId, panel.panelId))?.actorId === actorId))
  return mine.find((panel) => panel.panelId === currentTarget)
    ?? mine.find((panel) => getPanelClaim(panelClaimKey(workspaceId, panel.panelId))?.actorId === actorId)
    ?? mine.at(-1)
}

function currentClaimIds(workspaceId: string, actorId: string): string[] {
  const prefix = `${workspaceId}\0`
  return panelClaimEntries()
    .filter(([key, claim]) => key.startsWith(prefix) && claim.actorId === actorId)
    .map(([key]) => key.slice(prefix.length))
}

export function editorSaveJournalEvent(workspaceId: string, panelId: string, windowId: number, filePath: string) {
  const panel = getWindowPanels().find(candidate => candidate.workspaceId === workspaceId &&
    candidate.panelId === panelId && candidate.ownerWindowId === windowId && candidate.type === 'editor' && candidate.filePath === filePath)
  if (!panel) return
  const human = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
  const claim = getPanelClaim(panelClaimKey(workspaceId, panelId))
  const holder = claim && actorStore.getActor(claim.actorId)
  const event = human && personEditEvent(workspaceId, 'file', human, holder)
  if (event) return { ...event, panel: panelId }
}

export function humanPanelInterruptionConfirmation(workspaceId: string, panelId: string) {
  const human = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
  const panel = getWindowPanels().find((candidate) =>
    candidate.workspaceId === workspaceId && candidate.panelId === panelId,
  )
  const claim = getPanelClaim(panelClaimKey(workspaceId, panelId))
  const holder = claim ? actorStore.getActor(claim.actorId) : undefined
  if (!human || !panel || !holder || holder.id === human.id) return null
  actorOperations.requireTerminate(human, holder)
  return actorOperations.destructiveConfirmation(human, holder, workspaceId, panel)
}

/** Atomically replace the lock principal; projection callbacks follow the same lock id. */
export function transferPanelClaim(workspaceId: string, panelId: string, expected: { actorId: string; sessionKey: string }, next: { actorId: string; sessionKey: string }, reason?: 'finished'): void {
  const key = panelClaimKey(workspaceId, panelId)
  automaticallyTransferredWorkerHosts.delete(key)
  const store = claimStore(workspaceId)
  const lock = store.list({ resource: `panel:${panelId}` })[0]
  if (!lock || lock.holderActorId !== expected.actorId || lock.sessionKey !== expected.sessionKey) throw new LockError('lock-not-held', englishT('extensions:transport.changedHolder'))
  const panel = getWindowPanels().find(candidate => candidate.workspaceId === workspaceId && candidate.panelId === panelId)
  if (!panel) throw new Error(englishT('extensions:transport.panelMissing'))
  if (panel.type === 'terminal' && expected.actorId.startsWith('cate-agent:')) terminalClaimsRequiringApproval.add(key)
  const project = (owner: string | null) => {
    const current = getWindowPanels().find(candidate => candidate.workspaceId === workspaceId && candidate.panelId === panelId)
    if (!current) return
    upsertWindowPanel(current.ownerWindowId, { ...current, owner })
    const window = getWindow(current.ownerWindowId)
    if (window && !window.isDestroyed()) void forwardToOwner(window.webContents, {
      extensionId: 'cate-agent', workspaceId, panelId, method: 'cate.panel.updateOwner', args: { panelId, owner },
    }).catch(error => log.warn('[team] owner projection failed: %O', error))
  }
  claimProjections.set(lock.id, { key, actorId: next.actorId, clearOwner: () => project(null) })
  forceReleasedActors.delete(key)
  project(next.actorId)
  store.transfer(lock.resource, expected, next)
  const previous = actorStore.getActor(expected.actorId)
  const current = actorStore.getActor(next.actorId)
  recordPanelWrite(workspaceId, panelId, next.actorId,
    reason === 'finished' ? 'transferred' : current?.kind === 'human' ? 'take-over' : previous?.kind === 'human' ? 'returned' : 'transferred',
    { previousOwner: expected.actorId, nextOwner: next.actorId })
}

// Physical hosts are retained after the worker session ends. Their owner is the
// spawning principal, while the worker identity is independently bound to its runtime.
const workerHostParents = new Map<string, { actorId: string; sessionKey: string }>()
const automaticallyTransferredWorkerHosts = new Set<string>()
const explicitlyReleasedWorkerHosts = new Set<string>()
export function markWorkerHostHumanInteraction(workspaceId: string, panelId: string): void {
  automaticallyTransferredWorkerHosts.delete(panelClaimKey(workspaceId, panelId))
}
export function isAutomaticallyTransferredWorkerHost(workspaceId: string, panelId: string): boolean {
  return automaticallyTransferredWorkerHosts.has(panelClaimKey(workspaceId, panelId))
}

function projectWorkerOwner(workspaceId: string, panelId: string, owner: string | null): void {
  const panel = getWindowPanels().find(panel => panel.workspaceId === workspaceId && panel.panelId === panelId)
  if (!panel) return
  upsertWindowPanel(panel.ownerWindowId, { ...panel, owner })
  const window = getWindow(panel.ownerWindowId)
  if (window && !window.isDestroyed()) void forwardToOwner(window.webContents, {
    extensionId: 'cate-agent', workspaceId, panelId, method: 'cate.panel.updateOwner', args: { panelId, owner },
  }).catch(error => log.warn('[team] worker owner projection failed: %O', error))
}

/** Explicit human interaction may claim a released host without undoing release on restore. */
export function claimUnclaimedWorkerHostAsHuman(workspaceId: string, panelId: string): { ok: boolean; owner?: string; changed?: boolean } {
  const panel = getWindowPanels().find(panel => panel.workspaceId === workspaceId && panel.panelId === panelId)
  if (!panel || !['cateAgent', 'terminal'].includes(panel.type) || !panel.creatorActorId) return { ok: true, changed: false }
  // A human-made panel qualifies only when it hosts a worker's chat — a closed
  // sub-agent reopened from its parent's row (REQ-036), which Continue resumes.
  if (!workerHostParents.has(panelClaimKey(workspaceId, panelId)) && actorStore.getActor(panel.creatorActorId)?.kind !== 'agent'
    && !panel.workerIdentity?.parentActorId) return { ok: true, changed: false }
  const result = claimPanelAsHuman(workspaceId, panelId)
  if (result.ok && result.owner) projectWorkerOwner(workspaceId, panelId, result.owner)
  return { ...result, changed: result.ok }
}

export function claimWorkerHost(workspaceId: string, panelId: string, parent: { actorId: string; sessionKey: string }): void {
  const actor = actorStore.actorForSession(parent.sessionKey)
  if (!actor || actor.id !== parent.actorId || actor.endedAt) throw new Error(englishT('extensions:transport.parentSessionEnded'))
  const key = panelClaimKey(workspaceId, panelId)
  const existing = getPanelClaim(key)
  if (existing && (existing.actorId !== parent.actorId || existing.sessionKey !== parent.sessionKey)) throw new Error(englishT('extensions:transport.workerPanelClaimed'))
  setPanelClaim(key, { ...parent, clearOwner: () => projectWorkerOwner(workspaceId, panelId, null) })
  workerHostParents.set(key, parent)
  projectWorkerOwner(workspaceId, panelId, parent.actorId)
}

export function transferEndedWorkerHosts(sessionKey: string): void {
  const human = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
  if (!human) return
  for (const [key, parent] of workerHostParents) {
    if (parent.sessionKey !== sessionKey) continue
    const claim = getPanelClaim(key)
    if (!claim || claim.actorId !== parent.actorId || claim.sessionKey !== parent.sessionKey) continue
    const [workspaceId, panelId] = splitClaimKey(key)
    if (!getWindowPanels().some(panel => panel.workspaceId === workspaceId && panel.panelId === panelId)) continue
    transferPanelClaim(workspaceId, panelId, parent, { actorId: human.id, sessionKey: HUMAN_PROCESS_SESSION_KEY }, 'finished')
    automaticallyTransferredWorkerHosts.add(key)
  }
}

/** Human UI restore only; the physical panel's persisted creator is authoritative. */
export function restoreWorkerHostAsHuman(workspaceId: string, panelId: string, parentActorId?: string): { ok: boolean; owner?: string; changed?: boolean } {
  const panel = getWindowPanels().find(panel => panel.workspaceId === workspaceId && panel.panelId === panelId)
  if (!panel || !['cateAgent', 'terminal'].includes(panel.type) || !panel.creatorActorId || (parentActorId && panel.creatorActorId !== parentActorId)) return { ok: false }
  const parent = actorStore.getActor(panel.creatorActorId)
  if (parent?.kind === 'agent' && !parent.endedAt) return { ok: false }
  const human = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
  if (!human) return { ok: false }
  const key = panelClaimKey(workspaceId, panelId)
  const claim = getPanelClaim(key)
  if (claim) return { ok: claim.actorId === human.id, owner: claim.actorId, changed: false }
  if (forceReleasedActors.has(key) || explicitlyReleasedWorkerHosts.has(key)) return { ok: true, changed: false }
  setPanelClaim(key, { actorId: human.id, sessionKey: HUMAN_PROCESS_SESSION_KEY, clearOwner: () => projectWorkerOwner(workspaceId, panelId, null) })
  projectWorkerOwner(workspaceId, panelId, human.id)
  return { ok: true, owner: human.id, changed: true }
}

export function claimPanelAsHuman(
  workspaceId: string,
  panelId: string,
): { ok: boolean; code?: string; message?: string; owner?: string } {
  const human = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
  if (!human) return rejection('actor-unavailable', 'Human actor identity unavailable')

  // Human UI entry points use the same workspace-scoped visibility boundary as
  // reverse-API callers. An invisible panel must remain indistinguishable from
  // a missing panel even though this is an internal IPC.
  const access = resolveSharedPanelAccess({ workspaceId, actor: human }, panelId, 'read')
  if (!access.ok) return access.error

  const claimKey = panelClaimKey(workspaceId, panelId)
  const existing = getPanelClaim(claimKey)
  if (existing) {
    const holder = actorStore.getActor(existing.actorId)
    return rejection(
      'claim-held-by-other',
      holder ? `Panel is claimed by ${holder.displayName}` : 'Panel is already claimed',
    )
  }

  setPanelClaim(claimKey, {
    actorId: human.id,
    sessionKey: HUMAN_PROCESS_SESSION_KEY,
    // The renderer projects the owner returned below into its local panel
    // state. Main-process cleanup can safely no-op when that renderer is gone.
    clearOwner: () => undefined,
  })
  panelTargets.set(panelTargetKey(workspaceId, human.id), panelId)
  forceReleasedActors.delete(claimKey)
  return { ok: true, owner: human.id }
}

/** Claim the embedded agent's own panel after its actor session has started.
 * This is the main-process equivalent of `cate panel claim`: the claim store
 * remains authoritative and the renderer receives only the owner projection. */
export async function claimPanelAsCateAgent(
  workspaceId: string,
  panelId: string,
  actorId: string,
  ownerWebContents: WebContents,
): Promise<{ ok: boolean; code?: string; message?: string; owner?: string }> {
  const actor = actorStore.getActor(actorId)
  if (!actor) return rejection('no-such-actor', 'Actor not found')

  const claimKey = panelClaimKey(workspaceId, panelId)
  const existing = getPanelClaim(claimKey)
  if (existing) {
    if (existing.actorId === actorId) return { ok: true, owner: actorId }
    const holder = actorStore.getActor(existing.actorId)
    return rejection(
      'claim-held-by-other',
      holder ? `Panel is claimed by ${holder.displayName}` : 'Panel is already claimed',
    )
  }

  const sessionKey = actorId
  const invokeScope: InvokeScope = {
    extensionId: 'cate-agent',
    workspaceId,
    panelId,
    caller: 'cate-agent',
    actorId,
    actorSessionKey: sessionKey,
    grantedScopes: ['panel'],
    internalPanelOwnerUpdate: true,
    forward: (payload) => forwardToOwner(ownerWebContents, {
      ...payload,
      actor: toActorTriple(actor),
    }),
  }
  setPanelClaim(claimKey, {
    actorId,
    sessionKey,
    clearOwner: () => {
      void dispatchCateInvoke(invokeScope, 'cate.panel.updateOwner', { panelId, owner: null })
    },
  })
  panelTargets.set(panelTargetKey(workspaceId, actorId), panelId)
  forceReleasedActors.delete(claimKey)

  const projected = await dispatchCateInvoke(
    invokeScope,
    'cate.panel.updateOwner',
    { panelId, owner: actorId },
  )
  if (projected && typeof projected === 'object' && 'error' in projected) {
    deletePanelClaim(claimKey)
    panelTargets.delete(panelTargetKey(workspaceId, actorId))
    return rejection('owner-update-failed', `Panel owner update failed: ${String(projected.error)}`)
  }
  return { ok: true, owner: actorId }
}

/** Complete a human-approved request for an existing canvas terminal. */
export async function claimApprovedTerminalForActor(
  workspaceId: string, panelId: string, actorId: string, sessionKey: string,
): Promise<{ ok: boolean; message?: string }> {
  const actor = actorStore.getActor(actorId)
  const panel = getWindowPanels().find(candidate => candidate.workspaceId === workspaceId && candidate.panelId === panelId && candidate.type === 'terminal')
  if (!actor || actor.endedAt || !panel || !actorWouldSeePanel(actor, panel)) return { ok: false, message: englishT('extensions:transport.terminalOrActorUnavailable') }
  const key = panelClaimKey(workspaceId, panelId)
  if (getPanelClaim(key)) return { ok: false, message: englishT('extensions:transport.ownershipChanged') }
  const owner = getWindow(panel.ownerWindowId)
  if (!owner || owner.isDestroyed()) return { ok: false, message: englishT('extensions:transport.terminalClosed') }
  const scope: InvokeScope = { extensionId: 'cate-agent', workspaceId, panelId, caller: 'cate-agent', actorId,
    actorSessionKey: sessionKey, grantedScopes: ['panel'], internalPanelOwnerUpdate: true,
    forward: payload => forwardToOwner(owner.webContents, { ...payload, actor: toActorTriple(actor) }) }
  setPanelClaim(key, { actorId, sessionKey, clearOwner: () => {
    void dispatchCateInvoke(scope, 'cate.panel.updateOwner', { panelId, owner: null })
  } })
  panelTargets.set(panelTargetKey(workspaceId, actorId), panelId)
  forceReleasedActors.delete(key)
  const result = await dispatchCateInvoke(scope, 'cate.panel.updateOwner', { panelId, owner: actorId })
  if (result && typeof result === 'object' && 'error' in result) {
    deletePanelClaim(key)
    panelTargets.delete(panelTargetKey(workspaceId, actorId))
    return { ok: false, message: String(result.error) }
  }
  terminalClaimsRequiringApproval.delete(key)
  return { ok: true }
}

export function forceReleasePanelAsHuman(
  workspaceId: string,
  panelId: string,
): { ok: boolean; code?: string; message?: string } {
  const human = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
  if (!human) return rejection('actor-unavailable', 'Human actor identity unavailable')
  const claimKey = panelClaimKey(workspaceId, panelId)
  const claim = getPanelClaim(claimKey)
  if (!claim) return rejection('no-claim', `Panel ${panelId} has no claim`)
  const holder = actorStore.getActor(claim.actorId)
  if (!holder) return rejection('no-such-actor', 'Actor not found')
  if (human.id !== holder.id) actorOperations.requireTerminate(human, holder)
  automaticallyTransferredWorkerHosts.delete(claimKey)
  explicitlyReleasedWorkerHosts.add(claimKey)
  if (getWindowPanels().some(panel => panel.workspaceId === workspaceId && panel.panelId === panelId && panel.type === 'terminal') && holder.id.startsWith('cate-agent:')) terminalClaimsRequiringApproval.add(claimKey)
  deletePanelClaim(claimKey, true, true, human.id)
  forceReleasedActors.set(claimKey, claim.actorId)
  takenBackPanels.add(claimKey)
  const holderTargetKey = panelTargetKey(workspaceId, claim.actorId)
  if (panelTargets.get(holderTargetKey) === panelId) panelTargets.delete(holderTargetKey)
  return { ok: true }
}

export interface ReverseSession {
  extensionId: string
  workspaceId: string
  token: string
  runtime: Runtime
  /** First-party (terminal/agent) callers skip the extension-enabled gate and
   *  browser consent prompt. Absent for extension-server sessions (the default).
   *  `extensionId` may be a sentinel string for first-party sessions. */
  caller?: 'first-party' | 'cate-agent'
  /** Owning Cate Agent session/panel for native worktree affinity. */
  panelId?: string
  /** Runtime-absolute cwd of the embedded supervisor session. */
  originCwd?: string
  /** Scopes granted to a first-party caller (used instead of a manifest's
   *  `cateApi`). Absent for extension-server sessions. */
  grantedScopes?: string[]
  /** Exact renderer hosting the embedded Cate Agent. Server extensions do not
   * have one and retain the active-window fallback. */
  ownerWebContents?: WebContents
}

export interface CateApiReverseEndpoint {
  /** Wrap an already-accepted reverse-tunnel connection and feed it to the http
   *  server. Returns the Duplex so the caller can push inbound bytes into it. */
  feedConnection(connId: string): Duplex
  /** Close the http server and destroy all live duplexes. */
  dispose(): void
}

/** Read a request body up to a cap; rejects on overflow. */
function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let total = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      total += c.length
      if (total > MAX_BODY_BYTES) { reject(new Error(englishT('extensions:transport.bodyLimit'))); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/**
 * Create a per-session CATE_API endpoint. The http.Server never binds an OS
 * port — it only parses requests off duplexes fed via feedConnection.
 */
export function createCateApiReverse(session: ReverseSession): CateApiReverseEndpoint {
  const duplexes = new Set<Duplex>()
  const journalGrants = new Map<string, { actor: string; expires: number }>()
  const stopSessionEnded = actorStore.onSessionEnded((sessionKey) => {
    transferEndedWorkerHosts(sessionKey)
    releaseSessionLocks(sessionKey)
  })

  const server = http.createServer((req, res) => {
    void handle(req, res)
  })
  // The server only ever receives synthetic connections; swallow its errors so a
  // malformed tunneled request never crashes main.
  server.on('clientError', (_err, socket) => { try { socket.destroy() } catch { /* gone */ } })
  server.on('error', (err) => { log.warn('[ext-cateapi] server error %s: %O', session.extensionId, err) })

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const requestStart = performance.now()
    let journalRun: (JournalRunRequest & { approval: JournalRunDecision }) | undefined
    let observeReply: ((status: number, body: unknown, cause?: unknown) => void) | undefined
    // The calling terminal panel, once known: an internal failure is journalled against it.
    let callerTerminalPanelId: string | undefined
    // What a failed reply to one of the agent's own tools is completed with (24c REQ-071).
    let failureTarget: { method: string; panelId?: string; actor?: Actor } | undefined
    const completeFailure = (body: unknown): unknown => {
      if (session.caller !== 'cate-agent' || !failureTarget || !body || typeof body !== 'object' || !('result' in body)) return body
      const { method: calledMethod, panelId: targetPanelId } = failureTarget
      const page = targetPanelId ? knownPanels().find(panel => panel.workspaceId === session.workspaceId && panel.panelId === targetPanelId) : undefined
      const result = completeAgentFailure((body as { result: unknown }).result, {
        method: calledMethod,
        panelId: targetPanelId,
        pageAddress: page?.type === 'browser' ? page.url : undefined,
        elapsedMs: performance.now() - requestStart,
        limitMs: () => forwardTimeoutMs(calledMethod),
        panelChoices: () => {
          const type = calledMethod.startsWith('cate.browser.') ? 'browser' : calledMethod.startsWith('cate.terminal.') ? 'terminal' : undefined
          const caller = failureTarget?.actor
          // IDs, types and the names people gave them: never a page's title or address.
          return knownPanels().filter(panel => panel.workspaceId === session.workspaceId && (!type || panel.type === type) && actorWouldSeePanel(caller, panel))
            .slice(0, 20).map(panel => ({ panelId: panel.panelId, type: panel.type, ...(typeof panel.name === 'string' && panel.name ? { name: panel.name } : {}) }))
        },
      })
      return { ...body, result }
    }
    const send = (status: number, reply: unknown, cause?: unknown): void => {
      const body = status === 200 ? completeFailure(reply) : reply
      const json = JSON.stringify(body ?? null)
      if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) })
      res.end(json)
      try { observeReply?.(status, body, cause) } catch { /* Capture does not affect the reply. */ }
    }
    try {
      // Validate the bearer token (mirrors the proxy's forward injection).
      const auth = req.headers['authorization'] || ''
      if (!session.token || auth !== `Bearer ${session.token}`) {
        send(401, { error: 'unauthorized' })
        return
      }
      const raw = await readBody(req)
      let parsed: {
        method?: unknown
        args?: unknown
        clientId?: unknown
        callerPanelId?: unknown
        originCwd?: unknown
      }
      try { parsed = raw ? JSON.parse(raw) : {} } catch { send(400, { error: 'bad-json' }); return }
      const method = typeof parsed.method === 'string' ? parsed.method : ''
      if (!method) { send(400, { error: 'no-method' }); return }
      failureTarget = { method, ...(typeof (parsed.args as { panelId?: unknown } | undefined)?.panelId === 'string' ? { panelId: (parsed.args as { panelId: string }).panelId } : {}) }
      const clientId = typeof parsed.clientId === 'string' && parsed.clientId
        ? parsed.clientId
        : undefined
      const actorHeader = req.headers[ACTOR_HEADER]
      const actorCredential = typeof actorHeader === 'string' ? actorHeader : undefined
      const actorSessionKey = session.caller === 'cate-agent' && session.panelId
        ? cateAgentEndpointKey(session.workspaceId, session.panelId)
        : session.caller === 'first-party' && actorCredential
          ? actorStore.sessionForCredential(actorCredential)
          : undefined
      const callerActor = actorSessionKey ? actorStore.actorForSession(actorSessionKey) : undefined
      const callerActorTriple = callerActor ? toActorTriple(callerActor) : undefined
      if (failureTarget) failureTarget.actor = callerActor
      const resolvedCaller = session.caller === 'first-party' && actorSessionKey
        ? 'terminal'
        : session.caller
      // First-party panel targeting is keyed to the authenticated terminal
      // session. A caller-controlled clientId must never select another actor.
      const targetClientId = session.caller === 'first-party' ? (actorSessionKey ?? clientId) : clientId
      // Authenticated callers always use their actor id. The client id fallback
      // remains only for legacy extension/characterization traffic that has no
      // actor session at all; it can target reads but cannot acquire a claim.
      const targetActorId = callerActor?.id ?? targetClientId
      const targetKey = targetActorId ? panelTargetKey(session.workspaceId, targetActorId) : undefined
      const args = parsed.args && typeof parsed.args === 'object'
        ? parsed.args as Record<string, unknown>
        : {}
      // Who opened a panel is set here from the caller, never taken from the wire: a creator's
      // panel is claimed for it again (checkPanelClaim).
      delete args.creatorActorId
      const callerPanelId = session.caller === 'first-party' && typeof parsed.callerPanelId === 'string'
        ? parsed.callerPanelId
        : undefined
      const callerPanel = callerPanelId
        ? getWindowPanels().find((candidate) =>
            candidate.panelId === callerPanelId &&
            candidate.workspaceId === session.workspaceId &&
            candidate.type === 'terminal',
          )
        : undefined
      callerTerminalPanelId = callerPanel?.panelId
      const journalTerminal = method === JOURNAL_RUN_METHOD && resolvedCaller === 'terminal' && actorSessionKey
        ? terminalContextForSession(actorSessionKey) : undefined
      const journalTerminalPanel = journalTerminal?.workspaceId === session.workspaceId ? journalTerminal.panelId : undefined
      // A marked request is journalled as a CLI call (REQ-019 AC1); every journal.run is, marked
      // or not (REQ-064 AC8).
      if (session.caller && ((optimizationCaptureActive() && req.headers[CLI_MARKER_HEADER] === 'cli') || method === JOURNAL_RUN_METHOD)) {
        const toolHeader = req.headers[TOOL_CALL_HEADER]
        const toolCall = typeof toolHeader === 'string' ? toolHeader : undefined
        const coding = session.caller === 'cate-agent'
          ? await import('../../agent/main/codingManager').then(module => module.codingManager).catch(() => undefined)
          : undefined
        const hostPanel = session.panelId ? coding?.callerForPanel(session.panelId)?.physicalPanelId : undefined
        const toolContext = toolCall && callerActor ? coding?.journalBashContext(callerActor.id, toolCall) : undefined
        const context = {
          ws: session.workspaceId, method, requestStart, toolCall, toolContext, actor: callerActor?.id,
          // The session's host panel, never the endpoint or chat key (REQ-019 AC3, GAP-032).
          panel: hostPanel ?? journalTerminalPanel ?? callerPanel?.panelId, terminal: session.caller === 'first-party'
        }
        observeReply = (status, body, cause) => {
          if (method === JOURNAL_RUN_METHOD && optimizationCaptureStatus() !== 'recording') return
          for (const event of cliJournalEvents({ ...context, journalRun }, status, body, performance.now(), cause)) recordJournalEvent(event)
        }
      }
      // The journal methods are handled the same with or without the CLI marker: the marker only
      // decides what is journalled (REQ-019 AC9).
      if (session.caller && (method === JOURNAL_RUN_METHOD || method === JOURNAL_LOCATION_METHOD)) {
        if (method === JOURNAL_RUN_METHOD) {
          if (!isJournalRunRequest(args)) { send(400, { code: 'invalid-input', error: cliText('errors.journalRequest') }); return }
          const request = { command: args.command, folders: args.folders, filters: args.filters }
          // The words after `dev journal`, as the CLI will run them (REQ-064 AC2: the card's summary).
          const commandLine = Array.isArray(args.commandLine) && args.commandLine.every(word => typeof word === 'string')
            ? args.commandLine as string[] : undefined
          const controller = new AbortController()
          if (res.destroyed) controller.abort()
          else res.once('close', () => { if (!res.writableEnded) controller.abort() })
          const approval = callerActor?.kind === 'agent' && callerActorTriple
            ? await keepToolReplyOpen(res, async waiting => {
              const { getInterruptStore } = await import('../interrupts/ipcInterrupts')
              const callerKind = session.caller === 'cate-agent' ? 'agent' : 'terminal'
              const coding = callerKind === 'agent' ? (await import('../../agent/main/codingManager')).codingManager : undefined
              const panel = (session.panelId && coding?.callerForPanel(session.panelId)?.physicalPanelId)
                || journalTerminalPanel || callerPanel?.panelId
              const toolId = req.headers[TOOL_CALL_HEADER]
              return approveJournalRun(getInterruptStore(), toolAllowances, {
                actor: callerActorTriple, workspaceId: session.workspaceId, panelId: panel ?? '',
                callerKind, ...(typeof toolId === 'string' && coding?.journalBashContext(callerActor.id, toolId) && { callId: toolId }),
                signal: controller.signal, onApproval: waiting
              }, request, commandLine)
            })
            : 'not-asked'
          journalRun = { ...request, approval }
          const allowed = journalRunAllowed(approval)
          let grant: string | undefined
          if (allowed && callerActor?.kind === 'agent' && !request.folders.length) {
            const now = Date.now()
            for (const [key, value] of journalGrants) if (now >= value.expires) journalGrants.delete(key)
            grant = randomUUID()
            journalGrants.set(grant, { actor: callerActor.id, expires: now + 30_000 })
          }
          send(200, { result: { allowed, approval, code: allowed ? 'ok' : 'approval-refused',
            ...(!allowed && { message: cliText('errors.journalDeclined') }), ...(grant && { grant }) } })
          return
        }
        if (method === JOURNAL_LOCATION_METHOD) {
          if (callerActor?.kind === 'agent') {
            const grant = typeof args.grant === 'string' ? journalGrants.get(args.grant) : undefined
            if (!grant || grant.actor !== callerActor.id || grant.expires <= Date.now()) {
              send(403, { code: 'approval-refused', error: cliText('errors.journalDeclined') }); return
            }
            journalGrants.delete(args.grant as string)
          }
          const settings = getSettingSync('optimizationCapture')
          const folder = settings.folder
          const journals = folder ? [{ computer: computerNameNow(), folder }] : []
          send(200, { result: { ...(session.runtime.id === LOCAL_RUNTIME_ID && folder && { folder }), journals } })
          return
        }
      }
      if (method === 'journal.flag' && session.caller) {
        if (typeof args.note !== 'string' || args.note.length > 60_000) {
          send(400, { code: 'invalid-note', error: cliText('errors.flagTooLong') })
          return
        }
        if (optimizationCaptureStatus() === 'off') {
          send(200, { result: { ok: false, code: 'capture-off', message: cliText('errors.flagOff') } })
          return
        }
        const coding = session.caller === 'cate-agent'
          ? await import('../../agent/main/codingManager').then(module => module.codingManager).catch(() => undefined)
          : undefined
        const toolCall = req.headers[TOOL_CALL_HEADER]
        const tool = callerActor && typeof toolCall === 'string' ? coding?.journalBashContext(callerActor.id, toolCall) : undefined
        const panel = (session.panelId ? coding?.callerForPanel(session.panelId)?.physicalPanelId : undefined) ?? callerPanel?.panelId
        const result = await saveJournalFlag(args.note, 'cli', undefined, {
          ws: session.workspaceId, panel, actor: callerActor?.id,
          ...(tool && { ref: tool.ref, parent: tool.parent, flagSource: 'agent' }),
          ...(resolvedCaller === 'terminal' && callerActor && { tags: ['session-level'] })
        })
        send(200, { result: result === 'written' ? { ok: true } : {
          ok: false, code: result, message: result === 'unavailable' ? cliText('errors.flagUnavailable') : cliText('errors.flagFailed')
        } })
        return
      }
      const callerWindow = callerPanel ? getWindow(callerPanel.ownerWindowId) : undefined
      const callerWebContents = callerWindow && !callerWindow.isDestroyed()
        ? callerWindow.webContents
        : undefined
      const selection = resolvedCaller === 'cate-agent' ? voiceSelection(session.workspaceId, actorSessionKey) : undefined
      const checkPanelClaim = (panelId: string, actor: Actor): PanelGateError | null => {
        const claimKey = panelClaimKey(session.workspaceId, panelId)
        if (forceReleasedActors.get(claimKey) === actor.id) {
          forceReleasedActors.delete(claimKey)
          return panelGateError(
            'claim-released-by-human',
            englishT('extensions:transport.humanReleasedClaim', { panel: String(panelId) }),
          )
        }
        const claim = getPanelClaim(claimKey)
        if (selection && (!claim || actorStore.getActor(claim.actorId)?.kind === 'human')) {
          const panel = getWindowPanels().find(candidate => candidate.workspaceId === session.workspaceId && candidate.panelId === panelId)
          if (panel && selection.panel(panelId, panel.type)) {
            const terminalInput = method === 'cate.terminal.type' || method === 'cate.terminal.press'
            if (terminalInput && !selection.terminalWasRead(panelId)) {
              return panelGateError('read-required', t('voice:terminalReadRequired'))
            }
            return null
          }
        }
        if (!claim) {
          // A browser the in-app agent opened is claimed for it again by a browser tool, so its own
          // panel never answers no-claim after its claim lapsed (a new session, its own release).
          // A take-back is kept: only an explicit claim undoes it. The CLI keeps its claims as they
          // were (`browser open --no-claim`) (review 2026-12-16, part 2).
          const opened = session.caller === 'cate-agent' && method.startsWith('cate.browser.') && actor.kind === 'agent' && actor.id === callerActor?.id && actorSessionKey && !takenBackPanels.has(claimKey)
            ? getWindowPanels().find(panel => panel.workspaceId === session.workspaceId && panel.panelId === panelId
              && panel.type === 'browser' && panel.creatorActorId === actor.id)
            : undefined
          if (opened && actorSessionKey) {
            setPanelClaim(claimKey, {
              actorId: actor.id,
              sessionKey: actorSessionKey,
              clearOwner: () => {
                void dispatchCateInvoke({ ...invokeScope, internalPanelOwnerUpdate: true }, 'cate.panel.updateOwner', { panelId, owner: null })
              },
            })
            void dispatchCateInvoke({ ...invokeScope, internalPanelOwnerUpdate: true }, 'cate.panel.updateOwner', { panelId, owner: actor.id })
              .catch(error => log.warn('[ext-cateapi] owner projection failed: %O', error))
            recordPanelWrite(session.workspaceId, panelId, actor.id, 'claimed', { previousOwner: null, nextOwner: actor.id })
            return null
          }
          return panelGateError(
            'no-claim',
            englishT('extensions:transport.claimFirst', { panel: String(panelId), command: String(BRAND.pinned.cliCommand), target: String(panelId) }),
          )
        }
        if (claim.actorId !== actor.id) {
          const holder = actorStore.getActor(claim.actorId)
          if (actor.kind === 'human' && holder) {
            try {
              actorOperations.requireTerminate(actor, holder)
              return null
            } catch { /* use the normal claim rejection below */ }
          }
          if (holder?.kind === 'human') {
            const panel = getWindowPanels().find(panel => panel.workspaceId === session.workspaceId && panel.panelId === panelId)
            return panelGateError('claim-held-by-human', consumePanelNotice(session.workspaceId, panelId, actor.id) ?? englishT('extensions:transport.stalePanel', { panel: String(panel?.name ?? panel?.title ?? panelId) }))
          }
          return panelGateError(
            'claim-held-by-other',
            englishT('extensions:transport.anotherClaim', { panel: String(panelId), actor: String(holder?.displayName ?? claim.actorId), actorId: String(holder?.kind ?? 'agent') }),
          )
        }
        return null
      }
      const invokeScope = {
        extensionId: session.extensionId,
        workspaceId: session.workspaceId,
        panelId: session.panelId ?? callerPanelId,
        ownerWebContents: callerWebContents ?? (
          session.ownerWebContents && !session.ownerWebContents.isDestroyed()
            ? session.ownerWebContents
            : undefined
        ),
        forward: callerWebContents
          ? (payload: Parameters<InvokeScope['forward']>[0]) =>
              forwardToOwner(callerWebContents, callerActorTriple ? { ...payload, actor: callerActorTriple } : payload)
          : session.ownerWebContents && !session.ownerWebContents.isDestroyed()
          ? (payload: Parameters<InvokeScope['forward']>[0]) =>
              forwardToOwner(session.ownerWebContents!, callerActorTriple ? { ...payload, actor: callerActorTriple } : payload)
          : (payload: Parameters<InvokeScope['forward']>[0]) =>
              forwardToActiveWindow(callerActorTriple ? { ...payload, actor: callerActorTriple } : payload),
        caller: resolvedCaller,
        actorId: callerActor?.id,
        actorSessionKey,
        grantedScopes: session.grantedScopes,
        originCwd: session.originCwd ?? (
          session.caller === 'first-party' && typeof parsed.originCwd === 'string'
            ? parsed.originCwd
            : undefined
        ),
        // The CLI's CATE_CLI_SESSION_ID. Already the key `panelTargets` is kept
        // under; the search query counter is scoped to the same thing (REQ-015).
        clientId: targetActorId,
        currentTargetId: typeof args.actorId === 'string'
          ? panelTargets.get(panelTargetKey(session.workspaceId, args.actorId))
          : undefined,
        checkPanelClaim,
      } as const

      // A panel the caller just created is claimed for it, so it owns the panel
      // (and its header shows its dot) until it releases it or the human takes
      // over. `select` also makes it the caller's current target.
      const claimCreatedPanel = async (createdPanelId: string, actor: Actor, sessionKey: string, select: boolean) => {
        setPanelClaim(panelClaimKey(session.workspaceId, createdPanelId), {
          actorId: actor.id,
          sessionKey,
          clearOwner: () => {
            void dispatchCateInvoke(
              { ...invokeScope, internalPanelOwnerUpdate: true },
              'cate.panel.updateOwner',
              { panelId: createdPanelId, owner: null },
            )
          },
        })
        if (select && targetKey) panelTargets.set(targetKey, createdPanelId)
        await dispatchCateInvoke(
          { ...invokeScope, internalPanelOwnerUpdate: true },
          'cate.panel.updateOwner',
          { panelId: createdPanelId, owner: actor.id },
        )
      }

      const resolvePanelAccess = (panelId: string, action: 'read' | 'target' | 'write') =>
        resolveSharedPanelAccess({
          workspaceId: session.workspaceId,
          actor: callerActor,
          checkClaim: checkPanelClaim,
        }, panelId, action)

      // Renderer ownership projection is an internal implementation detail.
      // Letting a wire caller invoke it would desynchronise PanelState.owner
      // from the authoritative process-local claim store.
      if (method === 'cate.panel.updateOwner') {
        send(200, { result: rejection('bad-args', 'Panel owner is managed by the claim store') })
        return
      }

      if (method === 'cate.panel.claim') {
        const denied = authorizeCateInvoke(invokeScope, method, args)
        if (denied) {
          send(200, { result: denied })
          return
        }
        const panelId = typeof args.panelId === 'string' ? args.panelId : ''
        let access = resolvePanelAccess(panelId, 'read')
        if (!access.ok && panelId && callerActor && actorSessionKey && targetKey &&
          !getWindowPanels().some(panel => panel.panelId === panelId && panel.workspaceId === session.workspaceId)) {
          // Listing reads the live renderer, which can be ahead of its debounced report.
          await invokeScope.forward({
            extensionId: session.extensionId, workspaceId: session.workspaceId,
            panelId: invokeScope.panelId ?? '', method: FLUSH_WINDOW_PANEL_REPORT, args: {},
          })
          if (res.destroyed || req.socket.destroyed) return
          if (actorStore.actorForSession(actorSessionKey)?.id !== callerActor.id) {
            send(200, { result: rejection('no-actor-binding', 'The calling actor session is no longer active') })
            return
          }
          const deniedAfterRefresh = authorizeCateInvoke(invokeScope, method, args)
          if (deniedAfterRefresh) { send(200, { result: deniedAfterRefresh }); return }
          access = resolvePanelAccess(panelId, 'read')
        }
        if (!access.ok) { send(200, { result: access.error }); return }
        if (!callerActor || !actorSessionKey || !targetKey) {
          send(200, { result: rejection(
            'no-actor-binding',
            'This terminal has no actor identity yet; a detected agent acquires one',
          ) })
          return
        }
        const requestedName = typeof args.name === 'string' ? args.name.trim() : ''
        if (requestedName) {
          const collision = nameCollision(session.workspaceId, panelId, requestedName)
          if (collision) {
            send(200, { result: rejection(
              'name-taken',
              `Name '${requestedName}' is already taken by ${collision}`,
            ) })
            return
          }
        }
        const claimKey = panelClaimKey(session.workspaceId, panelId)
        const existing = getPanelClaim(claimKey)
        if (!requestedName && access.panel.type === 'terminal' && selection?.panel(panelId, 'terminal')
          && (!existing || actorStore.getActor(existing.actorId)?.kind === 'human')) {
          const rejected = checkPanelClaim(panelId, callerActor)
          send(200, { result: rejected ?? { ok: true, panelId, access: 'voice-turn' } })
          return
        }
        if (existing) {
          const holder = actorStore.getActor(existing.actorId)
          send(200, { result: rejection(
            holder?.kind === 'human' ? 'claim-held-by-human' : 'claim-held-by-other',
            `Panel ${panelId} is claimed by ${holder?.displayName ?? existing.actorId} (${holder?.kind ?? 'agent'})`,
          ) })
          return
        }
        if (session.caller === 'cate-agent' && access.panel.type === 'terminal' && (access.panel.creatorActorId !== callerActor.id || terminalClaimsRequiringApproval.has(claimKey))) {
          send(200, { result: rejection('terminal-claim-approval-required',
            `Ask for ownership of ${access.panel.name ?? access.panel.title} (${panelId}) with cate.panel.requestClaim before writing`) })
          return
        }
        setPanelClaim(claimKey, {
          actorId: callerActor.id,
          sessionKey: actorSessionKey,
          clearOwner: () => {
            void dispatchCateInvoke(
              { ...invokeScope, internalPanelOwnerUpdate: true },
              'cate.panel.updateOwner',
              { panelId, owner: null },
            )
          },
        })
        panelTargets.set(targetKey, panelId)
        if (forceReleasedActors.get(claimKey) === callerActor.id) forceReleasedActors.delete(claimKey)
        if (requestedName) {
          const rollbackName = reservePanelName(session.workspaceId, panelId, requestedName)
          const named = await dispatchCateInvoke(invokeScope, 'cate.panel.rename', { panelId, name: requestedName })
          if (named && typeof named === 'object' && 'error' in named) {
            rollbackName()
            deletePanelClaim(claimKey)
            panelTargets.delete(targetKey)
            send(200, { result: named })
            return
          }
          finishPanelNameReservation(session.workspaceId, panelId, requestedName)
        }
        await dispatchCateInvoke(
          { ...invokeScope, internalPanelOwnerUpdate: true },
          'cate.panel.updateOwner',
          { panelId, owner: callerActor.id },
        )
        recordPanelWrite(session.workspaceId, panelId, callerActor.id, 'claimed', { previousOwner: null, nextOwner: callerActor.id })
        send(200, { result: { ok: true, panelId, owner: callerActor.id, current: true } })
        return
      }

      if (method === 'cate.panel.release' || method === 'cate.panel.claims') {
        const denied = authorizeCateInvoke(invokeScope, method, args)
        if (denied) { send(200, { result: denied }); return }
        if (!callerActor || !actorSessionKey || !targetKey) {
          send(200, { result: rejection(
            'no-actor-binding',
            'This terminal has no actor identity yet; a detected agent acquires one',
          ) })
          return
        }
        if (method === 'cate.panel.claims') {
          const current = panelTargets.get(targetKey)
          const visibleClaims = new Set(currentClaimIds(session.workspaceId, callerActor.id))
          for (const panel of getWindowPanels()) {
            if (panel.workspaceId !== session.workspaceId) continue
            const claim = getPanelClaim(panelClaimKey(session.workspaceId, panel.panelId))
            if (claim && actorStore.getActor(claim.actorId)?.kind === 'human' && resolvePanelAccess(panel.panelId, 'read').ok) visibleClaims.add(panel.panelId)
          }
          const rows = [...visibleClaims].map((panelId) => {
            const panel = getWindowPanels().find((candidate) =>
              candidate.workspaceId === session.workspaceId && candidate.panelId === panelId,
            )
            const holder = getPanelClaim(panelClaimKey(session.workspaceId, panelId))
            return { panelId, panelName: panel?.name ?? null, current: current === panelId, ...(holder && holder.actorId !== callerActor.id ? { owner: holder.actorId } : {}) }
          })
          send(200, { result: rows })
          return
        }
        const requestedPanelId = typeof args.panelId === 'string' ? args.panelId : ''
        if (args.all !== true) {
          const access = resolvePanelAccess(requestedPanelId, 'read')
          if (!access.ok) { send(200, { result: access.error }); return }
        }
        const requested = args.all === true
          ? currentClaimIds(session.workspaceId, callerActor.id)
          : [requestedPanelId].filter(Boolean)
        const released: string[] = []
        for (const panelId of requested) {
          const claimKey = panelClaimKey(session.workspaceId, panelId)
          if (getPanelClaim(claimKey)?.actorId !== callerActor.id) continue
          if (session.caller === 'cate-agent' && getWindowPanels().some(panel => panel.workspaceId === session.workspaceId && panel.panelId === panelId && panel.type === 'terminal')) terminalClaimsRequiringApproval.add(claimKey)
          explicitlyReleasedWorkerHosts.add(claimKey)
          deletePanelClaim(claimKey)
          if (panelTargets.get(targetKey) === panelId) panelTargets.delete(targetKey)
          // The lock subscriber projects this release exactly once.
          released.push(panelId)
        }
        send(200, { result: { ok: true, released } })
        return
      }

      if (method === 'cate.panel.find') {
        const denied = authorizeCateInvoke(invokeScope, method, args)
        if (denied) { send(200, { result: denied }); return }
        const name = typeof args.name === 'string' ? args.name : ''
        const candidate = findVisiblePanelByName(callerActor?.id, session.workspaceId, name)
        const access = resolvePanelAccess(candidate?.panelId ?? '', 'read')
        if (!access.ok) { send(200, { result: access.error }); return }
        send(200, { result: {
          panelId: access.panel.panelId,
          panelName: access.panel.name ?? null,
          owner: getPanelClaim(panelClaimKey(session.workspaceId, access.panel.panelId))?.actorId ?? null,
        } })
        return
      }

      if (method === 'cate.panel.history') {
        const denied = authorizeCateInvoke(invokeScope, method, args)
        if (denied) { send(200, { result: denied }); return }
        const panelId = typeof args.panelId === 'string' ? args.panelId : ''
        const access = resolvePanelAccess(panelId, 'read')
        if (!access.ok) { send(200, { result: access.error }); return }
        send(200, { result: panelWriteHistory(session.workspaceId, panelId) })
        return
      }

      if (method === 'cate.panel.rename') {
        const denied = authorizeCateInvoke(invokeScope, method, args)
        if (denied) { send(200, { result: denied }); return }
        const panelId = typeof args.panelId === 'string' ? args.panelId : ''
        const name = typeof args.name === 'string' ? args.name.trim() : ''
        const access = resolvePanelAccess(panelId, 'write')
        if (!access.ok) { send(200, { result: access.error }); return }
        const collision = nameCollision(session.workspaceId, panelId, name)
        if (collision) {
          send(200, { result: rejection('name-taken', `Name '${name}' is already taken by ${collision}`) })
          return
        }
        const rollbackName = reservePanelName(session.workspaceId, panelId, name)
        const result = await dispatchCateInvoke(
          withPanelAccessProof(invokeScope, { panelId, action: 'write' }),
          method,
          { panelId, name },
        )
        if (result && typeof result === 'object' && 'error' in result) {
          rollbackName()
          send(200, { result })
          return
        }
        finishPanelNameReservation(session.workspaceId, panelId, name)
        recordPanelWrite(session.workspaceId, panelId, callerActor!.id, 'rename')
        send(200, { result: result ?? { ok: true, panelId, panelName: name } })
        return
      }

      if (method === 'cate.panel.close') {
        const denied = authorizeCateInvoke(invokeScope, method, args)
        if (denied) { send(200, { result: denied }); return }
        const explicitPanelId = typeof args.panelId === 'string' ? args.panelId : ''
        const requestedPanelId = explicitPanelId || (targetKey ? panelTargets.get(targetKey) : undefined) || ''
        const matches = requestedPanelId ? visiblePanelMatches(session.workspaceId, callerActor, requestedPanelId) : []
        if (matches.length > 1) {
          send(200, { result: rejection('ambiguous-panel', `More than one visible panel matches '${requestedPanelId}'; use its panel ID`) })
          return
        }
        const panelId = matches.length === 1 ? matches[0] : requestedPanelId
        if (!panelId) {
          const claims = callerActor ? currentClaimIds(session.workspaceId, callerActor.id) : []
          send(200, { result: rejection(
            'no-target-panel',
            `No target panel. Current claims: ${claims.join(', ') || '(none)'}`,
          ) })
          return
        }
        if (args.ifUnshared === true) {
          const visible = resolvePanelAccess(panelId, 'read')
          if (!visible.ok) { send(200, { result: visible.error }); return }
          const { panelUnsharedReason } = await import('../agents/workerDisposition')
          const reason = await panelUnsharedReason(session.workspaceId, panelId, callerActor!.id)
          if (reason) { send(200, { result: { closed: false, reason } }); return }
        }
        const closeClaim = getPanelClaim(panelClaimKey(session.workspaceId, panelId))
        const opened = getWindowPanels().find(panel => panel.workspaceId === session.workspaceId && panel.panelId === panelId)
        // REQ-038: creators can safely close their unclaimed opened panels.
        // A claim held by anyone else still goes through the ordinary gate.
        const creatorClose = !!callerActor && !closeClaim && opened?.creatorActorId === callerActor.id
          && args.ifUnshared === true
        const access = resolvePanelAccess(panelId, creatorClose ? 'read' : 'write')
        if (!access.ok) { send(200, { result: access.error }); return }
        const expectedType = args.panelType === 'browser' || args.panelType === 'terminal'
          ? args.panelType
          : undefined
        if (expectedType && access.panel.type !== expectedType) {
          send(200, { result: rejection('no-such-panel', `Current target is not a ${expectedType} panel`) })
          return
        }
        const isHumanOverride = callerActor?.kind === 'human'
          && closeClaim !== undefined
          && closeClaim.actorId !== callerActor.id
        if (isHumanOverride && args.force !== true && args.confirmed !== true) {
          const holder = actorStore.getActor(closeClaim.actorId)
          const confirmation = holder
            ? actorOperations.destructiveConfirmation(callerActor, holder, session.workspaceId, access.panel)
            : null
          if (confirmation) {
            send(200, { result: {
              ok: false, code: 'confirmation-required', message: englishT('extensions:transport.confirmationRequired'), confirmation,
            } })
            return
          }
        }
        const { force: _force, confirmed: _confirmed, ...operationArgs } = args
        const closeArgs = { ...operationArgs, panelId }
        const result = await dispatchCateInvoke(
          withPanelAccessProof(invokeScope, { panelId, action: 'write' }),
          method,
          closeArgs,
        )
        if (result && typeof result === 'object' && 'error' in result) {
          send(200, { result })
          return
        }
        if (opened?.type === 'cateAgent') await disposeWorkerHostSessions(session.workspaceId, panelId)
        recordPanelWrite(session.workspaceId, panelId, callerActor!.id, 'close')
        closePanelState(session.workspaceId, panelId)
        // The renderer/main removal notification can arrive synchronously while
        // dispatch is in flight. Recording the close after it would otherwise
        // resurrect history for a panel that no longer exists.
        if (!getWindowPanels().some((panel) =>
          panel.workspaceId === session.workspaceId && panel.panelId === panelId,
        )) {
          clearPanelWriteHistory(session.workspaceId, panelId)
        }
        send(200, { result: args.ifUnshared === true ? { closed: true } : result ?? { ok: true } })
        return
      }

      if (method === 'cate.actor.terminate') {
        const denied = authorizeCateInvoke(invokeScope, method, args)
        if (denied) { send(200, { result: denied }); return }
        if (!callerActor) {
          send(200, { result: rejection('actor-unavailable', 'Authenticated actor identity required') })
          return
        }
        const reference = typeof args.actorId === 'string' ? args.actorId : ''
        const target = resolveActorForTermination(reference)
        if (!target) { send(200, { result: rejection('no-such-actor', 'Actor not found') }); return }
        try {
          actorOperations.requireTerminate(callerActor, target)
        } catch (error) {
          const coded = error as { code?: unknown; message?: unknown }
          send(200, { result: rejection(
            typeof coded.code === 'string' ? coded.code : 'capability-missing',
            typeof coded.message === 'string' ? coded.message : 'Terminate capability missing',
          ) })
          return
        }
        if (target.endedAt === undefined && args.force !== true && args.confirmed !== true) {
          const confirmation = actorOperations.destructiveConfirmation(
            callerActor, target, session.workspaceId,
          )
          if (confirmation) {
            send(200, { result: {
              ok: false, code: 'confirmation-required', message: englishT('extensions:transport.confirmationRequired'), confirmation,
            } })
            return
          }
        }
        send(200, { result: await terminateActorLifecycle(callerActor, target.id, session.workspaceId) })
        return
      }

      if (method === 'cate.panel.forceRelease') {
        const denied = authorizeCateInvoke(invokeScope, method, args)
        if (denied) { send(200, { result: denied }); return }
        const panelId = typeof args.panelId === 'string' ? args.panelId : ''
        const panel = getWindowPanels().find((candidate) =>
          candidate.workspaceId === session.workspaceId && candidate.panelId === panelId,
        )
        if (!panel || !actorWouldSeePanel(callerActor, panel)) {
          send(200, { result: rejection('no-such-panel', 'Panel not found') })
          return
        }
        if (!callerActor || callerActor.kind !== 'human') {
          send(200, { result: rejection('first-party-only', 'Only the human can force-release a claim') })
          return
        }
        const claimKey = panelClaimKey(session.workspaceId, panelId)
        const claim = getPanelClaim(claimKey)
        if (!claim) { send(200, { result: rejection('no-claim', `Panel ${panelId} has no claim`) }); return }
        if (typeof args.actorId === 'string' && args.actorId !== claim.actorId) {
          send(200, { result: rejection('no-claim', `Actor ${args.actorId} does not hold panel ${panelId}`) })
          return
        }
        const holder = actorStore.getActor(claim.actorId)
        if (!holder) { send(200, { result: rejection('no-such-actor', 'Actor not found') }); return }
        try {
          actorOperations.requireTerminate(callerActor, holder)
        } catch (error) {
          const coded = error as { code?: unknown; message?: unknown }
          send(200, { result: rejection(
            typeof coded.code === 'string' ? coded.code : 'capability-missing',
            typeof coded.message === 'string' ? coded.message : 'Terminate capability missing',
          ) })
          return
        }
        if (args.force !== true && args.confirmed !== true) {
          const confirmation = actorOperations.destructiveConfirmation(
            callerActor, holder, session.workspaceId, panel,
          )
          if (confirmation) {
            send(200, { result: {
              ok: false, code: 'confirmation-required', message: englishT('extensions:transport.confirmationRequired'), confirmation,
            } })
            return
          }
        }
        automaticallyTransferredWorkerHosts.delete(claimKey)
        explicitlyReleasedWorkerHosts.add(claimKey)
        if (panel.type === 'terminal' && claim.actorId.startsWith('cate-agent:')) terminalClaimsRequiringApproval.add(claimKey)
        deletePanelClaim(claimKey, true, true, callerActor.id)
        forceReleasedActors.set(claimKey, claim.actorId)
        takenBackPanels.add(claimKey)
        const holderTargetKey = panelTargetKey(session.workspaceId, claim.actorId)
        if (panelTargets.get(holderTargetKey) === panelId) panelTargets.delete(holderTargetKey)
        send(200, { result: { ok: true, panelId, actorId: claim.actorId } })
        return
      }

      if ((session.caller === 'first-party' || session.caller === 'cate-agent') && method.startsWith('cate.panel.target.')) {
        const denied = authorizeCateInvoke(invokeScope, method, args)
        if (denied) {
          send(200, { result: denied })
          return
        }
        if (!targetKey) {
          send(200, { result: { error: 'cli-session-unavailable' } })
          return
        }
        if (method === 'cate.panel.target.set') {
          const panelId = typeof args.panelId === 'string' ? args.panelId : ''
          const access = resolvePanelAccess(panelId, 'target')
          if (!access.ok) { send(200, { result: access.error }); return }
          panelTargets.set(targetKey!, access.panel.panelId)
          send(200, { result: callerActor
            ? { panelId: access.panel.panelId, panelName: access.panel.name ?? null }
            : { panelId: access.panel.panelId, type: access.panel.type } })
          return
        }
        if (method === 'cate.panel.target.current') {
          const panelId = panelTargets.get(targetKey!)
          const panel = panelId
            ? getWindowPanels().find(
                (candidate) => candidate.panelId === panelId && candidate.workspaceId === session.workspaceId,
              )
            : undefined
          if (panelId && !panel) panelTargets.delete(targetKey!)
          send(200, { result: callerActor
            ? { panelId: panel?.panelId ?? null, panelName: panel?.name ?? null }
            : panel ? { panelId: panel.panelId, type: panel.type } : { panelId: null } })
          return
        }
        if (method === 'cate.panel.target.clear') {
          panelTargets.delete(targetKey!)
          send(200, { result: { ok: true } })
          return
        }
      }

      const dispatchDenied = authorizeCateInvoke(invokeScope, method, args)
      if (dispatchDenied) { send(200, { result: dispatchDenied }); return }

      if (session.caller && (method === 'cate.terminal.spawn'
        || (method === 'cate.canvas.createPanel' && args.type === 'terminal'))) {
        if (!callerActor) {
          send(200, { result: rejection('no-actor-binding', 'Authenticated actor identity required to open a terminal') })
          return
        }
        try {
          await authorizeTerminalSpawn(callerActor, session.workspaceId, session.panelId)
          // The CLI may have timed out while the human was answering. Never
          // create a panel after its requesting connection has gone away.
          if (res.destroyed) return
        } catch (error) {
          const coded = error as { code?: unknown; message?: unknown }
          send(200, { result: rejection(
            typeof coded.code === 'string' ? coded.code : 'capability-missing',
            typeof coded.message === 'string' ? coded.message : 'Terminal spawn was not authorized',
          ) })
          return
        }
      }

      // Phase 12 D4/D6: an agent's browser_open reuses the browser it already
      // has. It navigates that panel, or, when the human holds it, says how to
      // ask for it back. A new panel opens only when the caller has none (or
      // its own is held by another agent), or when it asks for a parallel one.
      if (method === 'cate.browser.open' && args.newPanel === true && args.reuseOwn === true
        && callerActor && actorSessionKey && targetKey) {
        const own = ownBrowserPanel(session.workspaceId, callerActor.id, panelTargets.get(targetKey))
        const claimKey = own ? panelClaimKey(session.workspaceId, own.panelId) : ''
        const claim = own ? getPanelClaim(claimKey) : undefined
        const holder = claim ? actorStore.getActor(claim.actorId) : undefined
        if (own && claim && claim.actorId !== callerActor.id && holder?.kind === 'human') {
          send(200, { result: { ok: false, code: 'claim-held-by-human', panelId: own.panelId, message:
            englishT('extensions:transport.browserTakenOver', { panel: String(own.name ?? own.title ?? own.panelId), panelId: String(own.panelId), panelId2: String(own.panelId) }) } })
          return
        }
        if (own && (!claim || claim.actorId === callerActor.id)) {
          if (!claim) {
            setPanelClaim(claimKey, {
              actorId: callerActor.id,
              sessionKey: actorSessionKey,
              clearOwner: () => {
                void dispatchCateInvoke(
                  { ...invokeScope, internalPanelOwnerUpdate: true },
                  'cate.panel.updateOwner',
                  { panelId: own.panelId, owner: null },
                )
              },
            })
            forceReleasedActors.delete(claimKey)
            await dispatchCateInvoke(
              { ...invokeScope, internalPanelOwnerUpdate: true },
              'cate.panel.updateOwner',
              { panelId: own.panelId, owner: callerActor.id },
            )
          }
          panelTargets.set(targetKey, own.panelId)
          const navigateArgs = { url: args.url, panelId: own.panelId }
          const action = panelAccessForInvoke(method, navigateArgs, session.workspaceId)?.action ?? 'write'
          const access = resolvePanelAccess(own.panelId, action)
          if (!access.ok) { send(200, { result: access.error }); return }
          const result = await dispatchCateInvoke(withPanelAccessProof(invokeScope, { panelId: own.panelId, action }), method, navigateArgs)
          if (result && typeof result === 'object' && ('error' in result || (result as { ok?: unknown }).ok === false)) {
            send(200, { result })
            return
          }
          recordPanelWrite(session.workspaceId, own.panelId, callerActor.id, 'navigate')
          send(200, { result: {
            ...(result && typeof result === 'object' && !Array.isArray(result) ? result as Record<string, unknown> : {}),
            panelId: own.panelId, reused: true, owner: callerActor.id, creatorActorId: own.creatorActorId ?? callerActor.id,
          } })
          return
        }
      }
      if (method === 'cate.browser.open') delete args.reuseOwn

      const createsPanel = (method === 'cate.browser.open' && args.newPanel === true)
        || method === 'cate.terminal.spawn'
      if (createsPanel) {
        if (!callerActor || !actorSessionKey || !targetKey) {
          send(200, { result: rejection(
            'no-actor-binding',
            'This terminal has no actor identity yet; a detected agent acquires one',
          ) })
          return
        }
        const requestedName = typeof args.name === 'string' ? args.name.trim() : ''
        if (requestedName) {
          const collision = nameCollision(session.workspaceId, '', requestedName)
          if (collision) {
            send(200, { result: rejection(
              'name-taken',
              `Name '${requestedName}' is already taken by ${collision}`,
            ) })
            return
          }
        }
        const requestedActorName = method === 'cate.terminal.spawn' && typeof args.agentName === 'string'
          ? args.agentName.trim()
          : ''
        if (requestedActorName) {
          const collision = actorStore.listActiveActors().find((actor) =>
            actor.displayName.toLocaleLowerCase() === requestedActorName.toLocaleLowerCase(),
          )
          if (collision) {
            send(200, { result: rejection(
              'name-taken',
              `Name '${requestedActorName}' is already taken by ${collision.id}`,
            ) })
            return
          }
        }
        const rollbackPendingName = requestedName
          ? reservePanelName(session.workspaceId, `creating:${randomUUID()}`, requestedName)
          : () => {}
        const creationArgs = {
          ...args,
          creatorActorId: callerActor.id,
          ...(requestedName ? { name: requestedName } : {}),
        }
        const result = await dispatchCateInvoke(invokeScope, method, creationArgs)
        const opened = result && typeof result === 'object'
          ? result as Record<string, unknown>
          : undefined
        const createdPanelId = typeof opened?.panelId === 'string' ? opened.panelId : undefined
        if (!createdPanelId || 'error' in (opened ?? {})) {
          rollbackPendingName()
          send(200, { result: result ?? null })
          return
        }
        rollbackPendingName()
        if (requestedName) {
          reservePanelName(session.workspaceId, createdPanelId, requestedName)
          finishPanelNameReservation(session.workspaceId, createdPanelId, requestedName)
        }
        const shouldClaim = method === 'cate.terminal.spawn' || args.noClaim !== true
        if (shouldClaim) await claimCreatedPanel(createdPanelId, callerActor, actorSessionKey, true)
        send(200, { result: {
          ...opened,
          owner: shouldClaim ? callerActor.id : null,
          creatorActorId: callerActor.id,
        } })
        return
      }

      // `panel create --name`: the new panel's registered name, held against collisions as
      // `panel claim --name` and `terminal spawn --name` hold theirs.
      const createName = method === 'cate.canvas.createPanel' && typeof args.name === 'string' ? args.name.trim() : ''
      if (method === 'cate.canvas.createPanel') {
        if (createName) args.name = createName
        else delete args.name
      }
      if (createName) {
        const collision = nameCollision(session.workspaceId, '', createName)
        if (collision) {
          send(200, { result: rejection('name-taken', `Name '${createName}' is already taken by ${collision}`) })
          return
        }
      }
      const rollbackCreateName = createName
        ? reservePanelName(session.workspaceId, `creating:${randomUUID()}`, createName)
        : () => {}

      let dispatchArgs: unknown = parsed.args
      const selectedPanelId = targetKey ? panelTargets.get(targetKey) : undefined
      const targetType = method.startsWith('cate.browser.')
        ? 'browser'
        : method.startsWith('cate.terminal.')
          ? 'terminal'
          : method.startsWith('cate.codingAgent.')
            ? 'codingAgent'
          : undefined
      if (targetType === 'browser' && args.panelId === undefined && callerActor
        && !(method === 'cate.browser.open' && args.newPanel === true)) {
        const own = ownBrowserPanel(session.workspaceId, callerActor.id, selectedPanelId)
        if (own) dispatchArgs = { ...args, panelId: own.panelId }
      }
      const codingAgentRunId = targetType === 'codingAgent' && typeof args.runId === 'string'
        ? args.runId
        : undefined
      if (codingAgentRunId && args.panelId === undefined) {
        const workerPanel = getWindowPanels().find((candidate) =>
          candidate.workspaceId === session.workspaceId
            && candidate.type === 'terminal'
            && candidate.codingAgentRunId === codingAgentRunId,
        )
        if (!workerPanel && callerActor) {
          send(200, { result: rejection('no-such-panel', 'Panel not found') })
          return
        }
        if (workerPanel) dispatchArgs = { ...args, panelId: workerPanel.panelId }
      }
      const needsPanelTarget = (targetType === 'browser' || targetType === 'terminal'
        || (targetType === 'codingAgent' && (
          (dispatchArgs as Record<string, unknown>).panelId !== undefined || selectedPanelId !== undefined
        )))
        && !(method === 'cate.browser.open' && args.newPanel === true)
      if (needsPanelTarget
        && (dispatchArgs as Record<string, unknown>).panelId === undefined
        && !selectedPanelId
        && callerActor) {
        const claims = currentClaimIds(session.workspaceId, callerActor.id)
        send(200, { result: rejection(
          'no-target-panel',
          `No target panel. Current claims: ${claims.join(', ') || '(none)'}`,
        ) })
        return
      }
      const usesSelectedPanel = targetType
        && selectedPanelId
        && (dispatchArgs as Record<string, unknown>).panelId === undefined
        && !(method === 'cate.browser.open' && args.newPanel === true)
      if (usesSelectedPanel) {
        const panel = getWindowPanels().find(
          (candidate) => candidate.panelId === selectedPanelId && candidate.workspaceId === session.workspaceId,
        )
        if (!panel) {
          panelTargets.delete(targetKey!)
          const claims = callerActor ? currentClaimIds(session.workspaceId, callerActor.id) : []
          send(200, { result: callerActor
            ? rejection('no-target-panel', `No target panel. Current claims: ${claims.join(', ') || '(none)'}`)
            : { error: 'no-such-panel' } })
          return
        } else {
          const expectedPanelType = targetType === 'codingAgent' ? 'terminal' : targetType
          if (panel.type !== expectedPanelType) {
            send(200, { result: rejection(
              'no-such-panel',
              `Current target is not a ${expectedPanelType} panel`,
            ) })
            return
          }
          dispatchArgs = { ...args, panelId: selectedPanelId }
        }
      }

      // REQ-038 criterion 2: the visibility gate runs on EVERY panel-touching
      // call, not only those from a resolvable actor. An extension session has
      // no `caller` and no `callerActor`, and `actorWouldSeePanel` treats an
      // unknown caller as non-human — so authenticated panels stay hidden from
      // guest extension traffic too (GAP-037, ruled 2026-08-31).
      let dispatchScope: InvokeScope = invokeScope
      const dispatchedPanelId = (dispatchArgs as Record<string, unknown> | undefined)?.panelId
      if (typeof dispatchedPanelId === 'string') failureTarget = { method, panelId: dispatchedPanelId, actor: callerActor }
      if (needsPanelTarget) {
        const targetPanelId = typeof (dispatchArgs as Record<string, unknown>).panelId === 'string'
          ? (dispatchArgs as Record<string, unknown>).panelId as string
          : ''
        if (targetPanelId) {
          const action = panelAccessForInvoke(method, dispatchArgs, session.workspaceId)?.action ?? 'read'
          const access = resolvePanelAccess(targetPanelId, action)
          if (!access.ok) { send(200, { result: access.error }); return }
          dispatchScope = withPanelAccessProof(invokeScope, { panelId: targetPanelId, action })
        }
      }

      if (method.startsWith('cate.tools.') && resolvedCaller === 'terminal' && actorSessionKey) {
        const terminal = terminalContextForSession(actorSessionKey)
        if (terminal?.workspaceId === session.workspaceId) {
          dispatchScope = { ...dispatchScope, terminalToolCaller: {
            panelId: terminal.panelId,
            alive: () => terminalContextForSession(actorSessionKey) === terminal,
            actor: callerActorTriple ?? {
              id: actorSessionKey, displayName: t('externalTools:permissions.terminal'),
              kind: 'agent', color: NEUTRAL_ACTOR_COLOR,
            },
          } }
        }
      }
      if (method === 'cate.extension.call' && resolvedCaller === 'terminal') {
        dispatchScope = { ...dispatchScope, onSourceWait(file) {
          if (res.headersSent || res.destroyed) return
          res.writeHead(200, { 'Content-Type': 'application/json', [SOURCE_WAIT_HEADER]: encodeURIComponent(basename(file)) })
          res.flushHeaders()
        } }
      }
      const waitsForTool = method === 'cate.tools.call' || method === 'cate.tools.callMany' || method === 'cate.tools.propose'
      if (waitsForTool) {
        const controller = new AbortController()
        if (res.destroyed) controller.abort()
        else res.once('close', () => { if (!res.writableEnded) controller.abort() })
        dispatchScope = { ...dispatchScope, toolSignal: controller.signal }
      }
      let result = waitsForTool
        ? await keepToolReplyOpen(res, waiting => dispatchCateInvoke({ ...dispatchScope, onToolApproval: waiting }, method, dispatchArgs))
        : await dispatchCateInvoke(dispatchScope, method, dispatchArgs)
      if (createName) {
        rollbackCreateName()
        const created = result && typeof result === 'object' && !('error' in result) ? (result as { panelId?: unknown }).panelId : undefined
        if (typeof created === 'string') {
          reservePanelName(session.workspaceId, created, createName)
          finishPanelNameReservation(session.workspaceId, created, createName)
        }
      }
      if ((method === 'cate.browser.tabNew' || (method === 'cate.browser.open' && args.newTab === true))
        && callerActor && actorSessionKey && result && typeof result === 'object' && 'panelId' in result
        && typeof result.panelId === 'string' && !('error' in result)) {
        await claimCreatedPanel(result.panelId, callerActor, actorSessionKey, false)
      }
      // The renderer marks a file it opened into a NEW panel `created`; a panel
      // it only revealed has no mark and is never claimed, so a window the
      // human (or another agent) already has stays theirs. An agent's new file
      // window is claimed for it, as its new browser is; it does not move the
      // agent's current target. A call with no actor binding claims nothing.
      if (method === 'cate.editor.openFile' && result && typeof result === 'object' && !Array.isArray(result) && 'created' in result) {
        const { created, ...opened } = result as Record<string, unknown>
        result = opened
        if (created === true && callerActor && actorSessionKey && typeof opened.panelId === 'string') {
          await claimCreatedPanel(opened.panelId, callerActor, actorSessionKey, false)
        }
      }
      // Video Support REQ-017 AC4: a media panel the agent opens (open, or
      // control/playRange on a path with no panel) is claimed for it, as
      // editor.openFile does; `created` stays in the result.
      if (MEDIA_OPENING_METHODS.has(method) && result && typeof result === 'object' && !Array.isArray(result)) {
        const opened = result as Record<string, unknown>
        if (opened.created === true && callerActor && actorSessionKey && typeof opened.panelId === 'string') {
          await claimCreatedPanel(opened.panelId, callerActor, actorSessionKey, false)
        }
      }
      if (selection && method === 'cate.terminal.read' && result && typeof result === 'object'
        && !('error' in result) && (!('ok' in result) || result.ok !== false)) {
        const { panelId } = dispatchArgs as { panelId?: string }
        if (panelId) selection.noteTerminalRead(panelId)
      }
      if (callerActor && needsPanelTarget) {
        const dispatched = dispatchArgs as Record<string, unknown>
        const panelId = typeof dispatched.panelId === 'string' ? dispatched.panelId : undefined
        const command = Array.isArray(dispatched.command) && typeof dispatched.command[0] === 'string'
          ? dispatched.command[0]
          : undefined
        const action = method === 'cate.browser.open' ? 'navigate'
          : method === 'cate.browser.readCommand' && ['back', 'forward', 'reload'].includes(command ?? '') ? 'navigate'
          : method === 'cate.terminal.type' ? 'type'
          : method === 'cate.terminal.press' ? 'type'
          : method === 'cate.browser.command' ? command
          : undefined
        if (panelId && action) recordPanelWrite(session.workspaceId, panelId, callerActor.id, action)
      }
      // A void host method resolves `undefined`; coerce to `null` so the wire
      // body keeps a `result` key (JSON.stringify drops undefined values). Without
      // this, `{ result: undefined }` serializes to `{}` and the CLI's unwrap
      // reports a successful void call as 'malformed response'.
      const noticePanelId = (dispatchArgs as Record<string, unknown> | undefined)?.panelId
      const notice = callerActor && typeof noticePanelId === 'string'
        ? consumePanelNotice(session.workspaceId, noticePanelId, callerActor.id) : undefined
      send(200, { result: notice ? (result && typeof result === 'object' && !Array.isArray(result) ? { ...result, notice } : { value: result ?? null, notice }) : result ?? null })
    } catch (err) {
      const reference = randomUUID()
      log.warn('[ext-cateapi] invoke failed %s reference=%s: %O', session.extensionId, reference, err)
      send(500, { error: 'internal', reference }, err)
      if (optimizationCaptureActive()) {
        // The session's host panel, never the endpoint or chat key; with no host known, no panel
        // (REQ-019 AC3, GAP-032).
        const coding = session.caller === 'cate-agent' && session.panelId
          ? await import('../../agent/main/codingManager').then(module => module.codingManager).catch(() => undefined)
          : undefined
        const hostPanel = session.panelId ? coding?.callerForPanel(session.panelId)?.physicalPanelId : undefined
        const panel = hostPanel ?? callerTerminalPanelId
        recordJournalEvent(reverseEndpointFailureEvent({ ws: session.workspaceId, ...(panel && { panel }) }, reference, err))
      }
    }
  }

  return {
    feedConnection(connId): Duplex {
      const duplex = reverseDuplex(session.runtime, connId)
      duplexes.add(duplex)
      duplex.on('close', () => duplexes.delete(duplex))
      // Hand the socket-like duplex to the http server so it parses requests off it.
      server.emit('connection', duplex)
      return duplex
    },
    dispose(): void {
      stopSessionEnded()
      for (const d of duplexes) { try { d.destroy() } catch { /* gone */ } }
      duplexes.clear()
      if (session.caller === 'cate-agent' && session.panelId) {
        const sessionKey = cateAgentEndpointKey(session.workspaceId, session.panelId)
        transferEndedWorkerHosts(sessionKey)
        releaseSessionLocks(sessionKey)
      } else if (session.caller === 'first-party') {
        releaseClaimsWhere((_claim, key) => key.startsWith(`${session.workspaceId}\0`))
        for (const key of panelTargets.keys()) {
          if (key.startsWith(`${session.workspaceId}\0`)) panelTargets.delete(key)
        }
        clearWorkspacePanelWriteHistory(session.workspaceId)
      }
      try { server.close() } catch { /* gone */ }
    },
  }
}

export interface ReverseTunnelBinding {
  /** Loopback port bound on the runtime host for inbound connections. */
  port: number
  /** Stop the listener, dispose the endpoint, and drop all inbound duplexes. */
  dispose(): void
}

/**
 * Wire a reverse endpoint to a runtime tunnel listener and start listening.
 * OWNS the per-connId inbound duplex map: an inbound connection is fed to the
 * endpoint (feedConnection), inbound bytes are base64-decoded and pushed into
 * its duplex (crediting the daemon's reverse-tunnel window via tunnel.ack, so a
 * paused accepted socket resumes), and a close pushes EOF.
 *
 * A `listen` failure PROPAGATES — this helper does not catch/log/dispose. The
 * caller owns that policy (ExtensionServerManager is fail-hard; the workspace
 * first-party endpoint is fail-soft), so on throw the caller must dispose the
 * endpoint it created.
 */
export async function bindReverseTunnel(
  runtime: Runtime,
  reverse: CateApiReverseEndpoint,
  listenerId: string,
): Promise<ReverseTunnelBinding> {
  const conns = new Map<string, Duplex>()

  const onConnection = (connId: string): void => {
    conns.set(connId, reverse.feedConnection(connId))
  }
  const onData = (connId: string, b64: string): void => {
    const duplex = conns.get(connId)
    if (!duplex) return
    try {
      const buf = Buffer.from(b64, 'base64')
      duplex.push(buf)
      // Credit the daemon's reverse-tunnel window for the delivered bytes.
      runtime.tunnel.ack(connId, buf.length)
    } catch { /* ended */ }
  }
  const onClose = (connId: string): void => {
    const duplex = conns.get(connId)
    conns.delete(connId)
    if (duplex) { try { duplex.push(null) } catch { /* ended */ } }
  }

  const { port } = await runtime.tunnel.listen(listenerId, onConnection, onData, onClose)

  return {
    port,
    dispose(): void {
      try { runtime.tunnel.stopListen(listenerId) } catch { /* already gone */ }
      try { reverse.dispose() } catch { /* gone */ }
      conns.clear()
    },
  }
}
