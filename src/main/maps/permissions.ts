import { englishT } from '../../shared/i18n'
import type { MapCaller, MapConfig } from '../../shared/maps'
import { badArgs, BoardError, privateAccessError } from '../nodes/errors'
import { BRAND } from '../../shared/brand'
export function canRead(caller: MapCaller, map: MapConfig): boolean {
  return caller.actor.kind === 'human' || caller.humanAccess === true || map.visibility === 'workspace' || map.owner === caller.actor.id || map.created_by === caller.actor.id || map.participants.includes(caller.actor.id)
}
const ownerVerbs = new Set(['relocate', 'rename', 'settings', 'archiveMap', 'invite', 'remove', 'release'])
export function gate(caller: MapCaller, map: MapConfig, verb: string, allowArchived = false): void {
  if (!canRead(caller, map)) throw privateAccessError('map', map)
  const human = caller.actor.kind === 'human'; const owner = caller.actor.id === map.owner
  if (verb === 'read' || verb === 'join' || (verb === 'seen' && human)) return
  if (['delete', 'deleteMap'].includes(verb)) {
    if (!human) throw new BoardError('human-only', englishT('canvas:mapPermissions.humanOnly', { action: String(verb) }))
  } else if (ownerVerbs.has(verb)) {
    // REQ-044 AC 3: owner-only for agents; the human always qualifies. The human already
    // holds the irreversible deleteMap (INV-16) and ownership cannot be transferred, so an
    // owner-only rule would withhold the reversible archiveMap permanently. See GAP-023.
    if (!owner && !human) throw new BoardError('owner-only', englishT('canvas:mapPermissions.ownerOnly', { action: String(verb) }))
  } else if (!caller.humanAccess && !map.participants.includes(caller.actor.id)) {
    // A caller with the human's access edits without joining, as the human's
    // own writes join it silently (Voice REQ-020 c10).
    throw new BoardError('not-participant', englishT('canvas:mapPermissions.participationRequired', { actor: String(caller.actor.displayName), command: String(BRAND.pinned.cliCommand) }))
  }
  if (map.archived_at && !allowArchived) badArgs({ key: 'boards:errors.map.archived', params: { name: map.name } })
}
