// @vitest-environment jsdom
// useReloadOnce — a window that failed reloads once by itself before it asks the user
// Test Plan: window-loading-status §1
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReloadOnce } from './useReloadOnce'

interface Given { failure: string | null; working?: boolean; subject?: string }

const reload = vi.fn<() => Promise<void>>()

/** A window that loads: `show` says how it is now, as its next render would. */
async function open(first: Given) {
  const view = renderHook(({ failure, working = false, subject = 'v1' }: Given) => useReloadOnce({ failure, working, subject, reload }), { initialProps: first })
  /** Lets a reload that has ended reach the hook. */
  const settled = () => act(() => Promise.resolve())
  const show = async (next: Given) => { view.rerender(next); await settled() }
  await settled()
  return { now: () => view.result.current, show }
}

describe(useReloadOnce, () => {
  beforeEach(() => { reload.mockResolvedValue(undefined) })
  afterEach(() => { vi.useRealTimers() })

  // Requirement (draft): REQ-007: When a window fails, the app shall reload it once before it shows the failure, and shall show a second failure without reloading.
  it('T-U-003 hides the first failure while it reloads, and shows the second', async () => {
    let settle = () => {}
    reload.mockReturnValueOnce(new Promise(resolve => { settle = resolve }))
    const { now, show } = await open({ failure: 'lost' })
    expect(reload).toHaveBeenCalledExactlyOnceWith()
    expect(now()).toStrictEqual({ hidden: true, again: true })

    await act(async () => { settle() })
    await show({ failure: null })
    expect(now()).toStrictEqual({ hidden: false, again: true })

    await show({ failure: 'lost' })
    expect(now().hidden).toBe(false)
    expect(reload).toHaveBeenCalledExactlyOnceWith()
  })

  // Requirement (draft): REQ-007: When a window has worked for 60 seconds, the app shall reload it by itself again for a new failure, and not before.
  it('T-U-004 may reload again only once the window worked for a minute', async () => {
    vi.useFakeTimers()
    const { show } = await open({ failure: 'crash' })
    await show({ failure: null, working: true })
    await act(async () => { await vi.advanceTimersByTimeAsync(59_000) })
    await show({ failure: 'crash' })
    expect(reload).toHaveBeenCalledExactlyOnceWith()

    await show({ failure: null, working: true })
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    await show({ failure: 'crash' })
    expect(reload).toHaveBeenCalledTimes(2)
  })

  // Requirement (draft): REQ-007: When a window shows a new subject, the app shall reload it once by itself for that subject's first failure.
  it('T-U-005 gives a new subject a reload of its own', async () => {
    const { show } = await open({ failure: 'broken' })
    await show({ failure: null, subject: 'v2' })
    await show({ failure: 'broken', subject: 'v2' })
    expect(reload).toHaveBeenCalledTimes(2)
  })
})
