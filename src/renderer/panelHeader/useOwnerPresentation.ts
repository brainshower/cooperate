import { ownerPresentation } from '../../shared/ownerPresentation'
import { useOwnerStore } from '../stores/ownerStore'
import type { RecordOwnerProps } from './OwnerZone'

/** Merge pushed actor identity with the board/map's authoritative owner and history. */
export function useOwnerPresentation(props: RecordOwnerProps) {
  const live = useOwnerStore(props.workspaceId)
  const actors = [...new Map([...props.actors, ...(live.ownerActors ?? [])].map(actor => [actor.id, actor])).values()]
  const worked = props.history.filter(event => !['participant-added', 'participant-removed', 'participant-requested', 'participant-request-declined', 'seen'].includes(event.action)).map(event => event.actor)
  worked.push(...(props.pendingActors ?? []))
  const invited = props.history.filter(event => event.action === 'participant-added' && (event.via === 'invite' || (props.kind === 'map' && typeof event.participant === 'string'))).map(event => typeof event.participant === 'string' ? event.participant : event.actor)
  const presentation = ownerPresentation({ kind: props.kind, actors, owner: props.record.owner, creator: props.record.created_by, worked })
  return { actors, worked, invited, presentation, live }
}
