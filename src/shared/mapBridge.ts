import type { Actor } from './types'
import type { MapOperationRequest, MapSnapshot } from './maps'

export type MapTransportRequest = MapOperationRequest & { workspaceId: string }
export interface MapStatePayload {
  workspaceId: string
  maps: Record<string, MapSnapshot>
  actors: Actor[]
  humanActorId: string
  removedMapId?: string
}
export interface MapOpenedPayload { workspaceId: string; mapId: string; actorId: string; panelId?: string }
