import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { waitForPageLoad, type LoadingContents } from './pageLoadWait'
import { PAGE_LOAD_WAIT_MS } from '../../shared/browserPageSearch'

function fakePage(loading: boolean) {
  const listeners = new Set<() => void>()
  const page = {
    loading,
    destroyed: false,
    isLoading: () => page.loading,
    isDestroyed: () => page.destroyed,
    on: (_event: 'did-stop-loading', listener: () => void) => { listeners.add(listener) },
    removeListener: (_event: 'did-stop-loading', listener: () => void) => { listeners.delete(listener) },
    stop() { page.loading = false; for (const listener of [...listeners]) listener() },
    listeners,
  }
  return page satisfies LoadingContents & Record<string, unknown>
}

describe('browser tools wait for a page still loading (24c)', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const clock = () => Date.now()

  it('a page already loaded answers at once', async () => {
    await expect(waitForPageLoad(fakePage(false), PAGE_LOAD_WAIT_MS, clock)).resolves.toStrictEqual({ loaded: true, waitedMs: 0 })
  })

  it('a page that finishes loading within the limit answers when it stops', async () => {
    const page = fakePage(true)
    const waited = waitForPageLoad(page, PAGE_LOAD_WAIT_MS, clock)
    await vi.advanceTimersByTimeAsync(1_500)
    page.stop()
    await expect(waited).resolves.toStrictEqual({ loaded: true, waitedMs: 1_500 })
    expect(page.listeners.size).toBe(0)
  })

  it('a page that never loads is reported not loaded once the limit has passed, not before', async () => {
    const page = fakePage(true)
    let answer: unknown
    void waitForPageLoad(page, PAGE_LOAD_WAIT_MS, clock).then(result => { answer = result })
    await vi.advanceTimersByTimeAsync(PAGE_LOAD_WAIT_MS - 1)
    expect(answer).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(answer).toStrictEqual({ loaded: false, waitedMs: PAGE_LOAD_WAIT_MS })
    expect(page.listeners.size).toBe(0)
  })

  it('a page closed while waiting is not loaded', async () => {
    const page = fakePage(true)
    const waited = waitForPageLoad(page, PAGE_LOAD_WAIT_MS, clock)
    page.destroyed = true
    await vi.advanceTimersByTimeAsync(200)
    await expect(waited).resolves.toStrictEqual({ loaded: false, waitedMs: 200 })
  })
})
