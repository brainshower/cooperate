import { englishT } from '../../shared/i18n'
import fs from 'fs/promises'
import path from 'path'
import { createHash, randomBytes } from 'crypto'
import type { MapApplyOp, MapCaller, MapConfig, MapHistoryEvent, MapListEntry, MapNodeRecord, MapNodeView, MapOperation, MapOperationMap, MapRecord, MapSnapshot } from '../../shared/maps'
import { commentRemovalIndex } from '../nodes/comments'
import { isActorId } from '../../shared/actorIds'
import { badArgs, BoardError } from '../nodes/errors'
import { resolveReference, resolveDiscoverableReference } from '../nodes/resolve'
import { keyBetween, positionKeys, validatePosition, validateMoveSelection } from '../nodes/ordering'
import { actorChanges, handoffState, recordSeen } from '../nodes/changes'
import { releaseHandoff, type ReleaseDependencies } from '../nodes/release'
import { readHistory } from '../nodes/history'
import { readMarks, firstUnreadIndex } from '../nodes/readMark'
import { serializeNode } from '../nodes/nodeFile'
import { slugify } from '../nodes/store'
import { createMap, type MapStore, type MapTransaction } from './mapStore'
import type { WorkspaceMapStore } from './mapRegistry'
import { canRead, gate } from './permissions'
import { cleanDescription, DESCRIPTION_MAX } from '../../shared/descriptions'
import { PROJECT_DIR } from '../../shared/brandFolders'
export { canRead } from './permissions'

export type MapOperationStore = WorkspaceMapStore & { handoff?: ReleaseDependencies; requestJoin?: (caller: MapCaller, map: MapRecord, narrative: string) => Promise<{ interruptId: string; existing?: boolean }> }
const mint = (prefix: string) => `${prefix}_${randomBytes(3).toString('hex')}`
export const nodeVersion = (node: MapNodeRecord): string => createHash('sha256').update(serializeNode(node)).digest('hex')
const now = (store: MapOperationStore) => new Date(store.clock()).toISOString()
/** One tree pass derives visibility and paths, including view-only orphan roots. */
function tree(nodes: Map<string, MapNodeRecord>, name: string) {
  const children = new Map<string | null, MapNodeRecord[]>()
  for (const node of nodes.values()) { const parent = node.parent && nodes.has(node.parent) ? node.parent : null; const list = children.get(parent) ?? []; list.push(node); children.set(parent, list) }
  for (const list of children.values()) list.sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id))
  const result = new Map<string, { path: string; hidden: boolean; parent: string | null; depth: number }>()
  const pending = (children.get(null) ?? []).map(node => ({ node, path: name, hidden: false, depth: 1 }))
  while (pending.length) {
    const entry = pending.shift()!; const { node } = entry
    const value = { path: `${entry.path} › ${node.title}`, hidden: entry.hidden || !!node.archived_at, parent: node.parent && nodes.has(node.parent) ? node.parent : null, depth: entry.depth }
    result.set(node.id, value)
    pending.unshift(...(children.get(node.id) ?? []).map(child => ({ node: child, path: value.path, hidden: value.hidden, depth: value.depth + 1 })))
  }
  return { result, children }
}
function resolve(draft: MapTransaction, reference: string) {
  const { result } = tree(draft.nodes, draft.map.name)
  return resolveReference(reference, [...draft.nodes.values()].map(node => ({ ...node, path: result.get(node.id)!.path, archived_at: result.get(node.id)!.hidden ? 'hidden' : null })))
}
function parentId(draft: MapTransaction, value: string | null): string | null { return value === null || value === 'root' || value === draft.map.id ? null : resolve(draft, value).id }
function ancestor(nodes: Map<string, MapNodeRecord>, ancestorId: string, id: string): boolean {
  let current: string | null = id
  const visited = new Set<string>()
  while (current && !visited.has(current)) { if (current === ancestorId) return true; visited.add(current); current = nodes.get(current)?.parent ?? null }
  return false
}
function order(draft: MapTransaction, parent: string | null, after: string | null | undefined, actor: string, except?: string) {
  const { children } = tree(draft.nodes, draft.map.name)
  const siblings = (children.get(parent) ?? []).filter(node => node.id !== except)
  const previous = after === undefined ? siblings.at(-1) : after === null ? undefined : draft.nodes.get(resolve(draft, after).id)
  if (previous && !siblings.some(node => node.id === previous.id)) badArgs({ key: 'boards:errors.map.afterNotSibling' })
  const index = previous ? siblings.findIndex(node => node.id === previous.id) : -1
  return keyBetween(previous?.order, siblings[index + 1]?.order, actor)
}
export function mapFor(caller: MapCaller, store: MapOperationStore, args: { map?: string; id?: string; ids?: string[]; parent?: string | null; a?: string }, verb: string): MapStore {
  const reference = args.id ?? args.ids?.[0] ?? args.a ?? (args.parent && args.parent !== 'root' ? args.parent : undefined)
  const explicit = args.map || (reference?.startsWith('map_') ? reference : undefined)
  if (explicit) {
    const records = store.list().map(found => ({ ...found.read().map, title: found.read().map.name, path: found.folder, store: found }))
    return resolveDiscoverableReference(explicit, records, map => canRead(caller, map), 'map', /^map_[0-9a-f]{6}$/).store
  }
  let candidates = store.list().filter(found => canRead(caller, found.read().map))
  if (reference) candidates = candidates.filter(found => { try { const nodes = new Map(found.read().nodes.map(node => [node.id, { ...node, description: '', comments: [] }])); resolve({ map: found.read().map, nodes, events: [] }, reference); return true } catch (error) { return (error as BoardError).code === 'ambiguous-node' } })
  else candidates = candidates.filter(found => { try { if (found.read().map.archived_at) return false; gate(caller, found.read().map, humanWrite(caller, verb) ? 'read' : verb); return true } catch { return false } })
  if (!candidates.length) throw new BoardError(reference ? 'no-such-node' : 'no-such-map', reference ? { key: 'boards:errors.notFound.node', params: { reference } } : englishT('canvas:mapOperations.noAccessibleMap'))
  if (candidates.length > 1) throw new BoardError('ambiguous-map', englishT('canvas:mapOperations.specifyMap', { maps: String(candidates.map(found => `${found.read().map.id} (${found.read().map.name})`).join(', ')) }))
  return candidates[0]
}
export async function mapSnapshot(caller: MapCaller, store: MapOperationStore, found: MapStore, archived = false): Promise<MapSnapshot> {
  gate(caller, found.read().map, 'read')
  const raw = new Map(await Promise.all(found.read().nodes.map(async node => [node.id, await found.readNodeRaw(node.id)] as const)))
  const { result, children } = tree(raw, found.read().map.name)
  const events = await readHistory<MapHistoryEvent>(found); const marks = await readMarks(found.folder, caller.actor.id)
  const nodes: MapNodeView[] = []
  let hidden = 0
  for (const [id, value] of result) {
    const node = raw.get(id)!
    if (!archived && value.hidden) { hidden++; continue }
    const history = events.filter(row => row.node === id || row.a === id || row.b === id)
    nodes.push({ ...node, parent: value.parent, path: value.path, depth: value.depth, hidden: value.hidden, version: nodeVersion(node), child_count: (children.get(id) ?? []).filter(child => !result.get(child.id)!.hidden).length,
      author: history.find(row => row.action === 'node-created')?.actor, actor_count: new Set(history.map(row => row.actor)).size, firstUnreadIndex: firstUnreadIndex(marks, id, node.comments.length),
      related: node.links.flatMap(link => { const other = raw.get(link.other); const info = result.get(link.other); return other && info && (archived || !info.hidden) ? [{ id: other.id, title: other.title, path: info.path, ...(link.note !== undefined ? { note: link.note } : {}) }] : [] }),
    })
  }
  const writers = events.filter(row => row.action.startsWith('node-') || ['comment-added', 'comment-removed', 'map-created', 'map-renamed', 'map-relocated', 'map-settings-changed'].includes(row.action))
  return { map: store.record(found), nodes, handoff: caller.actor.kind === 'human' ? await handoffState(found.folder, found.read().map.owner, caller.actor.id, [...raw.values()]) : undefined, actorCount: new Set(writers.map(row => row.actor)).size, history: events, ...(hidden ? { archivedMatches: hidden } : {}) }
}
function humanWrite(caller: MapCaller, verb: string): boolean {
  return (caller.actor.kind === 'human' || caller.humanAccess === true) && (applyVerbs.has(verb) || verb === 'apply')
}
function joinOnWrite(caller: MapCaller, store: MapOperationStore, draft: MapTransaction): void {
  if (caller.actor.kind !== 'human' || draft.map.participants.includes(caller.actor.id)) return
  draft.map.participants.push(caller.actor.id)
  draft.map.updated_at = now(store)
  draft.events.push({ actor: caller.actor.id, action: 'participant-added', participant: caller.actor.id })
}
/** Node reference for map_apply results: `path` holds the ancestor titles, top level first, without the node itself. */
export type MapRef = { id: string; title: string; path: string[] }
export type MapApplyChange =
  | { op: 'add'; node: MapRef; parent: MapRef | null }
  | { op: 'edit'; node: MapRef; previous: { title?: string; body?: string }; title?: string; body?: string }
  | { op: 'move'; node: MapRef; from: MapRef | null; to: MapRef | null; sameParent: boolean }
  | { op: 'comment'; node: MapRef; text: string }
  | { op: 'uncomment'; node: MapRef; text: string }
  | { op: 'link' | 'unlink'; node: MapRef; other: MapRef; note?: string }
  | { op: 'archive' | 'restore'; node: MapRef; parent: MapRef | null }
function mapRef(nodes: Map<string, MapNodeRecord>, id: string): MapRef {
  const node = nodes.get(id)!; const path: string[] = []; const visited = new Set([id])
  let current = node.parent
  while (current && nodes.has(current) && !visited.has(current)) { visited.add(current); const parent = nodes.get(current)!; path.unshift(parent.title); current = parent.parent }
  return { id: node.id, title: node.title, path }
}
function parentRef(nodes: Map<string, MapNodeRecord>, id: string | null): MapRef | null { return id && nodes.has(id) ? mapRef(nodes, id) : null }
function applyOne(caller: MapCaller, store: MapOperationStore, draft: MapTransaction, op: MapApplyOp, changes?: MapApplyChange[]): string | string[] | undefined {
  joinOnWrite(caller, store, draft)
  gate(caller, draft.map, op.op)
  const stamp = now(store)
  const event = (action: MapHistoryEvent['action'], fields: Record<string, unknown>) => draft.events.push({ actor: caller.actor.id, action, ...fields })
  if (op.op === 'add') {
    const parent = parentId(draft, op.parent); const id = mint('nod')
    const node: MapNodeRecord = { id, parent, title: op.title, order: order(draft, parent, op.after, caller.actor.id), links: [], created_at: stamp, updated_at: stamp, archived_at: null, description: op.body ?? '', comments: [], filename: '' }
    draft.nodes.set(id, node); event('node-created', { node: id, parent })
    changes?.push({ op: 'add', node: mapRef(draft.nodes, id), parent: parentRef(draft.nodes, parent) }); return id
  }
  if (op.op === 'link' || op.op === 'unlink') {
    const a = draft.nodes.get(resolve(draft, op.a).id)!; const b = draft.nodes.get(resolve(draft, op.b).id)!
    if (a.id === b.id) throw new BoardError('link-self', { key: 'boards:errors.map.linkSelf' })
    if (ancestor(draft.nodes, a.id, b.id) || ancestor(draft.nodes, b.id, a.id)) throw new BoardError('link-containment', { key: 'boards:errors.map.linkContainment' })
    const present = a.links.some(link => link.other === b.id) || b.links.some(link => link.other === a.id)
    changes?.push({ op: op.op, node: mapRef(draft.nodes, a.id), other: mapRef(draft.nodes, b.id), ...(op.op === 'link' && op.note !== undefined ? { note: op.note } : {}) })
    if ((op.op === 'link' && present) || (op.op === 'unlink' && !present)) return a.id
    for (const [node, other] of [[a, b], [b, a]]) {
      node.links = op.op === 'unlink' ? node.links.filter(link => link.other !== other.id) : [...node.links, { other: other.id, ...(op.note !== undefined ? { note: op.note } : {}) }]
      node.updated_at = stamp
    }
    event(op.op === 'link' ? 'node-linked' : 'node-unlinked', { a: a.id, b: b.id, ...(op.op === 'link' && op.note !== undefined ? { note: op.note } : {}) }); return a.id
  }
  if (op.op === 'move') {
    const selected = (op.ids ?? [op.id!]).map(reference => draft.nodes.get(resolve(draft, reference).id)!)
    const ids = selected.map(node => node.id)
    if (new Set(ids).size !== ids.length) badArgs('Move selectors must resolve to distinct nodes')
    for (const node of selected) {
      if (selected.some(other => other.id !== node.id && ancestor(draft.nodes, node.id, other.id))) badArgs('Cannot select both an ancestor and its descendant')
      const version = op.ids ? op.ifVersions?.[node.id] : op.ifVersion
      if (version !== undefined && version !== nodeVersion(node)) throw new BoardError('version-conflict', englishT('canvas:mapOperations.nodeChanged', { node: String(node.id) }))
    }
    if (op.ifVersions && Object.keys(op.ifVersions).some(id => !ids.includes(id))) badArgs('ifVersions keys must name selected node IDs')
    const hierarchy = tree(draft.nodes, draft.map.name)
    const currentParent = hierarchy.result.get(selected[0].id)!.parent
    if (op.parent === undefined && selected.some(node => hierarchy.result.get(node.id)!.parent !== currentParent)) badArgs('Mixed parents require a destination parent')
    const parent = op.parent === undefined ? currentParent : parentId(draft, op.parent)
    if (parent && selected.some(node => ancestor(draft.nodes, node.id, parent))) throw new BoardError('would-cycle', { key: 'boards:errors.map.wouldCycle' })
    const siblings = hierarchy.children.get(parent) ?? []
    const keys = op.after !== undefined
      ? [order(draft, parent, op.after, caller.actor.id, ids[0])]
      : positionKeys(siblings.map(node => ({ ...node, hidden: hierarchy.result.get(node.id)!.hidden })), ids, op.position, caller.actor.id)
    for (const [index, node] of selected.entries()) {
      // View-only orphan roots reorder with other roots without repairing their stored parent.
      const from = node.parent; const to = op.parent === undefined ? from : parent
      const fromRef = parentRef(draft.nodes, from)
      node.order = keys[index]; node.parent = to; node.updated_at = stamp
      event(from === to ? 'node-reordered' : 'node-moved', { node: node.id, parent: to, ...(from !== to ? { from, to } : {}), order: node.order })
      changes?.push({ op: 'move', node: mapRef(draft.nodes, node.id), from: fromRef, to: parentRef(draft.nodes, to), sameParent: from === to })
    }
    return op.ids ? ids : ids[0]
  }
  const node = draft.nodes.get(resolve(draft, op.id).id)!
  if (op.op === 'edit' && op.ifVersion !== undefined && op.ifVersion !== nodeVersion(node)) throw new BoardError('version-conflict', englishT('canvas:mapOperations.nodeChanged', { node: String(node.id) }))
  if (op.op === 'edit') {
    const fields: string[] = []; const previous: { title?: string; body?: string } = {}; const updated: { title?: string; body?: string } = {}
    if (op.title !== undefined) { if (op.title !== node.title) { previous.title = node.title; updated.title = op.title } node.title = op.title; fields.push('title') }
    if (op.body !== undefined) { if (op.body !== node.description) { previous.body = node.description; updated.body = op.body } node.description = op.body; fields.push('body') }
    event('node-edited', { node: node.id, fields })
    changes?.push({ op: 'edit', node: mapRef(draft.nodes, node.id), previous, ...updated })
  } else if (op.op === 'comment') {
    node.comments.push({ author: caller.actor.id, text: op.text, timestamp: stamp }); event('comment-added', { node: node.id, index: node.comments.length - 1 })
    changes?.push({ op: 'comment', node: mapRef(draft.nodes, node.id), text: op.text })
  } else if (op.op === 'uncomment') {
    const index = commentRemovalIndex(node.comments, op.index, op.timestamp, op.author, op.text)
    const [removed] = node.comments.splice(index, 1)
    event('comment-removed', { node: node.id, index, timestamp: removed.timestamp })
    changes?.push({ op: 'uncomment', node: mapRef(draft.nodes, node.id), text: removed.text })
  } else {
    node.archived_at = op.op === 'archive' ? stamp : null
    event(op.op === 'archive' ? 'node-archived' : 'node-restored', { node: node.id })
    changes?.push({ op: op.op, node: mapRef(draft.nodes, node.id), parent: parentRef(draft.nodes, node.parent) })
  }
  node.updated_at = stamp; return node.id
}
const schemas = {
  create: ['name', 'at?', 'visibility?', 'description?'], list: ['archived?'], show: ['map?', 'depth?', 'archived?'], open: ['path'], read: ['map?', 'id?', 'from?', 'depth?', 'archived?'], search: ['map?', 'query', 'archived?'],
  add: ['map?', 'parent', 'title', 'body?', 'after?'], edit: ['map?', 'id', 'title?', 'body?', 'ifVersion?'], move: ['map?', 'id?', 'ids?', 'parent?', 'position?', 'after?', 'ifVersion?', 'ifVersions?'], comment: ['map?', 'id', 'text'], uncomment: ['map?', 'id', 'index', 'timestamp?', 'author?', 'text?'], link: ['map?', 'a', 'b', 'note?'], unlink: ['map?', 'a', 'b'], archive: ['map?', 'id'], restore: ['map?', 'id'], delete: ['map?', 'id'],
  apply: ['map?', 'ops'], changes: ['map?', 'since?', 'limit?'], release: ['map?', 'to?', 'note?', 'role?', 'model?'], seen: ['map?', 'id'], export: ['map?', 'archived?'], history: ['map?', 'since?', 'until?'], relocate: ['map', 'path', 'visibility?'], rename: ['map?', 'name'], settings: ['map?', 'visibility?', 'unarchive?', 'description?'], archiveMap: ['map?'], deleteMap: ['map?'], invite: ['map?', 'actor'], remove: ['map?', 'actor'], join: ['map?', 'narrative'],
} satisfies Record<MapOperation, string[]>
const applyVerbs = new Set(['add', 'edit', 'move', 'comment', 'uncomment', 'link', 'unlink', 'archive', 'restore'])
export function validateMapOperation(operation: MapOperation, input: unknown): asserts input is MapOperationMap[MapOperation] {
  if (!Object.hasOwn(schemas, operation)) badArgs(`Unknown map operation ${operation}`)
  if (!input || typeof input !== 'object' || Array.isArray(input)) badArgs(`${operation} requires an argument object`)
  const args = input as Record<string, unknown>; const keys: string[] = schemas[operation]
  for (const key of keys.filter(key => !key.endsWith('?'))) if (args[key] === undefined) badArgs(`${operation} requires ${key}`)
  for (const [key, value] of Object.entries(args)) {
    if (!keys.some(field => field.replace(/\?$/, '') === key)) badArgs(`Unknown ${operation} argument ${key}`)
    if (value === undefined) continue
    if (key === 'ops') {
      if (!Array.isArray(value)) badArgs('ops must be an array')
      for (const item of value) { if (!item || typeof item !== 'object' || !applyVerbs.has(item.op)) badArgs('Invalid apply op'); const { op, ...fields } = item; if ('map' in fields) badArgs('Batch ops share one map'); validateMapOperation(op, fields) }
    } else if (key === 'ids') { if (!Array.isArray(value) || !value.length || value.some(ref => typeof ref !== 'string' || !ref.trim())) badArgs('ids must be a nonempty string array') }
    else if (key === 'position') validatePosition(value)
    else if (key === 'ifVersions') { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.entries(value).some(([id, version]) => !id.trim() || typeof version !== 'string' || !version.trim())) badArgs('ifVersions must map node IDs to versions') }
    else if (key === 'index') { if (!Number.isSafeInteger(value) || (value as number) < 0) badArgs('index must be a non-negative integer') }
    else if (['archived', 'unarchive'].includes(key)) { if (typeof value !== 'boolean') badArgs(`${key} must be boolean`) }
    else if (['depth', 'limit'].includes(key)) { if (!Number.isSafeInteger(value) || (value as number) < 1) badArgs({ key: 'boards:errors.args.positiveInteger', params: { name: 'depth' } }) }
    else if (['parent', 'after'].includes(key) && value === null) continue
    else if (typeof value !== 'string' || (!['title', 'body', 'text', 'note', 'query', 'description'].includes(key) && !value.trim())) badArgs(`${key} must be a string`)
    else if (key === 'description' && value.trim().length > DESCRIPTION_MAX) badArgs({ key: 'boards:errors.args.descriptionTooLong', params: { max: DESCRIPTION_MAX } })
    else if (key === 'visibility' && !['private', 'workspace'].includes(value)) badArgs('Invalid visibility')
    else if (key === 'actor' && !isActorId(value)) badArgs('Invalid actor id')
    else if (operation === 'history' && ['since', 'until'].includes(key) && !Number.isFinite(Date.parse(value))) badArgs(`Invalid ${key} timestamp`)
  }
  if (operation === 'move') {
    validateMoveSelection(args, 'id', 'ids', 'parent')
    if (args.after !== undefined && args.position !== undefined) badArgs('after and position are mutually exclusive')
    if (args.ids !== undefined && (args.after !== undefined || args.ifVersion !== undefined)) badArgs('Group moves use position and ifVersions')
    if (args.id !== undefined && args.ifVersions !== undefined) badArgs('Single moves use ifVersion')
  }
}
async function mutate(caller: MapCaller, store: MapOperationStore, op: MapApplyOp, map?: string): Promise<{ ok: true; map: MapRecord; node?: MapNodeView; nodes?: MapNodeView[] }> {
  const found = mapFor(caller, store, { map, ...op }, op.op)
  const id = await found.transaction(draft => applyOne(caller, store, draft, op))
  const nodes = (await mapSnapshot(caller, store, found, true)).nodes
  return { ok: true as const, map: store.record(found), ...(Array.isArray(id) ? { nodes: id.map(value => nodes.find(node => node.id === value)!) } : id ? { node: nodes.find(node => node.id === id)! } : {}) }
}
const operations = {
  async create(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['create']) {
    const folder = await store.resolvePath(args.at ?? path.join(PROJECT_DIR, 'maps', `${slugify(args.name)}-${randomBytes(3).toString('hex')}`))
    await store.checkFolder(folder, false)
    const stamp = now(store)
    const description = cleanDescription(args.description)
    const config: MapConfig = { id: mint('map'), name: args.name, slug: slugify(args.name), owner: caller.actor.id, created_by: caller.actor.id, participants: [caller.actor.id], visibility: args.visibility ?? (store.storageClass(folder) === 'scratch' ? 'private' : 'workspace'), visibility_explicit: args.visibility !== undefined, created_at: stamp, updated_at: stamp, archived_at: null, ...(description ? { description } : {}) }
    const initial = await createMap(folder, config, { clock: store.clock, logger: store.logger }); await initial.close()
    const found = await store.register(folder); return { ok: true as const, map: store.record(found) }
  },
  async open(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['open']) { const found = await store.register(args.path, map => gate(caller, map, 'read')); gate(caller, found.read().map, 'read'); return { ok: true as const, map: store.record(found), mapId: found.read().map.id } },
  async list(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['list']) { const all: MapListEntry[] = store.list().map(found => { const map = store.record(found); if (!canRead(caller, map)) return { id: map.id, name: map.name, visibility: map.visibility, archived_at: map.archived_at, access: 'request-required' }; return { ...map, access: caller.humanAccess || map.owner === caller.actor.id || map.participants.includes(caller.actor.id) ? 'participant' : 'readable' } }); const maps = all.filter(map => args.archived || !map.archived_at); return { ok: true as const, maps, ...(all.length > maps.length ? { archivedMatches: all.length - maps.length } : {}) } },
  async show(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['show']) { const snapshot = await mapSnapshot(caller, store, mapFor(caller, store, args, 'read'), args.archived); return { ok: true as const, ...snapshot, nodes: snapshot.nodes.filter(node => args.depth === undefined || node.depth <= args.depth) } },
  async read(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['read']) {
    const found = mapFor(caller, store, args, 'read'); const snapshot = await mapSnapshot(caller, store, found, true)
    const reference = args.from ?? (args.id?.startsWith('map_') ? undefined : args.id)
    const root = reference ? resolveReference(reference, snapshot.nodes.map(node => ({ ...node, archived_at: node.hidden ? 'hidden' : null }))) : undefined
    const raw = new Map(snapshot.nodes.map(node => [node.id, node])); const { result } = tree(raw, snapshot.map.name)
    const selected = snapshot.nodes.filter(node => (!root || ancestor(raw, root.id, node.id)) && (args.depth === undefined || result.get(node.id)!.depth - (root ? result.get(root.id)!.depth : 1) < args.depth))
    const nodes = selected.filter(node => args.archived || !node.hidden); const count = selected.length - nodes.length
    return { ok: true as const, map: snapshot.map, nodes, ...(root && nodes.some(node => node.id === root.id) ? { node: nodes.find(node => node.id === root.id)! } : {}), ...(count ? { archivedMatches: count } : {}) }
  },
  async search(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['search']) {
    const snapshot = await mapSnapshot(caller, store, mapFor(caller, store, args, 'read'), true)
    const map = { id: snapshot.map.id, name: snapshot.map.name }
    const matches = snapshot.nodes.filter(node => node.title.toLowerCase().includes(args.query.toLowerCase())); const nodes = matches.filter(node => args.archived || !node.hidden)
    return { ok: true as const, map, nodes, ...(matches.length > nodes.length ? { archivedMatches: matches.length - nodes.length } : {}) }
  },
  add: (caller: MapCaller, store: MapOperationStore, args: MapOperationMap['add']) => mutate(caller, store, { op: 'add', ...args }, args.map),
  edit: (caller: MapCaller, store: MapOperationStore, args: MapOperationMap['edit']) => mutate(caller, store, { op: 'edit', ...args }, args.map),
  move: (caller: MapCaller, store: MapOperationStore, args: MapOperationMap['move']) => mutate(caller, store, { op: 'move', ...args }, args.map),
  uncomment: (caller: MapCaller, store: MapOperationStore, args: MapOperationMap['uncomment']) => mutate(caller, store, { op: 'uncomment', ...args }, args.map),
  comment: (caller: MapCaller, store: MapOperationStore, args: MapOperationMap['comment']) => mutate(caller, store, { op: 'comment', ...args }, args.map),
  link: (caller: MapCaller, store: MapOperationStore, args: MapOperationMap['link']) => mutate(caller, store, { op: 'link', ...args }, args.map),
  unlink: (caller: MapCaller, store: MapOperationStore, args: MapOperationMap['unlink']) => mutate(caller, store, { op: 'unlink', ...args }, args.map),
  archive: (caller: MapCaller, store: MapOperationStore, args: MapOperationMap['archive']) => mutate(caller, store, { op: 'archive', ...args }, args.map),
  restore: (caller: MapCaller, store: MapOperationStore, args: MapOperationMap['restore']) => mutate(caller, store, { op: 'restore', ...args }, args.map),
  async delete(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['delete']) {
    const found = mapFor(caller, store, args, 'delete')
    await found.transaction(draft => {
      gate(caller, draft.map, 'delete'); const node = resolve(draft, args.id)
      const removed = new Set([...draft.nodes.keys()].filter(id => ancestor(draft.nodes, node.id, id)))
      for (const id of removed) draft.nodes.delete(id)
      for (const other of draft.nodes.values()) other.links = other.links.filter(link => !removed.has(link.other))
      draft.events.push({ actor: caller.actor.id, action: 'node-deleted', node: node.id, parent: node.parent })
    }); return { ok: true as const, map: store.record(found) }
  },
  async apply(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['apply']) {
    const found = mapFor(caller, store, args, 'apply'); const marker = mint('mark')
    let changes: MapApplyChange[] = []
    await found.transaction(draft => {
      changes = []
      joinOnWrite(caller, store, draft)
      gate(caller, draft.map, 'apply')
      for (const op of args.ops) applyOne(caller, store, draft, op, changes)
      for (const event of draft.events) event.group = marker
      draft.events.push({ actor: caller.actor.id, action: 'handoff-applied', marker, by: caller.actor.id, ops: args.ops.length, group: marker })
    }); const map = found.read().map; return { ok: true as const, applied: args.ops.length, marker, map: { id: map.id, name: map.name }, changes }
  },
  async changes(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['changes']) {
    const found = mapFor(caller, store, args, 'read'); gate(caller, found.read().map, 'read')
    const delta = await actorChanges(found.folder, caller.actor.id, { ...args, skipDismissed: caller.actor.kind === 'agent' })
    const ids = new Set(delta.events.flatMap(event => [event.node, event.a, event.b]).filter((id): id is string => typeof id === 'string'))
    const nodes = (await mapSnapshot(caller, store, found, true)).nodes.filter(node => ids.has(node.id))
    const map = found.read().map
    return { ok: true as const, ...delta, nodes, map: { id: map.id, name: map.name } }
  },
  async release(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['release']) {
    const found = mapFor(caller, store, args, 'release'); gate(caller, found.read().map, 'release')
    if (!store.handoff) throw new BoardError('owner-required', { key: 'boards:errors.owner.required' })
    const result = await releaseHandoff({ ...args, kind: 'map', folder: found.folder, config: found.read().map, actor: caller.actor.id, records: found.read().nodes,
      clock: store.clock, append: event => found.appendEvent(event), replaceOwner: async (owner, role, model) => {
        await found.writeMap(map => ({ ...map, owner, owner_role: role, owner_model: model, participants: [...new Set([...map.participants, owner])] }), null)
      } }, store.handoff)
    return { ...result, map: store.record(found) }
  },
  async seen(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['seen']) {
    const found = mapFor(caller, store, args, 'seen'); gate(caller, found.read().map, 'seen')
    await recordSeen(found.folder, caller.actor.id, args.id, event => found.appendEvent(event))
    return { ok: true as const, map: store.record(found) }
  },
  async export(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['export']) {
    const snapshot = await mapSnapshot(caller, store, mapFor(caller, store, args, 'read'), args.archived)
    const markdown = [`# ${snapshot.map.name} (${snapshot.map.id})`, ...snapshot.nodes.map(node => `## ${node.path} (${node.id})\n\n${node.description}`)].join('\n\n') + '\n'
    return { ok: true as const, markdown, ...(snapshot.archivedMatches ? { archivedMatches: snapshot.archivedMatches } : {}) }
  },
  async history(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['history']) { const found = mapFor(caller, store, args, 'read'); gate(caller, found.read().map, 'read'); return { ok: true as const, events: await readHistory<MapHistoryEvent>(found, args) } },
  async relocate(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['relocate']) {
    const found = mapFor(caller, store, args, 'relocate'); gate(caller, found.read().map, 'relocate')
    const folder = await store.resolvePath(args.path)
    if (folder === found.folder) return { ok: true as const, map: store.record(found) }
    const relative = path.relative(found.folder, folder); if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) badArgs({ key: 'boards:errors.map.relocateInside' })
    return store.operationMutex.run(`map:${found.read().map.id}`, async () => {
      if (store.resolveMap(found.read().map.id) !== found) badArgs({ key: 'boards:errors.map.moved' })
      await found.reload(); gate(caller, found.read().map, 'relocate')
      await store.checkFolder(folder, false)
      await store.detach(found.read().map.id)
      const before = store.record(found)
      try { await fs.rename(found.folder, folder) } catch (error) { await store.register(found.folder); throw error }
      const moved = await store.register(folder)
      const visibility = args.visibility ?? (before.visibility_explicit ? before.visibility : store.storageClass(folder) === 'scratch' ? 'private' : 'workspace')
      await moved.writeMap(current => ({ ...current, visibility, visibility_explicit: args.visibility !== undefined || current.visibility_explicit }), { actor: caller.actor.id, action: 'map-relocated', from: before.path, to: path.relative(store.workspacePath, folder), visibility })
      return { ok: true as const, map: store.record(moved) }
    })
  },
  rename: (caller: MapCaller, store: MapOperationStore, args: MapOperationMap['rename']) => structure(caller, store, 'rename', args),
  settings: (caller: MapCaller, store: MapOperationStore, args: MapOperationMap['settings']) => structure(caller, store, 'settings', args),
  archiveMap: (caller: MapCaller, store: MapOperationStore, args: MapOperationMap['archiveMap']) => structure(caller, store, 'archiveMap', args),
  invite: (caller: MapCaller, store: MapOperationStore, args: MapOperationMap['invite']) => structure(caller, store, 'invite', args),
  remove: (caller: MapCaller, store: MapOperationStore, args: MapOperationMap['remove']) => structure(caller, store, 'remove', args),
  async deleteMap(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['deleteMap']) {
    const found = mapFor(caller, store, args, 'deleteMap')
    const id = found.read().map.id
    return store.operationMutex.run(`map:${id}`, async () => {
      if (store.resolveMap(id) !== found) badArgs({ key: 'boards:errors.map.moved' })
      await found.transaction(draft => { gate(caller, draft.map, 'deleteMap', true) })
      await store.detach(id)
      try {
        await fs.rm(found.folder, { recursive: true })
      } catch (error) {
        await store.register(found.folder).catch(() => undefined)
        throw error
      }
      await store.detach(id, true)
      return { ok: true as const }
    })
  },
  async join(caller: MapCaller, store: MapOperationStore, args: MapOperationMap['join']) {
    const candidates = store.list().filter(found => !found.read().map.archived_at)
    if (!args.map && candidates.length !== 1) throw new BoardError(candidates.length ? 'ambiguous-map' : 'no-such-map', englishT('canvas:mapOperations.joinTarget'))
    const found = args.map ? store.resolveMap(args.map) : candidates[0]
    if (found.read().map.archived_at) badArgs('Map is archived')
    if (caller.humanAccess) throw new BoardError('already-participant', englishT('canvas:mapOperations.alreadyHasHumanAccess'))
    if (found.read().map.participants.includes(caller.actor.id) || found.read().map.owner === caller.actor.id) throw new BoardError('already-participant', englishT('canvas:mapOperations.alreadyParticipant'))
    if (!store.requestJoin) badArgs('Join requests are unavailable')
    return store.operationMutex.run(`join:${found.read().map.id}:${caller.actor.id}`, async () => {
      if (found.read().map.archived_at) badArgs('Map is archived')
      if (found.read().map.participants.includes(caller.actor.id) || found.read().map.owner === caller.actor.id) throw new BoardError('already-participant', englishT('canvas:mapOperations.alreadyParticipant'))
      return { ok: true as const, ...await store.requestJoin!(caller, store.record(found), args.narrative) }
    })
  },
}
async function structure(caller: MapCaller, store: MapOperationStore, verb: 'rename' | 'settings' | 'archiveMap' | 'invite' | 'remove', args: { map?: string; name?: string; visibility?: MapConfig['visibility']; unarchive?: boolean; actor?: string; description?: string }) {
  const found = mapFor(caller, store, args, verb)
  await found.transaction(draft => {
    gate(caller, draft.map, verb, args.unarchive === true)
    const event = (action: MapHistoryEvent['action'], fields: Record<string, unknown>) => draft.events.push({ actor: caller.actor.id, action, ...fields })
    if (verb === 'rename') { const from = draft.map.name; draft.map.name = args.name!; draft.map.slug = slugify(args.name!); event('map-renamed', { from, to: args.name }) }
    else if (verb === 'invite' || verb === 'remove') {
      if (verb === 'remove' && args.actor === draft.map.owner) badArgs({ key: 'boards:errors.map.removeOwner' })
      const present = draft.map.participants.includes(args.actor!)
      if (present === (verb === 'invite')) return
      draft.map.participants = verb === 'invite' ? [...draft.map.participants, args.actor!] : draft.map.participants.filter(id => id !== args.actor)
      event(verb === 'invite' ? 'participant-added' : 'participant-removed', { participant: args.actor })
    } else {
      const fields: string[] = []
      if (args.visibility !== undefined) { draft.map.visibility = args.visibility; draft.map.visibility_explicit = true; fields.push('visibility') }
      if (args.description !== undefined) { const description = cleanDescription(args.description); if (description) draft.map.description = description; else delete draft.map.description; fields.push('description') }
      if (args.unarchive || verb === 'archiveMap') { draft.map.archived_at = verb === 'archiveMap' ? now(store) : null; fields.push('archived_at') }
      event('map-settings-changed', { fields })
    }
    draft.map.updated_at = now(store)
  }); return { ok: true as const, map: store.record(found) }
}
type Operations = { [K in MapOperation]: (caller: MapCaller, store: MapOperationStore, args: MapOperationMap[K]) => ReturnType<(typeof operations)[K]> }
export const mapOps = Object.fromEntries(Object.entries(operations).map(([operation, run]) => [operation, async (caller: MapCaller, store: MapOperationStore, args: unknown) => {
  if (!caller?.actor?.id || !caller.sessionKey) throw new BoardError('no-actor', englishT('canvas:mapOperations.actorMissing'))
  validateMapOperation(operation as MapOperation, args)
  return (run as (caller: MapCaller, store: MapOperationStore, args: unknown) => Promise<unknown>)(caller, store, args)
}])) as Operations
export async function executeMapOperation<K extends MapOperation>(caller: MapCaller, store: MapOperationStore, operation: K, args: MapOperationMap[K]) {
  try { return await mapOps[operation](caller, store, args) }
  catch (error) { return { ok: false as const, code: (error as { code?: string }).code ?? 'bad-args', message: error instanceof Error ? error.message : String(error) } }
}
// Internal transition for mapService's resolved, accepted Phase 4 join requests.
// It is not a host/CLI verb: a human approval does not grant direct invite rights.
export async function acceptJoin(caller: MapCaller, store: MapOperationStore, args: { map: string; actor: string; interruptId: string }) {
  if (caller.actor.kind !== 'human') throw new BoardError('human-only', englishT('canvas:mapOperations.approveHumanOnly'))
  validateMapOperation('invite', { map: args.map, actor: args.actor })
  const found = mapFor(caller, store, args, 'read')
  await found.transaction(draft => {
    gate(caller, draft.map, 'read')
    if (draft.map.archived_at) badArgs('Map is archived')
    if (draft.map.participants.includes(args.actor)) return
    draft.map.participants.push(args.actor)
    draft.map.updated_at = now(store)
    draft.events.push({ actor: caller.actor.id, action: 'participant-added', participant: args.actor })
  })
  return { ok: true as const, map: store.record(found) }
}

/** Phase 12.2 R2/R4: a worker's spawner joins what the worker creates, and a
 *  worker joins its parent's maps, without a join request. The human grants it,
 *  as with Phase 12's inherited to-do board, and the history says why. */
export async function grantMapParticipant(human: MapCaller, store: MapOperationStore, args: { map: string; actor: string; via: 'worker-created' | 'parent-list' }) {
  if (human.actor.kind !== 'human') throw new BoardError('human-only', englishT('canvas:mapOperations.grantHumanOnly'))
  if (!isActorId(args.actor)) badArgs('A full actor id is required')
  const found = store.resolveMap(args.map)
  if (found.read().map.participants.includes(args.actor)) return { ok: true as const, map: store.record(found) }
  await found.transaction(draft => {
    if (draft.map.participants.includes(args.actor)) return
    draft.map.participants.push(args.actor)
    draft.map.updated_at = now(store)
    draft.events.push({ actor: human.actor.id, action: 'participant-added', participant: args.actor, via: args.via })
  })
  return { ok: true as const, map: store.record(found) }
}
