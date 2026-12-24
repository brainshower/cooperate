// Test Plan: agent-ui-redesign §5.2
import { expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { APP_COLOR_KEYS } from '../theme'
import { mergeThemeApp } from '../themeResolution'
import { BUILT_IN_THEMES } from './index'

const themes = ['cooperate-dark', 'cooperate-light'].map(id => mergeThemeApp(BUILT_IN_THEMES.find(t => t.id === id)!))
const tokens: Record<string, string[]> = {
  'find-match': ['rgba(250,204,21,.26)', 'rgba(250,204,21,.35)'],
  'find-current': ['#facc15', '#facc15'],
  'find-current-text': ['#0f172a', '#0f172a'],
  'find-current-ring': ['transparent', '#ca8a04'],
  'section-media': ['#38bdf8', '#0369a1'],
  'timeline-1': ['#a78bfa', '#6d28d9'],
  'timeline-2': ['#38bdf8', '#0369a1'],
  'timeline-3': ['#f472b6', '#be185d'],
  'timeline-4': ['#a3e635', '#3f6212'],
  'timeline-5': ['#818cf8', '#4338ca'],
  'timeline-6': ['#fb7185', '#be123c'],
}

test('the reading palette resolves in both themes and is available to theme authors', () => {
  const schema = readFileSync('resources/skills/cooperate-theme/theme.schema.json', 'utf8')
  const css = readFileSync('src/renderer/styles/globals.css', 'utf8')
  for (const [key, pair] of Object.entries(tokens)) {
    expect(themes.map(theme => theme[key])).toStrictEqual(pair)
    expect(APP_COLOR_KEYS).toContain(key)
    expect(schema).toContain(`"${key}"`)
    expect(css).toContain(`--${key}: ${pair[0]};`)
  }
})

function contrast(fg: string, bg: string, alpha: number) {
  const rgb = (hex: string) => hex.slice(1).match(/../g)!.map(part => parseInt(part, 16) / 255)
  const light = (channels: number[]) => channels.reduce((sum, c, i) =>
    sum + [0.2126,0.7152,0.0722][i] * (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4), .05)
  const back = rgb(bg)
  const ratio = light(rgb(fg).map((c,i) => alpha * c + (1-alpha)*back[i])) / light(back)
  return Math.max(ratio, 1/ratio)
}

test('T-U-26.1.25 the visible work mark clears 3:1 against the reading area', () => {
  for (const theme of themes) expect(contrast(theme['text-muted'], theme['surface-0'], 1)).toBeGreaterThanOrEqual(3)
})

test('T-U-26.1.98 adjacent bars stay distinct over the wrap and clear 3:1 at rest', () => {
  for (const theme of themes) {
    const bars = Array.from({length:7}, (_, i) => theme[`timeline-${1 + i % 6}`])
    bars.slice(1).forEach((color, i) => {
      expect(color).not.toBe(bars[i])
      expect(contrast(color, theme['surface-1'], .75)).toBeGreaterThanOrEqual(3)
    })
  }
})
