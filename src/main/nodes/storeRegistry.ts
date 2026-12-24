import { badArgs } from './errors'
import type { AppKey } from '../../shared/i18n'

const ALREADY_REGISTERED: Record<'board' | 'map', AppKey> = { board: 'boards:errors.board.alreadyRegistered', map: 'boards:errors.map.alreadyRegistered' }

interface RegisteredStore { folder: string; close(): Promise<void>; subscribe(listener: () => void): () => void }
/** Tool policy supplies identity, persistence and snapshot publication. */
export async function registerStore<T extends RegisteredStore>(stores: Map<string, T>, folder: string, options: {
  kind: 'board' | 'map'; open: () => Promise<T>; identify: (store: T) => string
  attached: (store: T) => void; changed: (store: T) => void
}): Promise<T> {
  for (const store of stores.values()) if (store.folder === folder) return store
  const store = await options.open(); const id = options.identify(store); const existing = stores.get(id)
  if (existing) { await store.close(); badArgs({ key: ALREADY_REGISTERED[options.kind], params: { id, folder: existing.folder } }) }
  stores.set(id, store); options.attached(store)
  store.subscribe(() => options.changed(store))
  return store
}
export async function detachStore<T extends RegisteredStore>(stores: Map<string, T>, id: string, detached: () => void = () => {}) {
  const store = stores.get(id)
  if (store) { await store.close(); stores.delete(id); detached() }
}
export async function closeStores<T extends RegisteredStore>(stores: Map<string, T>) {
  await Promise.all([...stores.values()].map(store => store.close())); stores.clear()
}
