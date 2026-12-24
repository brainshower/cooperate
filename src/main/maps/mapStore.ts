import { englishT } from '../../shared/i18n'
import { shiftReadMarksAfterRemoval } from '../nodes/readMark'
import fs from 'fs/promises'
import path from 'path'
import { createStoreLifecycle } from '../nodes/storeLifecycle'
import { parse, stringify } from 'yaml'
import type { MapConfig, MapEventInput, MapNodeRecord, MapNodeSummary } from '../../shared/maps'
import { isActorId } from '../../shared/actorIds'
import { writeTextAtomic } from '../writeJsonAtomic'
import { KeyedLock } from '../keyedLock'
import { quarantineCorruptFile } from '../quarantineCorruptFile'
import { parseNode, serializeNode, validateNodeParents } from '../nodes/nodeFile'
import { appendHistory, historyAppendPath } from '../nodes/history'
import { badArgs, BoardError } from '../nodes/errors'
import { slugify, type BoardLogger } from '../nodes/store'
import { commitFiles } from '../nodes/transaction'
import { requireMapPath } from './mapPaths'

export function parseMap(text: string): MapConfig {
  const value = parse(text)
  if (!value || typeof value !== 'object' || Array.isArray(value)) badArgs('Map YAML must be a mapping')
  const keys = new Set(['id', 'name', 'slug', 'owner', 'owner_role', 'owner_model', 'created_by', 'created_at', 'updated_at', 'archived_at', 'visibility', 'visibility_explicit', 'participants', 'description'])
  for (const key of Object.keys(value)) if (!keys.has(key)) badArgs(`Unknown map field ${key}`)
  for (const key of ['id', 'name', 'slug', 'owner', 'created_by', 'created_at', 'updated_at']) if (typeof value[key] !== 'string' || !value[key]) badArgs(`Invalid map ${key}`)
  if (!/^map_[0-9a-f]{6}$/.test(value.id)) badArgs('Invalid map id')
  if (value.slug !== slugify(value.name)) badArgs('Invalid map slug')
  if (!isActorId(value.owner) || !isActorId(value.created_by)) badArgs('Invalid map actor')
  if (!['private', 'workspace'].includes(value.visibility)) badArgs('Invalid map visibility')
  if (value.visibility_explicit !== undefined && typeof value.visibility_explicit !== 'boolean') badArgs('Invalid map visibility_explicit')
  if (!Array.isArray(value.participants) || value.participants.some((id: unknown) => !isActorId(id))) badArgs('Invalid map participants')
  for (const key of ['owner_role', 'owner_model', 'archived_at']) if (value[key] != null && typeof value[key] !== 'string') badArgs(`Invalid map ${key}`)
  if (value.description !== undefined && typeof value.description !== 'string') badArgs('Invalid map description')
  return { ...value, archived_at: value.archived_at ?? null }
}
export function nodeFilename(node: Pick<MapNodeRecord, 'title'>): string { return `${slugify(node.title)}.node.md` }
/** Draft nodes retain disk parents; normalize orphan roots only when traversing/displaying. */
export interface MapTransaction { map: MapConfig; nodes: Map<string, MapNodeRecord>; events: MapEventInput[] }
export async function openMap(folder: string, { clock = Date.now, logger = console }: { clock?: () => number; logger?: BoardLogger } = {}) {
  const descriptor = path.join(folder, 'map.yaml'); const mutex = new KeyedLock()
  let map: MapConfig; let nodes = new Map<string, MapNodeRecord>()
  let rawNodes = new Map<string, MapNodeRecord>(); let orphanIds = new Set<string>()
  const lifecycle = createStoreLifecycle('map', logger)
  const { managed, emit } = lifecycle
  function project(records: Map<string, MapNodeRecord>, orphans: Set<string>) {
    return new Map([...records].map(([id, node]) => [id, { ...node, parent: orphans.has(id) ? null : node.parent }]))
  }
  async function load() {
    await requireMapPath(folder, descriptor)
    const nextMap = parseMap(await fs.readFile(descriptor, 'utf8')); const next = new Map<string, MapNodeRecord>()
    const corrupt: Array<{ file: string; error: unknown }> = []
    for (const name of (await fs.readdir(folder)).filter(name => name.endsWith('.node.md'))) {
      const file = path.join(folder, name); await requireMapPath(folder, file)
      try {
        const node = parseNode(await fs.readFile(file, 'utf8'), name)
        if (!('parent' in node) || node.parent === undefined) badArgs('Map nodes require parent')
        if (next.has(node.id)) badArgs(`Duplicate node id ${node.id}`)
        next.set(node.id, node as MapNodeRecord)
      } catch (error) { corrupt.push({ file, error }) }
    }
    // Cycles reject before any quarantine/state change. Orphans are a view-only repair.
    const nextOrphans = new Set(validateNodeParents([...next.values()]))
    for (const id of nextOrphans) logger.warn(`Orphan node ${id}: parent ${next.get(id)!.parent} is not in this map; showing at root`)
    for (const { file, error } of corrupt) { const backup = quarantineCorruptFile(file); if (backup) await fs.unlink(file); logger.error(`Corrupt node ${file}; quarantined as ${backup}`, error) }
    for (const node of next.values()) for (const link of node.links) {
      const reverse = next.get(link.other)?.links.find(edge => edge.other === node.id)
      if (!reverse || reverse.note !== link.note) logger.warn(`One-sided or mismatched edge ${node.id} relates ${link.other}`)
    }
    const changed = JSON.stringify(map) !== JSON.stringify(nextMap) || JSON.stringify([...rawNodes]) !== JSON.stringify([...next])
    map = nextMap; rawNodes = next; orphanIds = nextOrphans; nodes = project(next, nextOrphans)
    return changed
  }
  await load()
  async function transaction<R>(mutate: (draft: MapTransaction) => R | Promise<R>): Promise<R> {
    return mutex.run('map', async () => {
      await load()
      const draft: MapTransaction = { map: structuredClone(map), nodes: structuredClone(rawNodes), events: [] }
      const result = await mutate(draft)
      const nextOrphans = new Set(validateNodeParents([...draft.nodes.values()]))
      for (const id of nextOrphans) if (!orphanIds.has(id) || rawNodes.get(id)?.parent !== draft.nodes.get(id)?.parent) badArgs(`Parent ${draft.nodes.get(id)?.parent} is not in this map`)
      const changes = new Map<string, string | null>(); const used = new Set<string>()
      for (const [id, node] of draft.nodes) {
        if (id !== node.id) badArgs('Node identity cannot change')
        const old = rawNodes.get(id)
        let filename = old && old.title === node.title ? old.filename : nodeFilename(node)
        if (used.has(filename) || [...rawNodes.values()].some(other => other.id !== id && other.filename === filename && draft.nodes.has(other.id))) filename = filename.replace('.node.md', `-${id}.node.md`)
        if (used.has(filename)) badArgs(`Node filename collision ${filename}`)
        used.add(filename); node.filename = filename
        const text = serializeNode(node); parseNode(text)
        if (!old || text !== serializeNode(old) || filename !== old.filename) changes.set(filename, text)
      }
      for (const old of rawNodes.values()) if (!used.has(old.filename)) changes.set(old.filename, null)
      const descriptorText = stringify(draft.map, { lineWidth: 0 }); parseMap(descriptorText)
      if (draft.map.id !== map.id || draft.map.created_by !== map.created_by || draft.map.created_at !== map.created_at) badArgs('Map identity cannot change')
      if (JSON.stringify(draft.map) !== JSON.stringify(map)) changes.set('map.yaml', descriptorText)
      const now = clock(); const historyFile = draft.events.length ? await historyAppendPath(folder, new Date(now).toISOString()) : undefined
      await commitFiles(folder, changes, async () => { for (const event of draft.events) await appendHistory(folder, event, () => now) }, historyFile)
      try {
        for (const event of draft.events) if (event.action === 'comment-removed' && typeof event.node === 'string' && typeof event.index === 'number') await shiftReadMarksAfterRemoval(folder, event.node, event.index)
      } finally {
        // The file/history commit already succeeded. Publish its state even if a reader sidecar fails.
        map = draft.map; rawNodes = draft.nodes; orphanIds = nextOrphans; nodes = project(rawNodes, orphanIds)
        if (changes.size || draft.events.length) emit()
      }
      return result
    })
  }
  const reload = managed(() => mutex.run('map', async () => { if (await load()) emit() }))
  await lifecycle.startWatcher(folder, 0, file => file.endsWith('.node.md') || file === descriptor, reload)
  function get(id: string, records = nodes) { const node = records.get(id); if (!node) throw new BoardError('no-such-node', englishT('canvas:mapStore.nodeMissing')); return node }
  return { folder,
    read: () => ({ map: structuredClone(map), nodes: [...nodes.values()].map(node => { const { description: _body, comments, ...fields } = node; return { ...structuredClone(fields), comment_count: comments.length } as MapNodeSummary }) }),
    readNode: managed(async (id: string) => structuredClone(get(id))),
    readNodeRaw: managed(async (id: string) => structuredClone(get(id, rawNodes))),
    transaction: managed(transaction), reload,
    add: managed(async (node: MapNodeRecord, event: MapEventInput) => { await transaction(draft => { if (draft.nodes.has(node.id)) badArgs(`Node ${node.id} already exists`); draft.nodes.set(node.id, structuredClone(node)); draft.events.push(event) }); return structuredClone(get(node.id)) }),
    write: managed(async (id: string, mutate: (node: MapNodeRecord) => MapNodeRecord, event: MapEventInput | ((node: MapNodeRecord) => MapEventInput | MapEventInput[])) => {
      await transaction(draft => { const next = mutate(get(id, draft.nodes)); next.updated_at = new Date(clock()).toISOString(); draft.nodes.set(id, next); const events = typeof event === 'function' ? event(next) : event; draft.events.push(...Array.isArray(events) ? events : [events]) }); return structuredClone(get(id))
    }),
    writeMap: managed(async (mutate: (map: MapConfig) => MapConfig, event: MapEventInput | MapEventInput[] | null) => { await transaction(draft => { draft.map = mutate(draft.map); draft.map.updated_at = new Date(clock()).toISOString(); if (event) draft.events.push(...Array.isArray(event) ? event : [event]) }); return structuredClone(map) }),
    deleteNode: managed(async (id: string, event: MapEventInput) => { await transaction(draft => { get(id, draft.nodes); draft.nodes.delete(id); draft.events.push(event) }) }),
    appendEvent: managed(async (event: MapEventInput | MapEventInput[]) => { await transaction(draft => { draft.events.push(...Array.isArray(event) ? event : [event]) }) }),
    subscribe: lifecycle.subscribe,
    close: lifecycle.close,
  }
}
export type MapStore = Awaited<ReturnType<typeof openMap>>

export async function createMap(folder: string, config: MapConfig, options: { clock?: () => number; logger?: BoardLogger } = {}): Promise<MapStore> {
  config = { ...config, participants: [...new Set([config.owner, ...config.participants])] }
  const text = stringify(config, { lineWidth: 0 }); parseMap(text)
  await fs.mkdir(folder, { recursive: true })
  if ((await fs.readdir(folder)).length) throw new BoardError('folder-not-empty', { key: 'boards:errors.map.emptyFolder' })
  await requireMapPath(folder, path.join(folder, 'map.yaml'))
  await writeTextAtomic(path.join(folder, 'map.yaml'), text)
  await appendHistory(folder, { actor: config.created_by, action: 'map-created' }, options.clock)
  return openMap(folder, options)
}
