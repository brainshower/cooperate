// Contrast of a rendered element's text colour class in CoOperate's own themes.
// jsdom computes no Tailwind colours, so a component test reads the element's
// `text-<token>` class and works the ratio from the theme's token values, the
// way the app resolves them (`mergeThemeApp`).

import { BUILT_IN_THEMES } from '../shared/themes'
import { mergeThemeApp } from '../shared/themeResolution'

export const COOPERATE_THEMES = ['cooperate-light', 'cooperate-dark'] as const
export type CooperateThemeId = typeof COOPERATE_THEMES[number]

type Rgb = [number, number, number]

/** A theme value as RGB: `#rrggbb` or bare channels (`15 118 110`, as `--agent-rgb`). */
function rgbOf(value: string): Rgb {
  const v = value.trim()
  if (v.startsWith('#')) {
    const hex = v.length === 4 ? v.slice(1).split('').map((c) => c + c).join('') : v.slice(1, 7)
    return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb
  }
  const channels = v.split(/[\s,]+/).map(Number)
  if (channels.length < 3 || channels.some(Number.isNaN)) throw new Error(`not a colour: ${value}`)
  return [channels[0], channels[1], channels[2]]
}

function luminance([r, g, b]: Rgb): number {
  const f = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

function ratio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

function themeApp(themeId: CooperateThemeId): Record<string, string> {
  const theme = BUILT_IN_THEMES.find((t) => t.id === themeId)
  if (!theme) throw new Error(`no theme ${themeId}`)
  return mergeThemeApp(theme)
}

/** The theme token an element's text colour class names (`text-muted` → `text-muted`). */
export function textToken(element: Element): string {
  const tokens = Array.from(element.classList).filter((c) => /^text-(primary|secondary|muted|inverse)$/.test(c))
  if (tokens.length !== 1) throw new Error(`expected one text colour token, got [${tokens.join(', ')}] on "${element.className}"`)
  return tokens[0]
}

/** What the text sits on: a surface token, or a translucent `*-rgb` tint over one. */
export type Backdrop = { surface: string } | { tint: string; alpha: number; over: string }

/** WCAG contrast of `fgToken` on `backdrop` in a theme. */
export function tokenContrast(themeId: CooperateThemeId, fgToken: string, backdrop: Backdrop): number {
  const app = themeApp(themeId)
  const fg = rgbOf(app[fgToken])
  if ('surface' in backdrop) return ratio(fg, rgbOf(app[backdrop.surface]))
  const tint = rgbOf(app[backdrop.tint])
  const under = rgbOf(app[backdrop.over])
  const bg = tint.map((c, i) => c * backdrop.alpha + under[i] * (1 - backdrop.alpha)) as Rgb
  return ratio(fg, bg)
}
