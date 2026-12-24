// PDF Thumbnails REQ-004: the thumbnail render queue. Pure logic over an
// injected `render(page, width)`: at most four renders at once, pages nearest
// the visible centre first, a cache keyed by page and width, per-page failure
// and cancellation that is never reported as a failure (INV-04).

export interface RenderHandle<T> {
  promise: Promise<T>
  cancel: () => void
}

export type RenderFn<T> = (page: number, width: number) => RenderHandle<T>

export interface Wanted { page: number; width: number }

export type ThumbnailEntry<T> =
  | { status: 'drawn'; width: number; result: T }
  | { status: 'failed'; width: number }

export interface ThumbnailQueue<T> {
  /** The pages near view, each at the width it should be drawn. Replaces the last list. */
  want: (pages: Wanted[], centre: number) => void
  /** What a page has: its last drawn result (maybe at an older width), or its failure. */
  get: (page: number) => ThumbnailEntry<T> | undefined
  /** Called with the page whenever its entry changes. */
  subscribe: (page: number, listener: () => void) => () => void
  /** Cancel every pending and running render (the strip hid, the panel unmounted). */
  dispose: () => void
  /** How many renders are running, for tests. */
  readonly running: number
  /** Nothing running and nothing waiting. */
  readonly idle: boolean
  /** Called whenever `idle` may have changed. */
  subscribeIdle: (listener: () => void) => () => void
}

export const THUMBNAIL_CONCURRENCY = 4

/** pdf.js reports a cancelled render as a rejection with this name. It is never a failure. */
export function isRenderCancellation(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: unknown }).name === 'RenderingCancelledException'
}

export function createThumbnailQueue<T>(render: RenderFn<T>, concurrency = THUMBNAIL_CONCURRENCY): ThumbnailQueue<T> {
  const entries = new Map<number, ThumbnailEntry<T>>()
  const running = new Map<number, { width: number; cancel: () => void }>()
  const listeners = new Map<number, Set<() => void>>()
  let pending: Wanted[] = []
  let disposed = false
  const idleListeners = new Set<() => void>()

  const notify = (page: number) => listeners.get(page)?.forEach(listener => listener())
  const notifyIdle = () => idleListeners.forEach(listener => listener())
  const needs = (w: Wanted) => {
    const entry = entries.get(w.page)
    return !entry || entry.width !== w.width
  }

  const pump = () => {
    while (!disposed && running.size < concurrency && pending.length) {
      const next = pending.shift()!
      if (running.has(next.page) || !needs(next)) continue
      let handle: RenderHandle<T>
      try {
        handle = render(next.page, next.width)
      } catch {
        entries.set(next.page, { status: 'failed', width: next.width })
        notify(next.page)
        continue
      }
      const job = { width: next.width, cancel: handle.cancel }
      running.set(next.page, job)
      handle.promise.then(result => {
        if (running.get(next.page) !== job) return
        running.delete(next.page)
        entries.set(next.page, { status: 'drawn', width: next.width, result })
        notify(next.page)
        pump()
      }, err => {
        if (running.get(next.page) !== job) return
        running.delete(next.page)
        // A cancellation we didn't ask for (pdf.js tore the task down) is not a failure either.
        if (!isRenderCancellation(err)) {
          entries.set(next.page, { status: 'failed', width: next.width })
          notify(next.page)
        }
        pump()
      })
    }
    notifyIdle()
  }

  return {
    want(pages, centre) {
      if (disposed) return
      // REQ-004 AC6: a page whose size changed before its render finished is cancelled.
      for (const w of pages) {
        const job = running.get(w.page)
        if (job && job.width !== w.width) { running.delete(w.page); job.cancel() }
      }
      pending = pages.filter(needs).sort((a, b) => Math.abs(a.page - centre) - Math.abs(b.page - centre) || a.page - b.page)
      pump()
    },
    get: page => entries.get(page),
    subscribe(page, listener) {
      let set = listeners.get(page)
      if (!set) listeners.set(page, set = new Set())
      set.add(listener)
      return () => { set!.delete(listener) }
    },
    dispose() {
      disposed = true
      pending = []
      for (const job of running.values()) job.cancel()
      running.clear()
      notifyIdle()
    },
    get running() { return running.size },
    get idle() { return running.size === 0 && pending.length === 0 },
    subscribeIdle(listener) {
      idleListeners.add(listener)
      return () => { idleListeners.delete(listener) }
    },
  }
}

/** REQ-005 AC5: run `fn` once the value has been still for `ms`. */
export function createSettleTimer(fn: () => void, ms = 150): { poke: () => void; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null
  return {
    poke() {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { timer = null; fn() }, ms)
    },
    cancel() {
      if (timer) clearTimeout(timer)
      timer = null
    },
  }
}
