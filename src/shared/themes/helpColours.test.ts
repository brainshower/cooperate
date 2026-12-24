// Help colours — registration, resolved palettes and contrast
// Test Plan: hotkey-review §4.5
import { expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { colorContrastRatio } from '../colors'
import { APP_COLOR_KEYS } from '../theme'
import { mergeThemeApp } from '../themeResolution'
import { BASE_DARK, BASE_LIGHT, BUILT_IN_THEMES } from './index'

const dark = {
  'help-fill': '#0369a1', 'help-on-fill': '#ffffff', 'help-accent': '#7dd3fc',
  'help-accent-hover': '#bae6fd', 'help-selected': 'rgba(56, 189, 248, 0.14)',
}
const light = {
  ...dark, 'help-accent': '#0369a1', 'help-accent-hover': '#075985', 'help-selected': 'rgba(3, 105, 161, 0.10)',
}

// Requirement: REQ-028 AC1. The base and CoOperate themes shall provide all five help colours.
test('T-U-27D.7.01 registers the help colours in both palettes and at cold launch', () => {
  expect(APP_COLOR_KEYS).toStrictEqual(expect.arrayContaining(Object.keys(dark)))
  expect(BASE_DARK).toMatchObject(dark)
  expect(BASE_LIGHT).toMatchObject(light)
  const css = readFileSync(new URL('../../renderer/styles/globals.css', import.meta.url), 'utf8')
  expect(Object.entries(dark).filter(([key, value]) => !css.includes('--' + key + ': ' + value + ';'))).toStrictEqual([])
  const cooperate = BUILT_IN_THEMES.filter(theme => theme.id.startsWith('cooperate-'))
  expect(cooperate).toHaveLength(2)
  expect(cooperate.map(theme => mergeThemeApp(theme))).toStrictEqual(cooperate.map(theme => expect.objectContaining(theme.type === 'dark' ? dark : light)))
})

// Requirement: REQ-028 AC3. The header title and key on the translucent chip shall meet 4.5 to 1 contrast.
test.each(BUILT_IN_THEMES)('T-U-27D.7.02 title and key remain legible in $id', theme => {
  const colors: Record<string,string> = mergeThemeApp(theme)
  const fill = colors['help-fill']
  const ink = colors['help-on-fill']
  expect(fill).toMatch(/^#[0-9a-f]{6}$/i)
  const channel = (color: string, index: number) => parseInt(color.slice(index,index+2),16)
  const chip = '#' + [1,3,5].map(i => Math.round(0.88 * channel(fill,i) + 0.12 * channel(ink,i)).toString(16).padStart(2,'0')).join('')
  expect(colorContrastRatio(fill, ink)).toBeGreaterThanOrEqual(4.5)
  expect(colorContrastRatio(chip, ink)).toBeGreaterThanOrEqual(4.5)
})
