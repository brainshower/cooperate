import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, vi, test } from 'vitest'
import PerfHud from './PerfHud'

vi.mock(import('../lib/perf/perfClient'), () => ({
  PERF_ENABLED: true,
  getRenderCounts: () => new Map(),
  getLongTasks: () => ({ count: 0, maxMs: 0 }),
  getFps: () => 60,
  getTerritoryBackend: () => 'none',
  resetPerfWindow: vi.fn(),
}))

let root: Root | undefined
afterEach(() => {
  if (root) act(() => root!.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('keeps visible measurement windows free of HUD pixels and polling until toggled', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const snapshot = vi.fn().mockResolvedValue(undefined)
  const original = window.electronAPI
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { isPerfVisible: true, perfGetSnapshot: snapshot } })
  const host = document.createElement('div')
  root = createRoot(host)
  try {
    act(() => root!.render(<PerfHud />))
    expect(host.innerHTML).toBe('')
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(snapshot).not.toHaveBeenCalled()
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', metaKey: true, altKey: true })) })
    expect(host.textContent).toContain('CATE PERF')
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(snapshot).toHaveBeenCalledExactlyOnceWith()
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', ctrlKey: true, altKey: true })) })
    expect(host.innerHTML).toBe('')
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(snapshot).toHaveBeenCalledExactlyOnceWith()
  } finally {
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: original })
  }
})
