// =============================================================================
// jsonStateFile — a reusable "JSON file is the source of truth" store, lifted
// from the pattern proven by ./settingsFile (settings.json).
//
// Each instance owns one hand-editable `<userData>/<filename>` and provides:
//   - Synchronous load at startup (so main can read state before any window).
//   - An authoritative in-memory copy, always merged over `defaults` so reads
//     never miss a field.
//   - Debounced + atomic writes (tmp + rename), pretty-printed so the file
//     stays comfortably hand-editable.
//   - A per-file watcher that detects EXTERNAL edits and reports the new state.
//     Our own programmatic writes are suppressed by content comparison.
//   - Corrupt-file quarantine: an unparseable file is copied aside as
//     `<filename>.corrupt-<ts>` before we fall back to defaults, mirroring the
//     resilience electron-store gave us via clearInvalidConfig.
//
// `normalize` is the single authority for a store's shape: it takes the raw
// parsed JSON and the defaults and returns a complete, validated value. Most
// stores repair what they can (a bad field falls back to its default). A store
// may instead throw to reject a file it can't use; that is handled exactly like
// unparseable JSON and never reaches the caller:
//   - at load, the file is quarantined (`onCorrupt`, or a `.corrupt-<ts>` copy)
//     and the defaults are used;
//   - on an external edit, the current in-memory value is kept. With
//     `onInvalidExternal` the store is told, and the still-invalid file is kept
//     safe (`beforeInvalidExternalWrite`, or quarantine) before the next write
//     replaces it; without it a warning is logged.
// =============================================================================

import { app } from 'electron'
import defaultLog from './logger'
import fs from 'fs/promises'
import fsSync from 'fs'
import path from 'path'
import { watch } from 'chokidar'
import { writeJsonAtomic, writeJsonAtomicSync } from './writeJsonAtomic'
import { quarantineCorruptFile } from './quarantineCorruptFile'
import { createJsonStateStore } from './jsonStateStore'

export interface JsonStateFileOptions<T> {
  /** File name, joined under `dir` (or `app.getPath('userData')` when omitted). */
  logger?: Pick<Console, 'error' | 'warn'>
  onCorrupt?: (filePath: string) => void
  /** Opt-in recovery for invalid external edits, after retaining the in-memory value. */
  onInvalidExternal?: () => void
  /** Preserve a still-invalid external edit before the next app write; throw if backup fails. */
  beforeInvalidExternalWrite?: (file: string) => void
  filename: string
  /** Absolute directory the file lives in. Defaults to `app.getPath('userData')`
   *  — pass this for project-local files (e.g. `<project>/.cooperate/...`). */
  dir?: string
  /** Opt in to polling when the parent directory may be created later. */
  pollIntervalMs?: number
  /** Complete default value, used when the file is absent/empty/corrupt. */
  defaults: T
  /** Validate + normalize raw parsed JSON into a complete T. May throw to reject
   *  the file: handled like unparseable JSON (see the header). */
  normalize: (parsed: unknown, defaults: T) => T
}

export interface JsonStateFile<T> {
  /** Sync load from disk (idempotent). Returns the current value. */
  subscribe(listener: (next: T) => void): () => void
  load(): T
  /** Current in-memory value (always complete). */
  get(): T
  /** Replace the whole value and persist via a debounced atomic write. */
  set(next: T): void
  /** Write atomically before publishing; propagates I/O failures. */
  setSync(next: T): void
  /** Functional update over the current value. */
  update(fn: (current: T) => T): void
  /** Absolute path of the backing file. */
  getPath(): string
  /** Ensure the file exists on disk, returning its path. */
  ensureFile(): Promise<string>
  /** Watch for EXTERNAL edits; `onExternal` fires with the new value. */
  startWatching(onExternal: (next: T) => void): void
  stopWatching(): void
  /** Flush a pending debounced write synchronously (call on quit). */
  flushPendingWritesSync(): void
}

export function createJsonStateFile<T>(options: JsonStateFileOptions<T>): JsonStateFile<T> {
  const { filename, dir, defaults, normalize } = options
  const log = options.logger ?? defaultLog
  let invalidExternal = false
  let stopSubscription: (() => void) | null = null

  function filePath(): string {
    return path.join(dir ?? app.getPath('userData'), filename)
  }

  /** Copy an unparseable file aside so a corrupt hand-edit / crash-mid-write is
   *  preserved for recovery instead of silently overwritten with defaults. */
  function quarantineCorrupt(): void {
    if (options.onCorrupt) { options.onCorrupt(filePath()); return }
    const backup = quarantineCorruptFile(filePath())
    if (backup) {
      log.error('[jsonStateFile] %s is corrupt; backed up to %s and using defaults', filename, backup)
    } else {
      log.warn('[jsonStateFile] corrupt backup for %s failed', filename)
    }
  }

  function protectInvalidExternal(): void {
    if (!invalidExternal) return
    // The user may have repaired the file since the watcher last read it.
    const raw = fsSync.existsSync(filePath()) ? fsSync.readFileSync(filePath(), 'utf8') : null
    let stillInvalid = false
    if (raw !== null) {
      try {
        normalize(JSON.parse(raw), defaults)
      } catch {
        stillInvalid = true
      }
    }
    if (stillInvalid) {
      if (options.beforeInvalidExternalWrite) options.beforeInvalidExternalWrite(filePath())
      else quarantineCorrupt()
    }
    invalidExternal = false
  }

  const state = createJsonStateStore<T>({
    defaults,
    normalize,
    backend: {
      readSync: () => {
        const p = filePath()
        return fsSync.existsSync(p) ? fsSync.readFileSync(p, 'utf-8') : null
      },
      read: async () => {
        try { return await fs.readFile(filePath(), 'utf-8') } catch { return null }
      },
      write: async (value) => { protectInvalidExternal(); await writeJsonAtomic(filePath(), value) },
      writeSync: (value) => { protectInvalidExternal(); writeJsonAtomicSync(filePath(), value) },
      watch: (onChange) => {
        if (options.pollIntervalMs !== undefined) {
          const target = filePath()
          const changed = () => onChange()
          fsSync.watchFile(target, { interval: options.pollIntervalMs, persistent: false }, changed)
          return () => fsSync.unwatchFile(target, changed)
        }
        const watcher = watch(filePath(), { ignoreInitial: true })
        watcher.on('change', onChange)
        watcher.on('add', onChange)
        watcher.on('error', (err) => log.warn('[jsonStateFile] watcher error for %s: %O', filename, err))
        return () => { void watcher.close() }
      },
    },
    onInvalid: (phase) => {
      if (phase === 'load') quarantineCorrupt()
      else if (options.onInvalidExternal) {
        invalidExternal = true
        options.onInvalidExternal()
      } else log.warn('[jsonStateFile] external edit of %s is not valid JSON — keeping current', filename)
    },
    onError: (operation, err) => {
      log.warn('[jsonStateFile] %s of %s failed: %O', operation, filename, err)
    },
  })

  function load(): T {
    // filePath() and the sync read are contained by the shared state core, so a
    // context without electron's app degrades to defaults instead of throwing.
    return state.loadSync()
  }

  async function ensureFile(): Promise<string> {
    load()
    const p = filePath()
    try {
      await fs.access(p)
    } catch {
      await state.flush(true)
    }
    return p
  }

  function startWatching(onExternal: (next: T) => void): void {
    if (stopSubscription) return
    load()
    stopSubscription = state.subscribe((next, origin) => {
      if (origin === 'external') onExternal(next)
    })
  }

  function stopWatching(): void {
    stopSubscription?.()
    stopSubscription = null
    void state.flush()
  }

  function flushPendingWritesSync(): void {
    state.flushSync()
  }

  return {
    load,
    subscribe: (listener) => { load(); return state.subscribe(listener) },
    get: () => { load(); return state.get() },
    set: (next) => { load(); state.set(next) },
    setSync: (next) => { load(); state.setSync(next) },
    update: (fn) => { load(); state.update(fn) },
    getPath: filePath,
    ensureFile,
    startWatching,
    stopWatching,
    flushPendingWritesSync,
  }
}
