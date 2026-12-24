import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import { useBoardAutoScroll } from './useBoardAutoScroll'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
test('T-M-5.1.03 keeps edge dragging scrolling inside the panel and stops on drop/unmount', () => {
  let tick: FrameRequestCallback | undefined
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { tick = callback; return 1 }))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host)
  function Well() { return <div {...useBoardAutoScroll(true)} /> }
  try {
    act(() => root.render(<Well />)); const well = host.firstElementChild as HTMLElement
    vi.spyOn(well, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 100, left: 0, right: 200 } as DOMRect)
    const over = new MouseEvent('dragover', { bubbles: true, clientX: 100, clientY: 95 }); act(() => well.dispatchEvent(over))
    act(() => tick?.(0)); expect(well.scrollTop).toBe(8); expect(well.scrollLeft).toBe(0)
    act(() => tick?.(16)); expect(well.scrollTop).toBe(16)
    act(() => well.dispatchEvent(new MouseEvent('dragover', { bubbles: true, clientX: 100, clientY: 50 })))
    act(() => tick?.(32)); expect(well.scrollTop).toBe(16)
    act(() => well.dispatchEvent(new Event('drop', { bubbles: true }))); expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
  } finally { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks() }
})
test.each(['disable', 'unmount'] as const)('T-M-5.1.03 cancels active scrolling on %s and invalidates a queued callback', transition => {
  let tick: FrameRequestCallback | undefined
  const request = vi.fn((callback: FrameRequestCallback) => { tick = callback; return 7 })
  const cancel = vi.fn()
  vi.stubGlobal('requestAnimationFrame', request)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host)
  let mounted = true
  function Well({ enabled }: { enabled: boolean }) { return <div {...useBoardAutoScroll(enabled)} /> }
  try {
    act(() => root.render(<Well enabled />))
    const well = host.firstElementChild as HTMLElement
    vi.spyOn(well, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 100, left: 0, right: 200 } as DOMRect)
    act(() => well.dispatchEvent(new MouseEvent('dragover', { bubbles: true, clientX: 100, clientY: 95 })))
    act(() => tick?.(0)); expect(well.scrollTop).toBe(8)
    const queued = tick; request.mockClear()
    if (transition === 'disable') act(() => root.render(<Well enabled={false} />))
    else { act(() => root.unmount()); mounted = false }
    expect(cancel).toHaveBeenCalledExactlyOnceWith(7)
    act(() => queued?.(16)); expect(well.scrollTop).toBe(8); expect(request).not.toHaveBeenCalled()
    if (transition === 'disable') {
      act(() => well.dispatchEvent(new MouseEvent('dragover', { bubbles: true, clientX: 100, clientY: 95 })))
      expect(request).not.toHaveBeenCalled()
    }
  } finally { if (mounted) act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks() }
})
test('auto-scrolls horizontally at both band edges and stops on drop', () => {
  let tick: FrameRequestCallback | undefined
  vi.stubGlobal('requestAnimationFrame', vi.fn(callback => { tick = callback; return 1 }))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const host = document.createElement('div'); const root = createRoot(host)
  function Band() { return <div {...useBoardAutoScroll(true)} /> }
  try {
    act(() => root.render(<Band />))
    const band = host.firstElementChild as HTMLElement
    vi.spyOn(band, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 200, top: 0, bottom: 100 } as DOMRect)
    act(() => band.dispatchEvent(new MouseEvent('dragover', { bubbles: true, clientX: 195, clientY: 50 })))
    act(() => tick?.(0)); expect(band.scrollLeft).toBe(8); expect(band.scrollTop).toBe(0)
    act(() => band.dispatchEvent(new MouseEvent('dragover', { bubbles: true, clientX: 5, clientY: 50 })))
    act(() => tick?.(16)); expect(band.scrollLeft).toBe(0)
    act(() => band.dispatchEvent(new Event('drop', { bubbles: true })))
    act(() => tick?.(32)); expect(band.scrollLeft).toBe(0)
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); vi.restoreAllMocks() }
})
