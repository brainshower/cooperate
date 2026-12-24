// @vitest-environment jsdom
// Toolbar and Sidebar REQ-005 — Test Plan §4.1.5. The voice point follows the
// toolbar's Voice button (it replaced the right rail's microphone icon).
import { afterEach, describe, expect, it } from 'vitest'
import { readVoicePoint, resolveVoicePoint, VOICE_FALLBACK_INSET, type Box, type VoicePointMemory, type VoicePointSources } from './voicePoint'

const box = (left: number, top: number, right: number, bottom: number): Box => ({ left, top, right, bottom })
const rectOf = (b: Box) => () => ({ ...b, x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top, toJSON: () => b }) as DOMRect
const ui = (changes: Partial<NonNullable<VoicePointSources['ui']>> = {}): NonNullable<VoicePointSources['ui']> =>
  ({ rightSidebarHidden: false, activeRightSidebarView: null, ...changes })

afterEach(() => { document.body.innerHTML = '' })

function el(parent: Element, attrs: Record<string, string>, rect?: Box): HTMLElement {
  const node = document.createElement('div')
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value)
  if (rect) node.getBoundingClientRect = rectOf(rect)
  parent.append(node)
  return node
}
/** A canvas area holding its canvas container and its toolbar's Voice button,
 *  as CanvasPanel renders them (the toolbar is the container's sibling). */
function canvasArea(parent: Element, canvas: Box, button: Box | null, toolbarAttrs: Record<string, string> = {}) {
  const area = el(parent, { 'data-canvas-area': '' }, canvas)
  const container = el(area, { 'data-canvas-container': '' }, canvas)
  if (button) el(el(area, { 'data-toolbar-layout': 'horizontal', ...toolbarAttrs }), { 'data-toolbar-voice': '' }, button)
  return { area, container }
}

describe('voice point', () => {
  it('T-U-011 closed: the point is the centre of the Voice button in the given canvas', () => {
    const { container } = canvasArea(document.body, box(300, 0, 1100, 800), box(700, 750, 736, 786))
    expect(readVoicePoint(container, {}, { ui: ui() })).toStrictEqual({ x: 718, y: 768 })
  })

  it('T-U-011 with two canvases each returns its own button, never a nested canvas\'s', () => {
    const left = canvasArea(document.body, box(0, 0, 600, 800), box(280, 750, 316, 786))
    const right = canvasArea(document.body, box(600, 0, 1200, 800), box(880, 750, 916, 786))
    expect(readVoicePoint(left.container, {}, { ui: ui() })).toStrictEqual({ x: 298, y: 768 })
    expect(readVoicePoint(right.container, {}, { ui: ui() })).toStrictEqual({ x: 898, y: 768 })
    // A nested canvas inside the left one: its button comes first in the DOM, and is not the outer canvas's.
    const outer = canvasArea(document.body, box(0, 0, 900, 800), null)
    const nested = canvasArea(outer.container, box(100, 100, 500, 400), box(280, 350, 316, 386))
    el(el(outer.area, { 'data-toolbar-layout': 'horizontal' }), { 'data-toolbar-voice': '' }, box(430, 750, 466, 786))
    expect(readVoicePoint(outer.container, {}, { ui: ui() })).toStrictEqual({ x: 448, y: 768 })
    expect(readVoicePoint(nested.container, {}, { ui: ui() })).toStrictEqual({ x: 298, y: 368 })
  })

  it('T-U-012 open: the panel\'s canvas-facing edge at the button\'s height', () => {
    const { container } = canvasArea(document.body, box(300, 0, 760, 800), box(500, 750, 536, 786))
    el(document.body, { 'data-sidebar-side': 'right' }, box(760, 0, 1100, 800))
    expect(readVoicePoint(container, {}, { ui: ui({ activeRightSidebarView: 'cateAgent' }) })).toStrictEqual({ x: 760, y: 768 })
  })

  it('T-U-012 compact with its fly-out closed: the canvas edge at the remembered height, or the fallback before any', () => {
    const area = canvasArea(document.body, box(300, 0, 600, 800), null)
    const hidden = el(area.area, { 'aria-hidden': 'true' })
    el(el(hidden, { 'data-toolbar-layout': 'compact' }), { 'data-toolbar-voice': '' }, box(316, 500, 352, 536))
    expect(readVoicePoint(area.container, {}, { ui: ui() })).toStrictEqual({ x: 600, y: 800 - VOICE_FALLBACK_INSET })
    const memory: VoicePointMemory = { y: 640 }
    expect(readVoicePoint(area.container, memory, { ui: ui() })).toStrictEqual({ x: 600, y: 640 })
    // Opened fly-out: the button counts again.
    hidden.setAttribute('aria-hidden', 'false')
    expect(readVoicePoint(area.container, memory, { ui: ui() })).toStrictEqual({ x: 334, y: 518 })
  })

  it('T-U-012 no Voice button in this window (a detached window): the canvas right edge', () => {
    const { container } = canvasArea(document.body, box(0, 0, 900, 700), null)
    expect(readVoicePoint(container, {}, { ui: ui() })).toStrictEqual({ x: 900, y: 700 - VOICE_FALLBACK_INSET })
    // Voice open in the main window cannot be seen from here either.
    expect(readVoicePoint(container, { y: 300 }, { ui: ui({ activeRightSidebarView: 'cateAgent' }) })).toStrictEqual({ x: 900, y: 300 })
  })

  it('T-U-012 a hidden rail: the canvas edge at the last height; a rail button on screen is used when the canvas has none', () => {
    const { container } = canvasArea(document.body, box(0, 0, 1060, 800), null)
    const rail = el(document.body, { 'data-sidebar-side': 'right' }, box(1060, 0, 1100, 800))
    const mic = el(rail, { 'data-toolbar-voice': '' }, box(1064, 300, 1096, 332))
    const memory: VoicePointMemory = {}
    expect(readVoicePoint(container, memory, { ui: ui() })).toStrictEqual({ x: 1080, y: 316 })
    // Hidden: the rail is clipped to width 0 but its button keeps its 32 px box,
    // pushed past the window's edge. A hidden rail's button is never the point.
    mic.getBoundingClientRect = rectOf(box(1100, 300, 1132, 332))
    expect(readVoicePoint(container, memory, { ui: ui({ rightSidebarHidden: true, activeRightSidebarView: 'cateAgent' }) })).toStrictEqual({ x: 1060, y: 316 })
    expect(readVoicePoint(container, memory, { ui: ui({ rightSidebarHidden: true }) })).toStrictEqual({ x: 1060, y: 316 })
  })

  it('T-U-012 a button with no size yet is not a measurement', () => {
    expect(resolveVoicePoint({ state: 'button', canvas: box(0, 0, 800, 600), button: box(0, 0, 0, 0) }, {})).toStrictEqual({ x: 800, y: 600 - VOICE_FALLBACK_INSET })
  })
})
