import { PULSE_CLOSE_MS, PULSE_FADE_MS, PULSE_LABEL_HOLD_MS, PULSE_TRAVEL_MS, type Pulse } from '../../stores/showRelatedStore'
import { chooseRoute, edgePoint, labelPositionOnRoute, pointOnRoute, pulseRoute, rectCentre, type Route, type RouteCandidate } from '../../lib/canvas/relations/relationGeometry'
import { pulseFrames } from './pulseFrames'
import type { Rect } from '../../../shared/types'
import { t } from '../../../shared/i18n'

const SVG_NS = 'http://www.w3.org/2000/svg'
const attributes = (el: Element | null, values: Record<string, number | string>) => {
  if (el) for (const [name, value] of Object.entries(values)) el.setAttribute(name, String(value))
}
const svg = <K extends keyof SVGElementTagNameMap>(tag: K, values: Record<string, string> = {}): SVGElementTagNameMap[K] => {
  const el = document.createElementNS(SVG_NS, tag)
  attributes(el, values)
  return el
}
const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
const ease = (v: number) => v < 0.5 ? 2 * v * v : 1 - Math.pow(-2 * v + 2, 2) / 2
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** Amendment A1, Build Spec B.3 pulse vocabulary at s = 1, zoom = 1. */
const PULSE = { routeHalo: 5.5, ghost: 1.5, requestLine: 2, requestDash: [6, 5] as const, requestArrow: 9, trailHalo: 11, trailSpan: 0.24, trailSegments: 16, headHalo: 8.5, head: 5, core: 2.2, glow: 9, ring: [4, 24] as const, ringMs: 700, flashMs: 900, scrimPad: 24 }
/** The lit label of the retired C-5, unchanged in box and colour (A1 C-12). */
const LABEL = { background: 'color-mix(in srgb, var(--surface-3) 92%, transparent)', color: 'var(--text-primary)' } as const

function createLabel(): HTMLDivElement {
  const label = document.createElement('div')
  Object.assign(label.style, { position: 'absolute', transform: 'translate(-50%, -50%)', boxSizing: 'border-box', whiteSpace: 'nowrap', fontWeight: '500', letterSpacing: '0.01em', background: LABEL.background, color: LABEL.color })
  return label
}
function setLabelText(label: HTMLDivElement, pulse: Pulse) {
  const signature = `${pulse.verb}|${pulse.count}`
  if (label.dataset.relationText === signature) return
  label.dataset.relationText = signature
  label.textContent = t(`canvas:relations.verb.${pulse.verb}`)
  if (pulse.count > 1) {
    const count = document.createElement('span')
    count.dataset.relationCount = ''
    count.style.color = 'var(--text-muted)'
    count.textContent = `×${pulse.count}`
    label.append(count)
  }
}

/** The SVG and label elements of one pulse, built once and updated every frame (A1 C-11, C-12). */
interface PulseParts {
  group: SVGGElement
  routeHalo: SVGPathElement; ghost: SVGPathElement; trailHalo: SVGPathElement; trail: SVGPathElement[]
  headHalo: SVGCircleElement; head: SVGCircleElement; core: SVGCircleElement; ring: SVGCircleElement
  flash: SVGRectElement
  label: HTMLDivElement
  /** A request arrow's head at the requested window (request pointers only). */
  arrow?: SVGPathElement
  /** The marching-dash animation and the dash period (world units) it was started for. */
  dash?: { period: number; animation?: Animation }
  candidate?: RouteCandidate
  masked: boolean
  color?: string
}
/** Item 5 (AC-2): the head and its glow, the trail, the ghost route, the arrival
 *  ring and the flash take the agent's colour; the halos, the head's core, scrims
 *  and the label keep the theme's (AC-3). The ghost route is that colour at 30%. */
function paint(parts: PulseParts, color: string) {
  if (parts.color === color) return
  parts.color = color
  // A request arrow is a strong dashed line, not the activity pulse's faint trail.
  parts.ghost.style.stroke = parts.arrow ? color : `color-mix(in srgb, ${color} 30%, transparent)`
  if (parts.arrow) parts.arrow.style.fill = color
  for (const segment of parts.trail) segment.style.stroke = color
  parts.head.style.fill = color
  parts.ring.style.stroke = color
  parts.flash.style.stroke = color
}
function createPulse(pulse: Pulse): PulseParts {
  const group = svg('g', { 'data-relation-pulse': pulse.id, 'data-relation-pulse-verb': pulse.verb, 'data-relation-pulse-actor': pulse.actorId })
  const stroke = (colour?: string) => svg('path', { fill: 'none', ...(colour ? { stroke: colour } : {}), 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })
  const routeHalo = stroke('var(--rel-under-lit)'), ghost = stroke(), trailHalo = stroke('var(--rel-under-lit)')
  const trail = Array.from({ length: PULSE.trailSegments }, () => stroke())
  const headHalo = svg('circle', { fill: 'var(--rel-under-lit)' }), head = svg('circle'), core = svg('circle', { fill: 'var(--rel-under-lit)' })
  const ring = svg('circle', { fill: 'none' })
  group.append(routeHalo, ghost, trailHalo, ...trail, headHalo, head, core, ring)
  const flash = svg('rect', { 'data-relation-flash': pulse.id, fill: 'none' })
  const label = createLabel()
  label.dataset.relationLabel = pulse.id
  const parts: PulseParts = { group, routeHalo, ghost, trailHalo, trail, headHalo, head, core, ring, flash, label, masked: false }
  if (isRequest(pulse)) {
    ghost.classList.add('relation-request-line')
    parts.arrow = svg('path', { 'data-relation-arrow': pulse.id })
    group.append(parts.arrow)
  }
  paint(parts, pulse.color)
  return parts
}
/** The dashes march from the agent's window toward the requested window, one period
 *  per 0.9 s. A Web Animation, so it needs no frames from this layer (REQ-5); it is
 *  restarted only when the period changes with the zoom, and never runs with reduced motion. */
function marchDashes(parts: PulseParts, period: number, still: boolean) {
  if (parts.dash && Math.abs(parts.dash.period - period) < 0.01 && !!parts.dash.animation === !still) return
  parts.dash?.animation?.cancel()
  const animation = !still && typeof parts.ghost.animate === 'function'
    ? parts.ghost.animate([{ strokeDashoffset: '0' }, { strokeDashoffset: String(-period) }], { duration: 900, iterations: Infinity })
    : undefined
  parts.dash = { period, animation }
}
/** Move a label centred on a route off it, along the route's normal (the upper side),
 *  just far enough that its box clears the line by `gap`. */
export function besideRoute(at: { x: number; y: number }, route: Route, size: { width: number; height: number }, gap: number) {
  const dx = route.p2.x - route.p0.x, dy = route.p2.y - route.p0.y, length = Math.hypot(dx, dy) || 1
  let nx = -dy / length, ny = dx / length
  if (ny > 0 || (ny === 0 && nx > 0)) { nx = -nx; ny = -ny }
  const distance = size.width / 2 * Math.abs(nx) + size.height / 2 * Math.abs(ny) + gap
  return { x: at.x + nx * distance, y: at.y + ny * distance }
}
/** A pending access request: drawn dashed, with an arrowhead, until it is answered. */
const isRequest = (pulse: Pulse) => pulse.verb === 'requestAccess'

function routePath(route: Route, from: number, to: number): string {
  const steps = Math.max(2, Math.ceil((to - from) * 48))
  let d = ''
  for (let i = 0; i <= steps; i++) {
    const p = pointOnRoute(route, from + (to - from) * i / steps)
    d += `${i ? 'L' : 'M'}${p.x.toFixed(2)},${p.y.toFixed(2)}`
  }
  return d
}
const show = (el: SVGElement, opacity: number) => { el.style.opacity = String(Math.max(0, opacity)); el.style.display = opacity > 0.001 ? '' : 'none' }

/**
 * The geometry one layer draws in: world units for the canvas layer, screen
 * pixels for the voice layer (item 3, V-6). The drawing is the same in both.
 */
export interface PulseSpace {
  /** Size of one design pixel in this space. */
  unit: number
  /** The area a label must stay inside. */
  viewport: Rect
  /** A pulse end's rect: a window, or a zero-size rect at the voice point. */
  end(id: string): Rect | undefined
  /** The receiving end's rect, when it differs from `end` (a window with its open request panel). */
  arrivalEnd?(id: string): Rect | undefined
  /** What the arrival flash outlines; defaults to the end's rect. */
  flash?(id: string): Rect | undefined
  /** Windows with a live page, whose page rect hides pulses (C-1, C-8). */
  livePages: Array<{ nodeId: string; rect: Rect }>
  /** Windows a travelling head can cross, with their rects now (A1 REQ-023). */
  windows(): Iterable<[string, Rect]>
  /** Where a fading scrim's window is, including one just closed. */
  scrimRect(id: string): Rect | undefined
  /** When set, scrims and window flashes are clipped to it (the canvas, on screen). */
  clip?: Rect
  /** Ends whose flash is outside the clip (the voice point). */
  unclipped?(id: string): boolean
  /** Written into `pulseFrames` with each pulse's ends. */
  kind: 'world' | 'screen'
}
/** The elements a layer draws into. */
export interface LayerElements {
  svg: SVGSVGElement; labels: HTMLDivElement; maskId: string; clipId?: string
  /** A1 B.7 order: scrims over the windows, then pulses (masked), then flashes. */
  scrims: SVGGElement; pulses: SVGGElement; flashes: SVGGElement
}
export interface LayerMemory { pulses: Map<string, PulseParts>; scrims: Map<string, { level: number; rect: SVGRectElement }>; lastFrame: number }
export const createLayerMemory = (): LayerMemory => ({ pulses: new Map(), scrims: new Map(), lastFrame: 0 })

function dropPulse(mem: LayerMemory, id: string) {
  const parts = mem.pulses.get(id)
  if (parts) { parts.dash?.animation?.cancel(); parts.group.remove(); parts.flash.remove(); parts.label.remove() }
  mem.pulses.delete(id); pulseFrames.delete(id)
}
/** Remove everything a layer drew. */
export function clearLayer(mem: LayerMemory) {
  for (const id of [...mem.pulses.keys()]) dropPulse(mem, id)
  for (const scrim of mem.scrims.values()) scrim.rect.remove()
  mem.scrims.clear(); mem.lastFrame = 0
}
/** Remove pulses no longer on screen. */
export function dropStalePulses(mem: LayerMemory, pulses: Pulse[]) {
  const live = new Set(pulses.map(p => p.id))
  for (const id of [...mem.pulses.keys()]) if (!live.has(id)) dropPulse(mem, id)
}
/** Whether the layer needs animation frames: a pulse or a fading scrim is on screen (A1 INV-10). */
export const layerAnimating = (mem: LayerMemory, pulses: Pulse[], now = Date.now()) => pulses.some(pulse => pulseAnimating(pulse, now)) || mem.scrims.size > 0
/** A pulse with an end time is always moving or fading. A held one (no end time
 *  yet: a pending request pointer) is still only while it travels, rings and flashes. */
export const pulseAnimating = (pulse: Pulse, now: number) =>
  Number.isFinite(pulse.expiresAt) || pulse.closingAt !== undefined || now - pulse.launchedAt < PULSE_TRAVEL_MS + Math.max(PULSE.ringMs, PULSE.flashMs)

/** Draw one frame of a layer's pulses (A1 C-11, C-12, REQ-022, REQ-023). */
export function drawPulseFrame(layer: LayerElements, mem: LayerMemory, pulses: Pulse[], space: PulseSpace) {
  const now = Date.now(), still = reducedMotion()
  const dt = mem.lastFrame ? Math.min(100, Math.max(0, now - mem.lastFrame)) : 16
  mem.lastFrame = now
  const travelMs = still ? 0 : PULSE_TRAVEL_MS
  const { unit, viewport, livePages } = space
  const pages = livePages.map(page => page.rect)
  const { pulses: pulseLayer, flashes: flashLayer, scrims: scrimLayer } = layer
  const clip = layer.clipId && space.clip ? `url(#${layer.clipId})` : null
  if (clip && space.clip) {
    attributes(layer.svg.querySelector('[data-relation-clip]'), { x: space.clip.origin.x, y: space.clip.origin.y, width: space.clip.size.width, height: space.clip.size.height })
    scrimLayer.setAttribute('clip-path', clip)
  } else scrimLayer.removeAttribute('clip-path')
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  const scrimTargets = new Set<string>()
  for (const pulse of pulses) {
    const fromRect = space.end(pulse.from), toRect = space.arrivalEnd?.(pulse.to) ?? space.end(pulse.to)
    if (!fromRect || !toRect) continue
    let parts = mem.pulses.get(pulse.id)
    if (!parts) { parts = createPulse(pulse); mem.pulses.set(pulse.id, parts) }
    paint(parts, pulse.color)
    // Item 2 (E-1): each end is where the line between the two centres crosses that
    // window's edge, worked out every frame so the ends slide as windows move.
    // A zero-size end (the voice point) is its own edge point.
    const fromCentre = rectCentre(fromRect), toCentre = rectCentre(toRect)
    if (fromCentre.x === toCentre.x && fromCentre.y === toCentre.y) {
      // Two ends on one centre give no direction: draw nothing this frame.
      parts.group.remove(); parts.flash.remove(); parts.label.remove()
      continue
    }
    if (!parts.group.isConnected) pulseLayer.append(parts.group)
    if (!parts.flash.isConnected) flashLayer.append(parts.flash)
    const a = edgePoint(fromRect, toCentre), b = edgePoint(toRect, fromCentre)
    // A1 REQ-022 c3: the route is chosen once, at launch; it then follows the edge points.
    // The pulse's own windows' pages are left out: its ends sit on their edges (item 2).
    if (parts.candidate === undefined) {
      const others = livePages.filter(page => page.nodeId !== pulse.from && page.nodeId !== pulse.to).map(page => page.rect)
      const chosen = chooseRoute(a, b, others, unit)
      parts.candidate = chosen.candidate
      parts.masked = chosen.masked
    }
    const route = pulseRoute(a, b, parts.candidate, unit)
    for (const p of [route.p0, route.p1, route.p2]) { bounds.left = Math.min(bounds.left, p.x); bounds.top = Math.min(bounds.top, p.y); bounds.right = Math.max(bounds.right, p.x); bounds.bottom = Math.max(bounds.bottom, p.y) }
    const age = now - pulse.launchedAt
    const travel = travelMs ? clamp01(age / travelMs) : 1
    const at = ease(travel)
    const fade = now < pulse.fadeFrom ? 1 : clamp01(1 - (now - pulse.fadeFrom) / PULSE_FADE_MS)
    const closing = pulse.closingAt === undefined ? 1 : clamp01(1 - (now - pulse.closingAt) / PULSE_CLOSE_MS)
    parts.group.style.opacity = String(closing)
    // Route halo and ghost route, start to head (B.3).
    const span = routePath(route, 0, at)
    attributes(parts.routeHalo, { d: span, 'stroke-width': PULSE.routeHalo * unit }); show(parts.routeHalo, 0.85 * fade)
    if (parts.arrow) {
      const [dash, gap] = PULSE.requestDash
      attributes(parts.ghost, { d: span, 'stroke-width': PULSE.requestLine * unit, 'stroke-dasharray': `${dash * unit} ${gap * unit}` })
      marchDashes(parts, (dash + gap) * unit, still)
      show(parts.ghost, fade)
      // The head sits on the requested window's edge once the comet has arrived, pointing along the route's end.
      const tip = b, back = pointOnRoute(route, 0.97)
      const length = Math.hypot(tip.x - back.x, tip.y - back.y) || 1
      const ux = (tip.x - back.x) / length, uy = (tip.y - back.y) / length, size = PULSE.requestArrow * unit
      const baseX = tip.x - ux * size, baseY = tip.y - uy * size
      attributes(parts.arrow, { d: `M${tip.x},${tip.y}L${baseX - uy * size * 0.55},${baseY + ux * size * 0.55}L${baseX + uy * size * 0.55},${baseY - ux * size * 0.55}Z` })
      show(parts.arrow, travel < 1 ? 0 : fade)
    } else {
      attributes(parts.ghost, { d: span, 'stroke-width': PULSE.ghost * unit }); show(parts.ghost, fade)
    }
    const flying = travel < 1
    const tail = Math.max(0, at - PULSE.trailSpan)
    if (flying) attributes(parts.trailHalo, { d: routePath(route, tail, at), 'stroke-width': PULSE.trailHalo * unit })
    show(parts.trailHalo, flying ? 0.9 : 0)
    parts.trail.forEach((segment, i) => {
      const from = Math.max(0, at - PULSE.trailSpan * (1 - i / PULSE.trailSegments)), to = Math.max(0, at - PULSE.trailSpan * (1 - (i + 1) / PULSE.trailSegments))
      const visible = flying && to > from
      if (visible) attributes(segment, { d: routePath(route, from, to), 'stroke-width': (1 + 3 * (i + 1) / PULSE.trailSegments) * unit })
      show(segment, visible ? (i + 1) / PULSE.trailSegments * 0.95 : 0)
    })
    const head = pointOnRoute(route, at)
    attributes(parts.headHalo, { cx: head.x, cy: head.y, r: PULSE.headHalo * unit }); show(parts.headHalo, flying ? 0.9 : 0)
    attributes(parts.head, { cx: head.x, cy: head.y, r: PULSE.head * unit }); show(parts.head, flying ? 1 : 0)
    parts.head.style.filter = `drop-shadow(0 0 ${PULSE.glow * unit}px ${pulse.color})`
    attributes(parts.core, { cx: head.x, cy: head.y, r: PULSE.core * unit }); show(parts.core, flying ? 1 : 0)
    // Arrival ring, centred where the pulse lands on the receiving edge, and the flash (C-11).
    const ring = (age - travelMs) / PULSE.ringMs
    attributes(parts.ring, { cx: b.x, cy: b.y, r: (PULSE.ring[0] + (PULSE.ring[1] - PULSE.ring[0]) * clamp01(ring)) * unit, 'stroke-width': 2 * unit })
    show(parts.ring, !still && ring >= 0 && ring < 1 ? 1 - ring : 0)
    const flash = (age - travelMs) / PULSE.flashMs, target = space.flash?.(pulse.to) ?? toRect
    if (clip && !space.unclipped?.(pulse.to)) parts.flash.setAttribute('clip-path', clip); else parts.flash.removeAttribute('clip-path')
    if (target && flash >= 0 && flash < 1) {
      const out = (2 + 5 * flash) * unit
      attributes(parts.flash, { x: target.origin.x - out, y: target.origin.y - out, width: target.size.width + 2 * out, height: target.size.height + 2 * out, rx: (10 + 5 * flash) * unit, 'stroke-width': 2 * unit })
      parts.flash.style.filter = `drop-shadow(0 0 ${PULSE.glow * (1 - flash) * unit}px ${pulse.color})`
      show(parts.flash, 0.85 * (1 - flash) * closing)
    } else show(parts.flash, 0)
    // A1 REQ-023 c2: a window under the travelling head, other than either end, takes a scrim.
    const crossed: string[] = []
    if (flying) {
      const pad = PULSE.scrimPad * unit
      for (const [id, rect] of space.windows()) {
        if (id === pulse.from || id === pulse.to) continue
        if (head.x > rect.origin.x - pad && head.x < rect.origin.x + rect.size.width + pad && head.y > rect.origin.y - pad && head.y < rect.origin.y + rect.size.height + pad) {
          crossed.push(id); scrimTargets.add(id)
        }
      }
    }
    pulseFrames.set(pulse.id, { candidate: parts.candidate, masked: parts.masked, crossing: crossed, ends: { from: a, to: b }, space: space.kind })
    // Pulse label (C-12): in over 150 ms, held until 1000 ms after arrival, then out.
    const label = parts.label
    setLabelText(label, pulse)
    const holdUntil = pulse.fadeFrom + PULSE_LABEL_HOLD_MS
    const labelAlpha = Math.min(clamp01(age / 150), now < holdUntil ? 1 : clamp01(1 - (now - holdUntil) / (PULSE_FADE_MS - PULSE_LABEL_HOLD_MS))) * closing
    Object.assign(label.style, { opacity: String(labelAlpha), fontSize: `${12 * unit}px`, height: `${22 * unit}px`, lineHeight: `${22 * unit}px`, padding: `0 ${10 * unit}px`, borderRadius: `${999 * unit}px`,
      boxShadow: `inset 0 0 0 ${unit}px var(--rel-label-border-lit), 0 0 0 ${2 * unit}px var(--rel-under-dim), 0 ${6 * unit}px ${18 * unit}px ${-6 * unit}px var(--shadow-node)` })
    const count = label.querySelector<HTMLElement>('[data-relation-count]')
    if (count) count.style.marginLeft = `${4 * unit}px`
    if (!label.isConnected) layer.labels.append(label)
    const position = labelPositionOnRoute(route, viewport, { width: label.offsetWidth, height: 22 * unit }, 28 * unit, pages)
    // A request arrow's label sits beside the line, on its upper side, so it never hides the line or its head.
    const placed = position && parts.arrow ? besideRoute(position, route, { width: label.offsetWidth, height: 22 * unit }, 6 * unit) : position
    if (placed) { label.style.left = `${placed.x}px`; label.style.top = `${placed.y}px` } else label.remove()
  }
  // Scrims ease in fast and out slower (B.6: rate 14/s in, 4/s out).
  for (const id of new Set([...mem.scrims.keys(), ...scrimTargets])) {
    let scrim = mem.scrims.get(id)
    const rect = space.scrimRect(id)
    if (!scrim) { scrim = { level: 0, rect: svg('rect', { 'data-relation-scrim': id, fill: 'var(--rel-scrim)' }) }; mem.scrims.set(id, scrim) }
    const target = scrimTargets.has(id) ? 1 : 0
    scrim.level += (target - scrim.level) * Math.min(1, dt / 1000 * (target > scrim.level ? 14 : 4))
    if ((!target && scrim.level < 0.01) || !rect) { scrim.rect.remove(); mem.scrims.delete(id); continue }
    attributes(scrim.rect, { x: rect.origin.x - unit, y: rect.origin.y - unit, width: rect.size.width + 2 * unit, height: rect.size.height + 2 * unit, rx: 9 * unit })
    scrim.rect.style.opacity = String(scrim.level)
    if (!scrim.rect.isConnected) scrimLayer.append(scrim.rect)
  }
  // C-1 / C-8: one mask over the pulse group cuts every live page; scrims, flashes and labels stay unmasked.
  const mask = layer.svg.querySelector<SVGMaskElement>(`#${layer.maskId}`)!
  for (const cut of mask.querySelectorAll('[data-relation-mask-cut]')) cut.remove()
  if (pages.length && Number.isFinite(bounds.left)) {
    const margin = 40 * unit
    const box = { x: bounds.left - margin, y: bounds.top - margin, width: bounds.right - bounds.left + 2 * margin, height: bounds.bottom - bounds.top + 2 * margin }
    attributes(mask, box)
    attributes(mask.querySelector('[data-relation-mask-all]'), box)
    for (const page of pages) {
      const cut = document.createElementNS(SVG_NS, 'rect')
      attributes(cut, { 'data-relation-mask-cut': '', x: page.origin.x, y: page.origin.y, width: page.size.width, height: page.size.height, fill: 'black' })
      mask.append(cut)
    }
    pulseLayer.setAttribute('mask', `url(#${layer.maskId})`)
  } else pulseLayer.removeAttribute('mask')
}

export function drawToolPulse(group: SVGGElement, source: Rect, badge: Rect, motion: import('./toolMotion').ToolMotionFrame, unit: number, now: number) {
  const a = edgePoint(source, rectCentre(badge))
  const b = edgePoint(badge, rectCentre(source))
  const route = pulseRoute(a, b, 0, unit)
  const part = <T extends SVGElement>(name: string) => group.querySelector<T>(`[data-tool-part="${name}"]`)!
  const set = (name: string, attrs: Record<string, number | string>, opacity: number) => {
    const element = part(name)
    attributes(element, attrs)
    show(element, opacity)
  }
  const still = reducedMotion()
  const color = motion.event.color
  const progress = still && motion.line > 0 ? 1 : ease(motion.line)
  const d = routePath(route, 0, progress)
  group.style.opacity = String(motion.opacity)
  set('halo', { d, 'stroke-width': 5.5 * unit }, progress > 0 ? .85 : 0)
  set('line', { d, stroke: color, 'stroke-width': 1.5 * unit }, progress > 0 ? .75 : 0)

  for (const direction of ['out', 'reply'] as const) {
    const wave = motion[direction]
    const age = wave ? now - wave.at : Infinity
    const finish = wave?.duration ?? 0
    const flying = !still && age < finish
    const step = flying ? ease(clamp01(age / finish)) : 1
    const head = direction === 'out' ? step : 1 - step
    const tail = direction === 'out' ? Math.max(0, head - (wave?.big ? .24 : .14))
      : Math.min(1, head + (wave?.big ? .24 : .14))
    const trail = routePath(route, tail, head)
    const point = pointOnRoute(route, head)
    const size = wave?.big ? 5 : 3
    set(`${direction}-trail`, { d: trail, stroke: color, 'stroke-width': size * unit * .75 }, flying ? .8 : 0)
    set(`${direction}-head`, { cx: point.x, cy: point.y, r: size * unit, fill: color }, flying ? 1 : 0)
    part(`${direction}-head`).style.filter = `drop-shadow(0 0 ${size * unit}px ${color})`
    const hit = direction === 'out' ? b : a
    const ringAge = age - finish
    const ringDuration = wave?.big ? 700 : 450
    const ring = clamp01(ringAge / ringDuration)
    set(`${direction}-ring`, { cx: hit.x, cy: hit.y, r: ((wave?.big ? 4 : 3) + (wave?.big ? 20 : 9) * ring) * unit,
      stroke: color, 'stroke-width': 2 * unit }, !still && ringAge >= 0 ? (1 - ring) : 0)
    const flash = clamp01(ringAge / 900)
    const target = direction === 'out' ? badge : source
    const outset = (2 + 5 * flash) * unit
    set(`${direction}-flash`, { x: target.origin.x - outset, y: target.origin.y - outset, rx: 12 * unit,
      width: target.size.width + 2 * outset, height: target.size.height + 2 * outset,
      stroke: color, 'stroke-width': 2 * unit }, !still && wave?.big && ringAge >= 0 ? .85 * (1 - flash) : 0)
  }
  const failedAge = now - (motion.failureAt ?? -Infinity)
  set('failure', { cx: b.x, cy: b.y, r: (4 + 20 * clamp01(failedAge / 700)) * unit, 'stroke-width': 2 * unit },
    !still && failedAge >= 0 ? 1 - clamp01(failedAge / 700) : 0)
  return { label: pointOnRoute(route, .5), showLabel: progress > 0 && Math.hypot(a.x - b.x, a.y - b.y) >= 110 * unit }
}
