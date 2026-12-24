// Test Plans: voice-interface §4.3.10, voice-interface §4.5.3, external-tools §4.7.1, toolbar-and-sidebar §4.1.3
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { APP_COLOR_KEYS } from '../theme'
import { mergeThemeApp } from '../themeResolution'
import { BUILT_IN_THEMES } from './index'
import { StatusChip } from '../../agent/renderer/status/StatusChip'
import { StatusDot, statusColorToken } from '../../agent/renderer/status/StatusDot'

// Build Spec B.1: one value per kind of theme, no per-theme overrides, except
// the voice colours Light Subtle needs for contrast (Toolbar and Sidebar OQ-1).
const OVERRIDES: Record<string, Record<string, string>> = {
  'light-subtle': { 'voice-new': '#154089', 'voice-continue': '#49309a' },
}
const TOKENS: Record<string, { dark: string; light: string }> = {
  'status-finished': { dark: '#5ac8fa', light: '#0a7bb0' },
  'voice-new': { dark: '#4a9eff', light: '#2a6fd6' },
  'voice-continue': { dark: '#b18cff', light: '#6b4fc8' },
  'voice-dictate': { dark: '#2dd4bf', light: '#0f8a7e' },
  'voice-recording': { dark: '#ff453a', light: '#ff3b30' },
  'surface-history': { dark: '#181b22', light: '#e8edf4' },
  'surface-history-raised': { dark: '#20242d', light: '#dde3ed' },
  'section-agents': { dark: '#f472b6', light: '#be185d' },
  'section-resources': { dark: '#818cf8', light: '#4f46e5' },
  'section-files': { dark: '#bed26e', light: '#65780f' },
}

test('T-U-088 status-finished and the voice tokens exist in every theme, at the value for its kind', () => {
  expect(BUILT_IN_THEMES.length).toBeGreaterThanOrEqual(18)
  for (const id of ['dark-cold', 'dark-warm', 'clay-light', 'one-light']) expect(BUILT_IN_THEMES.some(theme => theme.id === id), id).toBe(true)
  for (const theme of BUILT_IN_THEMES) {
    const colors = mergeThemeApp(theme)
    for (const [token, value] of Object.entries(TOKENS)) {
      const override = OVERRIDES[theme.id]?.[token]
      expect(colors[token], `${theme.id} ${token}`).toBe(override ?? (theme.type === 'light' ? value.light : value.dark))
      if (!override) expect(theme.app, `${theme.id} overrides ${token}`).not.toHaveProperty(token)
    }
  }
  for (const token of Object.keys(TOKENS)) expect(APP_COLOR_KEYS as readonly string[], token).toContain(token)
})

test('T-U-088 each token has a Tailwind colour, a :root fallback and a place in the theme schema', () => {
  const tailwind = readFileSync(path.resolve('tailwind.config.ts'), 'utf8')
  const css = readFileSync(path.resolve('src/renderer/styles/globals.css'), 'utf8')
  const schema = JSON.parse(readFileSync(path.resolve('resources/skills/cooperate-theme/theme.schema.json'), 'utf8')) as unknown
  for (const [token, value] of Object.entries(TOKENS)) {
    expect(tailwind, token).toContain(`'${token}': 'var(--${token})'`)
    expect(css, token).toContain(`--${token}: ${value.dark};`)
    expect(JSON.stringify(schema), token).toContain(`"${token}":{"$ref":"#/definitions/cssColor"}`)
  }
})

test('T-U-088 Finished is its own colour: it is no other status colour in any theme', () => {
  for (const theme of BUILT_IN_THEMES) {
    const colors = mergeThemeApp(theme)
    const statuses = ['status-working', 'status-waiting', 'status-needs-input', 'status-failed', 'status-finished'].map(token => colors[token].toLowerCase())
    expect(new Set(statuses).size, theme.id).toBe(5)
  }
})

test('T-U-088 the canvas Pi panel still renders Idle: gray, hollow, and never sky blue', () => {
  // What every non-voice host renders: no display prop.
  const chip = renderToStaticMarkup(createElement(StatusChip, { status: 'idle' }))
  expect(chip).toContain('Idle')
  expect(chip).not.toContain('Finished')
  expect(chip).not.toContain('status-finished')
  expect(chip).toContain('var(--text-secondary)')
  const dot = renderToStaticMarkup(createElement(StatusDot, { status: 'idle' }))
  expect(dot).toContain('background:transparent')
  expect(dot).not.toContain('status-finished')
  expect(statusColorToken('idle')).toBe('var(--text-secondary)')
  // Only the Voice view's display prop turns it sky blue, with a filled dot.
  const finished = renderToStaticMarkup(createElement(StatusChip, { status: 'idle', display: 'finished' }))
  expect(finished).toContain('Finished')
  expect(finished).not.toContain('Idle')
  expect(finished).toContain('color:var(--status-finished)')
  expect(finished).toContain('color-mix(in srgb, var(--status-finished) 13%, transparent)')
  expect(finished).toContain('background:var(--status-finished)')
})

test('T-U-113 section-agents, section-resources, section-files and surface-history* exist in every theme, one value per kind', () => {
  const wanted = ['section-agents', 'section-resources', 'section-files', 'surface-history', 'surface-history-raised']
  for (const theme of BUILT_IN_THEMES) {
    const colors = mergeThemeApp(theme)
    for (const token of wanted) {
      expect(colors[token], `${theme.id} ${token}`).toMatch(/^#[0-9a-f]{6}$/i)
      expect(colors[token], `${theme.id} ${token}`).toBe(theme.type === 'light' ? TOKENS[token].light : TOKENS[token].dark)
    }
    // Each section hue is its own colour, and none is a status, mode or history colour (INV-07).
    const others = ['status-working', 'status-waiting', 'status-needs-input', 'status-failed', 'status-finished', 'voice-new', 'voice-continue', 'voice-dictate', 'voice-recording', 'surface-history', 'surface-history-raised'].map(token => colors[token].toLowerCase())
    const hues = ['section-agents', 'section-resources', 'section-files'].map(token => colors[token].toLowerCase())
    expect(new Set(hues).size, theme.id).toBe(3)
    for (const hue of hues) expect(others, `${theme.id} ${hue}`).not.toContain(hue)
  }
})

test('T-U-21b.3.04 applies the Tools section hue in every theme', () => {
  for (const theme of BUILT_IN_THEMES) expect(mergeThemeApp(theme)['section-tools'], theme.id).toBe('#f59e0b')
})

/** WCAG relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2)
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** A fill (opaque hex, or `rgba(r, g, b, a)`) painted over an opaque hex surface, as hex. */
function over(fill: string, surface: string): string {
  if (fill.startsWith('#')) return fill
  const [r, g, b, alpha] = fill.match(/[\d.]+/g)!.map(Number)
  const blend = (top: number, i: number) => Math.round(top * alpha + Number.parseInt(surface.slice(1 + i * 2, 3 + i * 2), 16) * (1 - alpha))
  return `#${[r, g, b].map((top, i) => blend(top, i).toString(16).padStart(2, '0')).join('')}`
}

test('T-U-035 the Voice recording colours reach 3:1 on the toolbar and the rail in every theme, Voice open or not', () => {
  for (const theme of BUILT_IN_THEMES) {
    const colors = mergeThemeApp(theme)
    for (const token of ['voice-new', 'voice-continue']) {
      for (const surface of ['surface-0', 'canvas-bg']) {
        expect(colors[surface], `${theme.id} ${surface}`).toMatch(/^#[0-9a-f]{6}$/i)
        expect(contrast(colors[token], colors[surface]), `${theme.id} ${token} on ${surface}`).toBeGreaterThanOrEqual(3)
        // Voice open: the button's hover-strong fill under the glyph (Design Gaps DGAP-004).
        const open = over(colors['surface-hover-strong'], colors[surface])
        expect(contrast(colors[token], open), `${theme.id} ${token} on the open fill over ${surface} (${open})`).toBeGreaterThanOrEqual(3)
      }
    }
  }
})
