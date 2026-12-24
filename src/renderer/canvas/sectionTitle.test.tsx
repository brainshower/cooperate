// Sections and Arranging — names stay attached and readable (REQ-009).
// Test Plan: sections-and-arranging-execution §4.9
import { describe, expect, it, vi, test } from 'vitest'

vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), dispose: vi.fn(), disposeWorkspace: vi.fn(), has: () => false, getEntry: () => undefined },
}))

import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { insideTitleTop, titleCovered } from './sectionTitle'
import { CanvasSections } from './CanvasSections'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { createCanvasStore } from '../stores/canvasStore'
import type { CanvasSection } from '../../shared/types'

const section = (id: string, x: number, y: number, w: number, h: number, name = id): CanvasSection =>
  ({ id, name, bounds: { x, y, w, h }, memberNodeIds: [], colorKey: 'teal', appearance: 'outline' })
const free = Infinity
// jsdom can't measure text: stand in for the canvas measurer with the title font's widths
// (measured in Electron: a CJK glyph about 16.8 px, a Latin letter about 8 px, "W" about 18).
const glyph = (c: string) => (/[\u3000-\u9fff]/.test(c) ? 16.8 : c === 'W' ? 18.25 : 8)
HTMLCanvasElement.prototype.getContext = (() => ({ font: '', measureText: (text: string) => ({ width: [...text].reduce((w, c) => w + glyph(c), 0) }) })) as never

describe('T-E-011 (unit layer) where a title sits below half zoom', () => {
  // The manual-pass reproducer (T-M-012) at 45%: three sections stacked with no space between them.
  const alpha = section('Alpha', 0, 0, 1100, 412)
  const beta = section('Beta', 0, 412, 1300, 420)
  const gamma = section('Gamma', 0, 832, 1200, 400)
  const scene = [alpha, beta, gamma]

  it('keeps a title inside its section when the section above touches it', () => {
    expect(titleCovered(beta, scene, 0.45, free)).toBe(true)
    expect(titleCovered(gamma, scene, 0.45, free)).toBe(true)
  })

  it('puts the title above when nothing is there', () => {
    expect(titleCovered(alpha, scene, 0.45, free)).toBe(false)
  })

  it('puts the title above when the gap holds the whole title', () => {
    // 38 screen pixels at 45% is 84.4 canvas units: a gap of 90 leaves room, a gap of 80 does not.
    const below = (gap: number) => section('Below', 0, 412 + gap, 1100, 300)
    expect(titleCovered(below(90), [alpha, below(90)], 0.45, free)).toBe(false)
    expect(titleCovered(below(80), [alpha, below(80)], 0.45, free)).toBe(true)
  })

  it('ignores a section above that is clear of the title sideways', () => {
    // "Beta" is about 80 screen pixels wide, 178 canvas units at 45%.
    const right = section('Right', 400, 0, 600, 412)
    const lower = section('Beta', 0, 412, 1100, 400)
    expect(titleCovered(lower, [right, lower], 0.45, free)).toBe(false)
    const long = section('Long', 0, 412, 1100, 400, 'Quarterly planning and research notes')
    expect(titleCovered(long, [right, long], 0.45, free)).toBe(true)
  })

  it('measures wide names: a CJK title reaching under a section above is covered', () => {
    // At 45%, a section above starting 153 screen px to the right: the 11-glyph title is about 231 px wide.
    const above = section('Above', 340, 0, 800, 412)
    const cjk = section('CJK', 0, 412, 1100, 400, '四半期計画と研究ノート')
    expect(titleCovered(cjk, [above, cjk], 0.45, free)).toBe(true)
    const wide = section('Wide', 0, 412, 1100, 400, 'WWWWWWWW')
    expect(titleCovered(wide, [section('Above', 300, 0, 800, 412), wide], 0.45, free)).toBe(true)
  })

  it('ignores the section itself and sections below it', () => {
    const under = section('Under', 0, 420, 1100, 400)
    expect(titleCovered(alpha, [alpha, under], 0.45, free)).toBe(false)
  })
})

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

test('T-E-011 (unit layer) touching sections at 45% show the top title above and the lower titles inside', () => {
  const store = createCanvasStore()
  store.setState({
    zoomLevel: 0.45,
    sections: [section('Alpha', 0, 0, 1100, 412), section('Beta', 0, 412, 1300, 420), section('Gamma', 0, 832, 1200, 400)],
  })
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => root.render(<CanvasStoreProvider store={store}><CanvasSections /></CanvasStoreProvider>))
  const title = (id: string) => host.querySelector<HTMLElement>(`[data-section-id="${id}"] [data-section-heading]`)!
  expect(title('Alpha').dataset.sectionHeading).toBe('outside')
  expect(parseFloat(title('Alpha').style.top)).toBeLessThan(0)
  for (const id of ['Beta', 'Gamma']) {
    expect(title(id).dataset.sectionHeading).toBe('inside')
    // Inside below half zoom, the title still ends above the windows, which start 68 canvas units down.
    const top = parseFloat(title(id).style.top)
    expect(top).toBeGreaterThanOrEqual(0)
    expect(top * 0.45 + 29).toBeLessThanOrEqual(68 * 0.45 + 1e-9)
  }
  act(() => store.setState({ zoomLevel: 0.6 }))
  for (const id of ['Alpha', 'Beta', 'Gamma']) expect(title(id).dataset.sectionHeading).toBe('inside')
  act(() => root.unmount())
  host.remove()
})

describe('T-U-021 the title has no grip, sits 4 px into its corner and is at least 80 px wide', () => {
  function render(zoomLevel: number, sections: CanvasSection[]) {
    const store = createCanvasStore()
    store.setState({ zoomLevel, sections })
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    act(() => root.render(<CanvasStoreProvider store={store}><CanvasSections /></CanvasStoreProvider>))
    const title = (id: string) => host.querySelector<HTMLElement>(`[data-section-id="${id}"] [data-section-heading]`)!
    return { title, done: () => { act(() => root.unmount()); host.remove() } }
  }

  it.each([0.5, 1, 2.5])('at %s zoom the inside title is 4 screen px in from the top and left edges', (z) => {
    const view = render(z, [section('Product', 0, 0, 900, 600)])
    const t = view.title('Product')
    expect(t.dataset.sectionHeading).toBe('inside')
    // Canvas units under the section's transform: 4 / z of them is 4 screen px.
    expect(parseFloat(t.style.left) * z).toBeCloseTo(4, 5)
    expect(parseFloat(t.style.top) * z).toBeCloseTo(4, 5)
    expect(t.style.transform).toBe(`scale(${1 / z})`)
    view.done()
  })

  it('shows only the name: no grip inside or above the section', () => {
    const view = render(0.4, [section('Above', 0, 0, 900, 600), section('Inside', 0, 600, 900, 600)])
    for (const id of ['Above', 'Inside']) {
      const t = view.title(id)
      expect(t.children).toHaveLength(1)
      expect(t.textContent).toBe(id)
      expect(t.querySelector('[aria-hidden]')).toBeNull()
    }
    expect(view.title('Above').dataset.sectionHeading).toBe('outside')
    expect(view.title('Inside').dataset.sectionHeading).toBe('inside')
    view.done()
  })

  it('a long name stops clear of the top-right resize corner; a crowded title above keeps 80 px', () => {
    const inside = render(1, [section('Narrow', 0, 0, 240, 400, 'Quarterly planning and research notes')])
    // 240 px wide: 4 px in, and 22 px kept clear at the right for the 19 px resize corner.
    expect(inside.title('Narrow').style.maxWidth).toBe(240 - 26 + 'px')
    inside.done()
    // At 40% a neighbor 50 screen px to the right leaves less than 80 px above: the title takes 80 by shifting left.
    const crowded = render(0.4, [section('Left', 0, 0, 125, 600, 'Q'), section('Right', 125 + 14, 0, 600, 600)])
    expect(crowded.title('Left').dataset.sectionHeading).toBe('outside')
    expect(parseFloat(crowded.title('Left').style.maxWidth)).toBeGreaterThanOrEqual(80)
    crowded.done()
  })

  it('below half zoom an inside title moves up so it still ends above the windows', () => {
    // At 45% windows start 30.6 screen px down: the 29 px title sits 1.6 px in, not 4.
    expect(insideTitleTop(0.45)).toBeCloseTo(1.6, 5)
    expect(insideTitleTop(0.5)).toBe(4)
    expect(insideTitleTop(1)).toBe(4)
    // From about 42.6% down there is no room at all: the title sits on the edge, as before.
    expect(insideTitleTop(0.3)).toBe(0)
  })

  it('a one-letter title counts as 80 px when deciding whether the space above it is free', () => {
    // A section above starts 60 screen px to the right of the lower one, at 45%: an 80 px "Q" reaches under it.
    const above = section('Above', 60 / 0.45, 0, 900, 400)
    const q = section('Q', 0, 400, 900, 400)
    expect(titleCovered(q, [above, q], 0.45, free)).toBe(true)
    // 100 screen px to the right, the 80 px title fits beside it.
    const clear = section('Clear', 100 / 0.45, 0, 900, 400)
    expect(titleCovered(q, [clear, q], 0.45, free)).toBe(false)
  })
})
