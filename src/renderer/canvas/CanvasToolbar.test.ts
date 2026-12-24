// =============================================================================
// Regression tests for CanvasToolbar's structure. The minimap pill moved to
// MinimapButton (Toolbar and Sidebar Build Spec C-9; MinimapButton.test.ts).
//
// These are source-level assertions rather than full React renders — the
// toolbar pulls in heavy renderer modules (xterm, electron-log, the canvas
// store context tree) that aren't worth wiring up just to verify structural
// invariants.
// =============================================================================
// Test Plan: toolbar-and-sidebar §4.1.6

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect } from 'vitest'

const SOURCE = readFileSync(
  resolve(__dirname, 'CanvasToolbar.tsx'),
  'utf8',
)

// Toolbar and Sidebar INV-01, REQ-006, REQ-007 (Test Plan §4.1.6).
describe('CanvasToolbar — one list of buttons', () => {
  it('T-U-016 keeps no hand-written button list and mounts ToolbarItems for both layouts', () => {
    expect(SOURCE).toContain('<ToolbarItems layout="horizontal" {...itemProps} />')
    expect(SOURCE).toContain('<ToolbarItems layout="compact" {...itemProps} />')
    // None of the list's own buttons is written here any more.
    for (const name of ['WorktreeToolbarMenu', 'ToolCreationButtons', 'ExtensionToolButtons', 'ActivityToggleButton', 'VoiceToolbarButton', '<Globe', '<FileText', '<ChatCircle', '<Terminal', '<Minus', '<Plus']) {
      expect(SOURCE, name).not.toContain(name)
    }
    // The fold point is measured, not a fixed width.
    expect(SOURCE).not.toMatch(/HORIZONTAL_MIN_WIDTH|640/)
    expect(SOURCE).toContain('useToolbarFit(')
  })
})
