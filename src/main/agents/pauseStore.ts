import type { BoardOperation } from '../../shared/boards'
import type { MapOperation } from '../../shared/maps'
import type { ArtifactOperation } from '../../shared/artifacts'
import type { Actor } from '../../shared/types'
import { cliPermissionForRequest } from '../../shared/cliPermissions'
import { DATA_COMMANDS, type CommandDefinition } from '../../shared/dataCommands'
import { EXTENSION_COMMANDS } from '../../shared/extensionCommands'
import { actorStore } from '../actorStore'
import { teamStore } from './teamStore'

import type { PauseState, PauseScope } from '../../shared/teams'
export type { PauseState, PauseScope } from '../../shared/teams'
export function createPauseStore(deps: { actor(id: string): Actor | undefined; root(id: string): string | undefined }) {
  const states = new Map<string, { workspace: boolean; teams: Set<string>; actors: Set<string> }>()
  const listeners = new Set<(workspaceId: string, state: PauseState) => void>()
  const state = (workspaceId: string): PauseState => ({ workspace: states.get(workspaceId)?.workspace ?? false, teams: [...(states.get(workspaceId)?.teams ?? [])], actors: [...(states.get(workspaceId)?.actors ?? [])] })
  return {
    state,
    set(workspaceId: string, scope: PauseScope, paused: boolean) {
      const value = states.get(workspaceId) ?? { workspace: false, teams: new Set<string>(), actors: new Set<string>() }
      if (scope === 'workspace') value.workspace = paused
      else {
        const set = 'actor' in scope ? value.actors : value.teams
        const id = 'actor' in scope ? scope.actor : scope.team
        if (paused) set.add(id)
        else set.delete(id)
      }
      states.set(workspaceId, value)
      for (const listener of listeners) listener(workspaceId, state(workspaceId))
    },
    isPaused(actorId: string, workspaceId?: string) {
      const actor = deps.actor(actorId)
      if (!actor || actor.kind === 'human') return false
      const value = states.get(workspaceId ?? actor.workspaceId ?? '')
      if (!value) return false
      if (value.workspace || value.teams.has(deps.root(actorId) ?? actorId)) return true
      const seen = new Set<string>()
      for (let current: Actor | undefined = actor; current && !seen.has(current.id); current = current.parentActorId ? deps.actor(current.parentActorId) : undefined) {
        if (value.actors.has(current.id)) return true
        seen.add(current.id)
      }
      return false
    },
    subscribe(listener: (workspaceId: string, state: PauseState) => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}
export const BOARD_ACCESS: Record<BoardOperation, 'read' | 'write'> = {
  create: 'write',
  list: 'read',
  show: 'read',
  open: 'write',
  add: 'write',
  edit: 'write',
  move: 'write',
  reorder: 'write',
  assign: 'write',
  comment: 'write',
  uncomment: 'write',
  link: 'write',
  unlink: 'write',
  setBlocked: 'write',
  archive: 'write',
  restore: 'write',
  delete: 'write',
  next: 'write',
  relocate: 'write',
  invite: 'write',
  remove: 'write',
  join: 'write',
  rename: 'write',
  columnAdd: 'write',
  columnRename: 'write',
  columnRemove: 'write',
  columnReorder: 'write',
  settings: 'write',
  archiveBoard: 'write',
  deleteBoard: 'write',
  readCard: 'read',
  history: 'read',
  changes: 'write',
  release: 'write',
  seen: 'write'
}
export const MAP_ACCESS: Record<MapOperation, 'read' | 'write'> = {
  relocate: 'write',
  create: 'write',
  list: 'read',
  show: 'read',
  open: 'write',
  read: 'read',
  search: 'read',
  add: 'write',
  edit: 'write',
  move: 'write',
  comment: 'write',
  uncomment: 'write',
  link: 'write',
  unlink: 'write',
  archive: 'write',
  restore: 'write',
  delete: 'write',
  apply: 'write',
  changes: 'read',
  release: 'write',
  seen: 'write',
  export: 'read',
  history: 'read',
  rename: 'write',
  settings: 'write',
  archiveMap: 'write',
  deleteMap: 'write',
  invite: 'write',
  remove: 'write',
  join: 'write'
}
/** Artifacts follow agent control like boards and maps (REQ-012.6). */
export const ARTIFACT_ACCESS: Record<ArtifactOperation, 'read' | 'write'> = {
  create: 'write',
  open: 'write',
  show: 'write',
  list: 'read',
  rename: 'write',
  screenshot: 'read',
  changes: 'read',
}
/** Whether a `cate.data.<command>` or `cate.extension.<command>` method reads or
 *  writes, straight from the command tables (Extensions REQ-036.8); undefined
 *  for any other method. A command the tables don't have fails closed as a write. */
export function commandTableAccess(method: string): 'read' | 'write' | undefined {
  const table: Record<string, CommandDefinition> | undefined = method.startsWith('cate.data.') ? DATA_COMMANDS : method.startsWith('cate.extension.') ? EXTENSION_COMMANDS : undefined
  if (!table) return undefined
  const command = method.slice(method.indexOf('.', 'cate.'.length) + 1)
  return Object.prototype.hasOwnProperty.call(table, command) ? table[command].access : 'write'
}
export function pauseBlocksMethod(method: string, args: unknown): boolean {
  if (method === 'cate.panel.requestClaim' || method === 'cate.agent.return') return false
  if (method.startsWith('cate.ask.') || method === 'cate.notify' || method.startsWith('cate.notify.')) return false
  if (method.startsWith('cate.map.')) return MAP_ACCESS[method.slice('cate.map.'.length) as MapOperation] !== 'read'
  if (method.startsWith('cate.artifact.')) return ARTIFACT_ACCESS[method.slice('cate.artifact.'.length) as ArtifactOperation] !== 'read'
  // Extension data and the extension commands: a paused agent still reads, like boards.
  const tableAccess = commandTableAccess(method)
  if (tableAccess) return tableAccess !== 'read'
  // Phase 12: the prompt's to-do board lookup (create: false) only reads.
  if (method === 'cate.board.todo') return (args as { create?: unknown } | null)?.create !== false
  // Phase 12.2 R6: the prompt's board and map list only reads (its lazy grants are the human's).
  if (method === 'cate.board.resources') return false
  if (method.startsWith('cate.board.')) return BOARD_ACCESS[method.slice('cate.board.'.length) as BoardOperation] !== 'read'
  if (method.startsWith('cate.lock.')) return !['list', 'status', 'wait'].includes(method.slice('cate.lock.'.length))
  // Video Support: a paused agent still reads a player's state and its transcript.
  if (method === 'cate.media.state' || method === 'cate.media.transcript') return false
  // PPTX Presentations: a paused agent still reads and looks at decks; run and pdf write files.
  if (method === 'cate.pptx.outline' || method === 'cate.pptx.render') return false
  const permission = cliPermissionForRequest(method, args)
  if (permission) return permission.access !== 'Read'
  // Unknown host writes fail closed; explicit observations remain available.
  return method.startsWith('cate.') && !/\.(?:get|list|read|status|whoami|wait|snapshot)$/.test(method)
}
export const pauseStore = createPauseStore({ actor: id => actorStore.getActor(id), root: id => teamStore.rootOf(id)?.id })
