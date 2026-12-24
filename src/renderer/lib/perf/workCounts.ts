// A window's renders per component and updates per state store, for storms of repeated work
// (REQ-073 AC1). While capture records, `useRenderCount` (perfClient.ts) and the stores registered
// with `countStoreUpdates` count into fixed tables, and every 10 seconds the totals go to main in
// one packet with the window's JavaScript heap (REQ-074); main applies the limits.
//
// With capture off nothing counts (one boolean), no store is subscribed and no timer runs. The
// tables are fixed: at most COUNTED_NAMES names per kind, the rest counted together as `other`.

/** How often the totals are sent. */
export const COUNTS_SEND_MS = 10_000
/** The most names counted per kind; more are counted together as `other`. */
export const COUNTED_NAMES = 128
const OTHER = 'other'
const MB = 1024 * 1024

export interface WindowCount { what: 'render' | 'store'; name: string; count: number }
export interface CountedStore { subscribe(listener: () => void): () => void }
export interface WorkCountsApi {
  captureWorkCounts?: (counts: WindowCount[], heapMb?: number) => void
  captureGet?: () => Promise<{ status: string } | null>
  onCaptureStatusChanged?: (callback: (status: string) => void) => () => void
}

class Table {
  readonly slots = new Map<string, number>()
  readonly names: string[] = []
  readonly counts = new Uint32Array(COUNTED_NAMES + 1)
  slot(name: string): number {
    let slot = this.slots.get(name)
    if (slot !== undefined) return slot
    if (this.names.length < COUNTED_NAMES) { slot = this.names.length; this.names.push(name); this.slots.set(name, slot) }
    else { slot = COUNTED_NAMES; this.names[COUNTED_NAMES] = OTHER }
    return slot
  }
  take(what: WindowCount['what']): WindowCount[] {
    const counts: WindowCount[] = []
    for (let slot = 0; slot < this.names.length; slot++) if (this.counts[slot]) counts.push({ what, name: this.names[slot], count: this.counts[slot] })
    this.counts.fill(0)
    return counts
  }
  reset(): void { this.slots.clear(); this.names.length = 0; this.counts.fill(0) }
}

const renders = new Table()
const updates = new Table()
/** The stores counted, by name; held weakly so a closed canvas's store can go. */
const stores: Array<{ name: string; store: WeakRef<CountedStore>; unsubscribe?: () => void }> = []
let counting = false
let timer: ReturnType<typeof setInterval> | undefined

/** One render of the named component (useRenderCount). */
export function countRender(name: string): void {
  if (counting) renders.counts[renders.slot(name)]++
}

function subscribe(entry: typeof stores[number]): void {
  const store = entry.store.deref()
  if (!store) return
  const slot = updates.slot(entry.name)
  entry.unsubscribe = store.subscribe(() => { if (counting) updates.counts[slot]++ })
}

/** Counts a store's updates while capture records; a store made per canvas or window counts under
 *  its kind's name. */
export function countStoreUpdates(name: string, store: CountedStore): void {
  for (let i = stores.length - 1; i >= 0; i--) if (!stores[i].store.deref()) stores.splice(i, 1)
  const entry = { name, store: new WeakRef(store) }
  stores.push(entry)
  if (counting) subscribe(entry)
}

/** This window's JavaScript heap in MB, where Chromium reports it. */
function windowHeapMb(): number | undefined {
  const memory = (globalThis.performance as { memory?: { usedJSHeapSize?: number } } | undefined)?.memory
  return typeof memory?.usedJSHeapSize === 'number' ? Math.round(memory.usedJSHeapSize / MB) : undefined
}

export function startWorkCounts(send: (counts: WindowCount[], heapMb?: number) => void, heapMb: () => number | undefined = windowHeapMb): void {
  if (counting) return
  counting = true
  for (const entry of stores) subscribe(entry)
  timer = setInterval(() => {
    const counts = [...renders.take('render'), ...updates.take('store')]
    try { send(counts, heapMb()) } catch { /* the window keeps running whatever main does */ }
  }, COUNTS_SEND_MS)
}

export function stopWorkCounts(): void {
  counting = false
  if (timer) clearInterval(timer)
  timer = undefined
  for (const entry of stores) { entry.unsubscribe?.(); entry.unsubscribe = undefined }
  renders.reset(); updates.reset()
}

/** Counts this window's work while capture records; the returned function stops it. */
export function installWorkCounts(api: WorkCountsApi | undefined): () => void {
  const send = api?.captureWorkCounts
  if (!send) return () => {}
  let told = false
  const follow = (status: string) => { if (status === 'off') stopWorkCounts(); else startWorkCounts(send) }
  const unsubscribe = api.onCaptureStatusChanged?.(status => { told = true; follow(status) })
  void api.captureGet?.().then(view => { if (!told && view) follow(view.status) }).catch(() => {})
  return () => { unsubscribe?.(); stopWorkCounts() }
}

/** A store made per canvas, window or panel, counted under its kind's name; handed back as it is. */
export function countedStore<T extends CountedStore>(name: string, store: T): T {
  countStoreUpdates(name, store)
  return store
}
