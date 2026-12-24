// Test Plan: phase-3-attribution §4.1
import { describe, expect, it } from 'vitest'
import { BASE_DARK, BASE_LIGHT } from './themes/base'
import {
  ACCENT_PALETTE,
  ACTOR_COLOR_CONTRAST_FLOOR,
  actorColorPresentation,
  colorContrastRatio,
  NEUTRAL_ACTOR_COLOR,
} from './colors'

function rgbDistance(first: string, second: string): number {
  const channels = (hex: string) => [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16))
  const a = channels(first)
  const b = channels(second)
  return Math.sqrt(a.reduce((sum, value, index) => sum + (value - b[index]) ** 2, 0))
}

// CIELAB (D65) Delta E 1976: Euclidean distance after linearizing sRGB,
// converting to XYZ, and applying the Lab perceptual transform. D65 is retained
// consistently for both colours (these are sRGB swatches, not CSS lab() values).
function perceptualDistance(first: string, second: string): number {
  const lab = (hex: string): number[] => {
    const [r, g, b] = [1, 3, 5].map((offset) => {
      const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    })
    const transform = (value: number): number => value > 216 / 24389
      ? Math.cbrt(value) : value * 24389 / 3132 + 4 / 29
    const x = transform((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047)
    const y = transform(0.2126729 * r + 0.7151522 * g + 0.0721750 * b)
    const z = transform((0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883)
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
  }
  const a = lab(first)
  const b = lab(second)
  return Math.hypot(...a.map((value, index) => value - b[index]))
}

describe('Phase 3.1 actor colour presentation', () => {
  const surfaces = [BASE_DARK['surface-1'], BASE_LIGHT['surface-1']]

  it('T-U-3.1.32 keeps every configured fill and gives it a 3:1 surface boundary', () => {
    for (const slot of ACCENT_PALETTE) {
      for (const surface of surfaces) {
        const presentation = actorColorPresentation(slot.workspace, surface)
        expect(presentation.fill, slot.nameKey).toBe(slot.workspace)
        expect(colorContrastRatio(presentation.outline, surface), `${slot.nameKey} on ${surface}`)
          .toBeGreaterThanOrEqual(ACTOR_COLOR_CONTRAST_FLOOR)
      }
    }
  })

  it('AUX-3.5.11 keeps every pair of palette slots perceptually separated', () => {
    // A palette regression floor, not a substitute for Matt's 8px theme verdict.
    // The rejected Orange/Yellow pair measures 22.75; the nearest retained pair
    // (Red/Pink) measures 26.23. Require all 28 pairs to clear 25 Delta E.
    for (let i = 0; i < ACCENT_PALETTE.length; i++) {
      for (let j = i + 1; j < ACCENT_PALETTE.length; j++) {
        const first = ACCENT_PALETTE[i]
        const second = ACCENT_PALETTE[j]
        expect(perceptualDistance(first.workspace, second.workspace), `${first.nameKey} / ${second.nameKey}`)
          .toBeGreaterThanOrEqual(25)
      }
    }
  })

  it('T-U-3.1.33 gives neutral the same boundary floor and keeps it visibly distinct', () => {
    for (const surface of surfaces) {
      const presentation = actorColorPresentation(NEUTRAL_ACTOR_COLOR, surface)
      expect(colorContrastRatio(presentation.outline, surface))
        .toBeGreaterThanOrEqual(ACTOR_COLOR_CONTRAST_FLOOR)
    }
    expect(Math.min(...ACCENT_PALETTE.map((slot) => rgbDistance(slot.workspace, NEUTRAL_ACTOR_COLOR))))
      .toBeGreaterThanOrEqual(45)
  })
})
