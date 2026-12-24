// Test Plan: window-relations §4.5.3
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
test('T-U-046 / A-U-25 ten theme-derived relation tokens (A1 adds trail and scrim); no status, panel or focus ink; pulses read the agent colour', () => {
  const css = readFileSync('src/renderer/styles/globals.css', 'utf8')
  const tokens = { lit: ['text-primary',95], mid: ['text-primary',68], dim: ['text-primary',42], 'under-lit': ['canvas-bg',75], 'under-mid': ['canvas-bg',62], 'under-dim': ['canvas-bg',50], 'label-border-lit': ['text-primary',60], 'label-border-dim': ['text-primary',22], trail: ['text-primary',30], scrim: ['canvas-bg',60] }
  for (const [name,[base,percent]] of Object.entries(tokens)) {
    expect(css).toContain(`--rel-${name}: color-mix(in srgb, var(--${base}) ${percent}%, transparent);`)
    expect(css.match(new RegExp(`--rel-${name}:`, 'g'))).toHaveLength(1)
  }
  // The drawing lives in pulseLayer.ts, shared by the canvas layer and the voice layer (item 3).
  const source = ['src/renderer/canvas/relations/RelationOverlay.tsx', 'src/renderer/canvas/relations/VoicePulseLayer.tsx', 'src/renderer/canvas/relations/pulseLayer.ts', 'src/renderer/canvas/relations/voicePoint.ts', 'src/renderer/lib/canvas/relations/relationGeometry.ts', 'src/renderer/canvas/relations/pulseFrames.ts'].map(p => readFileSync(p, 'utf8')).join('\n')
  expect(source).not.toMatch(/--(?:status-|panel-|focus-blue)/)
  // Item 5 (AC-1): agent colours are allowed; the overlay paints each pulse in its own.
  expect(readFileSync('src/renderer/canvas/relations/pulseLayer.ts', 'utf8')).toMatch(/pulse\.color/)
})
