// =============================================================================
// OnboardingTour flow — shows only after consent is decided and not yet
// completed, advances through the steps, and persists completion when finished
// or skipped (which dismisses it).
// =============================================================================
// Test Plans: hotkey-review §4.2.2, toolbar-and-sidebar §4.2.8

import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'

vi.mock('../lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { OnboardingTour } from './OnboardingTour'
import { ONBOARDING_STEPS } from './steps'
import { useSettingsStore } from '../stores/settingsStore'
import { storedShortcut, TELEMETRY_NOTICE_VERSION } from '../../shared/types'

let host: HTMLDivElement
let root: Root

function setState(partial: Record<string, unknown>): void {
  act(() => { useSettingsStore.setState(partial as never) })
}

function clickButton(match: (b: HTMLButtonElement) => boolean): void {
  const btn = [...host.querySelectorAll('button')].find(match as (b: Element) => boolean) as HTMLButtonElement
  if (!btn) throw new Error('button not found')
  act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  // The settings store's setSetting fires settingsSet over IPC, and the tour
  // reports usage — stub both so the real store action doesn't throw in jsdom.
  ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
    ...(window as unknown as { electronAPI?: Record<string, unknown> }).electronAPI,
    settingsSet: vi.fn(() => Promise.resolve()),
    trackFeatureUsed: vi.fn(),
  }
  // Fresh, consented, not-yet-onboarded state.
  useSettingsStore.setState({ _loaded: true, telemetryNoticeAcknowledgedVersion: TELEMETRY_NOTICE_VERSION, onboardingCompleted: false } as never)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

describe(OnboardingTour, () => {
  it('stays hidden until the telemetry notice is acknowledged', () => {
    setState({ telemetryNoticeAcknowledgedVersion: 0 })
    act(() => root.render(<OnboardingTour />))
    expect(host.textContent).toBe('')
  })

  it('shows the first step once consent is decided and not completed', () => {
    act(() => root.render(<OnboardingTour />))
    expect(host.textContent).toContain('Your infinite canvas')
  })

  it('advances to the next step on Next', () => {
    act(() => root.render(<OnboardingTour />))
    clickButton((b) => b.textContent?.includes('Next') ?? false)
    expect(host.textContent).toContain('Add anything')
  })

  it('persists completion and dismisses on the final step', () => {
    act(() => root.render(<OnboardingTour />))
    // Click Next until the final "Get started" button, then finish.
    for (let i = 0; i < ONBOARDING_STEPS.length - 1; i++) {
      clickButton((b) => b.textContent?.includes('Next') ?? false)
    }
    clickButton((b) => b.textContent?.includes('Get started') ?? false)
    expect(useSettingsStore.getState().onboardingCompleted).toBe(true)
    expect(host.textContent).toBe('')
  })

  it('skipping (the X) persists completion and dismisses', () => {
    act(() => root.render(<OnboardingTour />))
    clickButton((b) => b.getAttribute('aria-label') === 'Skip tour')
    expect(useSettingsStore.getState().onboardingCompleted).toBe(true)
    expect(host.textContent).toBe('')
  })

  it('clips the canvas spotlight to the visible area between the sidebars', () => {
    // The canvas element spans edge-to-edge under the translucent sidebars; the
    // spotlight must inset by the left sidebar so it doesn't highlight (or place
    // its card) behind it. Stub the geometry jsdom doesn't compute.
    const canvas = document.createElement('div')
    canvas.setAttribute('data-canvas-container', '')
    canvas.getBoundingClientRect = () =>
      ({ x: 0, y: 40, width: 1000, height: 800, top: 40, left: 0, right: 1000, bottom: 840 }) as DOMRect
    const sidebar = document.createElement('div')
    sidebar.setAttribute('data-app-sidebar', 'left')
    sidebar.getBoundingClientRect = () =>
      ({ x: 0, y: 40, width: 240, height: 800, top: 40, left: 0, right: 240, bottom: 840 }) as DOMRect
    document.body.append(canvas, sidebar)

    act(() => root.render(<OnboardingTour />))

    const spotlight = host.querySelector('.pointer-events-none') as HTMLElement
    expect(spotlight).not.toBeNull()
    // The full-canvas highlight hugs the edge (no outward pad), so the left edge
    // sits exactly at the sidebar's right edge (240).
    expect(spotlight.style.left).toBe('240px')

    canvas.remove()
    sidebar.remove()
  })

  // Toolbar and Sidebar REQ-016: the toolbar step follows the placement.
  function toolbarAt(layout: 'horizontal' | 'rail', box: { left: number; top: number; width: number; height: number }): HTMLElement {
    const el = document.createElement('div')
    el.setAttribute('data-onboarding', 'toolbar')
    el.setAttribute('data-toolbar-layout', layout)
    const { left, top, width, height } = box
    el.getBoundingClientRect = () =>
      ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height }) as DOMRect
    document.body.append(el)
    return el
  }
  function toolbarStepSpotlight(): HTMLElement {
    const index = ONBOARDING_STEPS.findIndex((step) => step.id === 'toolbar')
    act(() => root.render(<OnboardingTour />))
    for (let i = 0; i < index; i++) clickButton((b) => b.textContent === 'Next')
    return host.querySelector('.pointer-events-none') as HTMLElement
  }

  it('T-U-033 the toolbar step points at the rail in Right position and at the bar in Bottom', () => {
    Object.assign(window, { innerWidth: 1200, innerHeight: 800 })
    // Right: the rail's button column at the window's right edge, no bar.
    const rail = toolbarAt('rail', { left: 1160, top: 36, width: 40, height: 500 })
    let spotlight = toolbarStepSpotlight()
    expect(parseFloat(spotlight.style.left)).toBeGreaterThan(1100)
    expect(parseFloat(spotlight.style.height)).toBeGreaterThan(400)
    act(() => root.unmount())
    rail.remove()
    // Bottom: the horizontal bar near the canvas bottom, no rail.
    root = createRoot(host)
    const bar = toolbarAt('horizontal', { left: 400, top: 740, width: 420, height: 44 })
    spotlight = toolbarStepSpotlight()
    expect(parseFloat(spotlight.style.left)).toBeLessThan(420)
    expect(parseFloat(spotlight.style.height)).toBeLessThan(80)
    act(() => root.unmount())
    bar.remove()
    // Right with the sidebar hidden: the rail's column is pushed out of the
    // window, so the step finds no toolbar rather than pointing off screen.
    root = createRoot(host)
    const hidden = toolbarAt('rail', { left: 1200, top: 36, width: 40, height: 500 })
    expect(toolbarStepSpotlight()).toBeNull()
    hidden.remove()
  })

  it('T-U-034 the toolbar step text names no toolbar position', () => {
    const bar = toolbarAt('horizontal', { left: 400, top: 740, width: 420, height: 44 })
    toolbarStepSpotlight()
    expect(host.textContent).toContain('from here or the toolbar')
    expect(host.textContent?.toLowerCase()).not.toContain('bottom')
    bar.remove()
  })
})

// Requirement: REQ-012 AC2. The Linux tour shall show its platform and the current palette binding.
test('T-U-27B.2.06 onboarding follows a custom Linux palette key', () => {
  const url = location.href
  const previous = useSettingsStore.getState().customShortcuts
  try {
    history.replaceState(null, '', '?platform=linux')
    setState({ customShortcuts: { commandPalette: storedShortcut('j', { control: true }) } })
    act(() => root.render(<OnboardingTour />))
    const intro = host.textContent
    clickButton(button => button.textContent === 'Next')
    clickButton(button => button.textContent === 'Next')
    clickButton(button => button.textContent === 'Next')
    expect(host).toHaveTextContent('Ctrl+J')
    expect(intro).not.toContain('⌘')
    expect(host).not.toHaveTextContent('⌘')
  } finally {
    history.replaceState(null, '', url)
    setState({ customShortcuts: previous })
  }
})
