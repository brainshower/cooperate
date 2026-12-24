import { dispatchBoardOperation, useBoardStore } from '../kanban/boardStore'
import { dispatchMapOperation, useMapStore } from '../map/mapStore'
import { OwnerZone } from './OwnerZone'
import { TitleNeedsYou } from './PanelOwnerZone'

interface ResourceTitleProps {
  workspaceId: string
  panelId: string
  resource: { kind: 'board' | 'map'; id: string }
}

function useResource({ workspaceId, resource }: ResourceTitleProps) {
  const board = useBoardStore(state => state.workspaces[workspaceId])
  const map = useMapStore(state => state.workspaces[workspaceId])
  return {
    board: resource.kind === 'board' ? board?.boards.find(entry => entry.board.id === resource.id) : undefined,
    map: resource.kind === 'map' ? map?.maps[resource.id] : undefined,
    actors: (resource.kind === 'board' ? board : map)?.actors,
  }
}

export function ResourceTitleOwner(props: ResourceTitleProps & { titleStrip: 'compact' | 'standard' }) {
  const { workspaceId, panelId, resource, titleStrip } = props
  const { board, map, actors } = useResource(props)
  const snapshot = board ?? map
  const record = board?.board ?? map?.map
  if (!snapshot || !record || !actors) return null
  const assigned = board ? Object.fromEntries(actors.map(actor => [actor.id, [...board.columns.flatMap(column => column.cards), ...board.archived].filter(card => card.assignee === actor.id).length])) : undefined
  const manage = (operation: 'invite' | 'remove', actor: string) => resource.kind === 'board'
    ? dispatchBoardOperation({ workspaceId, operation, args: { board: resource.id, actor } })
    : dispatchMapOperation({ workspaceId, operation, args: { map: resource.id, actor } })
  return <OwnerZone workspaceId={workspaceId} panelId={panelId} kind={resource.kind} titleStrip={titleStrip}
    actors={actors} record={record} history={snapshot.history ?? []} canManage assigned={assigned}
    pendingActors={[snapshot.handoff?.incoming?.actor, snapshot.handoff?.outgoing?.actor].filter((id): id is string => !!id)}
    onInvite={actor => manage('invite', actor)} onRemove={actor => manage('remove', actor)} />
}

export function ResourceTitleAttention(props: ResourceTitleProps) {
  const { board, map, actors } = useResource(props)
  const owner = board?.board.owner ?? map?.map.owner
  return <TitleNeedsYou workspaceId={props.workspaceId} panelId={props.panelId} ownedByAgent={actors?.some(actor => actor.id === owner && actor.kind === 'agent') ?? false} />
}
