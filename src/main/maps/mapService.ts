import { reconcileCommentReplies, clearResourceReplies } from '../nodes/commentReplies'
import { releaseDependencies, informArrival, clearHandoffArrival } from '../nodes/handoffRuntime'
import type { MapCaller, MapOperation, MapOperationMap } from '../../shared/maps'
import type { MapStatePayload } from '../../shared/mapBridge'
import { HUMAN_PROCESS_SESSION_KEY } from '../../shared/actorIds'
import { MAP_OPENED, MAP_STATE } from '../../shared/ipc-channels'
import { localFolderOf } from '../workspaceFolder'
import { actorStore } from '../actorStore'
import { getWorkspaceInfo } from '../workspaceManager'
import { broadcastToAll, getWindow, sendToWindow } from '../windowRegistry'
import { getWindowPanels } from '../windowPanels'
import { getInterruptStore, notifyParticipationResult } from '../interrupts/ipcInterrupts'
import { BoardError, failureOf, OrderingExhaustedError } from '../nodes/errors'
import { t, englishT } from '../../shared/i18n'
import log from '../logger'
import type { Interrupt } from '../../shared/types'
import { reconcileJoinApprovals } from '../interrupts/participation'
import { createWorkspaceMapStore } from './mapRegistry'
import { acceptJoin, mapFor, mapOps, mapSnapshot, validateMapOperation, type MapOperationStore } from './mapOps'
import { gate } from './permissions'
import { transferWorkerResources } from '../agents/workerResources'
import { voiceActors } from '../voice/voiceActors'
import { agentOpenSent } from '../workspaceModel/agentDrawing'
import { openViewerInLayout, windowShowingWorkspace } from '../workspaceModel/viewerOpen'

const stores = new Map<string, Promise<MapOperationStore>>()
const disposers = new Map<string, () => void>()
let joins = Promise.resolve()
export function flushMapInterrupts(): Promise<void> { return joins }
export function humanMapCaller(): MapCaller {
  const actor = actorStore.actorForSession(HUMAN_PROCESS_SESSION_KEY)
  if (!actor) throw new BoardError('no-actor', englishT('canvas:mapService.humanUnknown'))
  return { actor, sessionKey: HUMAN_PROCESS_SESSION_KEY }
}
export async function mapState(store: MapOperationStore, mapId?: string): Promise<MapStatePayload> {
  const caller = humanMapCaller()
  const selected = mapId ? [store.resolveMap(mapId)] : store.list()
  return { workspaceId: store.workspaceId, maps: Object.fromEntries(await Promise.all(selected.map(async found => {
    await reconcileCommentReplies({ workspaceId: store.workspaceId, kind: 'map', resourceId: found.read().map.id,
      folder: found.folder, human: caller.actor.id, authority: getInterruptStore(), actor: id => actorStore.getActor(id),
      load: () => Promise.all(found.read().nodes.map(node => found.readNodeRaw(node.id))) })
    return [found.read().map.id, await mapSnapshot(caller, store, found, true)]
  }))), actors: actorStore.listActors(), humanActorId: caller.actor.id }
}
const stateListeners = new Set<(state: MapStatePayload) => void>()
/** Told of every workspace's new map state as this app's windows are (the screens joined to it: mapsServed.ts). */
export function subscribeMapStates(listener: (state: MapStatePayload) => void): () => void {
  stateListeners.add(listener)
  return () => { stateListeners.delete(listener) }
}
function sendMapState(state: MapStatePayload): void {
  broadcastToAll(MAP_STATE, state)
  for (const listener of stateListeners) {
    try { listener(state) } catch (error) { log.warn('[maps] a map state listener failed', error) }
  }
}
export async function publishMapState(store: MapOperationStore, mapId: string): Promise<void> {
  sendMapState(await mapState(store, mapId))
}
export async function applyMapJoinApproval(record: Interrupt, store?: MapOperationStore): Promise<void> {
  if (!('mapId' in record.payload) || !record.payload.mapId) throw new Error(englishT('canvas:mapService.participationTargetUnavailable'))
  store ??= await getWorkspaceMaps(record.workspaceId)
  await acceptJoin(humanMapCaller(), store, { map: record.payload.mapId, actor: record.actor.id, interruptId: record.id })
}
export async function validateMapJoinApproval(record: Interrupt, store?: MapOperationStore): Promise<void> {
  if (!('mapId' in record.payload) || !record.payload.mapId) throw new Error(englishT('canvas:mapService.participationTargetUnavailable'))
  store ??= await getWorkspaceMaps(record.workspaceId)
  if (store.resolveMap(record.payload.mapId).read().map.archived_at) throw new Error(englishT('canvas:mapService.archived'))
}
export async function publishMapJoinApproval(record: Interrupt, store?: MapOperationStore): Promise<void> {
  if (!('mapId' in record.payload) || !record.payload.mapId) throw new Error(englishT('canvas:mapService.participationTargetUnavailable'))
  await publishMapState(store ?? await getWorkspaceMaps(record.workspaceId), record.payload.mapId)
}
export async function hasMapJoinMembership(record: Interrupt): Promise<boolean> {
  if (!('mapId' in record.payload) || !record.payload.mapId) return false
  const store = await getWorkspaceMaps(record.workspaceId)
  try { return store.resolveMap(record.payload.mapId).read().map.participants.includes(record.actor.id) }
  catch (error) { if (error instanceof BoardError && error.code === 'no-such-map') return false; throw error }
}
export function getWorkspaceMaps(workspaceId: string): Promise<MapOperationStore> {
  const existing = stores.get(workspaceId)
  if (existing) return existing
  const pending = (async () => {
    const workspace = getWorkspaceInfo(workspaceId)
    // A joined workspace's maps are its server's (ipcMaps.ts asks it first); WSL has none yet.
    const workspacePath = localFolderOf(workspace?.rootPath)
    if (!workspacePath) throw new BoardError('bad-args', { key: 'boards:errors.map.localOnly' })
    const store: MapOperationStore = createWorkspaceMapStore({ workspaceId, workspacePath, logger: log })
    store.handoff = releaseDependencies(workspaceId)
    store.requestJoin = async (caller, map, narrative) => {
      const authority = getInterruptStore()
      const existing = authority.listPending().find(record => record.workspaceId === workspaceId && record.actor.id === caller.actor.id
        && record.reason === 'join-request' && 'mapId' in record.payload && record.payload.mapId === map.id)
      if (existing) return { interruptId: existing.id, existing: true }
      const actor = actorStore.getActor(caller.actor.id)
      if (!actor) throw new BoardError('no-actor', englishT('canvas:mapService.actorUnknown'))
      const record = authority.create({ actor, workspaceId, source: caller.sessionKey.startsWith('cate-agent:') ? 'ask_user' : 'cate-ask',
        reason: 'join-request', narrative, payload: { mapId: map.id, mapName: map.name }, affordances: { accept: true, decline: true, cancel: true } })
      return { interruptId: record.id }
    }
    try { await store.load() } catch (error) { await store.close(); throw error }
    // Phase 12.2 R3: no map stays owned by a worker that has finished.
    for (const actor of actorStore.listActors()) {
      if (actor.kind !== 'agent' || !actor.endedAt || !actor.parentActorId) continue
      try { await transferWorkerResources({ maps: store, getActor: id => actorStore.getActor(id), isVoice: id => voiceActors.has(id), human: humanMapCaller }, actor.id) }
      catch (error) { log.error('[maps] ended worker ownership sweep failed', actor.id, error) }
    }
    const unsubscribe = getInterruptStore().subscribe((record, event) => {
      if (event !== 'resolved' || record.workspaceId !== workspaceId || record.reason !== 'join-request' || record.resolution !== 'accept' || record.joinApproval?.applied || !('mapId' in record.payload)) return
      const mapId = record.payload.mapId
      if (!mapId) return
      joins = joins.catch(() => undefined).then(async () => {
        await applyMapJoinApproval(record, store)
        getInterruptStore().prepareJoinApproval(record.id, record.answeredBy ?? 'human:process', true)
        await publishMapJoinApproval(record, store)
      })
      void joins.catch(error => log.error('Could not accept map participation', error))
    })
    disposers.set(workspaceId, unsubscribe)
    store.subscribe(map => { void publishMapState(store, map.id).catch(error => log.error('Could not publish map state', error)) })
    void reconcileJoinApprovals(getInterruptStore(), workspaceId, record => applyMapJoinApproval(record, store), 'map', {
      validate: record => validateMapJoinApproval(record, store), publish: record => publishMapJoinApproval(record, store),
      notify: record => notifyParticipationResult(record), onError: error => log.error('Could not recover map participation approval', error),
    })
    return store
  })()
  stores.set(workspaceId, pending)
  void pending.catch(() => { if (stores.get(workspaceId) === pending) stores.delete(workspaceId) })
  return pending
}
export async function closeWorkspaceMaps(workspaceId: string): Promise<void> {
  const pending = stores.get(workspaceId)
  stores.delete(workspaceId)
  if (pending) {
    const store = await pending
    disposers.get(workspaceId)?.(); disposers.delete(workspaceId)
    await joins.catch(() => undefined)
    await store.close()
  }
}
export async function closeAllWorkspaceMaps(): Promise<void> { await Promise.all([...stores.keys()].map(closeWorkspaceMaps)) }
export async function runMapOperation<K extends MapOperation>(workspaceId: string, caller: MapCaller, operation: K, args: MapOperationMap[K], options: { announceOpen?: boolean; forDisplay?: boolean; originPanelId?: string; recordAccess?: (value: { id: string; name: string }) => void } = {}) {
  try {
    const store = await getWorkspaceMaps(workspaceId)
    const before = operation === 'deleteMap' ? store.list().map(found => found.read().map.id) : []
    if (!Object.hasOwn(mapOps, operation)) throw new BoardError('bad-args', englishT('canvas:mapService.unknownOperation'))
    if (options.recordAccess && !['create', 'open', 'list', 'join'].includes(operation)) {
      validateMapOperation(operation, args)
      const input = args as Record<string, unknown>
      const verb = ['show', 'read', 'search', 'changes', 'history', 'export'].includes(operation) ? 'read' : operation
      const found = mapFor(caller, store, input, verb)
      const map = found.read().map
      gate(caller, map, verb, operation === 'deleteMap' || operation === 'settings' && input.unarchive === true)
      if (operation === 'apply' && Array.isArray(input.ops)) {
        for (const entry of input.ops) if (entry && typeof entry === 'object' && typeof (entry as { op?: unknown }).op === 'string') gate(caller, map, (entry as { op: string }).op)
      }
      options.recordAccess(store.record(found))
    }
    const result = await mapOps[operation](caller, store, args as never)
    // Phase 12.2 R2: a worker's new map is shared with its spawner at once.
    if (operation === 'create' && result.ok && 'map' in result && result.map && caller.actor.kind === 'agent') {
      const { grantSpawnerAfterCreate } = await import('../agents/workerResourcesRuntime')
      await grantSpawnerAfterCreate(workspaceId, 'map', result.map.id, caller.actor.id)
    }
    if (result.ok && operation === 'deleteMap') {
      for (const id of before.filter(id => !store.list().some(found => found.read().map.id === id))) {
        clearResourceReplies(getInterruptStore(), workspaceId, 'map', id)
        sendMapState({ workspaceId, maps: {}, removedMapId: id, actors: actorStore.listActors(), humanActorId: humanMapCaller().actor.id })
      }
    }
    if (result.ok && 'map' in result && result.map) {
      if (operation === 'seen' && caller.actor.kind === 'human') await clearHandoffArrival(workspaceId, 'map', result.map.id, (args as { id: string }).id)
      if (caller.actor.kind !== 'human' && !['release', 'seen', 'create', 'open'].includes(operation)) {
        const found = store.resolveMap(result.map.id)
        await informArrival(workspaceId, 'map', found.folder, store.record(found), caller.actor.id)
      }
      if (operation === 'create' || operation === 'open') {
        // Registration attaches a watcher without emitting a change, so publish the initial snapshot here.
        await publishMapState(store, result.map.id)
        if (options.announceOpen !== false) {
          const panels = getWindowPanels().filter(panel => panel.workspaceId === workspaceId)
          const origin = panels.find(panel => panel.panelId === options.originPanelId)
            ?? panels.find(panel => actorStore.actorForSession(`cate-agent:${workspaceId}:${panel.panelId}`)?.id === caller.actor.id)
          const existing = panels.find(panel => panel.type === 'map' && panel.mapId === result.map.id)
          const window = (existing ? getWindow(existing.ownerWindowId) : undefined) ?? (origin ? getWindow(origin.ownerWindowId) : undefined) ?? windowShowingWorkspace(workspaceId)
          if (window) {
            // Drawn as the agent's work: a joined screen in control would refuse the window's own change.
            agentOpenSent(window.webContents.id)
            sendToWindow(window.id, MAP_OPENED, { workspaceId, mapId: result.map.id, actorId: caller.actor.id, panelId: origin?.panelId })
          } else {
            // No window shows the workspace: the map goes into its layout, for every screen showing it (Remote Works Like Local REQ-002).
            await openViewerInLayout(workspaceId, { type: 'map', mapId: result.map.id }, { creatorActorId: caller.actor.id })
              .catch(error => log.warn('[maps] could not open a map with no window showing the workspace: %O', error))
          }
        }
        if (operation === 'create' && caller.actor.kind !== 'human') getInterruptStore().create({ actor: actorStore.getActor(caller.actor.id)!, workspaceId,
          source: 'notify', reason: 'inform', narrative: t('boards:map.createdNotice', { name: result.map.name }),
          payload: { message: t('boards:map.createdNotice', { name: result.map.name }) }, affordances: {} })
      }
    }
    return result
  } catch (error) {
    // A map names the exhausted ordering interval by what the user can do about it.
    if (error instanceof OrderingExhaustedError) return failureOf(new BoardError(error.code, { key: 'boards:errors.map.orderingExhausted' }), options.forDisplay)
    if (error instanceof BoardError) return failureOf(error, options.forDisplay)
    log.error('Map operation failed', error)
    return failureOf(new BoardError('internal-error', { key: 'boards:errors.map.failed' }), options.forDisplay)
  }
}
