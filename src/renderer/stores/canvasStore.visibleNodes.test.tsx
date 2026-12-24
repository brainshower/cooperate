// @vitest-environment jsdom
// REQ-019 (UF-1): viewport-cull publication waits for a zoom to settle.
// T-U-052…T-U-056 render the hook, so they live in a .tsx (jsdom) file beside
// canvasStore.test.ts, which keeps the pure selector tests (T-U-057).
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCanvasStore, useVisibleNodeIds } from './canvasStore'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('useVisibleNodeIds zoom settling', () => {
  let host: HTMLDivElement, root: Root
  const renders: string[][] = []
  beforeEach(() => { vi.useFakeTimers(); renders.length = 0; host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })
  const ids = () => host.firstElementChild?.getAttribute('data-ids')
  function world() {
    const store = createCanvasStore()
    store.getState().setContainerSize({ width: 800, height: 600 })
    const near = store.getState().addNode('near', 'editor', { x: 100, y: 100 }, { width: 100, height: 100 })
    const far = store.getState().addNode('far', 'editor', { x: 2500, y: 100 }, { width: 100, height: 100 })
    return { store, near, far }
  }
  const mount = (store: ReturnType<typeof createCanvasStore>, keep: ReadonlySet<string> = new Set()) => {
    const Probe = ({ keep }: { keep: ReadonlySet<string> }) => { const v = useVisibleNodeIds(store, keep); renders.push(v); return <div data-ids={v.join(',')} /> }
    act(() => root.render(<Probe keep={keep} />))
    return (k: ReadonlySet<string>) => act(() => root.render(<Probe keep={k} />))
  }

  it('T-U-052 zoom-only changes publish nothing until 120ms after the last one, then the state at that moment', () => {
    const { store, near, far } = world(); mount(store)
    expect(ids()).toBe(near)
    act(() => store.getState().setZoom(0.5)); act(() => store.getState().setZoom(0.25))
    expect(ids()).toBe(near)
    act(() => vi.advanceTimersByTime(119)); expect(ids()).toBe(near)
    act(() => vi.advanceTimersByTime(1)); expect(ids()).toBe(`${near},${far}`)
  })

  it('T-U-053 an offset-only or structural change publishes synchronously and cancels a pending zoom settle', () => {
    const { store, near, far } = world(); mount(store)
    act(() => store.getState().setZoom(0.25)); expect(ids()).toBe(near)
    act(() => store.getState().setViewportOffset({ x: -1, y: 0 }))
    expect(ids()).toBe(`${near},${far}`) // synchronous, at zoom 0.25
    act(() => store.getState().setZoom(1)); act(() => store.getState().setViewportOffset({ x: 0, y: 0 }))
    expect(ids()).toBe(near)
    act(() => store.getState().setZoom(0.25))
    let third = ''
    act(() => { third = store.getState().addNode('third', 'editor', { x: 200, y: 100 }, { width: 100, height: 100 }) })
    expect(ids()).toBe(`${near},${far},${third}`) // the structural publish used the live zoom
    const before = renders.length
    act(() => vi.advanceTimersByTime(200))
    expect(renders).toHaveLength(before) // the cancelled settle never fired
  })

  it('T-U-054 a keep-mounted set identity change recomputes and publishes immediately', () => {
    const { store, near, far } = world()
    const rerender = mount(store)
    expect(ids()).toBe(near)
    rerender(new Set(['far']))
    expect(ids()).toBe(`${near},${far}`)
  })

  it('T-U-055 a publish equal to the current array keeps the returned identity', () => {
    const { store } = world(); mount(store)
    const first = renders.at(-1)
    act(() => store.getState().setViewportOffset({ x: -1, y: -1 }))
    act(() => vi.advanceTimersByTime(200))
    expect(renders.at(-1)).toBe(first)
  })

  it('T-U-056 a pending settle timer is cleared on unmount', () => {
    const { store } = world(); mount(store)
    const clear = vi.spyOn(globalThis, 'clearTimeout')
    act(() => store.getState().setZoom(0.25))
    act(() => root.unmount())
    expect(clear).toHaveBeenCalled()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    act(() => vi.advanceTimersByTime(200))
    expect(errors).not.toHaveBeenCalled()
    root = createRoot(host) // afterEach unmounts a live root
  })
})
