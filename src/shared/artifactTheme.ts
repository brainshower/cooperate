// =============================================================================
// Frame theme — maps a CoOperate theme onto shadcn's CSS variables and the
// five chart colours (Requirements §7.5, Build Spec §B.1.3). Shared so the
// viewer and the off-screen screenshot render with the same values.
// =============================================================================

import type { Theme } from './theme'
import { mergeThemeApp } from './themeResolution'
import { BUILT_IN_BY_ID } from './themes'
import type { ArtifactFrameTheme, ArtifactThemeVars } from './artifacts'

/** Validated chart sets (§7.5). Themes define no chart colours of their own,
 *  so every dark theme uses the dark set and every light theme the light one. */
export const CHART_COLORS = {
  dark: ['#0d9488', '#6366f1', '#ea580c', '#db2777', '#b7791f'],
  light: ['#0d9488', '#4f46e5', '#ea580c', '#db2777', '#a16207'],
} as const

/** Every variable the frame receives (REQ-004.1). */
export const FRAME_THEME_VARIABLES = [
  '--background', '--foreground', '--card', '--card-foreground', '--popover', '--popover-foreground',
  '--primary', '--primary-foreground', '--secondary', '--secondary-foreground', '--muted', '--muted-foreground',
  '--accent', '--accent-foreground', '--destructive', '--border', '--input', '--ring', '--radius',
  '--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-5',
] as const

// --- Colour maths -------------------------------------------------------------

export interface Rgba { r: number; g: number; b: number; a: number }

export function parseColor(value: string): Rgba | null {
  const text = value.trim().toLowerCase()
  const hex = /^#([0-9a-f]{3,8})$/.exec(text)
  if (hex) {
    let digits = hex[1]
    if (digits.length === 3 || digits.length === 4) digits = digits.split('').map(d => d + d).join('')
    if (digits.length !== 6 && digits.length !== 8) return null
    const n = (i: number) => parseInt(digits.slice(i, i + 2), 16)
    return { r: n(0), g: n(2), b: n(4), a: digits.length === 8 ? n(6) / 255 : 1 }
  }
  const rgb = /^rgba?\(([^)]+)\)$/.exec(text)
  if (rgb) {
    const parts = rgb[1].split(/[\s,/]+/).filter(Boolean)
    if (parts.length < 3) return null
    const channel = (part: string) => part.endsWith('%') ? Number(part.slice(0, -1)) * 2.55 : Number(part)
    const alpha = parts[3] === undefined ? 1 : parts[3].endsWith('%') ? Number(parts[3].slice(0, -1)) / 100 : Number(parts[3])
    const color = { r: channel(parts[0]), g: channel(parts[1]), b: channel(parts[2]), a: alpha }
    return [color.r, color.g, color.b, color.a].every(Number.isFinite) ? color : null
  }
  return null
}

const toHex = (c: Rgba) => '#' + [c.r, c.g, c.b].map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')

/** `color` composited over an opaque `under`. */
export function flatten(color: string, under: string): string {
  const top = parseColor(color), bottom = parseColor(under)
  if (!top || !bottom) return color
  const a = top.a
  return toHex({ r: top.r * a + bottom.r * (1 - a), g: top.g * a + bottom.g * (1 - a), b: top.b * a + bottom.b * (1 - a), a: 1 })
}

function linear(channel: number): number {
  const c = channel / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

export function luminance(color: string): number {
  const c = parseColor(color)
  if (!c) return 0
  return 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b)
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

type Lab = [number, number, number]
function linearRgbToOklab([r, g, b]: [number, number, number]): Lab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}
function linearRgb(color: string): [number, number, number] {
  const c = parseColor(color) ?? { r: 0, g: 0, b: 0, a: 1 }
  return [linear(c.r), linear(c.g), linear(c.b)]
}
export function oklab(color: string): Lab { return linearRgbToOklab(linearRgb(color)) }
export function oklch(color: string): { l: number; c: number; h: number } {
  const [l, a, b] = oklab(color)
  return { l, c: Math.hypot(a, b), h: (Math.atan2(b, a) * 180 / Math.PI + 360) % 360 }
}
/** ΔE in OKLab ×100, as the Build Spec measured it. */
export function deltaE(a: Lab, b: Lab): number { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * 100 }

// Viénot, Brettel & Mollon (1999) dichromat simulation in linear RGB.
const CVD: Record<'protan' | 'deutan', number[]> = {
  protan: [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  deutan: [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
}
function simulate(color: string, kind: 'protan' | 'deutan'): Lab {
  const [r, g, b] = linearRgb(color), m = CVD[kind]
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  return linearRgbToOklab([clamp(m[0] * r + m[1] * g + m[2] * b), clamp(m[3] * r + m[4] * g + m[5] * b), clamp(m[6] * r + m[7] * g + m[8] * b)])
}

/** The §7.5 palette checks. Returns the failures (empty when the set passes). */
export function paletteFailures(colors: readonly string[], background: string, type: 'dark' | 'light'): string[] {
  const failures: string[] = []
  const [low, high] = type === 'light' ? [0.43, 0.77] : [0.48, 0.67]
  colors.forEach((color, index) => {
    const { l, c } = oklch(color)
    if (l < low || l > high) failures.push(`chart-${index + 1} lightness ${l.toFixed(3)} outside ${low}–${high}`)
    if (c < 0.1) failures.push(`chart-${index + 1} chroma ${c.toFixed(3)} under 0.1`)
    if (contrast(color, background) < 3) failures.push(`chart-${index + 1} contrast ${contrast(color, background).toFixed(2)} under 3:1`)
  })
  // Both distance checks compare neighbouring series, the ones drawn side by
  // side: the validated dark set's chart-3 and chart-5 sit 10.7 apart.
  for (let i = 0; i + 1 < colors.length; i++) {
    const normal = deltaE(oklab(colors[i]), oklab(colors[i + 1]))
    if (normal < 15) failures.push(`chart-${i + 1}/chart-${i + 2} ΔE ${normal.toFixed(1)} under 15`)
  }
  for (let i = 0; i + 1 < colors.length; i++) for (const kind of ['protan', 'deutan'] as const) {
    const cvd = deltaE(simulate(colors[i], kind), simulate(colors[i + 1], kind))
    if (cvd < 8) failures.push(`chart-${i + 1}/chart-${i + 2} ${kind} ΔE ${cvd.toFixed(1)} under 8`)
  }
  return failures
}

function oklabToHex([L, a, b]: Lab): string | null {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  if (rgb.some(v => v < -0.001 || v > 1.001)) return null
  const encode = (v: number) => { const c = Math.min(1, Math.max(0, v)); return (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255 }
  return toHex({ r: encode(rgb[0]), g: encode(rgb[1]), b: encode(rgb[2]), a: 1 })
}

/** The same hue at OKLCH lightness `l`, as vivid as the sRGB gamut allows
 *  (darker colours need more chroma to stay apart). */
function atLightness(color: string, l: number, hueShift = 0): string {
  const { h } = oklch(color)
  const rad = (h + hueShift) * Math.PI / 180
  for (let chroma = 0.3; chroma >= 0.1; chroma -= 0.0025) {
    const hex = oklabToHex([l, chroma * Math.cos(rad), chroma * Math.sin(rad)])
    if (hex) return hex
  }
  return color
}

/** Checked chart colours for a theme: the validated set for its type, or —
 *  when that set fails against this theme's background (Light Subtle's
 *  mid-tone surface) — the same hues moved in lightness until they pass. */
const chartCache = new Map<string, string[]>()
export function chartColorsFor(background: string, type: 'dark' | 'light'): string[] {
  const key = `${type}:${background}`
  if (!chartCache.has(key)) chartCache.set(key, searchChartColors(background, type))
  return [...chartCache.get(key)!]
}
function searchChartColors(background: string, type: 'dark' | 'light'): string[] {
  const base = [...CHART_COLORS[type]]
  if (!paletteFailures(base, background, type).length) return base
  const [low, high] = type === 'light' ? [0.43, 0.77] : [0.48, 0.67]
  // Each hue's lightness options that read at 3:1 on this background.
  const options = base.map(color => {
    const passing: string[] = []
    // A hue may turn up to 40° when its own has no dark enough vivid form (teal).
    for (const shift of [0, -10, 10, -20, 20, -30, 30, -40, 40]) {
      for (let l = low; l <= high + 1e-9; l += 0.01) {
        const candidate = atLightness(color, l, shift)
        if (candidate !== color && contrast(candidate, background) >= 3 && oklch(candidate).c >= 0.1) passing.push(candidate)
      }
    }
    const step = Math.max(1, Math.floor(passing.length / 24))
    return passing.filter((_, index) => index % step === 0)
  })
  if (options.some(list => !list.length)) return base
  const pick: string[] = []
  const search = (index: number): boolean => {
    if (index === base.length) return !paletteFailures(pick, background, type).length
    for (const candidate of options[index]) {
      pick[index] = candidate
      if (index > 0 && paletteFailures(pick.slice(index - 1, index + 1), background, type).length) continue
      if (search(index + 1)) return true
    }
    return false
  }
  return search(0) ? [...pick] : base
}

/** Darken (toward black) or lighten (toward white) `color` until `on` reads
 *  on it at `ratio`; returns the first passing mix. */
function adjustFor(color: string, on: string, ratio: number): string {
  const towardBlack = luminance(on) > 0.5
  for (let step = 1; step <= 20; step++) {
    const mixed = flatten(`rgba(${towardBlack ? '0,0,0' : '255,255,255'},${step * 0.05})`, flatten(color, '#000000'))
    if (contrast(mixed, on) >= ratio) return mixed
  }
  return towardBlack ? '#000000' : '#ffffff'
}

// --- Mapping ------------------------------------------------------------------

/** The frame theme for a CoOperate theme (§7.5 mapping). */
export function artifactFrameTheme(theme: Theme): ArtifactFrameTheme {
  const app = mergeThemeApp(theme)
  const surface0 = flatten(app['surface-0'], theme.type === 'light' ? '#ffffff' : '#000000')
  const solid = (key: string) => flatten(app[key], surface0)
  // --primary maps from link (Build Spec DS-3). A custom theme whose link fails
  // gets the better of text-inverse/black/white, then a nudged primary.
  let primary = solid('link')
  let primaryForeground = solid('text-inverse')
  if (contrast(primary, primaryForeground) < 4.5) {
    primaryForeground = [primaryForeground, '#ffffff', '#000000'].sort((a, b) => contrast(primary, b) - contrast(primary, a))[0]
    if (contrast(primary, primaryForeground) < 4.5) primary = adjustFor(primary, primaryForeground, 4.5)
  }
  const chart = chartColorsFor(surface0, theme.type)
  const vars: ArtifactThemeVars = {
    '--background': surface0,
    '--foreground': solid('text-primary'),
    '--card': solid('surface-1'), '--card-foreground': solid('text-primary'),
    '--popover': solid('surface-1'), '--popover-foreground': solid('text-primary'),
    '--primary': primary, '--primary-foreground': primaryForeground,
    '--secondary': solid('surface-3'), '--secondary-foreground': solid('text-primary'),
    '--accent': solid('surface-3'), '--accent-foreground': solid('text-primary'),
    '--muted': solid('surface-2'), '--muted-foreground': solid('text-muted'),
    '--destructive': solid('status-failed'),
    '--border': solid('border-subtle'),
    '--input': solid('border-strong'),
    '--ring': solid('border-focus'),
    '--radius': '0.5rem',
    ...Object.fromEntries(chart.map((color, index) => [`--chart-${index + 1}`, color])),
  }
  return { type: theme.type, vars }
}

/** Resolve a screenshot `--theme` value: `light`, `dark` or a theme id. */
export function themeForScreenshot(value: string | undefined, active: Theme, custom: readonly Theme[] = []): Theme | null {
  if (!value) return active
  if (value === 'light') return BUILT_IN_BY_ID['cooperate-light']
  if (value === 'dark') return BUILT_IN_BY_ID['cooperate-dark']
  return custom.find(theme => theme.id === value) ?? BUILT_IN_BY_ID[value] ?? null
}
