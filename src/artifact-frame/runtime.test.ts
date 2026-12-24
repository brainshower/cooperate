// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DATA_INVALID_MESSAGE, DATA_TOO_LARGE_MESSAGE, checkDataBlock, createDataStore, htmlDataApi, readHtmlDataBlock,
  setActiveDataStore, useArtifactData,
} from './runtime'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => { vi.useRealTimers(); setActiveDataStore(null) })

describe('artifact data block', () => {
  it('T-U-036 useArtifactData starts from the declared data and its setter updates and reports, throttled to 250 ms', async () => {
    vi.useFakeTimers()
    const report = vi.fn()
    const store = createDataStore({ tasks: [{ done: false }, { done: false }] }, report)
    setActiveDataStore(store)
    let set: ((next: unknown) => void) | null = null
    function Probe() {
      const [data, setData] = useArtifactData<{ tasks: Array<{ done: boolean }> }>()
      set = setData as never
      return createElement('span', null, data.tasks.filter(t => t.done).length)
    }
    const host = document.createElement('div')
    const root = createRoot(host)
    await act(async () => { root.render(createElement(Probe)) })
    expect(host.textContent).toBe('0')
    await act(async () => { set!((d: { tasks: Array<{ done: boolean }> }) => ({ tasks: [{ done: true }, d.tasks[1]] })) })
    await act(async () => { set!({ tasks: [{ done: true }, { done: true }] }) })
    expect(host.textContent).toBe('2')
    expect(report).not.toHaveBeenCalled()
    vi.advanceTimersByTime(249)
    expect(report).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(report).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenLastCalledWith({ tasks: [{ done: true }, { done: true }] })
    act(() => root.unmount())
  })

  it('T-U-036 reset goes back to the baseline without reporting', () => {
    vi.useFakeTimers()
    const report = vi.fn()
    const store = createDataStore({ a: 1 }, report)
    store.set({ a: 2 })
    store.reset({ a: 1 })
    vi.advanceTimersByTime(1000)
    expect(report).not.toHaveBeenCalled()
    expect(store.get()).toStrictEqual({ a: 1 })
  })

  it('T-U-037 HTML artifacts read and replace data through window.artifactData', () => {
    vi.useFakeTimers()
    const doc = new DOMParser().parseFromString('<html><body><script type="application/json" id="artifact-data">{"items":[1,2]}</script></body></html>', 'text/html')
    const block = readHtmlDataBlock(doc)
    expect(block).toStrictEqual({ present: true, check: { ok: true, value: { items: [1, 2] } } })
    const report = vi.fn()
    const store = createDataStore(block.present && block.check.ok ? block.check.value : null, report)
    const api = htmlDataApi(() => store)
    const copy = api.get() as { items: number[] }
    copy.items.push(99)
    expect(api.get()).toStrictEqual({ items: [1, 2] })
    expect(api.set({ items: [3] })).toBe(true)
    expect(api.get()).toStrictEqual({ items: [3] })
    vi.advanceTimersByTime(250)
    expect(report).toHaveBeenCalledWith({ items: [3] })
  })

  it('T-U-038 a data block that is not JSON-compatible is refused with the broken-state message', () => {
    const cycle: Record<string, unknown> = {}; cycle.self = cycle
    for (const value of [{ f: () => 1 }, { u: undefined }, cycle, { n: NaN }, new Date(), { big: BigInt(1) }]) {
      expect(checkDataBlock(value)).toStrictEqual({ ok: false, message: DATA_INVALID_MESSAGE })
    }
    const doc = new DOMParser().parseFromString('<script type="application/json" id="artifact-data">{not json}</script>', 'text/html')
    expect(readHtmlDataBlock(doc)).toStrictEqual({ present: true, check: { ok: false, message: DATA_INVALID_MESSAGE } })
    expect(DATA_INVALID_MESSAGE).toBe("The artifact's data block isn't valid JSON")
  })

  it('T-U-038 a data block over 1 MB is too large', () => {
    const result = checkDataBlock({ text: 'x'.repeat(1024 * 1024 + 1) })
    expect(result).toStrictEqual({ ok: false, message: DATA_TOO_LARGE_MESSAGE })
    expect(DATA_TOO_LARGE_MESSAGE).toMatch(/data block too large/i)
  })

  it('T-U-038 a non-JSON value passed to the setter is ignored with a console error', () => {
    vi.useFakeTimers()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const report = vi.fn()
    const store = createDataStore({ a: 1 }, report)
    expect(store.set({ a: () => 2 })).toBe(false)
    expect(store.get()).toStrictEqual({ a: 1 })
    vi.advanceTimersByTime(1000)
    expect(report).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalled()
  })

  it('T-U-038 with no data block nothing is ever reported', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const doc = new DOMParser().parseFromString('<p>plain</p>', 'text/html')
    expect(readHtmlDataBlock(doc)).toStrictEqual({ present: false })
    const api = htmlDataApi(() => null)
    expect(api.get()).toBeNull()
    expect(api.set({ a: 1 })).toBe(false)
    expect(error).toHaveBeenCalled()
  })
})
