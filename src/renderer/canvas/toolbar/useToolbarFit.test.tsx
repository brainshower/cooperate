// Toolbar and Sidebar REQ-007 — Test Plan §4.1.7.
import React, { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chooseToolbarLayout, TOOLBAR_FIT_HYSTERESIS, TOOLBAR_FIT_MARGIN, useToolbarFit } from './useToolbarFit'

describe(chooseToolbarLayout, () => {
  it('T-U-017 horizontal when W ≥ B + 152, compact below; horizontal before the first measurement', () => {
    expect(TOOLBAR_FIT_MARGIN).toBe(152)
    expect(chooseToolbarLayout('horizontal', 0, 0)).toBe('horizontal')
    expect(chooseToolbarLayout('horizontal', 900, 0)).toBe('horizontal')
    expect(chooseToolbarLayout('horizontal', 0, 700)).toBe('horizontal')
    expect(chooseToolbarLayout('horizontal', 852, 700)).toBe('horizontal')
    expect(chooseToolbarLayout('horizontal', 851, 700)).toBe('compact')
    expect(chooseToolbarLayout('horizontal', 2000, 700)).toBe('horizontal')
    expect(chooseToolbarLayout('compact', 300, 700)).toBe('compact')
  })

  it('T-U-018 a width hovering at the threshold does not flip back and forth; never horizontal below it', () => {
    expect(TOOLBAR_FIT_HYSTERESIS).toBeLessThanOrEqual(8)
    let layout = chooseToolbarLayout('horizontal', 851, 700)
    expect(layout).toBe('compact')
    // Folded: it stays folded until the canvas clears the fold point by the hysteresis.
    for (const width of [852, 855, 859, 853, 851]) {
      layout = chooseToolbarLayout(layout, width, 700)
      expect(layout, String(width)).toBe('compact')
    }
    layout = chooseToolbarLayout(layout, 860, 700)
    expect(layout).toBe('horizontal')
    // Unfolded: any width below the fold point folds at once.
    expect(chooseToolbarLayout('horizontal', 851, 700)).toBe('compact')
  })

  it('T-U-018 a wider bar (an extension button added) re-chooses; a narrower one lets it unfold', () => {
    expect(chooseToolbarLayout('horizontal', 900, 700)).toBe('horizontal')
    expect(chooseToolbarLayout('horizontal', 900, 760)).toBe('compact')
    expect(chooseToolbarLayout('compact', 900, 662)).toBe('horizontal')
  })
})

// The hook itself: real refs, a canvas area whose width the test sets, and a bar
// whose natural width the test sets; ResizeObserver is driven by hand.
const observers = new Set<{ callback: () => void; targets: Set<Element> }>()
class FakeResizeObserver {
  entry: { callback: () => void; targets: Set<Element> }
  constructor(callback: () => void) { this.entry = { callback, targets: new Set() }; observers.add(this.entry) }
  observe(target: Element) { this.entry.targets.add(target) }
  unobserve(target: Element) { this.entry.targets.delete(target) }
  disconnect() { observers.delete(this.entry) }
}
const resized = (target: Element) => act(() => { for (const o of [...observers]) if (o.targets.has(target)) o.callback() })

let areaWidth = 0
let barWidth = 0
function Bar({ contentKey }: { contentKey: unknown }) {
  const anchor = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const layout = useToolbarFit(anchor, bar, contentKey)
  return (
    <div ref={anchor}>
      {layout === 'horizontal' ? <div ref={bar} data-bar="" /> : <div data-compact="" />}
    </div>
  )
}

describe(useToolbarFit, () => {
  let host: HTMLDivElement
  let area: HTMLDivElement
  let root: Root
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    // offsetWidth and clientWidth are 0 in jsdom; the test decides them.
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.hasAttribute('data-bar') ? barWidth : 0 })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.hasAttribute('data-canvas-area') ? areaWidth : 0 })
    host = document.createElement('div')
    area = document.createElement('div')
    area.setAttribute('data-canvas-area', '')
    area.append(host)
    document.body.append(area)
    root = createRoot(host)
  })
  afterEach(() => { act(() => root.unmount()); area.remove(); observers.clear(); vi.unstubAllGlobals() })
  const show = (contentKey: unknown = 'a') => act(() => root.render(<Bar contentKey={contentKey} />))
  const layout = () => (host.querySelector('[data-bar]') ? 'horizontal' : 'compact')

  it('T-U-017 measures the canvas area and the bar: horizontal while W ≥ B + 152, compact below, and never painted horizontal when it does not fit', () => {
    areaWidth = 851; barWidth = 700
    show()
    expect(layout()).toBe('compact')
    areaWidth = 852
    resized(area)
    expect(layout()).toBe('compact') // folded: needs the hysteresis too
    areaWidth = 900
    resized(area)
    expect(layout()).toBe('horizontal')
    areaWidth = 851
    resized(area)
    expect(layout()).toBe('compact')
  })

  it('T-U-018 hovering at the threshold does not flip; the bar growing on its own re-chooses', () => {
    areaWidth = 900; barWidth = 700
    show()
    expect(layout()).toBe('horizontal')
    areaWidth = 851
    resized(area)
    for (const width of [852, 855, 859, 853]) { areaWidth = width; resized(area); expect(layout(), String(width)).toBe('compact') }
    areaWidth = 860
    resized(area)
    expect(layout()).toBe('horizontal')
    // The bar gets wider by itself (a longer label, a larger interface size).
    barWidth = 760
    resized(host.querySelector('[data-bar]')!)
    expect(layout()).toBe('compact')
  })

  it('T-U-018 a button-count change re-measures the bar from its horizontal form, before paint', () => {
    areaWidth = 900; barWidth = 700
    show('three extensions')
    expect(layout()).toBe('horizontal')
    // An extension button comes: the bar is wider than the canvas allows.
    barWidth = 760
    show('four extensions')
    expect(layout()).toBe('compact')
    // One goes again while folded: the bar is shown and measured afresh, and fits.
    barWidth = 650
    show('two extensions')
    expect(layout()).toBe('horizontal')
  })
})
