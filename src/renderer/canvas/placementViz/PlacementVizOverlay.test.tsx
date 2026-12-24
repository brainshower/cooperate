// Sections and Arranging — Fit Section's chord never opens the developer placement overlay
// (REQ-014; Test Plan §4.3 T-U-016, the "no developer overlay activation by section fit"
// part of T-E-009, which an E2E run cannot reach: the overlay is mounted only in
// development builds).
// Test Plans: sections-and-arranging-execution §4.14, hotkey-review §4.1.10
import { resolveShortcuts } from '../../../shared/types'
import { describe, expect, it } from 'vitest'

import { fireEvent, render, screen } from '@testing-library/react'
import PlacementVizOverlay from './PlacementVizOverlay'
import { CanvasStoreProvider } from '../../stores/CanvasStoreContext'
import { createCanvasStore } from '../../stores/canvasStore'

describe('the developer placement overlay and the section shortcuts', () => {
  function mountOverlay() {
    render(<CanvasStoreProvider store={createCanvasStore()}><PlacementVizOverlay /></CanvasStoreProvider>)
  }

  const press = (init: KeyboardEventInit) => fireEvent.keyDown(window, { key: 'g', ...init })
  const shown = () => screen.queryByText('simulated: editor (no active placement)') !== null

  // Requirement: REQ-014. Tidy Up and the original Fit Section keys shall leave the overlay closed.
  it.each([
    ['Legacy Fit Section on macOS, ⌃⌘G', { metaKey: true, ctrlKey: true }],
    ['Legacy Fit Section elsewhere, Ctrl+Alt+G', { ctrlKey: true, altKey: true }],
    ['Tidy Up on macOS, ⌘G', { metaKey: true }],
    ['Tidy Up elsewhere, Ctrl+G', { ctrlKey: true }],
  ])('T-U-016 %s leaves it closed', (_name, keys) => {
    mountOverlay()
    press(keys)
    expect(shown()).toBe(false)
  })

  // Requirement: REQ-010 AC1. The developer overlay shall use a chord distinct from every default.
  it.each(['darwin', 'linux'] as const)('T-U-27A.10.01 %s reserves Shift+primary+G for section fit', platform => {
    mountOverlay()
    const fit = { metaKey: platform === 'darwin', ctrlKey: platform === 'linux', shiftKey: true, code: 'KeyG', key: 'G' }
    press(fit)
    expect(shown()).toBe(false)
    const overlay = { ...fit, altKey: true }
    press(overlay)
    expect(shown()).toBe(true)
    press(overlay)
    expect(shown()).toBe(false)
    const defaults = Object.values(resolveShortcuts({}, platform))
    expect(defaults.some(k => k.key === 'g' && k.option && k.shift && (k.control || k.command))).toBe(false)
  })
})
