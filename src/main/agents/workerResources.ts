// Phase 12.2: boards and maps that workers create, and the list every agent's
// prompt shows (R2–R4, R6).
//
//   • R2: when a worker creates a board or map, its spawner becomes a
//     participant at once. The human approved the team at spawn, so the human
//     grants it, and the history records `via: 'worker-created'`.
//   • R3: when a worker finishes, ownership of everything it owns passes to its
//     spawner (or, if the spawner already finished, to the nearest live
//     ancestor, stopping at the first non-worker). Nested workers repeat this.
//   • R4: a worker is a participant on every board and map in its parent's
//     list, granted lazily when its list is built (`via: 'parent-list'`).
//   • R6: the list itself, most recently updated first, capped at 10. A worker
//     sees its own creations first, then its parent's list.
import type { Actor } from '../../shared/types'
import type { BoardCaller, BoardConfig } from '../../shared/boards'
import type { MapConfig } from '../../shared/maps'
import type { WorkspaceBoardStore } from '../boards/boardRegistry'
import type { BoardStore } from '../boards/boardStore'
import type { MapOperationStore } from '../maps/mapOps'
import type { MapStore } from '../maps/mapStore'
import { grantInheritedParticipant } from '../boards/boardOps'
import { grantMapParticipant } from '../maps/mapOps'

export const RESOURCE_LIST_LIMIT = 10

export interface WorkerResourceDeps {
  boards?: WorkspaceBoardStore
  maps?: MapOperationStore
  getActor(id: string): Actor | undefined
  isVoice(id: string): boolean
  human(): BoardCaller
}

export interface ResourceItem { kind: 'board' | 'map'; id: string; name: string; description?: string; updatedAt: string; own?: true }
export interface ResourceList { ok: true; items: ResourceItem[]; total: number }

/** A worker is a spawned agent. Voice conversations have no spawner. */
export function isWorker(actor: Actor | undefined, deps: Pick<WorkerResourceDeps, 'isVoice'>): actor is Actor & { parentActorId: string } {
  return !!actor && actor.kind === 'agent' && !!actor.parentActorId && !deps.isVoice(actor.id)
}

/** R2: the spawner of the worker that just created `id` joins it. */
export async function grantSpawnerOnCreate(deps: WorkerResourceDeps, kind: 'board' | 'map', id: string, creatorId: string): Promise<string | undefined> {
  const creator = deps.getActor(creatorId)
  if (!isWorker(creator, deps)) return undefined
  const spawner = deps.getActor(creator.parentActorId)
  // The human already reads and writes everything; only an agent needs the grant.
  if (!spawner || spawner.kind !== 'agent') return undefined
  if (kind === 'board') {
    if (!deps.boards) return undefined
    await grantInheritedParticipant(deps.human(), deps.boards, { board: id, actor: spawner.id, via: 'worker-created' })
  } else {
    if (!deps.maps) return undefined
    await grantMapParticipant(deps.human(), deps.maps, { map: id, actor: spawner.id, via: 'worker-created' })
  }
  return spawner.id
}

/** R3: who takes over a finished worker's resources. The spawner, unless it has
 *  finished too, in which case the next live ancestor. The walk stops at the
 *  first agent that is not a worker (a chat or voice) or at the human. */
export function transferTarget(worker: Actor, deps: Pick<WorkerResourceDeps, 'getActor' | 'isVoice'>): Actor | undefined {
  const seen = new Set<string>([worker.id])
  let current = worker.parentActorId ? deps.getActor(worker.parentActorId) : undefined
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    if (!isWorker(current, deps) || !current.endedAt) return current
    const next: Actor | undefined = deps.getActor(current.parentActorId)
    if (!next) return current
    current = next
  }
  return current
}

/** R3: ownership of every board and map the worker owns moves to its target,
 *  which also stays a participant. Returns the ids that moved. */
export async function transferWorkerResources(deps: WorkerResourceDeps, workerId: string): Promise<{ to?: string; boards: string[]; maps: string[] }> {
  const worker = deps.getActor(workerId)
  const moved = { boards: [] as string[], maps: [] as string[] }
  if (!isWorker(worker, deps)) return moved
  const target = transferTarget(worker, deps)
  if (!target || target.id === workerId) return moved
  const event = { actor: 'system:cate', fields: ['owner'], from: workerId, to: target.id, via: 'worker-finished' }
  for (const board of deps.boards?.list() ?? []) {
    if (board.read().board.owner !== workerId) continue
    let changed = false
    await board.writeBoard(current => {
      if (current.owner !== workerId) return current
      changed = true
      return { ...current, owner: target.id, participants: [...new Set([...current.participants, target.id])] }
    }, { ...event, action: 'board-settings-changed' })
    if (changed) moved.boards.push(board.read().board.id)
  }
  for (const map of deps.maps?.list() ?? []) {
    if (map.read().map.owner !== workerId) continue
    let changed = false
    await map.transaction(draft => {
      if (draft.map.owner !== workerId) return
      changed = true
      draft.map.owner = target.id
      draft.map.participants = [...new Set([...draft.map.participants, target.id])]
      draft.map.updated_at = new Date(deps.maps!.clock()).toISOString()
      draft.events.push({ ...event, action: 'map-settings-changed' })
    })
    if (changed) moved.maps.push(map.read().map.id)
  }
  return { to: target.id, ...moved }
}

const member = (actorId: string, config: { owner: string; participants: string[] }) => config.owner === actorId || config.participants.includes(actorId)
const latest = (values: string[]) => values.reduce((max, value) => value > max ? value : max, '')

function boardItem(board: BoardStore): ResourceItem & { config: BoardConfig } {
  const { board: config, cards } = board.read()
  return { kind: 'board', id: config.id, name: config.name, ...(config.description ? { description: config.description } : {}),
    updatedAt: latest([config.updated_at, ...cards.map(card => card.updated_at)]), config }
}
function mapItem(map: MapStore): ResourceItem & { config: MapConfig } {
  const { map: config, nodes } = map.read()
  return { kind: 'map', id: config.id, name: config.name, ...(config.description ? { description: config.description } : {}),
    updatedAt: latest([config.updated_at, ...nodes.map(node => node.updated_at)]), config }
}
function allItems(deps: WorkerResourceDeps) {
  return [...(deps.boards?.list() ?? []).map(boardItem), ...(deps.maps?.list() ?? []).map(mapItem)]
    .filter(item => !item.config.archived_at)
}
const recentFirst = (a: ResourceItem, b: ResourceItem) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name)
const plain = ({ config: _config, ...item }: ResourceItem & { config: unknown }): ResourceItem => item

/** R4/R6: the boards and maps an agent's prompt lists. A worker is made a
 *  participant on its parent's items here, before the list is returned. */
export async function listAgentResources(deps: WorkerResourceDeps, actorId: string, limit = RESOURCE_LIST_LIMIT): Promise<ResourceList> {
  const actor = deps.getActor(actorId)
  const items = allItems(deps)
  if (!isWorker(actor, deps)) {
    const listed = items.filter(item => member(actorId, item.config)).sort(recentFirst)
    return { ok: true, items: listed.slice(0, limit).map(plain), total: listed.length }
  }
  const own = items.filter(item => item.config.created_by === actorId || item.config.owner === actorId).sort(recentFirst)
  const ownIds = new Set(own.map(item => item.id))
  const parent = deps.getActor(actor.parentActorId)
  const inherited = parent ? items.filter(item => !ownIds.has(item.id) && member(parent.id, item.config)).sort(recentFirst) : []
  for (const item of inherited) {
    if (member(actorId, item.config)) continue
    if (item.kind === 'board' && deps.boards) await grantInheritedParticipant(deps.human(), deps.boards, { board: item.id, actor: actorId, via: 'parent-list' })
    if (item.kind === 'map' && deps.maps) await grantMapParticipant(deps.human(), deps.maps, { map: item.id, actor: actorId, via: 'parent-list' })
  }
  const listed = [...own.map(item => ({ ...plain(item), own: true as const })), ...inherited.map(plain)]
  return { ok: true, items: listed.slice(0, limit), total: listed.length }
}
