import { startResourceRequest, type ResourceLoadLifecycle } from '../shared/resourceRequest'
import { create } from 'zustand'
import type { MapStatePayload, MapTransportRequest } from '../../shared/mapBridge'
import { t } from '../../shared/i18n'
import { operationError } from '../shared/operationError'
import { countStoreUpdates } from '../lib/perf/workCounts'
export const useMapStore = create<{ workspaces: Record<string, MapStatePayload> }>(() => ({ workspaces: {} }))
export function projectMapState(payload: MapStatePayload) {
  useMapStore.setState(state => {
    const previous = state.workspaces[payload.workspaceId]
    const maps = { ...previous?.maps, ...payload.maps }
    if (payload.removedMapId) delete maps[payload.removedMapId]
    return { workspaces: { ...state.workspaces, [payload.workspaceId]: { ...payload, maps } } }
  })
}
export function subscribeToMapState(workspaceId: string, lifecycle?: ResourceLoadLifecycle, mapId?: string) {
  let active = true
  const changed = new Set<string>()
  let receivedTarget = false
  const unsubscribe = window.electronAPI.onMapState(payload => {
    if (!active || payload.workspaceId !== workspaceId) return
    Object.keys(payload.maps).forEach(id => changed.add(id))
    if (payload.removedMapId) changed.add(payload.removedMapId)
    projectMapState(payload)
    // Map broadcasts are patches, not complete workspace snapshots. Only the
    // requested map can recover this panel; keep fetching untouched siblings.
    if (mapId && (Object.hasOwn(payload.maps, mapId) || payload.removedMapId === mapId)) {
      receivedTarget = true
      lifecycle?.onReady?.()
    }
  })
  const cancel = startResourceRequest('map', workspaceId, () => window.electronAPI.mapState({ workspaceId }), payload => {
    if (!active) return
    const current = useMapStore.getState().workspaces[workspaceId]
    const maps = { ...Object.fromEntries(Object.entries(payload.maps).filter(([id]) => !changed.has(id))), ...Object.fromEntries(Object.entries(current?.maps ?? {}).filter(([id]) => changed.has(id))) }
    useMapStore.setState(state => ({ workspaces: { ...state.workspaces, [workspaceId]: { ...payload, maps, actors: changed.size && current ? current.actors : payload.actors, humanActorId: changed.size && current ? current.humanActorId : payload.humanActorId } } }))
  }, { onReady: lifecycle?.onReady, onError: error => { if (!receivedTarget) lifecycle?.onError?.(error) } })
  return () => { active = false; cancel(); unsubscribe() }
}
export async function dispatchMapOperation(request: MapTransportRequest) {
  const result = await window.electronAPI.mapOp(request)
  if (result && typeof result === 'object' && 'ok' in result && result.ok === false) throw operationError(result, t('boards:map.operationFailed'))
  return result
}

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('map', useMapStore)
