import { observeShownSource } from './folderObservation'
import { swapping } from './parsedSources'
import { EventEmitter } from 'node:events'
import { basename, dirname, resolve } from 'node:path'
import { watch } from 'chokidar'
import { existsSync, statSync } from 'node:fs'
import { readOnce, sourceLockPaths } from './fileSafety'
import log from '../logger'
import type { SourceRegistry, RegisteredSource, SourceOwner } from './registry'

// Every workspace in this main process hears a write, even when two registry IDs name one file.
const writes = new EventEmitter()
writes.setMaxListeners(0)
type Seen = Pick<ReturnType<typeof readOnce>, 'fp' | 'fileId' | 'path'>
export function announceSourceWrite(seen: Seen) { writes.emit('write', seen) }

type Origin = 'app' | 'outside' | 'missing' | 'status'

/** One watcher step that fails is logged; the watcher, and every other workspace's, keeps going. */
function guarded(what: string, step: () => void) {
  try { step() } catch (error) { log.warn(`Source watch: ${what} failed: ${error instanceof Error ? error.message : String(error)}`) }
}
type DataFingerprint = (entry: RegisteredSource, owner: SourceOwner) => Promise<string>

export function watchSources(registry: SourceRegistry, changed: (entry: RegisteredSource, origin: Origin) => void, readData?: DataFingerprint) {
  const subscriptions = new Map<string, { path: string; stop(): Promise<void> }>()
  let closed = false
  const snapshots = new Map<string, Promise<string>>()
  const key = (entry: RegisteredSource, owner: SourceOwner) => JSON.stringify([entry.id, entry.path, owner.itemId, owner.sourceId])
  function remember(entry: RegisteredSource, owner: SourceOwner) {
    // A source without a usable contract still participates in physical change detection.
    const current = readData?.(entry, owner).catch(() => entry.fingerprint) ?? Promise.resolve(entry.fingerprint)
    snapshots.set(key(entry, owner), current)
    return current
  }
  async function outside(entry: RegisteredSource) {
    const owners = await Promise.all(entry.owners.map(async owner => {
      const id = key(entry, owner)
      const previous = snapshots.get(id)
      const current = remember(entry, owner)
      const different = await previous !== await current
      return different && current === snapshots.get(id) ? owner : undefined
    }))
    const affected = owners.filter((owner): owner is SourceOwner => !!owner)
    if (!closed && affected.length) guarded('an outside-change notice', () => changed({ ...entry, owners: affected }, 'outside'))
  }
  // Runs inside the writer's own call: a failure here must not reach the writer or the next workspace.
  const own = (seen: Seen) => guarded('recording an own write', () => {
    for (const row of registry.list()) if (row.path === seen.path) guarded('recording an own write', () => {
      const next = registry.observe(row.id, seen, true)
      for (const owner of next.owners) remember(next, owner)
      changed(next, 'app')
    })
  })
  writes.on('write', own)
  async function sync(approved: Set<string>) {
    const ready: Promise<void>[] = []
    if (closed) return
    const entries = registry.list().filter(e => approved.has(e.path))
    for (const [id, subscription] of subscriptions) if (!entries.some(e => e.id === id && e.path === subscription.path)) {
      void subscription.stop()
      subscriptions.delete(id)
    }
    const activeOwners = new Set(entries.flatMap(entry => entry.owners.map(owner => key(entry, owner))))
    for (const id of snapshots.keys()) if (!activeOwners.has(id)) snapshots.delete(id)
    for (const entry of entries) {
      const remembered: Promise<string>[] = []
      for (const owner of entry.owners) if (!snapshots.has(key(entry, owner))) remembered.push(remember(entry, owner))
      ready.push(...remembered.map(done => done.then(() => {})))
      if (subscriptions.has(entry.id)) continue
      // What the file is now, looked at once its data has been read (in the parse worker, for a
      // large one), so its signature can stand for it then and it isn't read here again.
      let seen: string | undefined, looked = false
      const look = () => {
        if (looked) return
        looked = true
        try { seen = observeShownSource(entry.path).fp } catch { /* A missing file can reappear. */ }
      }
      ready.push(Promise.all(remembered).then(look, look))
      let timer: ReturnType<typeof setTimeout>
      const parent = dirname(entry.path)
      // A missing source, or one that goes between the two checks, may come back as a folder.
      let folder = true
      try { folder = !existsSync(entry.path) || statSync(entry.path).isDirectory() } catch { /* Gone since the check. */ }
      const locks = new Set(sourceLockPaths(entry.path))
      const child = (p:string) => folder && dirname(p) === entry.path && /\.md$/i.test(p)
      const status = () => {
        try { return [statSync(entry.path).mode, ...Array.from(locks, path => existsSync(path))].join(':') } catch { return '' }
      }
      let lastStatus = status()
      // Watching the directory survives Excel replacing the file's inode.
      const watcher = watch(parent, { ignoreInitial: true, depth: folder ? 1 : 0, persistent: false, followSymlinks: false, atomic: true,
        ignored: p => p !== parent && p !== entry.path && !locks.has(p) && !child(p) })
      ready.push(new Promise<void>(resolve => { watcher.once('ready', resolve); watcher.once('error', () => resolve()) }))
      const observed = () => {
        clearTimeout(timer)
        timer = setTimeout(() => guarded('noticing a change', () => {
          if (closed) return
          const row = registry.list().find(row => row.id === entry.id && row.path === entry.path)
          if (!row) return
          // A write swapping it off the main thread (writeWorker.ts) is looked at once it has said
          // how it ended: a folder half swapped is neither its own write nor an outside edit.
          if (swapping(row.path)) return observed()
          // A change before the first look is measured against what the registry last saw.
          if (!looked) { looked = true; seen = existsSync(row.path) ? row.fingerprint : undefined }
          const nextStatus = status()
          const statusChanged = nextStatus !== lastStatus
          lastStatus = nextStatus
          let current: Seen
          // A file that hasn't changed since it was last read in full (a page of a folder, say) isn't
          // read again: its unchanged signature stands for it (parsedSources.ts).
          try { current = observeShownSource(row.path) } catch {
            if (seen !== undefined) changed(row, 'missing')
            seen = undefined
            return
          }
          if (current.path !== row.path) return
          if (current.fp === seen) {
            if (statusChanged) changed(row, 'status')
            return
          }
          const reappeared = seen === undefined
          seen = current.fp
          if (reappeared) changed(row, 'status')
          if (current.fp === row.fingerprint && row.lastWriter === 'app') return
          void outside(registry.observe(row.id, current))
        }), 100)
      }
      watcher.on('raw', (_event, name) => { if (name === entry.path || name === basename(entry.path) || (typeof name === 'string' && (locks.has(resolve(parent, name)) || child(resolve(entry.path,name))))) observed() })
      watcher.on('all', (_event, path) => { if (path === entry.path || locks.has(path) || child(path)) observed() }).on('error', () => { /* Refresh still re-reads a filesystem without notifications. */ })
      subscriptions.set(entry.id, { path: entry.path, stop: () => { clearTimeout(timer); return watcher.close() } })
    }
    await Promise.all(ready)
  }
  return {
    sync,
    async close() {
      closed = true
      writes.off('write', own)
      await Promise.all([...subscriptions.values()].map(s => s.stop()))
      subscriptions.clear()
    },
  }
}
