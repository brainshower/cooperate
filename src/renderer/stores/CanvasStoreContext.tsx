// =============================================================================
// Canvas Store Context — provides a canvas store instance via React context.
// Allows multiple canvas stores to coexist (e.g., dock zones, panel windows).
// =============================================================================

import { createContext, useCallback, useContext, useRef, useSyncExternalStore } from 'react'
import { useStoreWithEqualityFn } from 'zustand/traditional'
import type { StoreApi } from 'zustand'
import type { CanvasStore } from './canvasStore'
export { shallow } from 'zustand/shallow'

const CanvasStoreContext = createContext<StoreApi<CanvasStore> | null>(null)

export function CanvasStoreProvider({ store, children }: {
  /** Null: no canvas here (a tabs-only workspace); canvas hooks see none. */
  store: StoreApi<CanvasStore> | null
  children: React.ReactNode
}) {
  return (
    <CanvasStoreContext.Provider value={store}>
      {children}
    </CanvasStoreContext.Provider>
  )
}

/** Returns the StoreApi for use in event handlers / callbacks (.getState()) */
export function useCanvasStoreApi(): StoreApi<CanvasStore> {
  const store = useContext(CanvasStoreContext)
  if (!store) throw new Error('CanvasStoreProvider is required')
  return store
}

export function useOptionalCanvasStoreApi(): StoreApi<CanvasStore> | null {
  return useContext(CanvasStoreContext)
}

/** Like useCanvasStoreContext, but tolerates no provider (returns `fallback`).
 *  REQ-032 (Research §7.6): callers pass inline selectors, so `getSnapshot` was
 *  a new function every render and useSyncExternalStore re-read the store on
 *  every commit. The latest selector and equality function live in refs, the
 *  snapshot getter's identity is stable while `store` and `fallback` are, and
 *  an optional equality function returns the previous value when equal. */
export function useOptionalCanvasStoreContext<T>(
  selector: (state: CanvasStore) => T,
  fallback: T,
  equalityFn?: (a: T, b: T) => boolean,
): T {
  const store = useContext(CanvasStoreContext)
  const selectorRef = useRef(selector)
  selectorRef.current = selector
  const equalityRef = useRef(equalityFn)
  equalityRef.current = equalityFn
  const lastRef = useRef<{ has: boolean; value: T }>({ has: false, value: fallback })
  const subscribe = useCallback(
    (onStoreChange: () => void) => store?.subscribe(onStoreChange) ?? (() => {}),
    [store],
  )
  const getSnapshot = useCallback(() => {
    const next = store ? selectorRef.current(store.getState()) : fallback
    const eq = equalityRef.current
    const last = lastRef.current
    if (last.has && (Object.is(last.value, next) || (eq && eq(last.value, next)))) return last.value
    lastRef.current = { has: true, value: next }
    return next
  }, [store, fallback])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** Reactive selector hook — reads from the context-provided canvas store */
export function useCanvasStoreContext<T>(
  selector: (s: CanvasStore) => T,
  equalityFn?: (a: T, b: T) => boolean,
): T {
  const store = useContext(CanvasStoreContext)
  if (!store) throw new Error('CanvasStoreProvider is required')
  return useStoreWithEqualityFn(store, selector, equalityFn)
}
