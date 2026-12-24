import { describe, expect, it } from 'vitest'
import { BUILT_IN_THEMES, BUILT_IN_BY_ID } from '../../shared/themes'
import type { Theme } from '../../shared/theme'
import { mergeThemeApp } from '../../shared/themeResolution'
import { artifactFrameTheme, CHART_COLORS, FRAME_THEME_VARIABLES, contrast } from './themeMapping'
import { flatten } from '../../shared/artifactTheme'

const custom = (app: Theme['app'], type: Theme['type'] = 'dark'): Theme => ({
  ...BUILT_IN_BY_ID[type === 'dark' ? 'cooperate-dark' : 'cooperate-light'], id: 'my-custom', name: 'Mine', builtIn: false, app,
})

describe('frame theme mapping', () => {
  it('T-U-008 every built-in theme and a custom theme map to all §7.5 variables', () => {
    for (const theme of [...BUILT_IN_THEMES, custom({ 'surface-0': '#202020', link: '#ffcc00' })]) {
      const { vars, type } = artifactFrameTheme(theme)
      expect(type).toBe(theme.type)
      for (const name of FRAME_THEME_VARIABLES) expect(vars[name], `${theme.id} ${name}`).toMatch(/\S/)
      expect(Object.keys(vars).sort()).toStrictEqual([...FRAME_THEME_VARIABLES].sort())
    }
  })

  it('T-U-008 maps the Build Spec §B.1.3 values for CoOperate Dark and Light', () => {
    const dark = artifactFrameTheme(BUILT_IN_BY_ID['cooperate-dark']).vars
    expect(dark).toMatchObject({ '--background': '#141d31', '--foreground': '#f8fafc', '--card': '#1b2539', '--primary': '#5eead4',
      '--primary-foreground': '#0f172a', '--secondary': '#283449', '--muted': '#212c41', '--muted-foreground': '#94a3b8', '--destructive': '#f87171', '--radius': '0.5rem' })
    const light = artifactFrameTheme(BUILT_IN_BY_ID['cooperate-light']).vars
    expect(light).toMatchObject({ '--background': '#ffffff', '--foreground': '#1e293b', '--card': '#f8fafc', '--primary': '#0f766e',
      '--primary-foreground': '#f8fafc', '--secondary': '#e9eef4', '--muted': '#f1f5f9', '--muted-foreground': '#64748b', '--destructive': '#dc2626' })
  })

  it('T-U-008 --border is border-subtle made opaque over the background', () => {
    const theme = BUILT_IN_BY_ID['cooperate-dark']
    const app = mergeThemeApp(theme)
    const { vars } = artifactFrameTheme(theme)
    expect(vars['--border']).toBe(flatten(app['border-subtle'], app['surface-0']))
    expect(vars['--border']).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('T-U-009 CoOperate Dark and Light use the validated chart colours', () => {
    const chart = (id: string) => [1, 2, 3, 4, 5].map(n => artifactFrameTheme(BUILT_IN_BY_ID[id]).vars[`--chart-${n}`])
    expect(chart('cooperate-dark')).toStrictEqual(['#0d9488', '#6366f1', '#ea580c', '#db2777', '#b7791f'])
    expect(chart('cooperate-light')).toStrictEqual(['#0d9488', '#4f46e5', '#ea580c', '#db2777', '#a16207'])
    expect(chart('cooperate-dark')).toStrictEqual([...CHART_COLORS.dark])
  })

  it('T-U-011 body text meets 4.5:1 against --background in every built-in theme', () => {
    for (const theme of BUILT_IN_THEMES) {
      const { vars } = artifactFrameTheme(theme)
      expect(contrast(vars['--foreground'], vars['--background']), theme.id).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('T-U-064 --primary maps from link, and its foreground reads at 4.5:1 in every built-in theme', () => {
    for (const theme of BUILT_IN_THEMES) {
      const app = mergeThemeApp(theme)
      const { vars } = artifactFrameTheme(theme)
      expect(contrast(vars['--primary-foreground'], vars['--primary']), theme.id).toBeGreaterThanOrEqual(4.5)
      if (contrast(flatten(app['text-inverse'], app['surface-0']), flatten(app.link, app['surface-0'])) >= 4.5) {
        expect(vars['--primary'], theme.id).toBe(flatten(app.link, app['surface-0']))
      }
    }
  })

  it('T-U-064 a custom theme whose link fails gets a passing fallback', () => {
    // A mid grey link with a mid grey inverse text: 1:1 as written.
    const theme = custom({ link: '#808080', 'text-inverse': '#808080' })
    const { vars } = artifactFrameTheme(theme)
    expect(contrast(vars['--primary-foreground'], vars['--primary'])).toBeGreaterThanOrEqual(4.5)
  })

  it('ignores theme colours it cannot parse rather than failing', () => {
    const { vars } = artifactFrameTheme(custom({ 'surface-0': 'not-a-colour' }))
    expect(vars['--background']).toBe('not-a-colour')
    expect(vars['--chart-1']).toBe(CHART_COLORS.dark[0])
  })
})
