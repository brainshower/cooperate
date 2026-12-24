// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
vi.mock('../../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { release: vi.fn(), dispose: vi.fn(), has: () => false, getEntry: () => undefined, entries: () => [] } }))
vi.mock('../../stores/useWorktrees', () => ({ useWorktrees: () => [] }))
import { RequestPointerOverlay } from './RequestPointerOverlay'
import { besideRoute, layerAnimating, createLayerMemory } from './pulseLayer'
import { useRequestPointerStore } from '../../stores/requestPointerStore'
import { useShowRelatedStore, PULSE_FADE_MS, PULSE_TRAVEL_MS, type Pulse } from '../../stores/showRelatedStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../../stores/canvasStore'
import { CanvasStoreProvider } from '../../stores/CanvasStoreContext'
import { pulseFrames } from './pulseFrames'
import { setSlideoutExtent } from '../../questionSlideout/slideoutExtents'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement, root: Root
let canvas: ReturnType<typeof getOrCreateCanvasStoreForPanel>
const T0 = 1_000_000
const held = (changes: Partial<Pulse> = {}): Pulse => ({ id: 'request:r1', connectionKey: 'request|r1', from: 'a', to: 'b', verb: 'requestAccess', actorId: 'agent:a', color: 'rgb(255, 0, 0)',
  count: 1, launchedAt: T0, fadeFrom: Infinity, expiresAt: Infinity, ...changes })
const setPointers = (pulses: Pulse[]) => act(() => useRequestPointerStore.setState({ byCanvas: { canvas: pulses } }))
const redraw = (ms: number) => { vi.setSystemTime(T0 + ms); setPointers([...useRequestPointerStore.getState().byCanvas.canvas]) }
const part = (selector: string) => host.querySelector<HTMLElement | SVGElement>(`[data-relation-pulse="request:r1"] ${selector}`)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  vi.setSystemTime(T0)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  canvas = getOrCreateCanvasStoreForPanel('canvas')
  canvas.setState({ containerSize: { width: 1200, height: 760 }, zoomLevel: 1, viewportOffset: { x: 0, y: 0 }, nodes: Object.fromEntries(['a', 'b'].map((id, i) => [id, { id, origin: { x: 100 + i * 500, y: 100 }, size: { width: 200, height: 200 }, zOrder: i, creationIndex: i, dockLayout: { type: 'tabs' as const, id, panelIds: [id], activeIndex: 0 } }])) })
  act(() => root.render(<CanvasStoreProvider store={canvas}><div data-world><RequestPointerOverlay canvasPanelId="canvas" /></div></CanvasStoreProvider>))
})
afterEach(() => { act(() => root.unmount()); host.remove(); useRequestPointerStore.setState({ byCanvas: {} }); releaseCanvasStoreForPanel('canvas'); vi.useRealTimers() })

test('draws nothing while no request waits', () => {
  expect(host.querySelector('[data-relation-layer="request"]')).toBeNull()
})

test('draws the pointer with the activity mode off, labelled, and keeps it lit long after arrival', () => {
  expect(useShowRelatedStore.getState().view).toBeNull()
  setPointers([held()])
  const layer = host.querySelector<HTMLElement>('[data-relation-layer="request"]')!
  expect(layer.style.pointerEvents).toBe('none')
  expect(host.querySelector('[data-relation-pulse="request:r1"]')?.getAttribute('data-relation-pulse-verb')).toBe('requestAccess')
  redraw(60_000)
  expect(part('path:nth-of-type(2)')!.style.opacity).toBe('1')
  expect(host.querySelector<HTMLElement>('[data-relation-label="request:r1"]')!.textContent).toBe('requesting access')
  expect(host.querySelector<HTMLElement>('[data-relation-label="request:r1"]')!.style.opacity).toBe('1')
})

test('draws the waiting line dashed and moving in the agent\'s full colour, with an arrowhead once the comet arrives', () => {
  setPointers([held()])
  redraw(PULSE_TRAVEL_MS / 2)
  const line = part('path.relation-request-line') as SVGPathElement
  expect(line.getAttribute('stroke-dasharray')).toMatch(/^[\d.]+ [\d.]+$/)
  expect(line.style.stroke).toBe('rgb(255, 0, 0)')
  const arrow = host.querySelector<SVGPathElement>('[data-relation-arrow="request:r1"]')!
  expect(arrow.style.display).toBe('none')
  redraw(60_000)
  expect(arrow.style.display).toBe('')
  expect(arrow.style.fill).toBe('rgb(255, 0, 0)')
  expect(arrow.getAttribute('d')).toMatch(/^M[-\d.]+,[-\d.]+L.+Z$/)
})

test('marches the dashes with one animation, restarted only when the zoom changes the dash period', () => {
  const animate = vi.fn(() => ({ cancel: vi.fn() }))
  ;(SVGElement.prototype as unknown as { animate: unknown }).animate = animate
  try {
    setPointers([held()])
    redraw(60_000); redraw(60_100)
    expect(animate).toHaveBeenCalledTimes(1)
    expect(animate.mock.calls[0]).toStrictEqual([[{ strokeDashoffset: '0' }, { strokeDashoffset: expect.stringMatching(/^-[\d.]+$/) }], { duration: 900, iterations: Infinity }])
    act(() => canvas.setState({ zoomLevel: 0.5 }))
    expect(animate).toHaveBeenCalledTimes(2)
  } finally { delete (SVGElement.prototype as unknown as { animate?: unknown }).animate }
})

test('lands the arrowhead on the outer edge of a request panel open beside the requested window, and back on the window when it closes', () => {
  // Agent 'b' (right, centre 700,200) asks for 'a' (100..300 wide); a's panel reaches 156 past its right edge.
  setPointers([held({ from: 'b', to: 'a' })])
  redraw(60_000)
  expect(pulseFrames.get('request:r1')!.ends!.to.x).toBeCloseTo(300)
  let close!: () => void
  act(() => { close = setSlideoutExtent('a', 156) })
  expect(pulseFrames.get('request:r1')!.ends!.to.x).toBeCloseTo(456)
  expect(pulseFrames.get('request:r1')!.ends!.from.x).toBeCloseTo(600)
  act(() => close())
  expect(pulseFrames.get('request:r1')!.ends!.to.x).toBeCloseTo(300)
})

test('puts a request label beside its line, never on it: above a level line, beside an upright one', () => {
  const size = { width: 120, height: 22 }
  const level = { p0: { x: 0, y: 100 }, p1: { x: 200, y: 100 }, p2: { x: 400, y: 100 } }
  expect(besideRoute({ x: 200, y: 100 }, level, size, 6)).toStrictEqual({ x: 200, y: 100 - 11 - 6 })
  const upright = { p0: { x: 50, y: 400 }, p1: { x: 50, y: 200 }, p2: { x: 50, y: 0 } }
  const beside = besideRoute({ x: 50, y: 200 }, upright, size, 6)
  expect(Math.abs(beside.x - 50)).toBeCloseTo(60 + 6)
  expect(beside.y).toBeCloseTo(200)
})

test('draws the request label off the line, and activity labels stay on it', () => {
  setPointers([held()])
  redraw(60_000)
  const label = host.querySelector<HTMLElement>('[data-relation-label="request:r1"]')!
  // a and b share y = 200, so the line is level: the label sits above it.
  expect(parseFloat(label.style.top)).toBeLessThan(200)
})

test('keeps activity pulses as they were: a faint solid trail and no arrowhead', () => {
  setPointers([held({ verb: 'wrote', fadeFrom: T0 + PULSE_TRAVEL_MS, expiresAt: T0 + PULSE_TRAVEL_MS + PULSE_FADE_MS })])
  redraw(PULSE_TRAVEL_MS + 100)
  expect(host.querySelector('.relation-request-line')).toBeNull()
  expect(host.querySelector('[data-relation-arrow]')).toBeNull()
  expect(part('path:nth-of-type(2)')!.style.stroke).toContain('30%')
})

test('runs animation frames only while the pointer travels, then stops while it is held', () => {
  const pulse = held(), mem = createLayerMemory()
  expect(layerAnimating(mem, [pulse], T0 + PULSE_TRAVEL_MS / 2)).toBe(true)
  expect(layerAnimating(mem, [pulse], T0 + 60_000)).toBe(false)
  // Answered: it fades, so frames run again until it is gone.
  expect(layerAnimating(mem, [{ ...pulse, fadeFrom: T0 + 60_000, expiresAt: T0 + 60_000 + PULSE_FADE_MS }], T0 + 60_100)).toBe(true)
  expect(layerAnimating(mem, [{ ...pulse, closingAt: T0 + 60_000 }], T0 + 60_100)).toBe(true)
})

test('removes the layer when the last pointer is gone', () => {
  setPointers([held()])
  setPointers([])
  expect(host.querySelector('[data-relation-layer="request"]')).toBeNull()
  expect(host.querySelector('[data-relation-label]')).toBeNull()
})
