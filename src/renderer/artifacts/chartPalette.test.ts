import { describe, expect, it } from 'vitest'
import { BUILT_IN_THEMES, BUILT_IN_BY_ID } from '../../shared/themes'
import { artifactFrameTheme, paletteFailures } from './themeMapping'

const chart = (vars: Record<string, string>) => [1, 2, 3, 4, 5].map(n => vars[`--chart-${n}`])

describe('chart palettes', () => {
  it('T-U-010 every built-in theme’s chart colours pass the §7.5 palette checks', () => {
    for (const theme of BUILT_IN_THEMES) {
      const { vars } = artifactFrameTheme(theme)
      expect(paletteFailures(chart(vars), vars['--background'], theme.type), `${theme.id} on ${vars['--background']}`).toStrictEqual([])
    }
  })

  it('T-U-010 a custom theme with no chart colours gets the checked defaults for its type', () => {
    const dark = { ...BUILT_IN_BY_ID['dracula'], id: 'custom-dark', builtIn: false }
    const light = { ...BUILT_IN_BY_ID['one-light'], id: 'custom-light', builtIn: false }
    expect(chart(artifactFrameTheme(dark).vars)).toStrictEqual(chart(artifactFrameTheme(BUILT_IN_BY_ID['cooperate-dark']).vars))
    expect(chart(artifactFrameTheme(light).vars)).toStrictEqual(chart(artifactFrameTheme(BUILT_IN_BY_ID['cooperate-light']).vars))
  })

  it('T-U-010 the checks catch a palette that fails them', () => {
    const failures = paletteFailures(['#0d9488', '#0e9589', '#777777', '#ffffff', '#000000'], '#141d31', 'dark')
    expect(failures.some(f => f.includes('ΔE'))).toBe(true)
    expect(failures.some(f => f.includes('chroma'))).toBe(true)
    expect(failures.some(f => f.includes('contrast'))).toBe(true)
    expect(failures.some(f => f.includes('lightness'))).toBe(true)
  })
})
