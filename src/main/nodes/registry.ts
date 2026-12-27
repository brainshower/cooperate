import fs from 'fs/promises'
import fsSync from 'fs'
import path from 'path'
import type { BoardCaller, BoardConfig, BoardRecord, BoardSnapshot } from '../../shared/boards'
import type { createLockStore } from '../locks/lockStore'
import { createJsonStateFile } from '../jsonStateFile'
import { KeyedLock } from '../keyedLock'
import { openBoard, type BoardLogger, type BoardStore } from './store'
import { badArgs, BoardError } from './errors'
import { resolveReference } from './resolve'
import { storageClassAt } from './paths'
import { registerStore, detachStore, closeStores } from './storeRegistry'
import { PROJECT_DIR } from '../../shared/brandFolders'

export interface RegistryEntry { path: string; name: string; class: BoardRecord['class']; archived_at: string | null }
export interface WorkspaceBoardOptions {
  workspaceId: string; workspacePath: string; locks: ReturnType<typeof createLockStore>; clock?: () => number; logger?: BoardLogger
  handoff?: import('./release').ReleaseDependencies
  registryRoot?: string
  resolveActor?: (reference: string) => BoardCaller['actor'] | undefined
  requestJoin?: (caller: BoardCaller, board: BoardRecord, narrative: string) => Promise<{ interruptId: string; existing?: boolean }>
}
export function createWorkspaceBoardStore(options: WorkspaceBoardOptions) {
  const { workspaceId, workspacePath, locks, clock = Date.now, logger = console } = options
  const registryRoot = options.registryRoot ?? path.join(workspacePath, PROJECT_DIR, 'boards')
  const registry = createJsonStateFile<Record<string, RegistryEntry>>({ filename: 'registry.json', dir: registryRoot, defaults: {}, logger,
    normalize(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
      return Object.fromEntries(Object.entries(value).filter(([id, entry]) => /^brd_[0-9a-f]{6}$/.test(id) && entry && typeof entry.path === 'string' && typeof entry.name === 'string' && ['scratch', 'project-tree'].includes(entry.class)))
    },
  })
  const boards = new Map<string, BoardStore>(); const cardIndex = new Map<string, string>()
  const listeners = new Set<(snapshot: BoardSnapshot) => void>(); const lifecycleListeners = new Set<(id: string, kind: 'archived' | 'deleted') => void>()
  const operationMutex = new KeyedLock()
  function storageClass(folder: string): BoardRecord['class'] {
    return storageClassAt(registryRoot, folder)
  }
  function resolvePath(input: string): string {
    if (!input || typeof input !== 'string') badArgs('A folder path is required')
    const folder = path.resolve(workspacePath, input); const relative = path.relative(workspacePath, folder)
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) badArgs({ key: 'boards:errors.folder.inWorkspace' })
    if (!relative) badArgs({ key: 'boards:errors.board.folderInWorkspace' })
    let ancestor = folder
    while (!fsSync.existsSync(ancestor)) ancestor = path.dirname(ancestor)
    const canonical = path.resolve(fsSync.realpathSync(ancestor), path.relative(ancestor, folder))
    const canonicalRelative = path.relative(fsSync.realpathSync(workspacePath), canonical)
    if (canonicalRelative === '..' || canonicalRelative.startsWith(`..${path.sep}`) || path.isAbsolute(canonicalRelative)) badArgs({ key: 'boards:errors.folder.inWorkspace' })
    return folder
  }
  function record(store: BoardStore): BoardRecord { return { ...store.read().board, path: path.relative(workspacePath, store.folder).split(path.sep).join('/'), class: storageClass(store.folder) } }
  function reindex() { cardIndex.clear(); for (const [id, store] of boards) for (const card of store.read().cards) cardIndex.set(card.id, id) }
  function snapshot(id: string): BoardSnapshot {
    const store = boards.get(id)
    if (!store) throw new BoardError('no-such-board', { key: 'boards:errors.notFound.board' })
    const { cards } = store.read(); const board = record(store)
    return { board, columns: [...board.columns].sort((a, b) => a.order - b.order).map((column) => ({ column, cards: cards.filter((card) => !card.archived_at && card.status === column.id).sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0) })), archived: cards.filter((card) => card.archived_at).sort((a, b) => a.order < b.order ? -1 : 1) }
  }
  function updateRegistry(store: BoardStore) {
    const board = record(store); const entry = { path: board.path, name: board.name, class: board.class, archived_at: board.archived_at }
    if (JSON.stringify(registry.get()[board.id]) !== JSON.stringify(entry)) registry.setSync({ ...registry.get(), [board.id]: entry })
  }
  async function register(folder: string): Promise<BoardStore> {
    const absolute = resolvePath(folder)
    return registerStore(boards, absolute, {
      kind: 'board', open: () => openBoard(absolute, { clock, logger }), identify: store => store.read().board.id,
      attached(store) { updateRegistry(store); reindex() },
      changed(store) { updateRegistry(store); reindex(); for (const listener of listeners) listener(snapshot(store.read().board.id)) },
    })
  }
  async function load() {
    for (const entry of Object.values(registry.load())) {
      try { await register(entry.path) } catch (error) { logger.error(`Cannot load registered board ${entry.path}`, error) }
    }
  }
  function resolveBoard(idOrName: string, readable: (board: BoardConfig) => boolean = () => true): BoardStore {
    const records = [...boards.values()].filter(store => readable(store.read().board)).map(store => ({ ...store.read().board, title: store.read().board.name, path: store.read().board.name, store }))
    return resolveReference(idOrName, records, 'board', /^brd_[0-9a-f]{6}$/).store
  }
  function resolveCardRecord(reference: string, readable: (board: BoardConfig) => boolean = () => true) {
    const records = [...boards.values()].filter(store => readable(store.read().board)).flatMap(store => store.read().cards.map(card => ({ ...card, archived_at: card.archived_at ?? store.read().board.archived_at, path: path.join(store.folder, card.filename), store })))
    return resolveReference(reference, records, 'card', /^crd_[0-9a-f]{6}$/)
  }
  function resolveCard(reference: string): BoardStore { return resolveCardRecord(reference).store }
  async function detach(id: string, unregister = false) {
    await detachStore(boards, id, reindex)
    if (unregister) { const next = { ...registry.get() }; delete next[id]; registry.setSync(next) }
  }
  async function checkFolder(folder: string, allowBoard: boolean) {
    let names: string[]
    try { names = await fs.readdir(folder) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') { await fs.mkdir(folder, { recursive: true }); return false }; badArgs({ key: 'boards:errors.folder.notDirectory', params: { folder } }) }
    if (names.includes('board.yaml') && allowBoard) return true
    if (names.length) throw new BoardError('folder-not-empty', { key: 'boards:errors.board.folderNotEmpty', params: { folder } })
    return false
  }
  return { workspaceId, workspacePath, locks, clock, logger, registry, operationMutex, handoff: options.handoff, requestJoin: options.requestJoin, resolveActor: options.resolveActor,
    load, register, detach, resolveBoard, resolveCard, resolveCardRecord, resolvePath, checkFolder, storageClass, record, snapshot, updateRegistry,
    list: () => [...boards.values()], findAssignedCards: (actorId: string) => [...boards.values()].filter((store) => !store.read().board.archived_at).flatMap((store) => store.read().cards.filter((card) => card.assignee === actorId && !card.archived_at)),
    subscribe(listener: (snapshot: BoardSnapshot) => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    subscribeLifecycle(listener: (id: string, kind: 'archived' | 'deleted') => void) { lifecycleListeners.add(listener); return () => { lifecycleListeners.delete(listener) } },
    lifecycle(id: string, kind: 'archived' | 'deleted') { for (const listener of lifecycleListeners) listener(id, kind) },
    async close() { await closeStores(boards); cardIndex.clear(); registry.stopWatching(); registry.flushPendingWritesSync(); listeners.clear() },
  }
}
export type WorkspaceBoardStore = ReturnType<typeof createWorkspaceBoardStore>
