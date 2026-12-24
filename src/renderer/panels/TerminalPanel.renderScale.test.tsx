// Regression: a terminal panel mounted while the canvas is ALREADY zoomed in.
//
// getOrCreate is async, so the render-scale effect can run before attach() has
// opened xterm into the render box. At that point terminal.element is undefined
// and there is nothing to measure — but the effect still wanted to raise
// fontSize to base × renderScale. That grows the cell while cellScale stays at
// 1, which is exactly the box/cell mismatch the effect exists to prevent, and
// nothing recomputes it: renderScale has already settled at its target, so the
// effect never runs again on its own and the grid stays shrunk.
//
// Contract: the font is only ever bumped together with a matching measurement,
// and attach() re-triggers that measurement.

// @vitest-environment jsdom

import React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// jsdom performs no layout, so the effect's "is this panel actually visible"
// guards (offsetParent, getBoundingClientRect) would bail before measuring
// anything. Give them plausible non-zero answers.
vi.hoisted(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get() { return document.body },
  })
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => null,
  })
})
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600, x: 0, y: 0,
    toJSON: () => ({}),
  } as DOMRect)
  // ResizeObserver drives the plain-fit path; the panel only needs it to exist.
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {} unobserve() {} disconnect() {}
  }
})

// Hoisted because vi.mock factories are lifted above this file's const
// declarations and reference these.
const h = vi.hoisted(() => {
  const BASE_FONT = 13
  // Deliberately fractional, like a real glyph advance. With whole numbers the
  // DPR 1 and DPR 2 rounding grids would coincide and the DPR test below could
  // not distinguish a stale baseline from a fresh one.
  const BASE_CELL_W = 7.3
  const BASE_CELL_H = 15.4
  return {
    BASE_FONT,
    BASE_CELL_W,
    BASE_CELL_H,
    // xterm rounds the cell to DEVICE pixels and reports CSS pixels back:
    // css.cell = round(char × dpr) / dpr. So the rounding grid is 1/dpr — whole
    // pixels at DPR 1, half pixels at DPR 2 — and the same font measures
    // differently per display. Model that; it is the whole reason a baseline is
    // only valid for the DPR it was taken at.
    cellW: (fontSize: number, dpr = window.devicePixelRatio) =>
      Math.round(((fontSize * BASE_CELL_W) / BASE_FONT) * dpr) / dpr,
    cellH: (fontSize: number, dpr = window.devicePixelRatio) =>
      Math.round(((fontSize * BASE_CELL_H) / BASE_FONT) * dpr) / dpr,
    fake: {
      cols: 80,
      rows: 24,
      options: { fontSize: BASE_FONT },
      element: null as HTMLElement | null,
      refresh: (() => {}) as (a: number, b: number) => void,
    },
    // When set, the screen element reports the size of THIS many columns/rows
    // instead of the terminal's current ones — xterm's DOM lagging a resize.
    staleGrid: null as null | { cols: number; rows: number },
    // The terminal's font at the moment attach() (which fits) ran.
    fontAtAttach: null as number | null,
    // Resolved by the test to simulate a slow getOrCreate.
    releaseCreate: null as null | (() => void),
    attachCalls: 0,
    renderedDpr: null as number | null,
    // The settings the panel reads; the font tests change the chosen size.
    settings: { terminalFontSize: BASE_FONT, terminalFontFamily: '' },
  }
})
const { BASE_FONT, cellW } = h

vi.mock('../lib/terminal/terminalRegistry', () => {
  const entry = { terminal: h.fake, ptyId: 'pty-1', workspaceId: 'ws-1' }
  return {
    terminalRegistry: {
      getOrCreate: vi.fn(
        () => new Promise((resolve) => { h.releaseCreate = () => resolve(entry) }),
      ),
      // attach() is what gives xterm a DOM element in the real code.
      attach: vi.fn((_panelId: string, box?: HTMLElement) => {
        h.attachCalls++
        h.fontAtAttach = h.fake.options.fontSize
        const el = document.createElement('div')
        const screen = document.createElement('div')
        screen.className = 'xterm-screen'
        // jsdom does no layout: derive the box from the current font, the way a
        // real xterm would after re-rasterizing its atlas.
        Object.defineProperty(screen, 'offsetWidth', {
          get: () => (h.staleGrid?.cols ?? h.fake.cols) * h.cellW(
            h.fake.options.fontSize,
            h.renderedDpr ?? window.devicePixelRatio,
          ),
        })
        Object.defineProperty(screen, 'offsetHeight', {
          get: () => (h.staleGrid?.rows ?? h.fake.rows) * h.cellH(
            h.fake.options.fontSize,
            h.renderedDpr ?? window.devicePixelRatio,
          ),
        })
        const viewport = document.createElement('div')
        viewport.className = 'xterm-viewport'
        el.append(screen, viewport)
        h.fake.element = el
        // The real attach() moves xterm's DOM into the panel's render box.
        box?.appendChild(el)
      }),
      detach: vi.fn(),
      getEntry: vi.fn(() => (h.fake.element || h.releaseCreate ? { terminal: h.fake } : null)),
      getFailure: vi.fn(() => null),
      subscribeFailure: vi.fn(() => () => {}),
      fit: vi.fn(),
      syncScrollBarWidth: vi.fn(),
      findNext: vi.fn(),
      findPrevious: vi.fn(),
      clearSearch: vi.fn(),
      focus: vi.fn(),
      restoreScroll: vi.fn(),
      write: vi.fn(),
      isAlive: vi.fn(() => true),
      isEnded: vi.fn(() => false),
      subscribeEnded: vi.fn(() => () => {}),
      restartEnded: vi.fn(async () => false),
    },
  }
})

// --- collaborators the panel pulls in but that are irrelevant here ----------

// A real (vanilla zustand) canvas store so the panel's imperative
// subscriptions (REQ-028) and reactive selectors both work; selectors that
// read state this fake doesn't model fall back, as they do outside a canvas.
const cs = vi.hoisted(() => ({ inTab: false, store: null as unknown as { getState: () => { zoomLevel: number; selection: string[]; selectionActive: boolean }; setState: (p: Partial<{ zoomLevel: number; selection: string[]; selectionActive: boolean }>) => void; subscribe: (l: (s: unknown, p: unknown) => void) => () => void } }))
vi.mock('../stores/CanvasStoreContext', async () => {
  const { createStore } = await import('zustand/vanilla')
  const { useStore } = await import('zustand')
  const store = createStore(() => ({ zoomLevel: 2.0, selection: [] as string[], selectionActive: false, nodes: {} as Record<string, unknown>, focusEpoch: 0 }))
  cs.store = store as unknown as typeof cs.store
  // In a tab or split there is no canvas store: the hooks return null and the fallback.
  return {
    useOptionalCanvasStoreApi: () => (cs.inTab ? null : store),
    useOptionalCanvasStoreContext: (sel: (s: unknown) => unknown, fallback: unknown) =>
      useStore(store, (s) => {
        if (cs.inTab) return fallback
        try { const v = sel(s); return v === undefined ? fallback : v } catch { return fallback }
      }),
  }
})
const canvasState = {
  set zoomLevel(z: number) { cs.store.setState({ zoomLevel: z }) },
  set selection(v: string[]) { cs.store.setState({ selection: v }) },
  set selectionActive(v: boolean) { cs.store.setState({ selectionActive: v }) },
}
vi.mock('../stores/appStore', () => ({
  useAppStore: Object.assign(
    (sel: (s: unknown) => unknown) => sel({ workspaces: [{ id: 'ws-1', panels: { p1: { owner: 'agent:worker' } } }], retryRuntime: () => {} }),
    { getState: () => ({ workspaces: [], retryRuntime: () => {} }) },
  ),
}))
vi.mock('../stores/settingsStore', () => {
  const state = h.settings
  return {
    useSettingsStore: Object.assign(
      (sel: (s: unknown) => unknown) => sel(state),
      { getState: () => state, subscribe: () => () => {} },
    ),
  }
})
vi.mock('../stores/uiStore', () => ({
  useUIStore: Object.assign((sel: (s: unknown) => unknown) => sel({}), { getState: () => ({}) }),
}))
vi.mock('../lib/activePanel', () => ({
  useActivePanelStore: Object.assign(
    (sel: (s: unknown) => unknown) => sel({ activePanelId: null }),
    { getState: () => ({ activePanelId: null }), subscribe: () => () => {} },
  ),
  getActivePanelId: () => null,
  ownsCanvasNodeFocus: () => true,
  setActivePanel: () => {},
}))
vi.mock('./panelChrome', async importOriginal => ({ ...await importOriginal<typeof import('./panelChrome')>(), useClaimPanelCorner: () => null }))
vi.mock('../hooks/useMissingAgentHookNotice', () => ({ useMissingAgentHookNotice: () => null }))
vi.mock('../lib/logger', () => ({
  default: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} },
}))

import TerminalPanel from './TerminalPanel'
import { PanelZoomContext } from '../panelHeader/PanelZoomContext'

// jsdom has no display model: drive devicePixelRatio directly and fire the
// resolution media query the panel arms, the way a real display change would.
const dprListeners = new Set<() => void>()
const setDpr = (dpr: number) => {
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr })
}
const moveToDisplay = (dpr: number) => {
  setDpr(dpr)
  for (const fn of [...dprListeners]) fn()
}
window.matchMedia = ((q: string) => ({
  media: q,
  matches: true,
  addEventListener: (_: string, fn: () => void) => { dprListeners.add(fn) },
  removeEventListener: (_: string, fn: () => void) => { dprListeners.delete(fn) },
  addListener: () => {},
  removeListener: () => {},
  onchange: null,
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia

describe('render scale on a panel mounted while already zoomed', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    h.fake.options.fontSize = BASE_FONT
    h.fake.element = null
    h.releaseCreate = null
    h.attachCalls = 0
    h.renderedDpr = null
    canvasState.zoomLevel = 2.0
    canvasState.selection = []
    canvasState.selectionActive = false
    setDpr(1)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.clearAllTimers()
  })

  const renderPanel = async () => {
    await act(async () => {
      root.render(
        <TerminalPanel panelId="p1" workspaceId="ws-1" nodeId="n1" />,
      )
    })
  }
  it('T-I-056 / T-I-057 / T-I-018: renders title controls and search outside the render box with no legacy attribution chrome', async () => {
    await renderPanel()
    const header = container.querySelector('[data-title-controls]')!
    expect(header).not.toBeNull()
    expect(container.querySelector('[data-terminal-title-row]')).toBeNull()
    expect(container.textContent).not.toContain('Unclaimed')
    expect(container.querySelector('[data-terminal-render-box]')?.contains(header)).toBe(false)
    await act(async () => { (header.querySelector('[aria-label="Search"]') as HTMLButtonElement).click() })
    expect(header.querySelector('[aria-label="Search"]')?.getAttribute('aria-pressed')).toBe('true')
    const search = container.querySelector('[placeholder="Search terminal..."]')!
    expect(search).not.toBeNull()
    expect(container.querySelector('[data-terminal-render-box]')?.contains(search)).toBe(false)
    expect(header.querySelector('[data-header-zone="settings"]')).toBeNull()
  })
  it('stops terminal focus retries when an interrupt answer takes focus', async () => {
    vi.useFakeTimers()
    const terminal = document.createElement('div')
    const terminalInput = document.createElement('textarea')
    terminalInput.className = 'xterm-helper-textarea'
    terminal.appendChild(terminalInput)
    const answer = document.createElement('div')
    answer.dataset.interruptFloating = ''
    const answerInput = document.createElement('textarea')
    answer.appendChild(answerInput)
    container.append(terminal, answer)
    h.fake.element = terminal
    canvasState.selection = ['n1']
    canvasState.selectionActive = true
    try {
      await renderPanel()
      // React owns container children; attach the simulated xterm and floating
      // answer after mount, while the panel's DOM-attachment retry is pending.
      container.append(terminal, answer)
      await act(async () => { vi.advanceTimersByTime(25) })
      expect(document.activeElement).toBe(terminalInput)
      answerInput.focus()
      await act(async () => { vi.advanceTimersByTime(100) })
      expect(document.activeElement).toBe(answerInput)
      answerInput.value = 'An answer that must not go to the PTY'
      await act(async () => { vi.advanceTimersByTime(500) })
      expect(document.activeElement).toBe(answerInput)
      expect(terminalInput.value).toBe('')
    } finally { vi.useRealTimers() }
  })
  // The steal guard is keyed to the terminal's first *successful*
  // focus, not to its first focus attempt.
  const mountFocusedTerminal = () => {
    const terminal = document.createElement('div')
    const terminalInput = document.createElement('textarea')
    terminalInput.className = 'xterm-helper-textarea'
    terminal.appendChild(terminalInput)
    h.fake.element = terminal
    canvasState.selection = ['n1']
    canvasState.selectionActive = true
    return { terminal, terminalInput }
  }
  it('another element focused after the terminal took focus keeps it for 700 ms', async () => {
    vi.useFakeTimers()
    const { terminal, terminalInput } = mountFocusedTerminal()
    const other = document.createElement('button')
    try {
      await renderPanel()
      container.append(terminal, other)
      await act(async () => { vi.advanceTimersByTime(25) })
      expect(document.activeElement).toBe(terminalInput)
      // The user clicks into another control inside the re-check window.
      other.focus()
      await act(async () => { vi.advanceTimersByTime(700) })
      expect(document.activeElement).toBe(other)
    } finally { vi.useRealTimers() }
  })
  it('a first terminal focus() that does not take is retried and succeeds', async () => {
    vi.useFakeTimers()
    const { terminal, terminalInput } = mountFocusedTerminal()
    // A Reveal/Answer button still holds focus while the pane becomes visible.
    const reveal = document.createElement('button')
    const realFocus = terminalInput.focus.bind(terminalInput)
    let calls = 0
    terminalInput.focus = ((opts?: FocusOptions) => {
      calls++
      if (calls === 1) return // the pane was not focusable yet: focus did not take
      realFocus(opts)
    }) as typeof terminalInput.focus
    try {
      await renderPanel()
      container.append(terminal, reveal)
      reveal.focus()
      await act(async () => { vi.advanceTimersByTime(25) })
      expect(calls).toBe(1)
      expect(document.activeElement).toBe(reveal)
      await act(async () => { vi.advanceTimersByTime(100) })
      expect(calls).toBe(2)
      expect(document.activeElement).toBe(terminalInput)
    } finally { vi.useRealTimers() }
  })
  it('focus the user moves elsewhere before the terminal first takes it is not pulled back', async () => {
    vi.useFakeTimers()
    const { terminal, terminalInput } = mountFocusedTerminal()
    const reveal = document.createElement('button')
    const transcript = document.createElement('div')
    transcript.tabIndex = 0
    terminalInput.focus = (() => {}) as typeof terminalInput.focus // the pane is not focusable yet
    try {
      await renderPanel()
      container.append(terminal, reveal, transcript)
      reveal.focus()
      await act(async () => { vi.advanceTimersByTime(25) })
      expect(document.activeElement).toBe(reveal)
      // Under load the user focuses the transcript before the terminal ever took focus.
      transcript.focus()
      delete (terminalInput as { focus?: unknown }).focus // the pane is focusable now
      await act(async () => { vi.advanceTimersByTime(700) })
      expect(document.activeElement).toBe(transcript)
    } finally { vi.useRealTimers() }
  })
  it('T-U-5.2.20 real TerminalPanel inspection preserves ownership for pointer and navigation keys', async () => {
    const take = vi.fn(async () => ({ ok: true }))
    const previousAPI = window.electronAPI
    window.electronAPI = { ...window.electronAPI, panelTakeOver: take } as Window['electronAPI']
    try {
      await renderPanel()
      const panel = container.querySelector('[data-terminal-panel-id]')!
      await act(async () => { panel.dispatchEvent(new Event('pointerdown', { bubbles: true })); panel.dispatchEvent(new Event('keydown', { bubbles: true })) })
      expect(take).not.toHaveBeenCalled()
    } finally { window.electronAPI = previousAPI }
  })
  it('T-E-3.5.03 regression: header pointer and keyboard interactions preserve the agent claim', async () => {
    const { useTeamStore } = await import('../stores/teamStore')
    const { actors } = await import('../kanban/fixtures.test-support')
    const owner = { ...actors[1], id: 'agent:worker' }
    useTeamStore.getState().setState('ws-1', { roots: [], ownerActors: [actors[0], owner] })
    const take = vi.fn(async () => ({ ok: true }))
    const previousAPI = window.electronAPI
    window.electronAPI = { ...window.electronAPI, panelTakeOver: take } as Window['electronAPI']
    try {
      await renderPanel()
      const search = container.querySelector('[data-title-controls] button[aria-label="Search"]')!
      await act(async () => {
        search.dispatchEvent(new Event('pointerdown', { bubbles: true }))
        search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      expect(container.querySelector('[data-panel-header], [data-owner-dot]')).toBeNull()
      expect(take).not.toHaveBeenCalled()
      const content = container.querySelector('[data-terminal-render-box]')!
      await act(async () => content.dispatchEvent(new Event('pointerdown', { bubbles: true })))
      expect(take).not.toHaveBeenCalled()
    } finally { window.electronAPI = previousAPI }
  })
  // The render box carries the counter-scale as a width percentage.
  const renderBoxWidth = () =>
    (container.querySelector('[data-terminal-render-box]') as HTMLElement | null)?.style.width

  // The render-scale effect commits a new scale after 2 idle frames (so a
  // continuous pinch rebuilds the atlas only once).
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)))
  const flushFrames = async () => {
    await act(async () => { await nextFrame(); await nextFrame(); await nextFrame() })
  }

  it('does not raise the font while xterm is still unattached', async () => {
    await renderPanel()
    // Let renderScale settle at 2.0 with the spawn STILL in flight. This is the
    // race: the scale is now at its target and will not change again, so if the
    // font were raised here nothing would ever measure the matching cellScale.
    await flushFrames()

    expect(h.fake.element).toBeNull()
    expect(h.fake.options.fontSize).toBe(BASE_FONT)
  })

  it('measures and scales once attach provides an element', async () => {
    await renderPanel()
    await flushFrames() // renderScale reaches 2.0 before xterm exists

    await act(async () => {
      h.releaseCreate!()
      await Promise.resolve()
    })
    await flushFrames()

    expect(h.attachCalls).toBeGreaterThan(0)
    // Font raised to base × renderScale, now that there is something to measure.
    expect(h.fake.options.fontSize).toBe(BASE_FONT * 2)

    // And the box grew to match the MEASURED cell, not the intended ratio.
    expect(renderBoxWidth()).toBe(`${(cellW(BASE_FONT * 2) / cellW(BASE_FONT)) * 100}%`)
  })

  // Moving the window to a display with a different pixel density re-rounds
  // every cell (the grid is 1/dpr). A baseline captured on the old screen is
  // wrong on the new one, and nothing else would notice: the render box keeps
  // its CSS size so the ResizeObserver stays quiet, and renderScale is already
  // at its target so the measuring effect has no reason to re-run. The grid
  // would stay wrong until the user happened to zoom or resize by hand.
  it('re-derives the baseline when the window changes display density', async () => {
    await renderPanel()
    await flushFrames()
    await act(async () => {
      h.releaseCreate!()
      await Promise.resolve()
    })
    await flushFrames()

    const atDpr1 = renderBoxWidth()
    expect(atDpr1).toBe(`${(cellW(BASE_FONT * 2, 1) / cellW(BASE_FONT, 1)) * 100}%`)

    await act(async () => { moveToDisplay(2) })
    await flushFrames()

    // At DPR 2 the cell rounds on a half-pixel grid, so both the baseline and
    // the scaled cell differ from their DPR 1 values. The box must follow the
    // NEW pair — reusing the stale DPR 1 baseline leaves it at the old width.
    const base2 = cellW(BASE_FONT, 2)
    const scaled2 = cellW(BASE_FONT * 2, 2)
    expect(renderBoxWidth()).toBe(`${(scaled2 / base2) * 100}%`)
  })

  it('does not cache old geometry if DPR changes at render scale 1', async () => {
    h.renderedDpr = 1
    canvasState.zoomLevel = 1
    await renderPanel()
    await act(async () => {
      h.releaseCreate!()
      await Promise.resolve()
    })
    await flushFrames()

    // TerminalPanel's media-query callback runs first. At scale 1 it writes the
    // same font size, so xterm's option setter would not force a fresh measure.
    await act(async () => { moveToDisplay(2) })

    // xterm's own MediaQueryList listener runs after Cate's callback but before
    // the next animation frame, updating the terminal's geometry.
    h.renderedDpr = 2
    await flushFrames()

    canvasState.zoomLevel = 2
    await act(async () => {
      root.render(<TerminalPanel panelId="p1" workspaceId="ws-1" nodeId="n1" />)
    })
    await flushFrames()

    const base2 = cellW(BASE_FONT, 2)
    const scaled2 = cellW(BASE_FONT * 2, 2)
    expect(renderBoxWidth()).toBe(`${(scaled2 / base2) * 100}%`)
  })
})

describe('REQ-028 TerminalPanel is decoupled from raw zoom', () => {
  let container: HTMLDivElement
  let root: Root
  let commits = 0
  const frames: FrameRequestCallback[] = []
  const frame = () => { const pending = frames.splice(0); act(() => { for (const cb of pending) cb(16) }) }

  beforeEach(() => {
    h.fake.options.fontSize = BASE_FONT
    h.fake.element = null
    h.releaseCreate = null
    h.attachCalls = 0
    h.renderedDpr = null
    vi.spyOn(h.fake, 'refresh').mockImplementation(() => {})
    h.staleGrid = null
    cs.store.setState({ zoomLevel: 1, selection: [], selectionActive: false })
    setDpr(1)
    commits = 0
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames[id - 1] = () => {} })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    frames.length = 0
    vi.unstubAllGlobals()
    vi.clearAllTimers()
  })
  const renderPanel = async () => {
    await act(async () => {
      root.render(
        <React.Profiler id="tp" onRender={() => { commits++ }}>
          <TerminalPanel panelId="p1" workspaceId="ws-1" nodeId="n1" />
        </React.Profiler>,
      )
    })
    await act(async () => { h.releaseCreate?.() })
  }
  const setZoom = (z: number) => act(() => { cs.store.setState({ zoomLevel: z }) })

  it('T-U-081 zoom changes never re-render the panel by themselves; a render-scale step is adopted only after two idle frames', async () => {
    await renderPanel(); frame(); frame()
    const before = commits
    setZoom(1.05); setZoom(1.1); setZoom(1.12) // all snap to render scale 1.0
    expect(commits).toBe(before)
    setZoom(1.3); setZoom(1.35) // snaps to 1.25 — but the gesture is still moving
    expect(commits).toBe(before)
    frame(); setZoom(1.4); frame() // a change between the two idle frames re-arms the settle
    expect(commits).toBe(before)
    frame(); frame() // two idle frames after the last change: the step lands
    expect(commits).toBeGreaterThan(before) // renderScale, then the measured cellScale — one step, ≤ 2 commits
    expect(commits).toBeLessThanOrEqual(before + 2)
    const stepped = commits
    frame(); frame(); frame()
    expect(commits).toBe(stepped) // and nothing more without another step
  })

  it('T-U-082 the adjustCoords capture listeners are attached once across zoom changes', async () => {
    const attached: string[] = []
    const spy = vi.spyOn(HTMLElement.prototype, 'addEventListener').mockImplementation(function (this: HTMLElement, type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) {
      if (typeof opts === 'object' && opts?.capture && /^mouse(down|move|up)$/.test(type)) attached.push(type)
      return EventTarget.prototype.addEventListener.call(this, type, listener, opts)
    })
    await renderPanel()
    const once = attached.length
    expect(once).toBeGreaterThanOrEqual(3)
    setZoom(1.05); setZoom(1.1); setZoom(1.12); setZoom(0.9)
    expect(attached).toHaveLength(once)
    spy.mockRestore()
  })

  it('T-U-083 the settle repaint runs once, two frames after the last zoom change', async () => {
    await renderPanel()
    frame(); frame(); (h.fake.refresh as ReturnType<typeof vi.fn>).mockClear()
    setZoom(1.05); frame(); setZoom(1.1); setZoom(1.12)
    expect(h.fake.refresh).not.toHaveBeenCalled()
    frame()
    expect(h.fake.refresh).not.toHaveBeenCalled()
    frame()
    expect(h.fake.refresh).toHaveBeenCalledTimes(1)
    frame(); frame()
    expect(h.fake.refresh).toHaveBeenCalledTimes(1)
  })

  it('INV-03: a cell reading taken while xterm\'s DOM lags a resize is rejected and retried, never adopted as the baseline', async () => {
    // The terminal was just resized to 34 × 8 but its screen element still has the 80 × 24 size.
    h.fake.cols = 34; h.fake.rows = 8; h.staleGrid = { cols: 80, rows: 24 }
    try {
      await renderPanel(); frame(); frame()
      const box = () => container.querySelector('[data-terminal-render-box]') as HTMLElement
      expect(box().style.width).toBe('100%')
      // the DOM catches up; the retry measures a consistent grid
      h.staleGrid = null
      for (let i = 0; i < 4; i++) frame()
      expect(box().style.width).toBe('100%')
      // and the baseline it kept is the real one: a step to 1.5 scales by the real cell ratio (~1.57), not 0.59
      setZoom(1.5); for (let i = 0; i < 4; i++) frame()
      const width = parseFloat(box().style.width)
      expect(width).toBeGreaterThan(140); expect(width).toBeLessThan(170)
    } finally { h.fake.cols = 80; h.fake.rows = 24; h.staleGrid = null }
  })

  it('INV-03: a panel remounted onto a terminal left at a scaled font attaches (and fits) at the base font', async () => {
    // The node was culled while the canvas was at zoom 1.5 (font 19.5) and comes back at zoom 1:
    // the registry's terminal outlives the panel, the new panel instance starts at render scale 1.
    h.fake.options.fontSize = BASE_FONT * 1.5
    await renderPanel()
    expect(h.attachCalls).toBe(1)
    expect(h.fontAtAttach).toBe(BASE_FONT) // else attach() fits 21 columns into a 33-column box and nothing refits
  })

  it('INV-03: a grid left too small for its box (fitted at a stale font) is refitted once the cell is measured', async () => {
    const { terminalRegistry } = await import('../lib/terminal/terminalRegistry')
    const cw = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth'); const ch = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')
    Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, get() { return 800 } })
    Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get() { return 600 } })
    h.fake.cols = 21; h.fake.rows = 5 // 21 × 7.3 = 153px of an 800px box
    try {
      await renderPanel()
      ;(terminalRegistry.fit as ReturnType<typeof vi.fn>).mockClear()
      for (let i = 0; i < 4; i++) frame()
      expect(terminalRegistry.fit).toHaveBeenCalledWith('p1')
      // a grid that fills its box is left alone
      h.fake.cols = 108; h.fake.rows = 38
      ;(terminalRegistry.fit as ReturnType<typeof vi.fn>).mockClear()
      setZoom(1.3); for (let i = 0; i < 4; i++) frame(); setZoom(1); for (let i = 0; i < 4; i++) frame()
      expect(terminalRegistry.fit).not.toHaveBeenCalled()
    } finally {
      h.fake.cols = 80; h.fake.rows = 24
      if (cw) Object.defineProperty(Element.prototype, 'clientWidth', cw); if (ch) Object.defineProperty(Element.prototype, 'clientHeight', ch)
    }
  })

  it('T-U-084 zoom 1 → 1.5 after mount: a left-button move over .xterm-screen is rewritten with the live zoom per axis', async () => {
    await renderPanel()
    setZoom(1.5) // the render-scale step is applied two frames later; until then cellScale stays {1, 1}
    const screen = container.querySelector('.xterm-screen')!
    expect(screen).not.toBeNull()
    const ev = new MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 60, button: 0, buttons: 1 })
    screen.dispatchEvent(ev)
    // rect.left/top are 0 (mocked): x' = 0 + (100 - 0) / (1.5 / 1), y' = 0 + (60 - 0) / (1.5 / 1)
    expect(ev.clientX).toBeCloseTo(100 / 1.5, 5)
    expect(ev.clientY).toBeCloseTo(60 / 1.5, 5)
  })
})

describe('the chosen terminal size in a tab and on the canvas', () => {
  let container: HTMLDivElement
  let root: Root
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)))
  const flushFrames = async () => {
    await act(async () => { await nextFrame(); await nextFrame(); await nextFrame() })
  }

  beforeEach(() => {
    h.fake.options.fontSize = BASE_FONT
    h.fake.element = null
    h.releaseCreate = null
    h.attachCalls = 0
    h.renderedDpr = null
    h.settings.terminalFontSize = 18
    setDpr(1)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    cs.inTab = false
    h.settings.terminalFontSize = BASE_FONT
  })
  const mountAttached = async () => {
    await act(async () => { root.render(<TerminalPanel panelId="p1" workspaceId="ws-1" nodeId="n1" />) })
    await act(async () => { h.releaseCreate!(); await Promise.resolve() })
    await flushFrames()
  }

  it('phase17 T-I-167 a terminal in a tab gets the chosen size', async () => {
    cs.inTab = true
    await mountAttached()
    expect(h.attachCalls).toBeGreaterThan(0)
    expect(h.fontAtAttach).toBe(18)
    expect(h.fake.options.fontSize).toBe(18)
  })

  const inTabAt = (zoom: number) => (
    <PanelZoomContext.Provider value={{ zoom, reset: () => {} }}>
      <TerminalPanel panelId="p1" workspaceId="ws-1" nodeId="" />
    </PanelZoomContext.Provider>
  )

  it('phase17 T-I-167 a terminal zoomed in a tab draws at the zoomed size, and a pointer maps to the cell under it', async () => {
    cs.inTab = true
    await act(async () => { root.render(inTabAt(1.5)) })
    await act(async () => { h.releaseCreate!(); await Promise.resolve() })
    await flushFrames()
    // The glyphs are 1.5 × the chosen size, from xterm's own font, not a CSS zoom.
    expect(h.fontAtAttach).toBe(27)
    expect(h.fake.options.fontSize).toBe(27)
    // Nothing above xterm is scaled, so its own hit-testing is already right:
    // the pointer reaches it unchanged (a 1.5 × rewrite would land on column 2/3 × x).
    const ev = new MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 60, button: 0, buttons: 1 })
    container.querySelector('.xterm-screen')!.dispatchEvent(ev)
    expect(ev.clientX).toBe(100)
    expect(ev.clientY).toBe(60)
    // A zoom step re-sizes the font; back to 100 % restores the chosen size.
    await act(async () => { root.render(inTabAt(1.1)) })
    await flushFrames()
    expect(h.fake.options.fontSize).toBeCloseTo(19.8, 5)
    await act(async () => { root.render(inTabAt(1)) })
    await flushFrames()
    expect(h.fake.options.fontSize).toBe(18)
  })

  it('phase17 T-I-167 a terminal in a tab of a window whose canvas is zoomed ignores the canvas zoom', async () => {
    // The main window's canvas store is still around a tab; its zoom is not the tab's.
    canvasState.zoomLevel = 1.5
    await act(async () => { root.render(inTabAt(1.5)) })
    await act(async () => { h.releaseCreate!(); await Promise.resolve() })
    await flushFrames()
    expect(h.fake.options.fontSize).toBe(27) // the tab zoom only, no canvas render scale on top
    const box = container.querySelector('[data-terminal-render-box]') as HTMLElement
    expect(box.style.width).toBe('100%')
    const ev = new MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 60, button: 0, buttons: 1 })
    container.querySelector('.xterm-screen')!.dispatchEvent(ev)
    expect(ev.clientX).toBe(100)
    expect(ev.clientY).toBe(60)
  })

  it('phase17 T-I-167 a terminal on the canvas gets the chosen size, scaled by canvas zoom', async () => {
    canvasState.zoomLevel = 1
    await mountAttached()
    expect(h.fake.options.fontSize).toBe(18)
    act(() => { canvasState.zoomLevel = 2 })
    await flushFrames()
    expect(h.fake.options.fontSize).toBe(36)
  })
})
