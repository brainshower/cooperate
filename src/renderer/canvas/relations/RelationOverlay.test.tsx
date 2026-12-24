// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
vi.mock('../../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { release: vi.fn(), dispose: vi.fn(), has: () => false, getEntry: () => undefined, entries: () => [] } }))
vi.mock('../../stores/useWorktrees', () => ({ useWorktrees: () => [] }))
const count = vi.hoisted(() => ({ renders: 0 }))
vi.mock('../../lib/perf/perfClient', async original => ({ ...await original<typeof import('../../lib/perf/perfClient')>(), useRenderCount: (name: string) => { if (name === 'CanvasNode') count.renders++ } }))
import { RelationOverlay } from './RelationOverlay'
import { pulseFrames } from './pulseFrames'
import { GLOW_Z } from '../useCanvasNodeStyle'
import CanvasNode from '../CanvasNode'
import { createDockStore, createDefaultDockState } from '../../stores/dockStore'
import { useAppStore } from '../../stores/appStore'
import { useShowRelatedStore, type Pulse } from '../../stores/showRelatedStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../../stores/canvasStore'
import { CanvasStoreProvider } from '../../stores/CanvasStoreContext'
import { BROWSER_OCCLUDER_SELECTOR } from '../../panels/BrowserPanel'
import { switcherScale } from '../switcher/switcherScale'
import { edgePoint, pointOnRoute, pulseRoute, rectCentre } from '../../lib/canvas/relations/relationGeometry'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
let canvas: ReturnType<typeof getOrCreateCanvasStoreForPanel>
const T0 = 1_000_000

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  vi.setSystemTime(T0)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host); count.renders = 0
  canvas = getOrCreateCanvasStoreForPanel('canvas')
  // a, b, c side by side: centres (200, 200), (600, 200), (1000, 200).
  canvas.setState({ containerSize: { width: 1200, height: 760 }, zoomLevel: 1, viewportOffset: { x: 0, y: 0 }, nodes: Object.fromEntries(['a', 'b', 'c'].map((id, i) => [id, { id, origin: { x: 100 + i * 400, y: 100 }, size: { width: 200, height: 200 }, zOrder: i, creationIndex: i, dockLayout: { type: 'tabs' as const, id, panelIds: [id], activeIndex: 0 } }])) })
  useShowRelatedStore.setState({ view: { canvasPanelId: 'canvas', workspaceId: 'ws', closing: false, neverLit: new Set(), agents: new Set(['a']), seen: new Set(), pulses: [], connections: ['b','c'].map((id,i) => ({ key: `a|a->${id}`, actorId: 'a', agentNodeId: 'a', otherNodeId: id, kind: 'access' as const, heads: { agent: true, other: true }, verbs: ['read' as const,'wrote' as const], count: i + 1, live: false })) } })
  useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', name: 'ws', rootPath: '/repo', panels: { a: { id: 'a', type: 'editor', title: 'Home', isDirty: false } }, worktrees: [] }] } as never)
  const dock = createDockStore({ zones: { ...createDefaultDockState(), center: { position: 'center', visible: true, size: 0, layout: canvas.getState().nodes.a.dockLayout } } })
  act(() => root.render(<CanvasStoreProvider store={canvas}><div data-world><CanvasNode nodeId="a" isFocused={false} dockStoreApi={dock} renderPanel={() => <div />} /><RelationOverlay canvasPanelId="canvas" /></div></CanvasStoreProvider>))
})
afterEach(() => { act(() => root.unmount()); host.remove(); useShowRelatedStore.setState({ view: null }); releaseCanvasStoreForPanel('canvas'); vi.useRealTimers(); vi.restoreAllMocks() })

const RED = 'rgb(255, 0, 0)', GREEN = 'rgb(0, 128, 0)'
const pulse = (changes: Partial<Pulse> = {}): Pulse => ({ id: 'p1', connectionKey: 'a|a->b', from: 'a', to: 'b', verb: 'wrote', actorId: 'a', color: RED, count: 1, launchedAt: T0, fadeFrom: T0 + 900, expiresAt: T0 + 3400, ...changes })
const setPulses = (pulses: Pulse[]) => act(() => useShowRelatedStore.setState(s => ({ view: { ...s.view!, pulses } })))
const refreshView = () => act(() => useShowRelatedStore.setState(s => ({ view: { ...s.view! } })))
/** Move the clock to `ms` after launch and draw a frame there. */
const at = (ms: number) => { vi.setSystemTime(T0 + ms); refreshView() }
const part = (selector: string) => host.querySelector<SVGElement>(`[data-relation-pulse="p1"] ${selector}`)
const shown = (el: Element | null) => !!el && (el as SVGElement).style.display !== 'none'
const near = (actual: string | number | null | undefined, expected: number, digits = 6) => expect(Number.parseFloat(String(actual))).toBeCloseTo(expected, digits)
const rectOf = (id: string) => canvas.getState().nodes[id]
/** The pulse's route as the overlay builds it: between the two windows' edge points (item 2). */
const routeOf = (from: string, to: string) => pulseRoute(edgePoint(rectOf(from), rectCentre(rectOf(to))), edgePoint(rectOf(to), rectCentre(rectOf(from))), 0, 1)
const ends = (id = 'p1') => pulseFrames.get(id)!.ends!

test('T-I-004 / A-I-01 direct display-only layers; no marker, resting line, head or label with the mode on and agents present; nothing when off', () => {
  const layers = host.querySelectorAll('[data-world] > [data-relation-layer]')
  expect(layers).toHaveLength(2)
  for (const layer of layers) { expect((layer as HTMLElement).style.pointerEvents).toBe('none'); expect(layer.querySelector(BROWSER_OCCLUDER_SELECTOR)).toBeNull(); expect(layer.querySelector('[tabindex],button,input,a[href]')).toBeNull() }
  expect((layers[0] as HTMLElement).style.overflow).toBe('visible')
  expect(layers[0].classList.contains('relation-presence')).toBe(true)
  expect(layers[1].classList.contains('relation-presence')).toBe(true)
  // The presence class fades in over 150 ms ease-out, from transparent.
  const css = readFileSync(resolve(__dirname, '../../styles/globals.css'), 'utf8')
  expect(css).toMatch(/\.relation-presence\s*\{[^}]*animation:\s*relation-appear 150ms ease-out/)
  expect(css).toMatch(/@keyframes relation-appear\s*\{\s*from\s*\{\s*opacity:\s*0;?\s*\}\s*to\s*\{\s*opacity:\s*1;?\s*\}/)
  expect(host.querySelector('[data-relation-layer] [data-node-id]')).toBeNull()
  // At rest, with connections and an agent: nothing drawn at all (E-2).
  expect(host.querySelectorAll('[data-relation-marker]')).toHaveLength(0)
  expect(host.querySelectorAll('[data-relation-layer] line, [data-relation-layer] polygon, [data-relation-layer] path, [data-relation-layer] circle')).toHaveLength(0)
  expect(host.querySelectorAll('[data-relation-label], [data-relation-pulse]')).toHaveLength(0)
  act(() => useShowRelatedStore.setState({ view: null }))
  expect(host.querySelector('[data-relation-layer]')).toBeNull()
})
test('T-I-005 zoom updates geometry synchronously without rendering node subscribers', () => {
  const before = count.renders
  setPulses([pulse()]); at(450)
  act(() => canvas.setState({ zoomLevel: 0.45 }))
  near(part('circle:nth-of-type(2)')!.getAttribute('r'), 5 / 0.45)
  expect(count.renders).toBe(before)
  act(() => canvas.setState({ containerSize: { width: 4000, height: 2400 } }))
  near(part('circle:nth-of-type(2)')!.getAttribute('r'), 10 / 0.45)
  act(() => canvas.setState({ zoomLevel: 1 }))
  near(part('circle:nth-of-type(2)')!.getAttribute('r'), 5 * 2)
  expect(count.renders).toBe(before)
})
test('T-I-008 / A-I-02 overlay z-order uses the exported glow band', () => {
  const layers = host.querySelectorAll<HTMLElement>('[data-relation-layer]')
  expect(layers[0].style.zIndex).toBe(String(GLOW_Z + 300))
  expect(layers[1].style.zIndex).toBe(String(GLOW_Z + 310))
})
test('T-I-004 / T-E-020 / A-I-03 (A1 REQ-015 c6) a pulse\'s ends sit on both windows\' edges mid-drag and after the drop; a group drag moves both ends by the same offset', async () => {
  const { useDragStore } = await import('../../drag/store')
  const { INITIAL_DRAG_STATE } = await import('../../drag/types')
  setPulses([pulse()]); at(450)
  expect(ends()).toStrictEqual({ from: { x: 300, y: 200 }, to: { x: 500, y: 200 } })
  const head = () => Number(part('circle:nth-of-type(2)')!.getAttribute('cy'))
  const before = head()
  act(() => useDragStore.setState({ isDragging: true, source: { panelId: 'b', origin: { kind: 'canvas-node', canvasStoreApi: canvas, nodeId: 'b' } },
    target: { kind: 'canvas-reposition', canvasStoreApi: canvas, nodeId: 'b', origin: { x: 500, y: 600 } } }))
  expect(canvas.getState().nodes.b.origin).toStrictEqual({ x: 500, y: 100 })
  const dragged = { origin: { x: 500, y: 600 }, size: { width: 200, height: 200 } }
  expect(ends()).toStrictEqual({ from: edgePoint(rectOf('a'), rectCentre(dragged)), to: edgePoint(dragged, rectCentre(rectOf('a'))) })
  expect(ends().to).toStrictEqual({ x: 520, y: 600 })
  expect(head()).toBeGreaterThan(before + 100)
  act(() => { useDragStore.setState(INITIAL_DRAG_STATE); canvas.getState().moveNode('b', { x: 500, y: 600 }) })
  expect(ends().to).toStrictEqual({ x: 520, y: 600 })
  // A group drag: b leads, c is a member; a pulse between them moves both ends by (+40, +60).
  setPulses([pulse({ id: 'p2', connectionKey: 'a|b->c', from: 'b', to: 'c' })]); at(450)
  const start = ends('p2')
  const b0 = canvas.getState().nodes.b.origin, c0 = canvas.getState().nodes.c.origin
  act(() => useDragStore.setState({ isDragging: true,
    source: { panelId: 'b', origin: { kind: 'canvas-node', canvasStoreApi: canvas, nodeId: 'b', startOrigin: b0, members: [{ nodeId: 'c', startOrigin: c0 }] } } as never,
    target: { kind: 'canvas-reposition', canvasStoreApi: canvas, nodeId: 'b', origin: { x: b0.x + 40, y: b0.y + 60 } } }))
  expect(ends('p2')).toStrictEqual({ from: { x: start.from.x + 40, y: start.from.y + 60 }, to: { x: start.to.x + 40, y: start.to.y + 60 } })
  act(() => useDragStore.setState(INITIAL_DRAG_STATE))
  expect(ends('p2')).toStrictEqual(start)
})
test.each([[{ width: 1200, height: 760 }, 0.45], [{ width: 1200, height: 760 }, 1.5], [{ width: 4000, height: 2400 }, 0.45], [{ width: 4000, height: 2400 }, 1.5]])(
  'T-U-045 every rendered overlay length is design value × switcherScale(%o) ÷ zoom %s, and a resize while on rescales', (size, zoom) => {
    setPulses([pulse({ count: 2, connectionKey: 'a|a->c', to: 'c' })])
    const check = (unit: number) => {
      const paths = host.querySelectorAll('[data-relation-pulse="p1"] path')
      near(paths[0].getAttribute('stroke-width'), 5.5 * unit)
      near(paths[1].getAttribute('stroke-width'), 1.5 * unit)
      near(paths[2].getAttribute('stroke-width'), 11 * unit)
      near(paths[3].getAttribute('stroke-width'), (1 + 3 / 16) * unit)
      near(paths[18].getAttribute('stroke-width'), 4 * unit)
      const circles = host.querySelectorAll('[data-relation-pulse="p1"] circle')
      near(circles[0].getAttribute('r'), 8.5 * unit); near(circles[1].getAttribute('r'), 5 * unit); near(circles[2].getAttribute('r'), 2.2 * unit)
      const label = host.querySelector<HTMLElement>('[data-relation-label="p1"]')!
      near(label.style.fontSize, 12 * unit); near(label.style.height, 22 * unit); near(label.style.lineHeight, 22 * unit)
      expect(label.style.padding.split(' ').map(Number.parseFloat)).toStrictEqual([0, expect.closeTo(10 * unit, 6)])
      near(label.querySelector<HTMLElement>('[data-relation-count]')!.style.marginLeft, 4 * unit)
      expect(label.style.boxShadow).toContain(`inset 0 0 0 ${unit}px var(--rel-label-border-lit)`)
      expect(label.style.boxShadow).toContain(`0 0 0 ${2 * unit}px var(--rel-under-dim)`)
      expect(label.style.boxShadow).toContain(`0 ${6 * unit}px ${18 * unit}px ${-6 * unit}px var(--shadow-node)`)
      // a->c runs off the right edge: its label stays 28 × unit inside the view (jsdom measures width 0).
      expect(Number.parseFloat(label.style.left)).toBeLessThanOrEqual(canvas.getState().containerSize.width / zoom - 28 * unit + 1e-6)
    }
    act(() => canvas.setState(s => ({ zoomLevel: zoom, containerSize: size, nodes: { ...s.nodes, c: { ...s.nodes.c, origin: { x: 30000, y: 100 } } } })))
    at(450)
    check(switcherScale(size) / zoom)
    const resized = { width: 2300, height: 1300 }
    act(() => canvas.setState({ containerSize: resized }))
    check(switcherScale(resized) / zoom)
  })
test('T-I-012 / A-I-04 a pulse draws the B.3 parts in order in the agent\'s colour, travels in 900 ms, lands with a ring on the receiving edge and a flash, and runs frames only while on screen', () => {
  const raf = vi.spyOn(window, 'requestAnimationFrame')
  setPulses([pulse()])
  expect(raf).toHaveBeenCalled()
  const group = host.querySelector('[data-relation-pulse="p1"]')!
  expect(group.getAttribute('data-relation-pulse-verb')).toBe('wrote')
  expect(group.closest('[data-relation-pulses]')).not.toBeNull()
  expect([...group.children].map(el => el.tagName)).toStrictEqual(['path', 'path', 'path', ...Array(16).fill('path'), 'circle', 'circle', 'circle', 'circle'])
  const flash = () => host.querySelector<SVGRectElement>('[data-relation-flash="p1"]')!
  // AC-2: head and its glow, trail, ghost route, ring and flash in the agent's colour.
  const paths = [...group.querySelectorAll<SVGPathElement>('path')], circles = [...group.querySelectorAll<SVGCircleElement>('circle')]
  expect(paths[1].style.stroke).toBe(`color-mix(in srgb, ${RED} 30%, transparent)`)
  for (const segment of paths.slice(3)) expect(segment.style.stroke).toBe(RED)
  expect(circles[1].style.fill).toBe(RED)
  expect(circles[3].style.stroke).toBe(RED)
  expect(flash().style.stroke).toBe(RED)
  // AC-3: halos and the head's core stay in the theme's under-ink.
  for (const halo of [paths[0], paths[2]]) { expect(halo.getAttribute('stroke')).toBe('var(--rel-under-lit)'); expect(halo.style.stroke).toBe('') }
  for (const el of [circles[0], circles[2]]) { expect(el.getAttribute('fill')).toBe('var(--rel-under-lit)'); expect(el.style.fill).toBe('') }
  // Mid-flight: the head is on the route at u = 0.5, with its trail; no ring, no flash yet.
  at(450)
  expect(circles[1].style.filter).toBe(`drop-shadow(0 0 9px ${RED})`)
  const middle = pointOnRoute(routeOf('a', 'b'), 0.5)
  near(part('circle:nth-of-type(2)')!.getAttribute('cx'), middle.x, 3); near(part('circle:nth-of-type(2)')!.getAttribute('cy'), middle.y, 3)
  expect(middle.y).toBeLessThan(200) // left of travel a → b on a y-down canvas bows up
  expect(shown(part('path:nth-of-type(19)'))).toBe(true)
  expect(shown(part('circle:nth-of-type(4)'))).toBe(false)
  expect(shown(flash())).toBe(false)
  expect(flash().closest('[mask]')).toBeNull()
  // Landed: head and trail gone; the ring grows on b's left edge and the destination window flashes.
  at(1200)
  expect(shown(part('circle:nth-of-type(2)'))).toBe(false)
  expect(shown(part('path:nth-of-type(19)'))).toBe(false)
  expect(shown(part('circle:nth-of-type(4)'))).toBe(true)
  expect([part('circle:nth-of-type(4)')!.getAttribute('cx'), part('circle:nth-of-type(4)')!.getAttribute('cy')]).toStrictEqual(['500', '200'])
  expect(shown(flash())).toBe(true)
  near(flash().getAttribute('x'), 500 - (2 + 5 * 300 / 900))
  expect(flash().style.filter).toContain(RED)
  // The label keeps the theme's colours (AC-3, A1 C-12).
  const label = host.querySelector<HTMLElement>('[data-relation-label="p1"]')!
  expect(label.style.color).toBe('var(--text-primary)')
  expect(label.style.background).toContain('var(--surface-3)')
  // Fading: the ghost route weakens over 2500 ms from arrival.
  at(900 + 1250)
  near(part('path:nth-of-type(2)')!.style.opacity, 0.5)
  setPulses([])
  expect(host.querySelector('[data-relation-pulse]')).toBeNull()
  expect(host.querySelector('[data-relation-flash]')).toBeNull()
  expect(host.querySelector('[data-relation-label]')).toBeNull()
  raf.mockClear()
  refreshView()
  expect(raf).not.toHaveBeenCalled()
})
test('T-I-012 (C-12) the label fades in over 150 ms, holds until 1000 ms after arrival, then fades out by the end; ×N shows only when merged', () => {
  setPulses([pulse()])
  const label = () => host.querySelector<HTMLElement>('[data-relation-label="p1"]')!
  at(0); near(label().style.opacity, 0)
  at(75); near(label().style.opacity, 0.5)
  at(300); near(label().style.opacity, 1)
  expect(label().textContent).toBe('wrote')
  expect(label().querySelector('[data-relation-count]')).toBeNull()
  at(1900); near(label().style.opacity, 1)
  at(1900 + 750); near(label().style.opacity, 0.5)
  setPulses([pulse({ count: 3 })]); at(300)
  expect(label().textContent).toBe('wrote×3')
  expect(label().querySelector('[data-relation-count]')!.textContent).toBe('×3')
  const middle = pointOnRoute(routeOf('a', 'b'), 0.5)
  near(label().style.left, middle.x, 3); near(label().style.top, middle.y, 3)
})
test('T-I-013 (A1 REQ-023) a window under the travelling head takes a scrim; neither end does; it clears after the head passes; the node is untouched', () => {
  const style = host.querySelector<HTMLElement>('[data-node-id="a"]')?.getAttribute('style')
  setPulses([pulse({ connectionKey: 'a|a->c', to: 'c' })])
  at(450)
  const scrims = () => [...host.querySelectorAll('[data-relation-scrim]')].map(el => el.getAttribute('data-relation-scrim'))
  expect(scrims()).toStrictEqual(['b'])
  expect(pulseFrames.get('p1')!.crossing).toStrictEqual(['b'])
  const scrim = host.querySelector<SVGRectElement>('[data-relation-scrim="b"]')!
  expect(scrim.getAttribute('fill')).toBe('var(--rel-scrim)')
  expect(scrim.closest('[mask]')).toBeNull()
  expect(scrim.compareDocumentPosition(host.querySelector('[data-relation-pulse="p1"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  for (let ms = 1000; ms <= 3000 && scrims().length; ms += 100) at(ms)
  expect(scrims()).toStrictEqual([])
  expect(pulseFrames.get('p1')!.crossing).toStrictEqual([])
  expect(host.querySelector<HTMLElement>('[data-node-id="a"]')?.getAttribute('style')).toBe(style)
})
test('T-I-014 (A1 B.6) reduced motion: no travel, trail or ring; the ghost route and label appear at once; the flash stays', () => {
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ matches: query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList)
  setPulses([pulse()])
  at(100)
  expect(shown(part('circle:nth-of-type(2)'))).toBe(false)
  expect(shown(part('path:nth-of-type(19)'))).toBe(false)
  expect(shown(part('circle:nth-of-type(4)'))).toBe(false)
  expect(shown(part('path:nth-of-type(2)'))).toBe(true)
  near(part('path:nth-of-type(2)')!.style.opacity, 1)
  expect(shown(host.querySelector('[data-relation-flash="p1"]'))).toBe(true)
})
test('T-I-011 / A-I-05 a pulse to a removed window fades over 300 ms at its last place; no marker', () => {
  setPulses([pulse({ connectionKey: 'a|a->c', to: 'c' })]); at(1000)
  const where = ends()
  act(() => canvas.setState(({ nodes: { c: _closed, ...nodes } }) => ({ nodes })))
  act(() => useShowRelatedStore.setState(s => ({ view: { ...s.view!, pulses: [pulse({ connectionKey: 'a|a->c', to: 'c', closingAt: T0 + 1000, expiresAt: T0 + 1300 })] } })))
  at(1150)
  near(host.querySelector<SVGGElement>('[data-relation-pulse="p1"]')!.style.opacity, 0.5)
  expect(ends()).toStrictEqual(where)
  expect(host.querySelectorAll('[data-relation-marker]')).toHaveLength(0)
  setPulses([])
  expect(host.querySelector('[data-relation-pulse]')).toBeNull()
})
test('T-I-010 / A-I-06 live pages cut the pulse group only: one mask cut per live page; scrims, flashes and labels unmasked; none without a live page', async () => {
  const { useBrowserLivePageStore } = await import('../../stores/browserLivePageStore')
  setPulses([pulse({ connectionKey: 'a|a->c', to: 'c' })]); at(450)
  const pulses = () => host.querySelector('[data-relation-pulses]')!
  const cuts = () => host.querySelectorAll('mask [data-relation-mask-cut]')
  expect(pulses().hasAttribute('mask')).toBe(false)
  expect(cuts()).toHaveLength(0)
  const page = (panelId: string, nodeId: string, live: boolean) => ({ panelId, nodeId, canvas, live, offset: { origin: { x: 0, y: 30 }, size: { width: 200, height: 170 } } })
  act(() => { useBrowserLivePageStore.getState().publish(page('pb', 'b', true)); useBrowserLivePageStore.getState().publish(page('pa', 'a', false)) })
  expect(cuts()).toHaveLength(1)
  expect(cuts()[0].getAttribute('x')).toBe('500'); expect(cuts()[0].getAttribute('y')).toBe('130')
  const mask = host.querySelector('mask')!
  expect(pulses().getAttribute('mask')).toBe(`url(#${mask.id})`)
  expect(mask.getAttribute('maskUnits')).toBe('userSpaceOnUse')
  expect(Number(mask.getAttribute('x'))).toBeLessThan(300); expect(Number(mask.getAttribute('x')) + Number(mask.getAttribute('width'))).toBeGreaterThan(900)
  for (const el of host.querySelectorAll('[data-relation-scrim], [data-relation-flash]')) expect(el.closest('[mask]')).toBeNull()
  expect(host.querySelector('[data-relation-layer="labels"]')!.closest('[mask]')).toBeNull()
  act(() => useBrowserLivePageStore.getState().publish(page('pc', 'c', true)))
  expect(cuts()).toHaveLength(2)
  act(() => { for (const id of ['pa', 'pb', 'pc']) useBrowserLivePageStore.getState().withdraw(id) })
  expect(cuts()).toHaveLength(0)
  expect(pulses().hasAttribute('mask')).toBe(false)
})
test('T-I-010 / T-E-026 / A-I-07 (A1 REQ-022 c3) a pulse picks its route at launch: the mirror when the first crosses a live page, candidate 0 masked when all four do; a pulse ending on a live browser\'s edge takes candidate 0 unmasked', async () => {
  const { useBrowserLivePageStore } = await import('../../stores/browserLivePageStore')
  const page = (panelId: string, offset: { origin: { x: number; y: number }; size: { width: number; height: number } }) => ({ panelId, nodeId: 'b', canvas, live: true, offset })
  // b's top half is live: the up-bowing a → c route crosses it, the mirror passes below.
  act(() => useBrowserLivePageStore.getState().publish(page('top', { origin: { x: 0, y: 30 }, size: { width: 200, height: 60 } })))
  setPulses([pulse({ connectionKey: 'a|a->c', to: 'c' })]); at(450)
  expect(pulseFrames.get('p1')).toMatchObject({ candidate: 1, masked: false })
  expect(Number(part('circle:nth-of-type(2)')!.getAttribute('cy'))).toBeGreaterThan(200)
  act(() => useBrowserLivePageStore.getState().withdraw('top'))
  at(500)
  expect(pulseFrames.get('p1')!.candidate).toBe(1)
  // A page across b's whole height blocks all four candidates: candidate 0, masked.
  act(() => useBrowserLivePageStore.getState().publish(page('whole', { origin: { x: 0, y: -400 }, size: { width: 200, height: 1000 } })))
  setPulses([pulse({ id: 'p2', connectionKey: 'a|a->c', to: 'c' })]); at(450)
  expect(pulseFrames.get('p2')).toMatchObject({ candidate: 0, masked: true })
  // The same live page on the pulse's own end window: left out, so the route is clear.
  setPulses([pulse({ id: 'p3' })]); at(450)
  expect(pulseFrames.get('p3')).toMatchObject({ candidate: 0, masked: false })
  expect(pulseFrames.get('p3')!.ends!.to).toStrictEqual({ x: 500, y: 200 })
  act(() => useBrowserLivePageStore.getState().withdraw('whole'))
})
test('T-I-010 a live page on another canvas cuts nothing; a pulse label with nowhere to go is absent from the DOM, not hidden (A1 REQ-022 c4)', async () => {
  const { useBrowserLivePageStore } = await import('../../stores/browserLivePageStore')
  const other = getOrCreateCanvasStoreForPanel('elsewhere')
  setPulses([pulse({ connectionKey: 'a|a->c', to: 'c' })]); at(450)
  const page = (panelId: string, owner: typeof canvas, offset: { origin: { x: number; y: number }; size: { width: number; height: number } }) => ({ panelId, nodeId: 'b', canvas: owner, live: true, offset })
  act(() => useBrowserLivePageStore.getState().publish(page('foreign', other, { origin: { x: 0, y: 30 }, size: { width: 200, height: 170 } })))
  expect(host.querySelectorAll('mask [data-relation-mask-cut]')).toHaveLength(0)
  expect(host.querySelector('[data-relation-pulses]')!.hasAttribute('mask')).toBe(false)
  expect(host.querySelector('[data-relation-label="p1"]')).not.toBeNull()
  act(() => useBrowserLivePageStore.getState().publish(page('wide', canvas, { origin: { x: -500, y: -100 }, size: { width: 2400, height: 400 } })))
  expect(host.querySelectorAll('mask [data-relation-mask-cut]')).toHaveLength(1)
  expect(host.querySelector('[data-relation-label="p1"]')).toBeNull()
  act(() => { useBrowserLivePageStore.getState().withdraw('foreign'); useBrowserLivePageStore.getState().withdraw('wide') })
  expect(host.querySelector('[data-relation-label="p1"]')).not.toBeNull()
  releaseCanvasStoreForPanel('elsewhere')
})
test('A-I-08 two windows with the same centre: the pulse draws nothing that frame and the overlay does not throw; it draws once they separate', () => {
  act(() => canvas.setState(s => ({ nodes: { ...s.nodes, a: { ...s.nodes.a, origin: { ...s.nodes.b.origin } } } })))
  expect(() => { setPulses([pulse()]); at(450) }).not.toThrow()
  expect(host.querySelector('[data-relation-pulse="p1"]')).toBeNull()
  expect(host.querySelector('[data-relation-flash="p1"]')).toBeNull()
  expect(host.querySelector('[data-relation-label="p1"]')).toBeNull()
  act(() => canvas.setState(s => ({ nodes: { ...s.nodes, a: { ...s.nodes.a, origin: { x: 100, y: 100 } } } })))
  at(500)
  expect(host.querySelector('[data-relation-pulse="p1"]')).not.toBeNull()
  expect(ends()).toStrictEqual({ from: { x: 300, y: 200 }, to: { x: 500, y: 200 } })
})
test('A-I-09 window a moving from the left of b to above it during a pulse moves the end on b from its left edge to its top edge', () => {
  setPulses([pulse()]); at(300)
  expect(ends().to).toStrictEqual({ x: 500, y: 200 })
  act(() => canvas.setState(s => ({ nodes: { ...s.nodes, a: { ...s.nodes.a, origin: { x: 500, y: -400 } } } })))
  at(400)
  expect(ends().to).toStrictEqual({ x: 600, y: 100 })
  expect(ends().from).toStrictEqual({ x: 600, y: -200 })
})
test('A-I-10 two pulses from agents with different colours on the same window pair draw in their own colours', () => {
  setPulses([pulse(), pulse({ id: 'p2', connectionKey: 'other|a->b', actorId: 'other', color: GREEN })]); at(450)
  const head = (id: string) => host.querySelector<SVGCircleElement>(`[data-relation-pulse="${id}"] circle:nth-of-type(2)`)!
  expect(head('p1').style.fill).toBe(RED)
  expect(head('p2').style.fill).toBe(GREEN)
  expect(host.querySelector('[data-relation-pulse="p2"]')!.getAttribute('data-relation-pulse-actor')).toBe('other')
  expect(host.querySelector<SVGRectElement>('[data-relation-flash="p2"]')!.style.stroke).toBe(GREEN)
})
