import { englishT } from '../../shared/i18n'
// =============================================================================
// Extension data in one workspace: the items extensions saved there, the
// commands that read and change them, and the things only the user does
// (Keep in workspace…, Delete…, Allow). Pure Node; the app wires it to its
// windows, interrupts and installed extensions through WorkspaceItemsOptions.
// =============================================================================

import type { DataRefusal, ExtensionItemView, ItemDeleteInfo } from '../../shared/extensionData'
import { isRefusal, refusal } from '../../shared/extensionData'
import { withController } from './control'
import { attachmentPath, resolveOpenTarget, runDataCommand, type OpsContext } from './extensionOps'
import { appendHistory } from './history'
import { ITEM_FILE, ItemStore, parseItemFile, slugOf } from './itemStore'
import { pointingAt } from './links'
import { dismissPendingChanges, pendingChanges, releaseChanges } from './release'
import { kindOfRecordId, RECORD_ID_PATTERN, RECORDS_DIR } from './records'
import { ControlNotGiven, Refused, type KeepRefusalReason, type UpgradeNotice, type WorkspaceItems, type WorkspaceItemsOptions } from './types'
import { ItemUpgrades } from './upgrades'
import { PROJECT_DIR } from '../../shared/brandFolders'

const DEFAULT_RESCAN_MS = 2000
/** Every how many looks the whole workspace is walked for kept items (REQ-028.5: within 5 s). Every
 *  second look where nothing tells of arrivals; as a backstop only (30 s) where the host does. */
const WIDE_SCAN_EVERY = 2
const WIDE_SCAN_EVERY_WATCHED = 15
/** How long opening a workspace waits for the walk of its ordinary folders. A walk that takes longer
 *  goes on in the background, and what it finds is told as it is registered. */
const LOAD_WALK_WAIT_MS = 1000
/** Up to this many paths that arrived at once are each looked into; more than that is a bulk change
 *  (a pull, a build), answered with one walk of the workspace at the next look. */
const ARRIVALS_WALKED = 32
/** Never looked into for items, as the walk never enters them. */
const NOT_ITEM_PLACES = /^(\..*|node_modules)$/

import { workspaceSources } from './workspaceSources'

export function createWorkspaceItems(options: WorkspaceItemsOptions): WorkspaceItems {
  const store = new ItemStore(options)
  const upgrades = new ItemUpgrades(store)
  const context: OpsContext = { store, upgrades }
  const { fs } = store
  const watchers = new Map<string, () => void>()
  const background = new Set<Promise<unknown>>()
  let rescan: NodeJS.Timeout | null = null
  let looks = 0
  let walking = false
  let walkSoon = false
  /** Whether the host tells of what arrives in the workspace (a remote host does, from the watcher it
   *  runs for the workspace anyway). Then arrivals are registered as they are told and the whole
   *  workspace is walked only now and then, as a backstop; otherwise every few looks walk it. */
  let arrivalsWatched = false
  const wideScanEvery = (): number => Math.max(1, options.wideScanEvery ?? (arrivalsWatched ? WIDE_SCAN_EVERY_WATCHED : WIDE_SCAN_EVERY))
  /** Walk the workspace's ordinary folders for kept items, one walk at a time. */
  const walk = (): Promise<void> => {
    walking = true
    walkSoon = false
    return store.discoverKept().finally(() => { walking = false })
  }
  /** The regular look for items that appeared or went; every few looks it covers the whole workspace (REQ-028.5). */
  const look = (): void => {
    looks += 1
    const due = walkSoon || looks % wideScanEvery() === 0
    inBackground(store.discover().then(() => (due && !walking && !closed ? walk() : undefined)))
  }
  let watching = false
  let closed = false

  /** Work nobody waits for; `close` does. */
  const inBackground = (work: Promise<unknown>): void => {
    const settled = work.catch(error => { store.logger.error('[extension data] background work failed', error) })
    background.add(settled)
    void settled.finally(() => background.delete(settled))
  }

  /** Whether `candidate` is `folder` or inside it. */
  const within = (folder: string, candidate: string): boolean => {
    if (candidate === folder) return true
    const relative = fs.relative(folder, candidate)
    return relative.split(/[\\/]/)[0] !== '..' && !/^([A-Za-z]:|[\\/])/.test(relative)
  }

  const watchItemFolder = (itemId: string): void => {
    watchers.get(itemId)?.()
    watchers.delete(itemId)
    const entry = store.registry.get(itemId)
    // Items in the workspace's own storage are under the one watcher of that folder.
    if (!watching || closed || !entry || entry.savedIn !== 'folder') return
    watchers.set(itemId, fs.watch(store.registry.folderOf(entry), onPaths))
  }

  /** Files changed on disk: tell hand edits from CoOperate's own writes, log and deliver them (REQ-032.3). */
  const handEdits = (itemId: string, itemFileChanged: boolean, recordIds: Set<string>): Promise<void> => store.lock(itemId, async () => {
    const item = await store.tryItem(itemId, false)
    if (!item) { inBackground(store.discover()); return }
    const changes: Array<{ action: 'edit' | 'remove' | 'set'; record?: string; kind?: string }> = []
    for (const recordId of recordIds) {
      const file = fs.join(item.folder, RECORDS_DIR, `${recordId}.md`)
      const content = await fs.readText(file)
      if (store.isOwnWrite(file, content)) continue
      store.track(file, content)
      changes.push({ action: content === null ? 'remove' : 'edit', record: recordId, kind: kindOfRecordId(recordId) ?? undefined })
    }
    if (itemFileChanged) {
      const file = fs.join(item.folder, ITEM_FILE)
      const content = await fs.readText(file)
      if (content !== null && !store.isOwnWrite(file, content)) {
        store.track(file, content)
        const edited = parseItemFile(content)
        if (edited) {
          store.rememberName(itemId, edited.name)
          store.registry.update(itemId, { archivedAt: edited.archivedAt })
          changes.push({ action: 'set' })
          store.itemEvents.emit({ itemId, kind: 'changed' })
        }
      }
    }
    if (changes.length === 0) return
    if (changes.some(change => change.record)) noticeOwnEdit(itemId)
    const at = store.stamp()
    try { await appendHistory(fs, item.folder, { at, by: { kind: 'file' }, changes }) }
    catch (error) { store.logger.warn(`[extension data] could not log a hand edit of ${itemId}`, error) }
    store.registry.update(itemId, { updatedAt: at })
    await store.saveRegistry()
    store.changes.emit({ item: itemId, changes, by: { kind: 'file' } })
  })

  function onPaths(paths: string[]): void {
    if (closed) return
    const folders = store.registry.all().map(([id, entry]) => ({ id, folder: store.registry.folderOf(entry) }))
    const touched = new Map<string, { itemFile: boolean; records: Set<string> }>()
    let unknown = false
    for (const changed of paths) {
      const owner = folders.find(({ folder }) => changed === folder || fs.relative(folder, changed).split(/[\\/]/)[0] !== '..' && !/^([A-Za-z]:|[\\/])/.test(fs.relative(folder, changed)))
      if (!owner) { unknown = true; continue }
      const parts = fs.relative(owner.folder, changed).split(/[\\/]/)
      const entry = touched.get(owner.id) ?? { itemFile: false, records: new Set<string>() }
      if (parts.length === 1 && (parts[0] === ITEM_FILE || parts[0] === '')) entry.itemFile = true
      else if (parts.length === 2 && parts[0] === RECORDS_DIR && parts[1]!.endsWith('.md') && RECORD_ID_PATTERN.test(parts[1]!.slice(0, -3))) entry.records.add(parts[1]!.slice(0, -3))
      else continue
      touched.set(owner.id, entry)
    }
    for (const [itemId, entry] of touched) inBackground(handEdits(itemId, entry.itemFile, entry.records))
    if (unknown) inBackground(store.discover())
  }

  /** What the host says arrived in the workspace's ordinary folders: an `item.yaml` names its folder,
   *  and anything else created is looked into (a folder moved in is told as one path). */
  function onArrivals(changes: Array<{ path: string; type: 'create' | 'update' | 'delete' }>): void {
    if (closed) return
    const registered = store.registry.all().map(([, entry]) => store.registry.folderOf(entry))
    const itemFolders = new Set<string>()
    const created: string[] = []
    for (const { path: arrived, type } of changes) {
      if (type === 'delete') continue
      const parts = fs.relative(store.workspacePath, arrived).split(/[\\/]/)
      if (parts[0] === '' || parts[0] === '..' || parts.some(part => NOT_ITEM_PLACES.test(part))) continue
      if (registered.some(folder => within(folder, arrived))) continue
      if (parts.at(-1) === ITEM_FILE) { if (parts.length > 1) itemFolders.add(fs.dirname(arrived)) }
      else if (type === 'create') created.push(arrived)
    }
    // A tree that arrived whole is looked into from its top; what is inside a folder already named is covered.
    const tops = created.sort().filter((candidate, index, all) => {
      if ([...itemFolders].some(folder => within(folder, candidate))) return false
      return !all.slice(0, index).some(earlier => within(earlier, candidate))
    })
    const under = [...itemFolders]
    if (tops.length <= ARRIVALS_WALKED) under.push(...tops)
    else walkSoon = true
    if (under.length > 0) inBackground(store.discoverKept(under))
  }

  store.hooks.registered = itemId => {
    watchItemFolder(itemId)
    if (watching) {
      inBackground(upgrades.upgradeItem(itemId, false))
      const extension = store.registry.get(itemId)?.extension
      const sources = extension ? options.extensions.get(extension)?.declaration.sources : undefined
      if (extension && Object.values(sources ?? {}).some(source => source.kind === 'document' && source.standIn)) inBackground(reconcileSources(extension, itemId))
    }
  }
  store.hooks.moved = itemId => watchItemFolder(itemId)
  store.hooks.upgrade = itemId => inBackground(upgrades.upgradeItem(itemId, false))

  // The user changed an item: what its pending strip says may have changed with it (REQ-055).
  if (options.agents) store.changes.add(change => { if (change.by.kind === 'user') store.itemEvents.emit({ itemId: change.item, kind: 'pending' }) })

  const refused = async <T>(work: () => Promise<T>): Promise<T | DataRefusal> => {
    try { return await work() } catch (error) {
      if (error instanceof Refused) return error.refusal
      throw error
    }
  }

  const keepRefusal = (reason: KeepRefusalReason, message: string): never => { throw new Refused(refusal('bad-args', message, { reason })) }

  const { startWatch, closeWatch, reconcileSources, recoverInterruptedWrites, settleOwnRecords, settleKept, forgetItem, noticeOwnEdit, ...sources } = workspaceSources(store, options)
  context.sources = sources
  store.hooks.settle = settleOwnRecords
  const self: WorkspaceItems = {
    ...sources,
    trackRecordWrite: (path, fingerprint) => store.trackFingerprint(path, fingerprint),
    withItemLock: (id, work) => store.lock(id, async () => { await settleKept(id); return work() }),
    async load() {
      await fs.mkdir(store.registry.dataDir)
      const { rebuilt } = await store.registry.load((options.now?.() ?? new Date()).toISOString())
      await store.discardWorkFolders()
      // Items where they are normally saved are registered before anything answers. Items kept in
      // the workspace's ordinary folders are found by a walk: opening waits a moment for it and no
      // longer, so a large or remote workspace answers at once and tells of the rest as it is found.
      await store.discover()
      await startWatch()
      const walked = walk().catch(error => { store.logger.error('[extension data] the walk for kept items failed', error) })
      inBackground(walked)
      let waited: NodeJS.Timeout | undefined
      await Promise.race([walked, new Promise<void>(resolve => { waited = setTimeout(resolve, options.loadWalkWaitMs ?? LOAD_WALK_WAIT_MS) })])
      clearTimeout(waited)
      if (rebuilt) await store.saveRegistry()
      // What a change set aside before the app last stopped is put back or cleared away, before anything reads the items.
      await store.recoverAllStaging()
      await recoverInterruptedWrites()
      await upgrades.upgradeAll(undefined, false)
      await reconcileSources()
      if (closed) return
      watching = true
      watchers.set('#data', fs.watch(store.registry.dataDir, onPaths))
      for (const id of store.registry.ids()) watchItemFolder(id)
      if (fs.watchArrivals && options.local === false) {
        try {
          watchers.set('#arrivals', fs.watchArrivals(store.workspacePath, onArrivals))
          arrivalsWatched = true
        } catch (error) { store.logger.warn('[extension data] the host does not tell of new folders; the workspace is walked for them instead', error) }
      }
      rescan = setInterval(look, options.rescanMs ?? DEFAULT_RESCAN_MS)
      rescan.unref?.()
    },

    async close() {
      if (closed) return
      closed = true
      store.closing = true
      await closeWatch()
      if (rescan) clearInterval(rescan)
      for (const stop of watchers.values()) stop()
      watchers.clear()
      while (background.size > 0) await Promise.allSettled([...background])
      await store.registry.save().catch(() => undefined)
    },

    async run(caller, command, args) {
      const result = await runDataCommand(context, caller, command, args)
      // A rename, by the user or an agent, moves a kept item's folder to its new name.
      const renamed = command === 'set' && !isRefusal(result) && (result as { item?: { id?: unknown } } | null)?.item?.id
      if (typeof renamed === 'string') {
        try { await followName(renamed) } catch (error) { store.logger.warn(`[extension data] the folder of ${renamed} could not follow its new name`, error) }
      }
      return result
    },
    resolveOpenTarget: (caller, target, record) => resolveOpenTarget(context, caller, target, record),
    attachmentPath: (caller, item, record, name) => attachmentPath(context, caller, item, record, name),

    async view(itemId) {
      const view = await store.view(itemId)
      if (!view || view.missing) return view
      const sourceRows = await self.sourceRows(itemId)
      if (sourceRows.length) view.sourceRows = sourceRows
      if (!options.agents) return view
      try {
        const item = await store.tryItem(itemId)
        const pending = item ? await pendingChanges(store, item) : null
        return pending ? { ...view, pending: pending.summary, pendingCursor: pending.entries.at(-1)?.at } : view
      } catch (error) {
        store.logger.warn(`[extension data] could not read what changed in ${itemId}`, error)
        return view
      }
    },

    releaseChanges: (itemId, note) => releaseChanges(store, itemId, note),
    dismissPendingChanges: (itemId, cursor) => dismissPendingChanges(store, itemId, cursor),

    async listViews(extensionId) {
      await store.ensureSingles({ kind: 'user' })
      const views: ExtensionItemView[] = []
      for (const [id, entry] of store.registry.all()) {
        if (extensionId !== undefined && entry.extension !== extensionId) continue
        const view = await store.view(id)
        if (view) views.push(view)
      }
      return views
    },

    keepInWorkspace: (itemId, destinationFolder) => refused(async () => {
      const root = store.workspacePath
      const destination = fs.join(/^([A-Za-z]:[\\/]|[\\/])/.test(destinationFolder) ? destinationFolder : fs.join(root, destinationFolder))
      const relative = fs.relative(root, destination)
      const parts = relative.split(/[\\/]/)
      if (relative === '') keepRefusal('workspace-root', 'Pick a folder inside the workspace, not the workspace itself')
      if (parts[0] === '..' || /^([A-Za-z]:|[\\/])/.test(relative)) keepRefusal('outside-workspace', 'Pick a folder inside this workspace')
      if (parts[0] === PROJECT_DIR) keepRefusal('inside-cate', `Pick a folder outside ${PROJECT_DIR}`)
      return store.lock(itemId, async () => {
        const item = await store.item(itemId, false)
        const inside = (folder: string, candidate: string) => candidate === folder || fs.relative(folder, candidate).split(/[\\/]/)[0] !== '..' && !/^([A-Za-z]:|[\\/])/.test(fs.relative(folder, candidate))
        for (const [id, entry] of store.registry.all()) {
          if (inside(store.registry.folderOf(entry), destination) && (id !== itemId || destination !== item.folder)) keepRefusal('other-item', `${relative} is ${id === itemId ? 'inside this item\'s own folder' : `the folder of ${store.nameOf(id)}`}`)
        }
        if (destination === item.folder) return { ok: true as const, path: item.entry.path }
        const kind = await fs.kind(destination)
        if (kind === 'file') keepRefusal('not-empty', `${relative} is a file`)
        if (kind === 'dir') {
          const entries = await fs.list(destination)
          if (entries.some(entry => entry.name === ITEM_FILE)) keepRefusal('other-item', `${relative} is another item's folder`)
          if (entries.length > 0) keepRefusal('not-empty', `${relative} isn't empty`)
        }
        const path = store.registry.storedPath(destination)
        try {
          // Until the registry names the new place the folder is gone from the old one, and the item is not missing.
          await store.movingFolder(itemId, async () => {
            if (kind === 'dir') await fs.remove(destination)
            await fs.rename(item.folder, destination)
            store.registry.update(itemId, { path, savedIn: 'folder', missing: false })
          })
        } catch (error) {
          throw new Refused(refusal('write-failed', englishT('extensions:workspaceItems.moveFailed', { item: String(item.file.name), folder: String(relative), detail: String(error instanceof Error ? error.message : String(error)) })))
        }
        await store.saveRegistry()
        await store.trackFolder(destination, item.folder)
        const at = store.stamp()
        const changes = [{ action: 'set' as const, fields: ['location'] }]
        try { await appendHistory(fs, destination, { at, by: { kind: 'user' }, changes }) }
        catch (error) { store.logger.warn(`[extension data] could not log the move of ${itemId}`, error) }
        store.registry.update(itemId, { updatedAt: at })
        await store.saveRegistry()
        watchItemFolder(itemId)
        store.changes.emit({ item: itemId, changes, by: { kind: 'user' } })
        store.itemEvents.emit({ itemId, kind: 'changed' })
        return { ok: true as const, path }
      })
    }),

    async deleteInfo(itemId): Promise<ItemDeleteInfo | null> {
      const item = await store.tryItem(itemId)
      if (!item) return null
      const data = item.known?.declaration.data
      const counted = await store.counts(item.folder)
      const kinds = [...Object.keys(data?.recordKinds ?? {}), ...Object.keys(counted).filter(kind => !data?.recordKinds[kind])]
      const inGit = item.entry.savedIn === 'folder' && (await options.inGitRepository?.(item.folder).catch(() => false)) === true
      return {
        name: item.file.name,
        kindLabel: data?.itemKinds[item.file.kind]?.label ?? item.file.kind,
        counts: kinds.filter(kind => (counted[kind] ?? 0) > 0).map(kind => ({ count: counted[kind]!, label: data?.recordKinds[kind]?.label ?? kind, plural: data?.recordKinds[kind]?.plural ?? `${kind}s` })),
        savedIn: item.entry.savedIn,
        gitFolder: inGit ? item.entry.path : null,
        folder: item.entry.savedIn === 'folder' ? item.entry.path : null,
        pointing: await pointingAt(store, item),
      }
    },

    deleteItem: itemId => refused(() => store.lock(itemId, async () => {
      const entry = store.registry.get(itemId)
      if (!entry) throw new Refused(refusal('no-such-item', englishT('extensions:workspaceItems.itemMissing', { item: String(itemId) })))
      const folder = store.registry.folderOf(entry)
      let failure: unknown = null
      // item.yaml goes first: if the rest can't be deleted, what is left is no longer an item.
      try { await fs.remove(fs.join(folder, ITEM_FILE)) } catch (error) {
        throw new Refused(refusal('write-failed', englishT('extensions:workspaceItems.deleteFailed', { item: String(store.nameOf(itemId)), detail: String(error instanceof Error ? error.message : String(error)) })))
      }
      try { await fs.remove(folder) } catch (error) { failure = error }
      if (failure !== null || (await fs.kind(folder)) !== null) {
        // What is left can't be used as an item: it stays registered, shown as missing.
        store.registry.update(itemId, { missing: true })
        await store.saveRegistry()
        store.itemEvents.emit({ itemId, kind: 'changed' })
        throw new Refused(refusal('write-failed', englishT('extensions:workspaceItems.deleteIncomplete', { item: String(store.nameOf(itemId)), detail: String(failure instanceof Error ? failure.message : `some files in ${entry.path} are still there`) })))
      }
      forgetItem(itemId)
      await startWatch()
      watchers.get(itemId)?.()
      watchers.delete(itemId)
      store.registry.delete(itemId)
      await store.saveRegistry()
      store.itemEvents.emit({ itemId, kind: 'deleted' })
      return { ok: true as const }
    })),

    grantControl: (itemId, actorId) => store.lock(itemId, async () => {
      const item = await store.tryItem(itemId, false)
      if (!item || item.file.controllers.includes(actorId)) return
      // An item saved by a newer version, or one whose upgrade failed, is never rewritten (REQ-035.1, .5):
      // nothing can be changed in it, so control of it can't be given. `data join` refuses these; this
      // covers a request that was already waiting when the item became read-only. It fails, as any
      // other grant that can't be made does, so the request stays waiting and the agent is told nothing
      // that isn't so (REQ-041.3).
      const reason = store.readOnly(item)
      if (reason === 'newer-version' || reason === 'upgrade-failed') throw new ControlNotGiven(reason, item.file.name)
      await store.writeItemFile({ ...item, file: { ...item.file, controllers: withController(item.file.controllers, actorId) } })
      store.itemEvents.emit({ itemId, kind: 'changed' })
    }),

    async hasControl(itemId, actorId) {
      return (await store.tryItem(itemId))?.file.controllers.includes(actorId) === true
    },

    async upgradeExtension(extensionId) {
      await upgrades.upgradeAll(extensionId, true)
      await reconcileSources(extensionId)
    },

    async noteUpgradeNoticeShown(itemId) {
      const failure = store.registry.get(itemId)?.upgradeFailed
      if (!failure || failure.noticeShownAt) return
      store.registry.update(itemId, { upgradeFailed: { ...failure, noticeShownAt: store.stamp() } })
      await store.saveRegistry()
    },

    async pendingUpgradeNotices() {
      const notices: UpgradeNotice[] = []
      for (const [itemId, entry] of store.registry.all()) {
        if (entry.upgradeFailed && !entry.upgradeFailed.noticeShownAt) notices.push({ itemId, name: store.nameOf(itemId), extension: entry.extension, failure: entry.upgradeFailed })
      }
      return notices
    },

    subscribe: listener => store.changes.add(listener),
    subscribeItems: listener => store.itemEvents.add(listener),
  }

  /** A kept item's folder follows its name (Matt, 2026-11-14): renamed "Q4 roadmap", its
   *  folder becomes q4-roadmap beside where it was, numbered past a name already there, through
   *  the same move as Move…. A folder already named for it (q4-roadmap, or q4-roadmap-2 from a
   *  clash) stays. An item still under .cooperate/ is named by its id there and is left as it is. A
   *  move that fails leaves the folder where it was; the rename itself stands. */
  async function followName(itemId: string): Promise<void> {
    const item = await store.tryItem(itemId)
    if (!item || item.entry.savedIn !== 'folder') return
    const wanted = slugOf(item.file.name)
    const current = fs.basename(item.folder)
    if (current === wanted || new RegExp(`^${wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d+$`).test(current)) return
    const parent = fs.dirname(item.folder)
    let name = wanted
    for (let number = 2; (await fs.kind(fs.join(parent, name))) !== null; number += 1) name = `${wanted}-${number}`
    const moved = await self.keepInWorkspace(itemId, fs.relative(store.workspacePath, fs.join(parent, name)))
    if (isRefusal(moved)) store.logger.warn(`[extension data] ${itemId} was renamed, but its folder could not follow: ${moved.message}`)
  }

  return self
}
