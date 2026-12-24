// =============================================================================
// Onboarding tour steps.
//
// `target` is a CSS selector for the element to spotlight; omit it for a
// centered card. Anchored steps gracefully fall back to centered if the target
// isn't currently on screen, so the tour never breaks on a hidden element.
// =============================================================================
import type { AppKey, NsKey } from '../../shared/i18n'

export interface OnboardingStep {
  id: string
  /** Resource keys, resolved at render. A body may contain <strong>, so it
   *  goes to <Trans ns="common">: stored without the namespace prefix. */
  title: AppKey
  body: Extract<NsKey<'common'>, `onboarding.${string}.body`>
  /** CSS selector of the element to highlight. Omit for a centered card. */
  target?: string
  /** Clip the spotlight to the visible canvas area (between the sidebars),
   *  not the full canvas element which extends edge-to-edge behind them. */
  clipToVisibleCanvas?: boolean
  /** Hug the target's edges exactly (no outward padding, outline inset inward).
   *  Use for large container targets (canvas, sidebar) where padding would
   *  overshoot the real boundary; small targets keep the breathing room. */
  tight?: boolean
  /** Force the ⌘K command palette open while this step is active (and close it
   *  again on leaving), so the step can spotlight the real palette. */
  openCommandPalette?: boolean
  /** Render the larger, image-topped "hero" card layout (used for the finale). */
  hero?: boolean
}

export const ONBOARDING_STEPS: OnboardingStep[] = [
  {
    id: 'canvas',
    target: '[data-canvas-container]',
    clipToVisibleCanvas: true,
    tight: true,
    title: 'common:onboarding.canvas.title',
    body: 'onboarding.canvas.body',
  },
  {
    id: 'toolbar',
    // Prefer the first-run welcome launcher; fall back to the canvas toolbar
    // (which only appears once the canvas has panels, e.g. on replay).
    target: '[data-onboarding="welcome-actions"], [data-onboarding="toolbar"]',
    title: 'common:onboarding.toolbar.title',
    body: 'onboarding.toolbar.body',
  },
  {
    id: 'sidebar',
    target: '[data-app-sidebar="left"]',
    tight: true,
    title: 'common:onboarding.sidebar.title',
    body: 'onboarding.sidebar.body',
  },
  {
    id: 'palette',
    target: '[data-onboarding="command-palette"]',
    openCommandPalette: true,
    title: 'common:onboarding.palette.title',
    body: 'onboarding.palette.body',
  },
  {
    id: 'done',
    hero: true,
    title: 'common:onboarding.done.title',
    body: 'onboarding.done.body',
  },
]
