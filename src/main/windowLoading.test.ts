import { afterEach, beforeEach, expect, vi, test } from 'vitest'

vi.mock('electron', () => ({ app: { on: vi.fn() }, BrowserWindow: {}, ipcMain: { on: vi.fn() } }))
import { createWindowLoading, type LoadingWindow } from './windowLoading'

function page(id: number) {
  const listeners: Record<string, () => void> = {}
  const told: string[] = []
  let gone = false
  const window: LoadingWindow = { id, on: (event, listener) => { listeners[event] = listener }, isDestroyed: () => gone, send: (_channel, state) => { told.push(state) } }
  return { window, told, emit: (event: string) => { if (event === 'destroyed') gone = true; listeners[event]?.() } }
}
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

test('tells each window what the others are doing, never itself, and only when that changes', () => {
  const loading = createWindowLoading(), a = page(1), b = page(2), c = page(3)
  for (const { window } of [a, b, c]) loading.report(window, 'quiet')
  loading.report(a.window, 'loading'); loading.report(b.window, 'working'); loading.report(b.window, 'loading'); loading.report(a.window, 'quiet')
  expect(a.told).toStrictEqual(['working', 'loading'])
  expect(b.told).toStrictEqual(['loading', 'quiet'])
  expect(c.told).toStrictEqual(['loading'])
})

test('a window that closes or dies no longer holds the others', () => {
  const loading = createWindowLoading(), a = page(1), b = page(2), c = page(3)
  for (const { window } of [a, b, c]) loading.report(window, 'quiet')
  loading.report(b.window, 'loading'); b.emit('destroyed')
  loading.report(c.window, 'loading'); c.emit('render-process-gone')
  expect(a.told).toStrictEqual(['loading', 'quiet', 'loading', 'quiet'])
})

test('a window that is opening counts as loading until it says otherwise, or for a while', () => {
  const loading = createWindowLoading(), a = page(1), b = page(2), c = page(3)
  loading.report(a.window, 'quiet')
  loading.opening(b.window); loading.report(b.window, 'quiet')
  loading.opening(c.window); vi.advanceTimersByTime(10_000)
  expect(a.told).toStrictEqual(['loading', 'quiet', 'loading', 'quiet'])
})

test('input in a page counts as use, in every window, until it stops; moving the pointer does not', () => {
  const loading = createWindowLoading(), a = page(1)
  loading.report(a.window, 'quiet')
  loading.pageInput('mouseMove'); expect(a.told).toStrictEqual([])
  loading.pageInput('keyDown'); vi.advanceTimersByTime(1_000); loading.pageInput('mouseWheel'); vi.advanceTimersByTime(1_000)
  expect(a.told).toStrictEqual(['working'])
  vi.advanceTimersByTime(500); expect(a.told).toStrictEqual(['working', 'quiet'])
})
