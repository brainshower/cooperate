// =============================================================================
// Regression tests for the minimap pill (MinimapButton, split out of
// CanvasToolbar by Toolbar and Sidebar Build Spec C-9). Source-level assertions,
// like CanvasToolbar.test.ts; CanvasPanel.empty.test.tsx (T-U-026) proves every
// canvas renders it in both toolbar positions.
// =============================================================================

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect } from 'vitest'

const SOURCE = readFileSync(resolve(__dirname, 'MinimapButton.tsx'), 'utf8')

describe('MinimapButton', () => {
  it('does not force a hard-coded theme on the minimap container (must inherit the active app theme)', () => {
    const minimapStart = SOURCE.indexOf('<Minimap mode="popover"')
    expect(minimapStart).toBeGreaterThan(-1)

    const wrapperBlock = SOURCE.slice(Math.max(0, minimapStart - 600), minimapStart)
    expect(wrapperBlock).not.toMatch(/data-theme=/)
  })

  it('drives the popover open/close from the transient uiStore, not from a persisted setting', () => {
    expect(SOURCE).toMatch(/toggleMinimapOpen/)
    expect(SOURCE).not.toMatch(/saveSetting\(['"]showMinimap['"]/)
    expect(SOURCE).not.toMatch(/setSetting\(['"]showMinimap['"]/)
  })

  it('always renders the minimap button (not gated by a setting)', () => {
    expect(SOURCE).toContain('<MapTrifold')
    expect(SOURCE).not.toMatch(/\{showMinimap && \(/)
  })
})

