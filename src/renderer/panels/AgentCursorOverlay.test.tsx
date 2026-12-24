// Test Plan: phase-3-attribution §4.3, phase-3-attribution §4.5, phase-3-attribution §7
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emitAgentCursor, type AgentCursorEvent, type AgentCursorKind } from '../lib/browser/agentCursor'
import {
  ACCENT_COLORS, ACCENT_PALETTE, NEUTRAL_ACTOR_COLOR,
  actorColorPresentation, withAlpha,
} from '../../shared/colors'
import { mergeThemeApp } from '../../shared/themeResolution'
import { DEFAULT_DARK_THEME_ID, DEFAULT_LIGHT_THEME_ID } from '../../shared/themes'
import { applyTheme, getActiveTheme } from '../lib/themeManager'
import {
  AGENT_CURSOR_VERBS, CHIP_LABEL_SCALE, CURSOR_NAME_MAX, UNATTRIBUTED_CURSOR_KEY,
  AgentCursorOverlay,
} from './AgentCursorOverlay'
import { createCanvasStore } from '../stores/canvasStore'
import { t } from '../../shared/i18n'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const A = { id: 'agent:a', displayName: 'Builder', kind: 'agent' as const, color: ACCENT_PALETTE[1].workspace }
const B = { id: 'human:matt', displayName: 'Matt', kind: 'human' as const, color: ACCENT_PALETTE[4].workspace }
const C = { id: 'agent:c', displayName: 'Reviewer', kind: 'agent' as const, color: ACCENT_PALETTE[6].workspace }
let host: HTMLDivElement
let root: Root
let initialThemeId: string

function render(
  props: { scale?: number; ownerId?: string | null; onVisibilityChange?: (visible: boolean) => void } = {},
  // Canvas zoom is never a prop in production — it reaches the overlay through the
  // canvas store — so tests that vary it must go through the real provider. Omitted
  // means no canvas above the panel, which is a detached dock window or a plain tab.
  canvasZoom?: number,
): void {
  const overlay = <AgentCursorOverlay panelId="browser-1" {...props} />
  if (canvasZoom === undefined) {
    act(() => root.render(overlay))
    return
  }
  const store = createCanvasStore()
  act(() => store.setState({ zoomLevel: canvasZoom }))
  act(() => root.render(<CanvasStoreProvider store={store}>{overlay}</CanvasStoreProvider>))
}
/** The scale factor the chip applies to itself, read back off the rendered node. */
function chipScaleOf(id: string): number {
  const match = /scale\(([-0-9.]+)\)/.exec(chip(id).style.transform)
  expect(match, `no scale() in transform: ${chip(id).style.transform}`).not.toBeNull()
  return Number(match![1])
}
function emit(event: AgentCursorEvent, panel = 'browser-1'): void {
  act(() => emitAgentCursor(panel, event))
}
function pointer(id: string): HTMLElement {
  const node = host.querySelector<HTMLElement>(`[data-agent-cursor][data-actor-id="${id}"]`)
  expect(node).not.toBeNull()
  return node!
}
function chip(id: string): HTMLElement {
  const node = host.querySelector<HTMLElement>(`[data-agent-cursor-chip][data-actor-id="${id}"]`)
  expect(node).not.toBeNull()
  return node!
}
function text(): string {
  const clone = host.cloneNode(true) as HTMLElement
  clone.querySelectorAll('style').forEach((node) => node.remove())
  return clone.textContent ?? ''
}
function cssColor(value: string): string {
  const probe = document.createElement('span')
  probe.style.color = value
  return probe.style.color
}

beforeEach(() => {
  vi.useFakeTimers()
  initialThemeId = getActiveTheme().id
  host = document.createElement('div')
  Object.defineProperty(host, 'clientWidth', { configurable: true, value: 500 })
  document.body.appendChild(host)
  root = createRoot(host)
  render()
})
afterEach(() => {
  act(() => root.unmount())
  vi.clearAllTimers()
  vi.useRealTimers()
  host.remove()
  if (getActiveTheme().id !== initialThemeId) applyTheme(initialThemeId)
})

describe('AgentCursorOverlay Phase 3.3', () => {
  it('T-U-3.3.01 renders two actor-keyed pointers on one panel', () => {
    emit({ kind: 'click', x: 40, y: 30, label: '', actor: A })
    emit({ kind: 'type', x: 200, y: 120, label: '', actor: B })
    expect(host.querySelectorAll('[data-agent-cursor]')).toHaveLength(2)
    expect([...host.querySelectorAll('[data-agent-cursor]')].map((n) => n.getAttribute('data-actor-id'))).toStrictEqual([A.id, B.id])
  })

  it('T-U-3.3.02 retains three distinct actors', () => {
    ;[A, B, C].forEach((actor, i) => emit({ kind: 'move', x: 20 + i * 40, y: 30, label: '', actor }))
    expect(host.querySelectorAll('[data-agent-cursor]')).toHaveLength(3)
    ;[A, B, C].forEach((actor) => expect(pointer(actor.id)).not.toBeNull())
  })

  it('T-U-3.3.03 coalesces missing coordinates per actor only', () => {
    emit({ kind: 'move', x: 35, y: 45, label: '', actor: A })
    emit({ kind: 'move', x: 310, y: 210, label: '', actor: B })
    emit({ kind: 'press', label: '', actor: A })
    expect([pointer(A.id).style.left, pointer(A.id).style.top]).toStrictEqual(['35px', '45px'])
    expect(pointer(B.id).style.left).toBe('310px')
    emit({ kind: 'press', label: '', actor: B })
    expect([pointer(B.id).style.left, pointer(B.id).style.top]).toStrictEqual(['310px', '210px'])
    expect(pointer(A.id).style.left).toBe('35px')
  })

  it('T-U-3.3.04 ignores events for another panel', () => {
    emit({ kind: 'move', x: 40, y: 30, label: '', actor: A }, 'browser-2')
    expect(host.querySelectorAll('[data-agent-cursor]')).toHaveLength(0)
  })

  it('T-U-3.3.05 attributes each ripple to its actor colour and identity', () => {
    emit({ kind: 'click', x: 40, y: 30, label: '', actor: A })
    emit({ kind: 'click', x: 140, y: 80, label: '', actor: B })
    for (const actor of [A, B]) {
      const ripple = host.querySelector<HTMLElement>(`[data-agent-ripple][data-actor-id="${actor.id}"]`)
      expect(ripple?.style.borderColor).toBe(withAlpha(actor.color, 0.9))
      expect(chip(actor.id).textContent).toContain(actor.displayName)
    }
  })

  it('T-U-3.3.06 uses the stored actor colour for the pointer with identity text', () => {
    emit({ kind: 'move', x: 40, y: 30, label: '', actor: A })
    expect(pointer(A.id).querySelector('path')?.getAttribute('fill')).toBe(A.color)
    expect(chip(A.id).textContent).toContain(A.displayName)
  })

  it('T-U-3.3.07 derives target border, shadow and fill from actor colour', () => {
    emit({ kind: 'click', x: 40, y: 30, rect: [20, 20, 80, 24], label: '', actor: A })
    const target = host.querySelector<HTMLElement>(`[data-agent-target][data-actor-id="${A.id}"]`)!
    expect(target.style.borderColor).toBe(withAlpha(A.color, 0.9))
    expect(target.style.boxShadow).toContain(withAlpha(A.color, 0.18))
    expect(target.style.boxShadow).toContain(withAlpha(A.color, 0.35))
    expect(target.style.backgroundColor).toBe(withAlpha(A.color, 0.08))
    expect(chip(A.id).textContent).toContain(A.displayName)
  })

  it('T-U-3.3.08 colours the drag line and endpoint from the actor', () => {
    emit({ kind: 'drag', x: 20, y: 30, toX: 140, toY: 80, label: '', actor: B })
    const drag = host.querySelector(`[data-agent-drag][data-actor-id="${B.id}"]`)!
    expect(drag.querySelector('line')?.getAttribute('stroke')).toBe(withAlpha(B.color, 0.75))
    expect(drag.querySelector('circle')?.getAttribute('fill')).toBe(withAlpha(B.color, 0.9))
    expect(chip(B.id).textContent).toContain(B.displayName)
  })

  it('T-U-3.3.09 colours both double-click ripples from the actor', () => {
    emit({ kind: 'dblclick', x: 20, y: 30, label: '', actor: C })
    const ripples = host.querySelectorAll<HTMLElement>(`[data-agent-ripple][data-actor-id="${C.id}"]`)
    expect(ripples).toHaveLength(2)
    expect([...ripples].every((n) => n.style.borderColor === withAlpha(C.color, 0.9))).toBe(true)
    expect(chip(C.id).textContent).toContain(C.displayName)
  })

  it('T-U-3.3.10 retains white stroke and drop shadow at every palette hue', () => {
    ACCENT_PALETTE.forEach((slot, i) => emit({ kind: 'move', x: 20 + i * 25, y: 30, label: '', actor: { ...A, id: `agent:${i}`, color: slot.workspace } }))
    ACCENT_PALETTE.forEach((slot, i) => {
      const marker = pointer(`agent:${i}`)
      expect(marker.querySelector('path')?.getAttribute('fill')).toBe(slot.workspace)
      expect(marker.querySelector('path')?.getAttribute('stroke')).toBe('#fff')
      expect(marker.querySelector<SVGElement>('svg')?.style.filter).toContain('drop-shadow')
      expect(chip(`agent:${i}`).textContent).toContain(A.displayName)
    })
  })

  it('T-U-3.3.11 renders name, kind, verb and actor hook', () => {
    emit({ kind: 'click', x: 40, y: 30, label: 'secret', actor: A })
    expect(chip(A.id).textContent).toContain(A.displayName)
    expect(chip(A.id).querySelector('[data-actor-kind]')?.textContent).toBe(A.kind)
    expect(chip(A.id).textContent).toContain(t(AGENT_CURSOR_VERBS.click))
    expect(chip(A.id).dataset.actorId).toBe(A.id)
    expect(chip(A.id).style.backgroundColor).toBe(cssColor(A.color))
  })

  it('T-U-3.3.12 renders the mapped verb for all eight non-done kinds', () => {
    const kinds = Object.keys(AGENT_CURSOR_VERBS).filter((k) => k !== 'done') as AgentCursorKind[]
    kinds.forEach((kind, i) => emit({ kind, x: 15 + i * 20, y: 25, label: 'wrong verb', actor: { ...A, id: `actor:${kind}` } }))
    kinds.forEach((kind) => {
      expect(chip(`actor:${kind}`).textContent).toContain(t(AGENT_CURSOR_VERBS[kind]))
      expect(chip(`actor:${kind}`).textContent).toContain(A.displayName)
    })
  })

  it('T-U-3.3.13 types the verb mapping as a total Record', () => {
    const source = readFileSync(path.join(process.cwd(), 'src/renderer/panels/AgentCursorOverlay.tsx'), 'utf8')
    expect(source).toMatch(/AGENT_CURSOR_VERBS:\s*Record<AgentCursorKind, AppKey>/)
    expect(Object.keys(AGENT_CURSOR_VERBS).sort()).toStrictEqual(['click', 'dblclick', 'done', 'drag', 'hover', 'move', 'press', 'scroll', 'type'])
  })

  it('T-U-3.3.14 renders no chip after done', () => {
    emit({ kind: 'move', x: 40, y: 30, label: '', actor: A })
    emit({ kind: 'done', label: '', actor: A })
    expect(host.querySelector(`[data-agent-cursor-chip][data-actor-id="${A.id}"]`)).toBeNull()
  })

  it('T-U-3.3.15 excludes the raw-label corpus from rendered text', () => {
    const corpus = [['click @s2e5', '@s2e5'], ['type "private value"', 'private value'], ['click #account > button', '#account'], ['type "hunter2-password"', 'hunter2-password']] as const
    corpus.forEach(([label], i) => emit({ kind: i % 2 ? 'type' : 'click', x: 30 + i * 30, y: 30, label, actor: { ...A, id: `secret:${i}` } }))
    corpus.forEach(([label, fragment]) => {
      expect(text()).not.toContain(label)
      expect(text()).not.toContain(fragment)
    })
    expect(text()).toContain(A.displayName)
  })

  it('T-U-3.3.16 excludes labels from title, aria and data attributes', () => {
    const label = 'click [data-password="private value"]'
    emit({ kind: 'click', x: 40, y: 30, label, actor: A })
    const values = [...host.querySelectorAll('*')].flatMap((node) => [...node.attributes]
      .filter((a) => a.name === 'title' || a.name.startsWith('aria-') || a.name.startsWith('data-')).map((a) => a.value))
    expect(values.join(' ')).not.toContain(label)
    expect(values.join(' ')).not.toContain('private value')
    expect(chip(A.id).textContent).toContain(A.displayName)
  })

  it('T-U-3.3.17 keeps chips in the pointer-events-none layer', () => {
    emit({ kind: 'move', x: 40, y: 30, label: '', actor: A })
    const layer = host.querySelector<HTMLElement>('[data-agent-cursor-layer]')!
    expect(layer.style.pointerEvents).toBe('none')
    expect(layer.contains(chip(A.id))).toBe(true)
    const descendants = [...layer.querySelectorAll<HTMLElement>('*')]
    expect(descendants.every((n) => n.style.pointerEvents !== 'auto')).toBe(true)
    expect(descendants.every((n) => !n.classList.contains('pointer-events-auto'))).toBe(true)
    expect(chip(A.id).style.pointerEvents).not.toBe('auto')
    expect(chip(A.id).classList.contains('pointer-events-auto')).toBe(false)
  })

  it('T-U-3.3.18 attributed done clears one actor only', () => {
    emit({ kind: 'move', x: 40, y: 30, label: '', actor: A })
    emit({ kind: 'move', x: 80, y: 60, label: '', actor: B })
    emit({ kind: 'done', label: '', actor: A })
    expect(host.querySelector(`[data-agent-cursor][data-actor-id="${A.id}"]`)).toBeNull()
    expect(pointer(B.id)).not.toBeNull()
  })

  it('T-U-3.3.19 actor-less done clears every actor', () => {
    emit({ kind: 'move', x: 40, y: 30, label: '', actor: A })
    emit({ kind: 'move', x: 80, y: 60, label: '', actor: B })
    emit({ kind: 'done', label: '' })
    expect(host.querySelectorAll('[data-agent-cursor]')).toHaveLength(0)
  })

  it('T-U-3.3.20 reports visible until the last actor clears', () => {
    const changed = vi.fn()
    render({ onVisibilityChange: changed })
    emit({ kind: 'move', x: 40, y: 30, label: '', actor: A })
    emit({ kind: 'move', x: 80, y: 60, label: '', actor: B })
    emit({ kind: 'done', label: '', actor: A })
    expect(changed).toHaveBeenLastCalledWith(true)
    emit({ kind: 'done', label: '', actor: B })
    expect(changed.mock.calls.map(([visible]) => visible)).toStrictEqual([true, false])
  })

  it('T-U-3.3.21 unsubscribes and reports false on unmount', () => {
    const changed = vi.fn()
    render({ onVisibilityChange: changed })
    emit({ kind: 'move', x: 40, y: 30, label: '', actor: A })
    act(() => root.unmount())
    expect(changed).toHaveBeenLastCalledWith(false)
    expect(() => emitAgentCursor('browser-1', { kind: 'move', x: 1, y: 1, label: '', actor: B })).not.toThrow()
    root = createRoot(host)
  })

  it('T-U-3.5.03 unmount unsubscribes before a detached-window overlay takes over', () => {
    const mainVisibility = vi.fn()
    render({ onVisibilityChange: mainVisibility })
    emit({ kind: 'move', x: 40, y: 30, label: '', actor: A })
    expect(mainVisibility).toHaveBeenLastCalledWith(true)

    act(() => root.unmount())
    expect(mainVisibility).toHaveBeenLastCalledWith(false)
    const callsAfterUnmount = mainVisibility.mock.calls.length

    root = createRoot(host)
    const dockVisibility = vi.fn()
    render({ onVisibilityChange: dockVisibility })
    emit({ kind: 'move', x: 80, y: 60, label: '', actor: B })

    expect(mainVisibility).toHaveBeenCalledTimes(callsAfterUnmount)
    expect(dockVisibility).toHaveBeenLastCalledWith(true)
    expect(pointer(B.id)).not.toBeNull()
  })

  it('AUX-3.5.01 clears the previous actor cursor when panel ownership changes', () => {
    render({ ownerId: A.id })
    emit({ kind: 'move', x: 40, y: 30, label: '', actor: A })
    expect(pointer(A.id)).not.toBeNull()

    render({ ownerId: B.id })

    expect(host.querySelectorAll('[data-agent-cursor]')).toHaveLength(0)
  })

  it('T-U-3.3.24 renders a missing actor colour neutrally', () => {
    const malformed = { ...A, id: 'agent:malformed', color: undefined } as unknown as typeof A
    expect(() => emit({ kind: 'move', x: 40, y: 30, label: '', actor: malformed })).not.toThrow()
    expect(pointer(malformed.id).querySelector('path')?.getAttribute('fill')).toBe(NEUTRAL_ACTOR_COLOR)
    expect(chip(malformed.id).textContent).toContain(malformed.displayName)
  })

  it('T-U-3.3.25 keeps a reserved-id actor separate from unattributed state', () => {
    emit({ kind: 'move', x: 40, y: 30, label: '' })
    const collision = { ...A, id: UNATTRIBUTED_CURSOR_KEY }
    expect(() => emit({ kind: 'move', x: 80, y: 60, label: '', actor: collision })).not.toThrow()
    expect(host.querySelectorAll('[data-agent-cursor]')).toHaveLength(2)
    expect(host.querySelector('[data-agent-cursor][data-attribution="unattributed"]')).not.toBeNull()
    expect(pointer(collision.id).querySelector('path')?.getAttribute('fill')).toBe(collision.color)
  })

  it('T-U-3.3.26 flips the chip left near the right edge', () => {
    emit({ kind: 'move', x: 480, y: 30, label: '', actor: A })
    expect(chip(A.id).dataset.chipSide).toBe('left')
    expect(chip(A.id).style.transform).toContain('translateX(-100%)')
  })

  it('T-U-3.3.27 positions the chip beyond the target rect', () => {
    emit({ kind: 'click', x: 40, y: 30, rect: [20, 20, 80, 24], label: '', actor: A })
    expect(Number.parseFloat(chip(A.id).style.left)).toBeGreaterThan(100)
    expect(chip(A.id).textContent).toContain(A.displayName)
  })

  it('T-U-3.3.28 truncates long names at the stated budget', () => {
    const long = 'A'.repeat(CURSOR_NAME_MAX + 8)
    emit({ kind: 'move', x: 40, y: 30, label: '', actor: { ...A, displayName: long } })
    expect(chip(A.id).querySelector('[data-actor-name]')?.textContent).toBe(`${'A'.repeat(CURSOR_NAME_MAX - 1)}…`)
  })

  it('T-U-3.3.29 holds the chip at a constant on-screen size under every zoom', () => {
    // D-11: the chip is a tracking aid, not page content. Whatever the two zooms
    // above it do, the product must come back to CHIP_LABEL_SCALE — including the
    // zoomed-IN cases, which the superseded version of this case never covered and
    // where the old `max(1, ...)` floor let the chip grow.
    const matrix: Array<{ scale: number; canvasZoom?: number }> = [
      { scale: 1 },                          // no canvas at all (detached window)
      { scale: 1, canvasZoom: 1 },
      { scale: 1, canvasZoom: 0.75 },
      { scale: 1, canvasZoom: 0.5 },
      { scale: 1, canvasZoom: 0.3 },         // ZOOM_MIN — the worst legal case
      { scale: 0.5, canvasZoom: 1 },
      { scale: 0.5, canvasZoom: 0.5 },       // both zooms at once
      { scale: 1, canvasZoom: 2 },           // zoomed in: must SHRINK, not stay at 1
      { scale: 2, canvasZoom: 1.5 },
    ]
    for (const { scale, canvasZoom } of matrix) {
      render({ scale }, canvasZoom)
      emit({ kind: 'move', x: 40, y: 30, label: '', actor: A })
      const applied = chipScaleOf(A.id) * scale * (canvasZoom ?? 1)
      expect(applied, `scale=${scale} canvasZoom=${canvasZoom ?? 'none'}`)
        .toBeCloseTo(CHIP_LABEL_SCALE, 10)
    }
  })

  it('T-U-3.3.29b scales chip furniture with the chip so the lanes cannot re-collide', () => {
    // The lane offsets are what keep three actors' chips apart. If they stay in page
    // coordinates while the chip stops shrinking, the chips collide again as the
    // canvas zooms out — the T-M-3.3.02 failure, reintroduced silently.
    const lanesAt = (canvasZoom: number): number[] => {
      render({ scale: 1 }, canvasZoom)
      ;[A, B, C].forEach((actor) => emit({ kind: 'move', x: 40, y: 30, label: '', actor }))
      return [A, B, C].map((actor) => parseFloat(chip(actor.id).style.top))
    }
    const gapsAtFullZoom = lanesAt(1)
    const gapsAtHalfZoom = lanesAt(0.5)
    const spread = (tops: number[]): number => Math.max(...tops) - Math.min(...tops)
    // Halving canvas zoom doubles the chip, so it must double the lane spread too:
    // on screen, the separation a reader sees is unchanged.
    expect(spread(gapsAtHalfZoom)).toBeCloseTo(spread(gapsAtFullZoom) * 2, 6)
    expect(spread(gapsAtFullZoom)).toBeGreaterThan(0)
  })

  it('T-U-3.3.34 routes chip size through one named labelScale, not a render-site literal', () => {
    // The seam a future Settings control binds to (OQ-5). If someone inlines the
    // value at the render site again, this case stops agreeing with the constant.
    render({ scale: 1 }, 1)
    emit({ kind: 'move', x: 40, y: 30, label: '', actor: A })
    expect(chipScaleOf(A.id)).toBeCloseTo(CHIP_LABEL_SCALE, 10)
    render({ scale: 1 }, 0.5)
    expect(chipScaleOf(A.id)).toBeCloseTo(CHIP_LABEL_SCALE * 2, 10)
  })

  it('T-U-3.3.30 offsets three overlapping chips into collision lanes', () => {
    ;[A, B, C].forEach((actor) => emit({ kind: 'move', x: 40, y: 30, label: '', actor }))
    expect(new Set([A, B, C].map((actor) => chip(actor.id).style.top)).size).toBe(3)
  })

  it('T-U-3.3.35 keeps every chip on the panel at ZOOM_MIN, where it no longer fits by flipping', () => {
    // The overlay root is overflow-hidden, so off-panel means invisible, not
    // "hanging off the edge". Chips may overlap each other; they may not vanish.
    // Asserts the property (on the panel) rather than the placement arithmetic.
    for (const canvasZoom of [1, 0.5, 0.3]) {
      render({ scale: 1 }, canvasZoom)
      ;[A, B, C].forEach((actor) => emit({ kind: 'move', x: 40, y: 30, label: '', actor }))
      for (const actor of [A, B, C]) {
        const node = chip(actor.id)
        const flipped = node.dataset.chipSide === 'left'
        const width = 184 * chipScaleOf(actor.id)
        const visualLeft = parseFloat(node.style.left) - (flipped ? width : 0)
        expect(visualLeft, `${actor.id} at canvasZoom=${canvasZoom}`).toBeGreaterThanOrEqual(0)
        // host.clientWidth is 500 in this harness; a chip wider than the panel is
        // pinned at the left edge so the actor's name is the part that survives.
        expect(visualLeft).toBeLessThanOrEqual(Math.max(0, 500 - width) + 0.001)
      }
    }
  })

  it('T-U-3.3.30b keeps the three collision lanes distinct at ZOOM_MIN', () => {
    // The lanes were only ever exercised at zoom 1, which is where a constant-size
    // chip is least likely to swamp them. 0.3 is the zoom the product allows.
    render({ scale: 1 }, 0.3)
    ;[A, B, C].forEach((actor) => emit({ kind: 'move', x: 40, y: 30, label: '', actor }))
    expect(new Set([A, B, C].map((actor) => chip(actor.id).style.top)).size).toBe(3)
  })

  it('T-U-3.3.31 migrates click feedback without exposing command text', () => {
    emit({ kind: 'click', x: 40, y: 30, rect: [20, 20, 80, 24], label: 'click @s2e5', actor: B })
    expect(host.querySelector('[data-agent-effect="click"]')).not.toBeNull()
    // Spec REQ-018 permits the verb token; the diagnostic label and ref remain forbidden.
    expect(text()).toContain(t(AGENT_CURSOR_VERBS.click))
    expect(text()).not.toContain('click @s2e5')
    expect(text()).not.toContain('@s2e5')
    expect(text()).not.toContain('Agent')
  })

  it('T-U-3.3.32 migrates type feedback without exposing entered text', () => {
    emit({ kind: 'type', x: 60, y: 50, rect: [25, 35, 120, 30], label: 'type "private value"', actor: A })
    expect(host.querySelector('[data-agent-effect="type"]')).not.toBeNull()
    // Spec REQ-018 permits the type verb, never the diagnostic label payload.
    expect(text()).toContain(t(AGENT_CURSOR_VERBS.type))
    expect(text()).not.toContain('private value')
  })

  it('T-U-3.3.33 shares the sole actor-colour accessor with overlay and badge', () => {
    const colors = readFileSync(path.join(process.cwd(), 'src/shared/colors.ts'), 'utf8')
    const overlay = readFileSync(path.join(process.cwd(), 'src/renderer/panels/AgentCursorOverlay.tsx'), 'utf8')
    const badge = readFileSync(path.join(process.cwd(), 'src/renderer/panelHeader/OwnerDot.tsx'), 'utf8')
    expect(colors).toMatch(/export function actorColor\(/)
    expect(overlay).toMatch(/actorColorPresentation/)
    expect(badge).toMatch(/import[\s\S]*actorColor[\s\S]*from ['"]\.\.\/\.\.\/shared\/colors['"]/)
    expect(overlay).not.toContain('ACCENT_PALETTE')
    expect(badge).not.toContain('ACCENT_PALETTE')
  })

  it('AUX-3.3.01 keeps unattributed rendering neutral and text-labelled', () => {
    emit({ kind: 'move', x: 40, y: 30, label: '' })
    const unattributed = host.querySelector<HTMLElement>('[data-agent-cursor][data-attribution="unattributed"]')!
    expect(unattributed.querySelector('path')?.getAttribute('fill')).toBe(NEUTRAL_ACTOR_COLOR)
    expect(ACCENT_COLORS).not.toContain(NEUTRAL_ACTOR_COLOR)
    expect(host.querySelector('[data-agent-cursor-chip]')?.textContent).toContain('Unattributed')
  })

  it('AUX-3.3.02 changes the shared boundary when the theme flips', () => {
    emit({ kind: 'move', x: 40, y: 30, label: '', actor: A })
    const expected = (): string => {
      const probe = document.createElement('span')
      probe.style.borderColor = actorColorPresentation(A.color, mergeThemeApp(getActiveTheme())['surface-1']).outline
      return probe.style.borderColor
    }
    const first = chip(A.id).style.borderColor
    expect(first).toBe(expected())
    act(() => applyTheme(getActiveTheme().type === 'dark' ? DEFAULT_LIGHT_THEME_ID : DEFAULT_DARK_THEME_ID))
    expect(chip(A.id).style.borderColor).toBe(expected())
    expect(chip(A.id).style.borderColor).not.toBe(first)
  })
})
