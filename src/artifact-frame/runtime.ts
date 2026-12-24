// The artifact's data block (Requirements REQ-015, §7.3). Everything the user
// can change lives in one JSON value: React artifacts declare
// `export const data = …` and read it with `useArtifactData()`; HTML artifacts
// use `<script type="application/json" id="artifact-data">` and
// `window.artifactData`. The current value is reported to the viewer,
// throttled to at most once every 250 ms.
import { useCallback, useSyncExternalStore } from 'react'
import { ARTIFACT_DATA_LIMIT_BYTES } from '../shared/artifactDataLimit'

export const DATA_INVALID_MESSAGE = "The artifact's data block isn't valid JSON"
export const DATA_TOO_LARGE_MESSAGE = "Data block too large: the artifact's data is over 1 MB"
export const REPORT_INTERVAL_MS = 250

/** True for plain JSON values: no functions, undefined, symbols, bigints,
 *  non-finite numbers, class instances or cycles. */
export function isJsonCompatible(value: unknown, seen = new Set<object>()): boolean {
  if (value === null) return true
  switch (typeof value) {
    case 'string': case 'boolean': return true
    case 'number': return Number.isFinite(value)
    case 'object': {
      if (seen.has(value as object)) return false
      seen.add(value as object)
      const ok = Array.isArray(value)
        ? value.every(item => isJsonCompatible(item, seen))
        : (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
          && Object.values(value as object).every(item => isJsonCompatible(item, seen))
      seen.delete(value as object)
      return ok
    }
    default: return false
  }
}

export type DataCheck = { ok: true; value: unknown } | { ok: false; message: string }

export function checkDataBlock(value: unknown): DataCheck {
  if (!isJsonCompatible(value)) return { ok: false, message: DATA_INVALID_MESSAGE }
  const bytes = new TextEncoder().encode(JSON.stringify(value)).length
  if (bytes > ARTIFACT_DATA_LIMIT_BYTES) return { ok: false, message: DATA_TOO_LARGE_MESSAGE }
  return { ok: true, value: structuredCloneJson(value) }
}

function structuredCloneJson<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T }

export interface DataStore {
  get(): unknown
  /** Replace the current data. A non-JSON value is ignored (console error). */
  set(value: unknown): boolean
  /** Go back to `value` without reporting it (the viewer's `data:reset`). */
  reset(value: unknown): void
  subscribe(listener: () => void): () => void
  dispose(): void
}

export function createDataStore(initial: unknown, report: (value: unknown) => void, intervalMs = REPORT_INTERVAL_MS): DataStore {
  let current = initial
  let timer: ReturnType<typeof setTimeout> | null = null
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set(value) {
      const checked = checkDataBlock(value)
      if (!checked.ok) {
        console.error(`artifactData.set ignored: ${checked.message}`)
        return false
      }
      current = checked.value
      for (const listener of listeners) listener()
      if (!timer) timer = setTimeout(() => { timer = null; report(current) }, intervalMs)
      return true
    },
    reset(value) {
      if (timer) clearTimeout(timer)
      timer = null
      current = value
      for (const listener of listeners) listener()
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    dispose() { if (timer) clearTimeout(timer); timer = null; listeners.clear() },
  }
}

// --- React: the `artifact` module ---------------------------------------------

let activeStore: DataStore | null = null
export function setActiveDataStore(store: DataStore | null): void { activeStore = store }

const noStore = () => () => {}
export function useArtifactData<T = unknown>(): [T, (next: T | ((previous: T) => T)) => void] {
  const store = activeStore
  const value = useSyncExternalStore(store ? store.subscribe : noStore, () => (store ? store.get() : null)) as T
  const setValue = useCallback((next: T | ((previous: T) => T)) => {
    if (!store) { console.error('useArtifactData: this artifact has no data block (export const data = …)'); return }
    store.set(typeof next === 'function' ? (next as (previous: T) => T)(store.get() as T) : next)
  }, [store])
  return [value, setValue]
}

// --- HTML ------------------------------------------------------------------------

export type HtmlDataBlock = { present: false } | { present: true; check: DataCheck }

/** Read `<script type="application/json" id="artifact-data">` from a parsed document. */
export function readHtmlDataBlock(doc: Document): HtmlDataBlock {
  const script = doc.getElementById('artifact-data')
  if (!script || script.tagName !== 'SCRIPT') return { present: false }
  let parsed: unknown
  try { parsed = JSON.parse(script.textContent ?? '') }
  catch { return { present: true, check: { ok: false, message: DATA_INVALID_MESSAGE } } }
  return { present: true, check: checkDataBlock(parsed) }
}

export interface ArtifactDataApi { get(): unknown; set(value: unknown): boolean }
export function htmlDataApi(current: () => DataStore | null): ArtifactDataApi {
  return {
    get: () => { const store = current(); return store ? structuredCloneJson(store.get()) : null },
    set: value => {
      const store = current()
      if (!store) { console.error('artifactData.set ignored: this artifact has no data block'); return false }
      return store.set(value)
    },
  }
}
