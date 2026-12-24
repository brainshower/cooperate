// @vitest-environment jsdom
// Extensions REQ-015.7 / Build Spec B.1.2 (T-U-146): one extension colour,
// #e24d87, in every theme, wired wherever an extension's glyph is coloured.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { APP_COLOR_KEYS } from '../theme'
import { PANEL_DEFINITIONS } from '../panels'
import { BASE_DARK, BASE_LIGHT, BUILT_IN_THEMES } from './index'
import { mergeThemeApp } from '../themeResolution'
import { PANEL_ICON_COLORS } from '../../renderer/lib/canvas/switcherRows'
import tailwindConfig from '../../../tailwind.config'

const EXTENSION_COLOR = '#e24d87'
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('--panel-extension', () => {
  it('T-U-146 is an app colour key with one value in both base palettes and the CSS fallback', () => {
    expect(APP_COLOR_KEYS).toContain('panel-extension')
    expect(BASE_DARK['panel-extension']).toBe(EXTENSION_COLOR)
    expect(BASE_LIGHT['panel-extension']).toBe(EXTENSION_COLOR)
    expect(read('../../renderer/styles/globals.css')).toContain(`--panel-extension: ${EXTENSION_COLOR};`)
  })

  it('T-U-146 resolves to the Build Spec value in every built-in theme, and no built-in theme overrides it', () => {
    expect(BUILT_IN_THEMES.length).toBeGreaterThan(0)
    for (const theme of BUILT_IN_THEMES) {
      expect(mergeThemeApp(theme)['panel-extension'], theme.id).toBe(EXTENSION_COLOR)
      expect(theme.app ?? {}, theme.id).not.toHaveProperty('panel-extension')
    }
  })

  it('T-U-146 a custom theme may set it, and the theme schema accepts the key', () => {
    const schema = JSON.parse(read('../../../resources/skills/cooperate-theme/theme.schema.json')) as { properties: { app: { properties: Record<string, unknown>; additionalProperties?: boolean } } }
    expect(schema.properties.app.properties['panel-extension']).toStrictEqual({ $ref: '#/definitions/cssColor' })
    const custom = { ...BUILT_IN_THEMES[0], id: 'custom', app: { ...BUILT_IN_THEMES[0].app, 'panel-extension': '#123456' } }
    expect(mergeThemeApp(custom)['panel-extension']).toBe('#123456')
  })

  it('T-U-146 the extension tab tint and the switcher icon read var(--panel-extension), not a fixed or muted colour', () => {
    expect(PANEL_DEFINITIONS.extension.tintClass).toBe('text-[var(--panel-extension)]')
    expect(PANEL_ICON_COLORS.extension).toBe('var(--panel-extension)')
    expect(tailwindConfig.safelist).toContain('text-[var(--panel-extension)]')
  })
})
