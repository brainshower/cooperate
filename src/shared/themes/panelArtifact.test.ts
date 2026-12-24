// Artifacts REQ-001.7 / Build Spec B.1.2 (T-U-063): one artifact colour,
// #8b5cf6, in every theme, wired wherever the artifact glyph is coloured.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { APP_COLOR_KEYS } from '../theme'
import { BASE_DARK, BASE_LIGHT, BUILT_IN_THEMES } from './index'
import { mergeThemeApp } from '../themeResolution'
import { contrast } from '../artifactTheme'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('--panel-artifact', () => {
  it('T-U-063 is an app colour key with one value in both base palettes and the CSS fallback', () => {
    expect(APP_COLOR_KEYS).toContain('panel-artifact')
    expect(BASE_DARK['panel-artifact']).toBe('#8b5cf6')
    expect(BASE_LIGHT['panel-artifact']).toBe('#8b5cf6')
    expect(read('../../renderer/styles/globals.css')).toContain('--panel-artifact: #8b5cf6;')
    expect(read('../../../resources/skills/cooperate-theme/theme.schema.json')).toContain('"panel-artifact"')
  })

  it('T-U-063 resolves to #8b5cf6 in every built-in theme and carries strip button text at 4.5:1', () => {
    for (const theme of BUILT_IN_THEMES) {
      const app = mergeThemeApp(theme)
      expect(app['panel-artifact'], theme.id).toBe('#8b5cf6')
      expect(contrast(app['text-on-accent'], app['panel-artifact']), theme.id).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('T-U-063 the tab and switcher read var(--panel-artifact)', () => {
    expect(read('../panels.ts')).toContain("tintClass: 'text-[var(--panel-artifact)]'")
    expect(read('../../renderer/lib/canvas/switcherRows.ts')).toContain("artifact: 'var(--panel-artifact)'")
  })
})
