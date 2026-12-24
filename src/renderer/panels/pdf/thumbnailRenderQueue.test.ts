// PDF Thumbnails Test Plan §4.1.4 / §4.1.5 — the render queue and settle timer (Spec §6.1.4, §6.1.5).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSettleTimer, createThumbnailQueue, type RenderHandle } from './thumbnailRenderQueue'

type Job = { page: number; width: number; resolve: (v: string) => void; reject: (e: unknown) => void; cancelled: boolean }

function harness() {
  const jobs: Job[] = []
  const render = vi.fn((page: number, width: number): RenderHandle<string> => {
    let resolve!: (v: string) => void, reject!: (e: unknown) => void
    const promise = new Promise<string>((res, rej) => { resolve = res; reject = rej })
    const job: Job = { page, width, resolve, reject, cancelled: false }
    jobs.push(job)
    return { promise, cancel: () => { job.cancelled = true; reject(Object.assign(new Error('x'), { name: 'RenderingCancelledException' })) } }
  })
  return { jobs, render, queue: createThumbnailQueue(render) }
}
const flush = () => new Promise(r => setTimeout(r, 0))
const pages = (list: number[], width = 100) => list.map(page => ({ page, width }))

describe('thumbnailRenderQueue (REQ-004)', () => {
  it('T-U-005 renders only requested pages, at most four at once, centre first', async () => {
    const { jobs, render, queue } = harness()
    queue.want(pages([1, 2, 3, 4, 5, 6, 7, 8, 9]), 5)
    expect(render).toHaveBeenCalledTimes(4)
    expect(jobs.map(j => j.page)).toStrictEqual([5, 4, 6, 3])
    expect(queue.running).toBe(4)
    jobs[0].resolve('p5')
    await flush()
    expect(jobs.map(j => j.page)).toStrictEqual([5, 4, 6, 3, 7])
    expect(render.mock.calls.every(([p]) => p >= 1 && p <= 9)).toBe(true)
  })

  it('T-U-006 keeps a drawn page; a new width re-renders it; a new queue (document) starts empty', async () => {
    const { jobs, render, queue } = harness()
    queue.want(pages([1]), 1)
    jobs[0].resolve('one')
    await flush()
    expect(queue.get(1)).toStrictEqual({ status: 'drawn', width: 100, result: 'one' })
    queue.want(pages([1]), 1)
    expect(render).toHaveBeenCalledTimes(1)
    queue.want(pages([1], 140), 1)
    expect(render).toHaveBeenCalledTimes(2)
    // Until the new size lands, the old bitmap stays (it is scaled by CSS).
    expect(queue.get(1)).toMatchObject({ status: 'drawn', width: 100 })
    const fresh = createThumbnailQueue(render)
    expect(fresh.get(1)).toBeUndefined()
  })

  it('T-U-007 dispose cancels in-flight work; a cancellation is not a failure; a rejection fails only its page', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const { jobs, queue } = harness()
      queue.want(pages([1, 2, 3]), 2)
      jobs.find(j => j.page === 1)!.reject(new Error('bad page'))
      await flush()
      expect(queue.get(1)).toStrictEqual({ status: 'failed', width: 100 })
      expect(queue.get(2)).toBeUndefined()
      // A size change mid-render cancels that render.
      queue.want(pages([2], 180), 2)
      expect(jobs.find(j => j.page === 2 && j.width === 100)!.cancelled).toBe(true)
      queue.dispose()
      expect(jobs.filter(j => j.page !== 1).every(j => j.cancelled)).toBe(true)
      expect(queue.running).toBe(0)
      await flush()
      expect(queue.get(2)).toBeUndefined()
      expect(queue.get(3)).toBeUndefined()
      queue.want(pages([4]), 4)
      expect(jobs.some(j => j.page === 4)).toBe(false)
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})

describe('createSettleTimer (REQ-005)', () => {
  afterEach(() => { vi.useRealTimers() })
  it('T-U-008 fires once, 150 ms after the last change, and never during', () => {
    vi.useFakeTimers()
    const fn = vi.fn()
    const timer = createSettleTimer(fn, 150)
    for (let i = 0; i < 5; i++) { timer.poke(); vi.advanceTimersByTime(100) }
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(50)
    expect(fn).toHaveBeenCalledTimes(1)
    timer.poke(); timer.cancel(); vi.advanceTimersByTime(500)
    expect(fn).toHaveBeenCalledTimes(1)
  })
})
