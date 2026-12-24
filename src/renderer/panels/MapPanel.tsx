import { useResourceLoading } from '../shared/useResourceLoading'
import { ResourceLoading } from '../shared/ResourceLoading'
import ParticipationRequests from '../interrupts/ParticipationRequests'
import ReleaseOwnerRow from '../shared/ReleaseOwnerRow'
import { useEffect, useState } from 'react'
import type { PanelProps } from './types'
import { useAppStore } from '../stores/appStore'
import { useCitationLink } from '../shared/useCitationLink'
import { getMapPanelMemory } from '../map/panelMemory'
import MapView, { type MapAction } from '../map/MapView'
import { dispatchMapOperation, subscribeToMapState, useMapStore } from '../map/mapStore'
import { useT } from '../i18n'
import { shownText } from '../../shared/i18n/messageError'
export default function MapPanel({ workspaceId, panelId, mapId }: PanelProps & { mapId?: string }) {
  const t = useT()
  const projection = useMapStore(state => state.workspaces[workspaceId])
  const snapshot = mapId ? projection?.maps[mapId] : undefined
  const mapName = snapshot?.map.name
  const [ownerRequest, setOwnerRequest] = useState<Parameters<MapAction>[0] | null>(null)
  const [error, setError] = useState('')
  const onLink = useCitationLink(workspaceId, panelId)
  useEffect(() => setOwnerRequest(null), [workspaceId, mapId])
  const load = useResourceLoading(subscribeToMapState, workspaceId, mapId)
  useEffect(() => { if (mapName) useAppStore.getState().updatePanelTitle(workspaceId, panelId, mapName) }, [mapName, workspaceId, panelId])
  const action: MapAction = request => { setError(''); return dispatchMapOperation({ ...request, args: { ...request.args, map: mapId }, workspaceId } as Parameters<typeof dispatchMapOperation>[0]).then(result => { if (request.operation === 'release') setOwnerRequest(null); return result }).catch(reason => { if (request.operation === 'release' && reason.code === 'owner-required') setOwnerRequest(request); else setError(reason instanceof Error ? reason.message : String(reason)) }) }
  if (!snapshot || !projection) return <section aria-label={t('panels:map.label')} className="p-4 text-xs text-secondary" data-testid="map-panel">{mapId ? <ResourceLoading kind="map" load={load} /> : t('panels:map.choose')}</section>
  const dismissHandoff = async (cursor: string): Promise<boolean> => {
    setError('')
    try {
      await window.electronAPI.mapDismissHandoff({ workspaceId, mapId: snapshot.map.id, cursor })
      setOwnerRequest(null)
      return true
    } catch (reason) {
      setError(shownText(reason instanceof Error ? reason.message : String(reason)))
      return false
    }
  }
  return <div className="flex h-full min-h-0 flex-col"><ResourceLoading kind="map" load={load} hasContent />{error && <p role="alert" className="bg-surface-3 p-2 text-xs text-primary">{error}</p>}<div className="min-h-0 flex-1"><MapView workspaceId={workspaceId} panelId={panelId} loaded={load.status === 'ready'} beforeContent={<ParticipationRequests workspaceId={workspaceId} mapId={mapId} />} key={JSON.stringify([workspaceId, panelId, mapId])} memory={getMapPanelMemory(workspaceId, panelId, snapshot.map.id)} snapshot={snapshot} actors={projection.actors} writable sessionKey={`${workspaceId}:${mapId}`} onAction={request => ['relocate', 'rename', 'settings', 'archiveMap', 'invite', 'remove'].includes(request.operation) ? dispatchMapOperation({ ...request, args: { ...request.args, map: mapId }, workspaceId } as Parameters<typeof dispatchMapOperation>[0]) : action(request)} onLink={onLink} onDismissHandoff={dismissHandoff} onMarkRead={(node, index) => { void window.electronAPI.mapMarkRead({ workspaceId, mapId: snapshot.map.id, node, index }).catch(reason => setError(shownText(reason instanceof Error ? reason.message : String(reason)))) }} /></div>{ownerRequest?.operation === 'release' && <ReleaseOwnerRow workspaceId={workspaceId} onCancel={() => setOwnerRequest(null)} onSend={(role, model) => action({ ...ownerRequest, args: { ...ownerRequest.args, role, model } })} />}</div>
}
