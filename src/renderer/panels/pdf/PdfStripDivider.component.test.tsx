// @vitest-environment jsdom
// PDF Thumbnails Test Plan §4.1.5 — the strip divider (Spec §6.1.5, REQ-005).
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PdfStripDivider } from './PdfStripDivider'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let onChange: ReturnType<typeof vi.fn>
let onCommit: ReturnType<typeof vi.fn>
let outerDown: ReturnType<typeof vi.fn>

function mount(width = 168, max = 600) {
  act(() => {
    root.render(
      <div onPointerDown={outerDown} onPointerMove={outerDown}>
        <div data-strip style={{ width }} />
        <PdfStripDivider width={width} max={max} onChange={onChange} onCommit={onCommit} />
      </div>,
    )
  })
}
const divider = () => host.querySelector<HTMLElement>('[role="separator"]')!
function pointer(type: string, clientX: number, pointerId = 1) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 }) as MouseEvent & { pointerId: number }
  Object.defineProperty(event, 'pointerId', { value: pointerId })
  act(() => { divider().dispatchEvent(event) })
  return event
}
const key = (k: string) => act(() => { divider().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })) })

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  onChange = vi.fn(); onCommit = vi.fn(); outerDown = vi.fn()
  // jsdom has no PointerEvent dispatch for React's pointer handlers by default; MouseEvents typed as pointer events stand in.
  HTMLElement.prototype.setPointerCapture = vi.fn()
  HTMLElement.prototype.releasePointerCapture = vi.fn()
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => true)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('PdfStripDivider (REQ-005)', () => {
  it('T-I-013 separator ARIA; drag is live and clamped; arrows ±16, Home/End; double-click resets; saves only at the end; focus looks like hover', () => {
    mount(168, 400)
    const d = divider()
    expect(d.getAttribute('aria-orientation')).toBe('vertical')
    expect(d.getAttribute('aria-label')).toBe('Resize page thumbnails')
    expect([d.getAttribute('aria-valuenow'), d.getAttribute('aria-valuemin'), d.getAttribute('aria-valuemax')]).toStrictEqual(['168', '96', '400'])
    pointer('pointerdown', 500)
    pointer('pointermove', 540)
    pointer('pointermove', 2000)
    pointer('pointermove', 0)
    expect(onChange.mock.calls.map(c => c[0])).toStrictEqual([208, 400, 96])
    expect(onCommit).not.toHaveBeenCalled()
    pointer('pointerup', 0)
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenLastCalledWith(96)
    key('ArrowRight'); key('ArrowLeft'); key('Home'); key('End')
    expect(onCommit.mock.calls.slice(1).map(c => c[0])).toStrictEqual([184, 152, 96, 400])
    act(() => { d.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    expect(onCommit).toHaveBeenLastCalledWith(168)
    // G-2: keyboard focus gives the same active state as hover.
    expect(d.dataset.active).toBeUndefined()
    act(() => d.focus())
    expect(d.dataset.active).toBe('true')
    act(() => d.blur())
    act(() => { d.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })) })
    expect(d.dataset.active).toBe('true')
  })

  it('T-I-014 captures the pointer; the press never reaches the canvas; a release outside still ends the drag', () => {
    mount()
    const down = pointer('pointerdown', 100)
    expect(HTMLElement.prototype.setPointerCapture).toHaveBeenCalledWith(1)
    expect(down.defaultPrevented).toBe(true)
    pointer('pointermove', 120)
    expect(outerDown).not.toHaveBeenCalled()
    expect(document.body.classList.contains('cate-cursor-col-resize')).toBe(true)
    // Released outside the panel: capture delivers it to the divider, or the capture is lost.
    pointer('lostpointercapture', 9999)
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(document.body.classList.contains('cate-cursor-col-resize')).toBe(false)
    pointer('pointermove', 300)
    expect(onChange).toHaveBeenCalledTimes(1)
    // Another pointer's events don't drive this drag.
    pointer('pointerdown', 100, 1)
    pointer('pointermove', 150, 2)
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})
