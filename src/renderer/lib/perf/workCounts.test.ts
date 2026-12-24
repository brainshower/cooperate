// A window's renders per component and updates per store, sent to main as 10-second totals while
// capture records (REQ-073 AC1). Nothing counts, no store is subscribed and no timer runs while it
// is off. Made-up component and store names.
// Test Plan: journal-improvements §3.1
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { create } from 'zustand'
import { COUNTED_NAMES, COUNTS_SEND_MS, countRender, countStoreUpdates, installWorkCounts, startWorkCounts, stopWorkCounts, type WindowCount } from './workCounts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { stopWorkCounts(); vi.useRealTimers() })

const sends = () => {
  const sent: Array<{ counts: WindowCount[]; heapMb?: number }> = []
  return { sent, send: (counts: WindowCount[], heapMb?: number) => { sent.push({ counts, ...(heapMb !== undefined ? { heapMb } : {}) }) } }
}

test('T-U-24.3.16 renders per component and updates per store are sent as 10-second totals, with the window\'s heap', () => {
  expect(COUNTS_SEND_MS).toBe(10_000)
  const store = create<{ n: number }>(() => ({ n: 0 }))
  countStoreUpdates('synthetic', store)
  const { sent, send } = sends()
  startWorkCounts(send, () => 123)
  for (let i = 0; i < 250; i++) countRender('SyntheticList')
  countRender('SyntheticRow')
  for (let i = 1; i <= 40; i++) store.setState({ n: i })
  store.setState(state => state) // no change: not an update
  vi.advanceTimersByTime(COUNTS_SEND_MS)
  expect(sent).toStrictEqual([{ counts: [{ what: 'render', name: 'SyntheticList', count: 250 }, { what: 'render', name: 'SyntheticRow', count: 1 }, { what: 'store', name: 'synthetic', count: 40 }], heapMb: 123 }])
  // An idle window sends only its heap.
  vi.advanceTimersByTime(COUNTS_SEND_MS)
  expect(sent[1]).toStrictEqual({ counts: [], heapMb: 123 })
})

test('T-U-24.3.16 with capture off nothing counts, no store is subscribed and no timer runs', () => {
  const store = create<{ n: number }>(() => ({ n: 0 }))
  const subscribe = vi.spyOn(store, 'subscribe')
  countStoreUpdates('syntheticOff', store)
  for (let i = 0; i < 10; i++) { countRender('SyntheticList'); store.setState({ n: i }) }
  expect(subscribe).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
  const { sent, send } = sends()
  startWorkCounts(send)
  expect(subscribe).toHaveBeenCalledTimes(1)
  stopWorkCounts()
  expect(vi.getTimerCount()).toBe(0)
  for (let i = 0; i < 10; i++) { countRender('SyntheticList'); store.setState({ n: 100 + i }) }
  startWorkCounts(send)
  vi.advanceTimersByTime(COUNTS_SEND_MS)
  expect(sent).toStrictEqual([{ counts: [] }])
})

test('T-U-24.3.16 the counters\' memory is fixed: names past the limit are counted together as other', () => {
  const { sent, send } = sends()
  startWorkCounts(send)
  for (let i = 0; i < COUNTED_NAMES * 3; i++) countRender(`SyntheticComponent${i}`)
  vi.advanceTimersByTime(COUNTS_SEND_MS)
  expect(COUNTED_NAMES).toBe(128)
  expect(sent[0].counts).toHaveLength(COUNTED_NAMES + 1)
  expect(sent[0].counts.at(-1)).toStrictEqual({ what: 'render', name: 'other', count: COUNTED_NAMES * 2 })
})

test('T-U-24.3.16 counting follows capture: on while it records, off when it stops', async () => {
  let status: ((value: string) => void) | undefined
  const sent: WindowCount[][] = []
  const stop = installWorkCounts({
    captureWorkCounts: counts => { sent.push(counts) },
    captureGet: async () => ({ status: 'recording' }),
    onCaptureStatusChanged: callback => { status = callback; return () => { status = undefined } },
  })
  await vi.advanceTimersByTimeAsync(0)
  countRender('SyntheticList')
  await vi.advanceTimersByTimeAsync(COUNTS_SEND_MS)
  expect(sent[0]).toStrictEqual([{ what: 'render', name: 'SyntheticList', count: 1 }])
  status?.('off')
  expect(vi.getTimerCount()).toBe(0)
  stop()
  expect(status).toBeUndefined()
})
