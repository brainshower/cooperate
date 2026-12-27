import fs from 'fs/promises'
import path from 'path'
import type { MapConfig, MapRecord } from '../../shared/maps'
import { createJsonStateFile } from '../jsonStateFile'
import { KeyedLock } from '../keyedLock'
import { badArgs, BoardError } from '../nodes/errors'
import { resolveReference } from '../nodes/resolve'
import { requireBoardPath, storageClassAt } from '../nodes/paths'
import type { BoardLogger } from '../nodes/store'
import { openMap, parseMap, type MapStore } from './mapStore'
import { registerStore, detachStore, closeStores } from '../nodes/storeRegistry'
import { PROJECT_DIR } from '../../shared/brandFolders'

/** `missing_since`: when a load first found the map's folder gone (moved, or on a drive that isn't mounted). */
export interface MapRegistryEntry { path: string; name: string; class: MapRecord['class']; archived_at: string | null; missing_since?: string }
export interface WorkspaceMapOptions { workspaceId: string; workspacePath: string; clock?: () => number; logger?: BoardLogger }
export function createWorkspaceMapStore({ workspaceId, workspacePath, clock = Date.now, logger = console }: WorkspaceMapOptions) {
  const registryRoot = path.join(workspacePath, PROJECT_DIR, 'maps')
  const registry = createJsonStateFile<Record<string, MapRegistryEntry>>({ filename: 'registry.json', dir: registryRoot, defaults: {}, logger,
    normalize(value) { if (!value || typeof value !== 'object' || Array.isArray(value)) return {}; return Object.fromEntries(Object.entries(value).filter(([id, entry]) => /^map_[0-9a-f]{6}$/.test(id) && entry && typeof entry.path === 'string' && typeof entry.name === 'string' && ['scratch', 'project-tree'].includes(entry.class) && (entry.archived_at === null || (typeof entry.archived_at === 'string' && entry.archived_at.length > 0)))) },
  })
  const maps = new Map<string, MapStore>(); const operationMutex = new KeyedLock()
  const listeners = new Set<(map: MapRecord) => void>()
  function storageClass(folder: string) { return storageClassAt(registryRoot, folder) }
  function record(store: MapStore): MapRecord { return { ...store.read().map, path: path.relative(workspacePath, store.folder).split(path.sep).join('/'), class: storageClass(store.folder) } }
  async function resolvePath(input: string) {
    if (!input || typeof input !== 'string') badArgs('A folder path is required')
    const folder = path.resolve(workspacePath, input)
    if (folder === path.resolve(workspacePath)) badArgs({ key: 'boards:errors.map.folderInWorkspace' })
    await requireBoardPath(workspacePath, folder); return folder
  }
  function updateRegistry(store: MapStore) { const map = record(store); const entry = { path: map.path, name: map.name, class: map.class, archived_at: map.archived_at }; if (JSON.stringify(registry.get()[map.id]) !== JSON.stringify(entry)) registry.setSync({ ...registry.get(), [map.id]: entry }) }
  async function register(input: string, authorize?: (map: MapConfig) => void) {
    const folder = await resolvePath(input)
    if (authorize) {
      const descriptor = path.join(folder, 'map.yaml')
      await requireBoardPath(folder, descriptor)
      authorize(parseMap(await fs.readFile(descriptor, 'utf8')))
    }
    return registerStore(maps, folder, {
      kind: 'map', open: async () => {
        const opened = await openMap(folder, { clock, logger })
        try { authorize?.(opened.read().map); return opened }
        catch (error) { await opened.close(); throw error }
      }, identify: store => store.read().map.id,
      attached: updateRegistry,
      changed(store) { updateRegistry(store); for (const listener of listeners) listener(record(store)) },
    })
  }
  async function load() {
    for (const [id, entry] of Object.entries(registry.load())) {
      try { await register(entry.path) } catch (error) {
        if (await folderMissing(entry.path, error)) markMissing(id, entry, error)
        else logger.error(`Cannot load registered map ${entry.path}`, error)
      }
    }
  }
  async function folderMissing(input: string, error: unknown) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') return false
    try { await fs.stat(path.resolve(workspacePath, input)); return false } catch (statError) { return (statError as NodeJS.ErrnoException).code === 'ENOENT' }
  }
  // A map whose folder is gone stays registered and is noted once; the next load that finds
  // the folder opens it again, and attaching it rewrites the entry without the mark.
  function markMissing(id: string, entry: MapRegistryEntry, error: unknown) {
    if (entry.missing_since) return
    logger.warn(`Registered map folder is missing: ${entry.path}`, error)
    registry.setSync({ ...registry.get(), [id]: { ...entry, missing_since: new Date(clock()).toISOString() } })
  }
  function resolveMap(reference: string, readable: (map: MapConfig) => boolean = () => true) {
    return resolveReference(reference, [...maps.values()].filter(store => readable(store.read().map)).map(store => ({ ...record(store), title: store.read().map.name, path: store.read().map.name, store })), 'map', /^map_[0-9a-f]{6}$/).store
  }
  function resolveNodeRecord(reference: string, readable: (map: MapConfig) => boolean = () => true) {
    return resolveReference(reference, [...maps.values()].filter(store => readable(store.read().map)).flatMap(store => store.read().nodes.map(node => ({ ...node, archived_at: node.archived_at ?? store.read().map.archived_at, path: path.join(store.folder, node.filename), store }))))
  }
  async function detach(id: string, unregister = false) { await detachStore(maps, id); if (unregister) { const next = { ...registry.get() }; delete next[id]; registry.setSync(next) } }
  async function checkFolder(folder: string, allowMap: boolean) {
    await requireBoardPath(workspacePath, folder)
    let names: string[]
    try { names = await fs.readdir(folder) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') { await fs.mkdir(folder, { recursive: true }); return false }; badArgs({ key: 'boards:errors.folder.notDirectory', params: { folder } }) }
    if (names.includes('map.yaml') && allowMap) return true
    if (names.length) throw new BoardError('folder-not-empty', { key: 'boards:errors.map.folderNotEmpty', params: { folder } })
    return false
  }
  return { workspaceId, workspacePath, clock, logger, registry, operationMutex, load, register, detach, resolveMap, resolveNodeRecord,
    resolveNode: (reference: string) => resolveNodeRecord(reference).store, resolvePath, checkFolder, storageClass, record, updateRegistry,
    list: () => [...maps.values()], subscribe(listener: (map: MapRecord) => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    async close() { await closeStores(maps); registry.stopWatching(); registry.flushPendingWritesSync(); listeners.clear() },
  }
}
export type WorkspaceMapStore = ReturnType<typeof createWorkspaceMapStore>
