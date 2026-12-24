// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
vi.mock('../../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { release: vi.fn(), dispose: vi.fn(), has: () => false, getEntry: () => undefined, entries: () => [] } }))
import { VoicePulseLayer, VOICE_LAYER_Z } from './VoicePulseLayer'
import { RelationOverlay } from './RelationOverlay'
import { pulseFrames } from './pulseFrames'
import { useShowRelatedStore, type Pulse } from '../../stores/showRelatedStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../../stores/canvasStore'
import { CanvasStoreProvider } from '../../stores/CanvasStoreContext'
import { useUIStore } from '../../stores/uiStore'
import { useBrowserLivePageStore } from '../../stores/browserLivePageStore'
import { useSwitcherStore } from '../switcher/switcherStore'
import { VOICE_END } from '../../lib/canvas/relations/relationModel'
import { edgePoint } from '../../lib/canvas/relations/relationGeometry'
import type { Rect } from '../../../shared/types'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const T0 = 1_000_000
const GREEN = 'rgb(0, 128, 0)'
/** The canvas container sits at (100, 40) on screen, 1200 × 760; the voice point is its toolbar's Voice button
 *  (Toolbar and Sidebar REQ-005), placed off to the right so pulses cross the canvas. */
const CONTAINER = { left: 100, top: 40, right: 1300, bottom: 800 }
const ICON = { left: 1304, top: 60, right: 1336, bottom: 92 }
const VOICE = { x: 1320, y: 76 }
const stub = (el: Element, b: { left: number; top: number; right: number; bottom: number }) => {
  el.getBoundingClientRect = () => ({ ...b, x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top, toJSON: () => b }) as DOMRect
}
let host: HTMLDivElement, root: Root, container: HTMLDivElement
let canvas: ReturnType<typeof getOrCreateCanvasStoreForPanel>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  vi.setSystemTime(T0)
  useUIStore.setState({ rightSidebarHidden: false, activeRightSidebarView: null })
  canvas = getOrCreateCanvasStoreForPanel('canvas')
  // b at world (100, 100); c at (500, 50), between b and the voice point.
  canvas.setState({ containerSize: { width: 1200, height: 760 }, zoomLevel: 1, viewportOffset: { x: 0, y: 0 }, nodes: Object.fromEntries(([['b', 100, 100], ['c', 500, 50]] as const).map(([id, x, y], i) => [id, { id, origin: { x, y }, size: { width: 200, height: 200 }, zOrder: i, creationIndex: i, dockLayout: { type: 'tabs' as const, id, panelIds: [id], activeIndex: 0 } }])) })
  useShowRelatedStore.setState({ view: { canvasPanelId: 'canvas', workspaceId: 'ws', closing: false, neverLit: new Set(), agents: new Set(['v']), seen: new Set(), pulses: [], connections: [] } })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  // CanvasPanel's layout: the container and the toolbar are siblings in the canvas area.
  const area = document.createElement('div'); area.setAttribute('data-canvas-area', ''); host.append(area)
  container = document.createElement('div'); stub(container, CONTAINER); area.append(container)
  const mic = document.createElement('button'); mic.setAttribute('data-toolbar-voice', ''); stub(mic, ICON); area.append(mic)
  const ref = { current: container }
  act(() => root.render(<CanvasStoreProvider store={canvas}><div data-world><RelationOverlay canvasPanelId="canvas" /></div><VoicePulseLayer canvasPanelId="canvas" container={ref} /></CanvasStoreProvider>))
})
afterEach(() => {
  act(() => root.unmount()); document.body.innerHTML = ''
  useShowRelatedStore.setState({ view: null }); useBrowserLivePageStore.setState({ pages: {} }); useSwitcherStore.setState({ open: false })
  releaseCanvasStoreForPanel('canvas'); pulseFrames.clear(); vi.useRealTimers()
})

const pulse = (changes: Partial<Pulse> = {}): Pulse => ({ id: 'v1', connectionKey: `v|${VOICE_END}->b`, from: VOICE_END, to: 'b', verb: 'wrote', actorId: 'v', color: GREEN, count: 1, launchedAt: T0, fadeFrom: T0 + 900, expiresAt: T0 + 3400, ...changes })
const setPulses = (pulses: Pulse[]) => act(() => useShowRelatedStore.setState(s => ({ view: { ...s.view!, pulses } })))
const at = (ms: number) => { vi.setSystemTime(T0 + ms); act(() => useShowRelatedStore.setState(s => ({ view: { ...s.view! } }))) }
const layer = () => document.querySelector<HTMLElement>('[data-relation-voice-layer]')!
const part = (selector: string, id = 'v1') => layer().querySelector<SVGElement>(`[data-relation-pulse="${id}"] ${selector}`)
/** b's rect on screen at this camera. */
const screenB = (zoom = 1, offset = { x: 0, y: 0 }): Rect => ({ origin: { x: CONTAINER.left + offset.x + 100 * zoom, y: CONTAINER.top + offset.y + 100 * zoom }, size: { width: 200 * zoom, height: 200 * zoom } })
const near = (actual: { x: number; y: number }, expected: { x: number; y: number }) => { expect(actual.x).toBeCloseTo(expected.x, 6); expect(actual.y).toBeCloseTo(expected.y, 6) }

test('B-I-01 a voice pulse draws in the fixed screen layer, in the voice colour, from the voice point to the window edge; the layer takes no pointer events', () => {
  setPulses([pulse()]); at(450)
  const el = layer()
  expect(el.parentElement).toBe(document.body)
  expect(el.style).toMatchObject({ position: 'fixed', pointerEvents: 'none', zIndex: String(VOICE_LAYER_Z) })
  expect(el.querySelector('[tabindex],button,input,a[href]')).toBeNull()
  // The canvas layer leaves it out.
  expect(host.querySelector('[data-world] [data-relation-pulse]')).toBeNull()
  expect(part('circle:nth-of-type(2)')!.style.fill).toBe(GREEN)
  expect(part('circle:nth-of-type(2)')!.getAttribute('r')).toBe('5')
  expect(part('path:nth-of-type(2)')!.style.stroke).toContain('30%')
  const frame = pulseFrames.get('v1')!
  expect(frame.space).toBe('screen')
  near(frame.ends!.from, VOICE)
  near(frame.ends!.to, edgePoint(screenB(), VOICE))
  // Scrims and window flashes are clipped to the canvas; a flash on the voice point is not.
  const clip = el.querySelector('[data-relation-clip]')!
  expect([clip.getAttribute('x'), clip.getAttribute('y'), clip.getAttribute('width'), clip.getAttribute('height')]).toEqual(['100', '40', '1200', '760'])
  expect(el.querySelector('[data-relation-flash="v1"]')!.getAttribute('clip-path')).toMatch(/^url\(#/)
  setPulses([pulse({ id: 'v2', from: 'b', to: VOICE_END, verb: 'read' })]); at(1200)
  const flash = el.querySelector('[data-relation-flash="v2"]')!
  expect(flash.hasAttribute('clip-path')).toBe(false)
  expect(Number(flash.getAttribute('x')) + Number(flash.getAttribute('width')) / 2).toBeCloseTo(VOICE.x, 6)
  expect(Number(flash.getAttribute('y')) + Number(flash.getAttribute('height')) / 2).toBeCloseTo(VOICE.y, 6)
  expect(part('circle:nth-of-type(4)', 'v2')!.style.stroke).toBe(GREEN)
  // The switcher sits above: the layer hides while it shows.
  act(() => useSwitcherStore.setState({ open: true, overlayShown: true, canvasPanelId: 'canvas' }))
  expect(layer().style.display).toBe('none')
})

test('B-I-02 zooming and panning during a voice pulse keep its voice end fixed on screen and its other end on the window edge', () => {
  setPulses([pulse()]); at(300)
  near(pulseFrames.get('v1')!.ends!.from, VOICE)
  const offset = { x: 50, y: 20 }
  act(() => canvas.setState({ zoomLevel: 0.5, viewportOffset: offset }))
  near(pulseFrames.get('v1')!.ends!.from, VOICE)
  near(pulseFrames.get('v1')!.ends!.to, edgePoint(screenB(0.5, offset), VOICE))
  // No zoom scaling at the voice end: the head keeps its size.
  expect(part('circle:nth-of-type(2)')!.getAttribute('r')).toBe('5')
  act(() => canvas.setState({ zoomLevel: 2, viewportOffset: { x: -300, y: -100 } }))
  near(pulseFrames.get('v1')!.ends!.from, VOICE)
  near(pulseFrames.get('v1')!.ends!.to, edgePoint(screenB(2, { x: -300, y: -100 }), VOICE))
})

test('B-I-03 a window under the head gets a scrim; a live page between the voice point and the window cuts the pulse', () => {
  setPulses([pulse()])
  const seen = new Set<string>()
  for (let ms = 0; ms <= 900; ms += 30) { at(ms); layer().querySelectorAll('[data-relation-scrim]').forEach(el => seen.add(el.getAttribute('data-relation-scrim')!)) }
  expect([...seen]).toEqual(['c'])
  expect(layer().querySelector('[data-relation-voice-group="scrims"]')!.getAttribute('clip-path')).toMatch(/^url\(#/)
  setPulses([pulse({ id: 'v3', launchedAt: Date.now(), fadeFrom: Date.now() + 900, expiresAt: Date.now() + 3400 })])
  act(() => useBrowserLivePageStore.getState().publish({ panelId: 'pc', nodeId: 'c', canvas, live: true, offset: { origin: { x: 0, y: 30 }, size: { width: 200, height: 170 } } }))
  const cuts = layer().querySelectorAll('mask [data-relation-mask-cut]')
  expect(cuts).toHaveLength(1)
  // c's page on screen: container (100, 40) + world (500, 50 + 30).
  expect([cuts[0].getAttribute('x'), cuts[0].getAttribute('y'), cuts[0].getAttribute('width'), cuts[0].getAttribute('height')]).toEqual(['600', '120', '200', '170'])
  expect(layer().querySelector('[data-relation-voice-group="pulses"]')!.getAttribute('mask')).toMatch(/^url\(#relation-voice-mask/)
  // The canvas layer cuts nothing for it: it draws no voice pulse.
  expect(host.querySelector('[data-world] [data-relation-pulses]')!.hasAttribute('mask')).toBe(false)
})
