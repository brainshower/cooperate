// =============================================================================
// Shared accent palette — single source of truth for workspace accents.
//
// Each slot has two presentations of the same logical hue:
//   - `workspace`: muted hex shown as a solid accent on workspace tabs
//   - `vividRgb`:  saturated RGB used at low alpha for tinted fills, so they
//                  still read as the named hue once flattened on the canvas.
//
// The slot list defines the order shown in every "Change Color" menu — sorted
// by main colors first (rainbow-ish), so red/orange/yellow live next to one
// another in the workspace context menu.
// =============================================================================

import type { AppKey } from './i18n'

export interface AccentColor {
  /** Resource key of the colour's name, resolved where it is shown. */
  nameKey: AppKey
  workspace: string
  vividRgb: readonly [number, number, number]
}

export const ACCENT_PALETTE: readonly AccentColor[] = [
  { nameKey: 'common:accentColors.blue', workspace: '#4a8ad0', vividRgb: [0, 128, 255] },
  { nameKey: 'common:accentColors.red', workspace: '#d05c5c', vividRgb: [255, 0, 0] },
  { nameKey: 'common:accentColors.orange', workspace: '#ed9636', vividRgb: [255, 128, 0] },
  { nameKey: 'common:accentColors.yellow', workspace: '#ecd257', vividRgb: [255, 255, 0] },
  { nameKey: 'common:accentColors.green', workspace: '#6bbf5c', vividRgb: [0, 255, 0] },
  { nameKey: 'common:accentColors.teal', workspace: '#5ab8b8', vividRgb: [0, 255, 255] },
  { nameKey: 'common:accentColors.purple', workspace: '#a874c8', vividRgb: [170, 0, 255] },
  { nameKey: 'common:accentColors.pink', workspace: '#c87090', vividRgb: [255, 0, 128] },
]

/** Actor-attribution colour configuration. Keep presentation colour choices in
 * this module so cursor, badge, Settings, and tests consume one contract. */
export const HUMAN_ACTOR_COLOR = ACCENT_PALETTE[0].workspace
export const NEUTRAL_ACTOR_COLOR = '#8a8a8a'
export const ACTOR_COLOR_CONTRAST_FLOOR = 3
export const ACTOR_COLOR_OUTLINES = {
  light: '#ffffff',
  dark: '#000000',
} as const

/** Workspace accent hex list — parallel to `ACCENT_PALETTE`. */
export const ACCENT_COLORS = ACCENT_PALETTE.map((p) => p.workspace)

/** Resolve a persisted actor record to its identity colour. Malformed legacy
 * input stays observable through the neutral presentation rather than throwing. */
export function actorColor(actor?: { color?: unknown }): string {
  return typeof actor?.color === 'string' && actor.color.length > 0
    ? actor.color
    : NEUTRAL_ACTOR_COLOR
}

/** Hex → name-key lookup for the workspace context menu. */
export const ACCENT_COLOR_NAME_KEYS: Record<string, AppKey> = Object.fromEntries(
  ACCENT_PALETTE.map((p) => [p.workspace, p.nameKey]),
)

/** Convert `#rrggbb` to `rgba(r, g, b, a)`. Falls through unchanged for
 *  inputs that don't match the hex shape so existing rgba values from
 *  persisted sessions keep working. */
export function withAlpha(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return hex
  const n = parseInt(m[1], 16)
  const r = (n >> 16) & 0xff
  const g = (n >> 8) & 0xff
  const b = n & 0xff
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function relativeLuminance(hex: string): number {
  const match = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!match) return 0
  const channel = (offset: number): number => {
    const value = parseInt(match[1].slice(offset, offset + 2), 16) / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4)
}

export function colorContrastRatio(first: string, second: string): number {
  const a = relativeLuminance(first)
  const b = relativeLuminance(second)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/** Preserve the actor's stored fill while selecting the strongest configured
 * boundary colour for the active panel surface. */
export function actorColorPresentation(color: string, panelSurface: string): {
  fill: string
  outline: string
} {
  const outline = Object.values(ACTOR_COLOR_OUTLINES).reduce((best, candidate) => (
    colorContrastRatio(candidate, panelSurface) > colorContrastRatio(best, panelSurface)
      ? candidate
      : best
  ))
  return { fill: color, outline }
}

/** Human attention state, shared across all panel and agent surfaces. */
