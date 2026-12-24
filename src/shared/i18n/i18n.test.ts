import { describe, expect, it } from 'vitest'
import { BRAND } from '../brand'
import { createI18n, i18n, isPseudoLocale, t } from './index'
import { namespaces, resources } from './resources'

describe('shared i18n', () => {
  it('fills the product name from the brand registry without the caller passing it', () => {
    expect(t('common:windowTitle.workspace', { name: 'Notes' })).toBe(`Notes · ${BRAND.name}`)
  })

  it('phase17 T-U-011 loads every English namespace including workspaceConfig', () => {
    expect(namespaces).toContain('workspaceConfig')
    expect(Object.keys(resources.en).sort()).toStrictEqual([...namespaces].sort())
    expect(i18n.getResourceBundle('en', 'workspaceConfig')).toStrictEqual(resources.en.workspaceConfig)
    for (const ns of namespaces) expect(i18n.hasResourceBundle('en', ns)).toBe(true)
  })

  it('phase17 T-U-011 never types the product name, current or former, into a resource value', () => {
    const names = new RegExp(`\\b(${[BRAND.name, ...BRAND.formerNames].join('|')})\\b`)
    const offenders: string[] = []
    const walk = (node: unknown, path: string): void => {
      if (typeof node === 'string') {
        if (names.test(node)) offenders.push(path)
      } else if (node && typeof node === 'object') {
        for (const [key, value] of Object.entries(node)) walk(value, `${path}.${key}`)
      }
    }
    for (const ns of namespaces) walk(resources.en[ns], ns)
    expect(offenders).toStrictEqual([])
  })

  describe('pseudo-locale switch (CATE_I18N_PSEUDO)', () => {
    it('is off by default and reads the environment or the preload bridge', () => {
      expect(isPseudoLocale({}, undefined)).toBe(false)
      expect(isPseudoLocale({ CATE_I18N_PSEUDO: '0' }, { i18nPseudo: false })).toBe(false)
      expect(isPseudoLocale({ CATE_I18N_PSEUDO: '1' }, undefined)).toBe(true)
      expect(isPseudoLocale(undefined, { i18nPseudo: true })).toBe(true)
    })

    it('off: strings render exactly as the resource reads', () => {
      const off = createI18n(false)
      expect(off.t('main:quit.confirm')).toBe(`Quit ${BRAND.name}?`)
      expect(off.t('common:passwords.savedCount', { count: 2 })).toBe(`2 saved in ${BRAND.name}`)
      // The shared instance follows the environment, which is unset under test.
      expect(t('main:quit.confirm')).toBe(`Quit ${BRAND.name}?`)
    })

    it('on: every translated string is wrapped in ⟦ ⟧, once', () => {
      const on = createI18n(true)
      expect(on.t('main:quit.confirm')).toBe(`⟦Quit ${BRAND.name}?⟧`)
      expect(on.t('common:passwords.savedCount', { count: 2 })).toBe(`⟦2 saved in ${BRAND.name}⟧`)
      expect(on.getFixedT(null, ['common', 'settings'])('settings:sections.ai')).toBe('⟦AI⟧')
    })
  })
})
