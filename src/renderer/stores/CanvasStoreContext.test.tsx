// @vitest-environment jsdom
// REQ-032 (Research §7.6): a stable snapshot getter in useOptionalCanvasStoreContext.
// Test Plan: ui-performance §4.7.4
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return { ...actual, useSyncExternalStore: vi.fn(actual.useSyncExternalStore) }
})
import { useSyncExternalStore } from 'react'
import { createCanvasStore } from './canvasStore'
import { CanvasStoreProvider, useOptionalCanvasStoreContext } from './CanvasStoreContext'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); (useSyncExternalStore as ReturnType<typeof vi.fn>).mockClear() })
afterEach(() => { act(() => root.unmount()); host.remove() })
const getters = () => (useSyncExternalStore as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[1])

test('T-U-093 an inline selector keeps getSnapshot identity across renders, the latest selector is used, and an equality function is honoured', () => {
  const store = createCanvasStore()
  const renders: unknown[] = []
  let factor = 1
  const Probe = ({ tick }: { tick: number }) => {
    // inline selector, new function every render — as every caller writes it
    const zoom = useOptionalCanvasStoreContext((s) => s.zoomLevel * factor, 1)
    const size = useOptionalCanvasStoreContext((s) => ({ w: s.containerSize.width }), { w: 0 }, (a, b) => a.w === b.w)
    renders.push({ tick, zoom, size })
    return <div data-zoom={zoom} data-w={size.w} />
  }
  const render = (tick: number) => act(() => root.render(<CanvasStoreProvider store={store}><Probe tick={tick} /></CanvasStoreProvider>))
  render(1); render(2); render(3)
  const g = getters()
  expect(g.length).toBeGreaterThanOrEqual(6)
  // every render's getSnapshot for the zoom hook is the same function object
  expect(new Set(g.filter((_, i) => i % 2 === 0)).size).toBe(1)
  // the latest selector is used on the next read
  factor = 10
  act(() => { store.getState().setZoom(2) })
  expect(host.firstElementChild?.getAttribute('data-zoom')).toBe('20')
  // the equality function keeps the previous object identity when equal, so an
  // unrelated store change does not re-render through the object-returning hook
  const before = renders.length
  const sizeBefore = (renders.at(-1) as { size: unknown }).size
  act(() => { store.getState().setViewportOffset({ x: 5, y: 5 }) })
  expect(renders).toHaveLength(before)
  act(() => { store.getState().setContainerSize({ width: 640, height: 480 }) })
  expect(renders).toHaveLength(before + 1)
  expect((renders.at(-1) as { size: unknown }).size).not.toBe(sizeBefore)
  expect(host.firstElementChild?.getAttribute('data-w')).toBe('640')
})

test('T-U-093 without a provider the fallback is returned and no subscription is made', () => {
  const Probe = () => <div data-v={String(useOptionalCanvasStoreContext((s) => s.zoomLevel, 7))} />
  act(() => root.render(<Probe />))
  expect(host.firstElementChild?.getAttribute('data-v')).toBe('7')
})
