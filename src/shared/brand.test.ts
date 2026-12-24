// Test Plan: cooperate-rename §4.1.1, cooperate-rename §4.3.4, cooperate-rename §4.5.1
import { describe, expect, it } from 'vitest'
import { applyBrandTokens, BRAND } from './brand'

describe(applyBrandTokens, () => {
  it('fills the product name and nested facts', () => {
    expect(applyBrandTokens('Open {{brand.name}} Settings, then {{brand.name}} again.')).toBe(
      `Open ${BRAND.name} Settings, then ${BRAND.name} again.`,
    )
    expect(applyBrandTokens('see {{brand.links.issues}}')).toBe(`see ${BRAND.links.issues}`)
  })

  it('leaves unknown tokens and ordinary braces as written', () => {
    expect(applyBrandTokens('{{brand.nope}} {{other}} {{brand.links}}')).toBe('{{brand.nope}} {{other}} {{brand.links}}')
  })
})

// Phase 20 (CoOperate Rename), REQ-001. Test Plan: cooperate-rename
/** One key per row of Requirements §7.1. */
export const RENAMED_ITEM_KEYS = [
  'appId', 'userDataDirName', 'homeDirName', 'projectDirName', 'agentDirName', 'cliCommand', 'envPrefix',
  'skillPrefix', 'addonPrefix', 'hookMarker', 'extensionGlobal', 'extensionParamPrefix', 'startPageScheme',
  'artifactScheme', 'mediaScheme', 'runtimeLocatorScheme', 'themeFileSuffix', 'actorHeader', 'cliMarkerHeader', 'toolCallHeader',
] as const

describe('the registry of renamed names', () => {
  const pinned = BRAND.pinned as Record<string, unknown>

  it('T-U-20.1.01 holds one non-empty string for every renamed name, and nothing else', () => {
    for (const key of RENAMED_ITEM_KEYS) {
      expect(pinned[key]).toBeTypeOf('string')
      expect((pinned[key] as string).trim(), key).not.toBe('')
    }
    expect(Object.keys(pinned).sort()).toStrictEqual([...RENAMED_ITEM_KEYS].sort())
  })

  it('T-U-20.1.01 names that must differ do differ', () => {
    const p = BRAND.pinned
    const distinct = (...values: string[]) => expect(new Set(values).size, values.join(', ')).toBe(values.length)
    // A command named like the home folder would be found by a folder search, and vice versa.
    distinct(p.homeDirName, p.cliCommand, p.agentDirName, p.hookMarker, p.themeFileSuffix)
    // Every scheme is registered separately with Chromium.
    distinct(p.startPageScheme, p.artifactScheme, p.mediaScheme, p.runtimeLocatorScheme)
  })

  it('T-U-20.1.01 each name has the shape its use needs', () => {
    const p = BRAND.pinned
    expect(p.envPrefix).toMatch(/^[A-Z][A-Z0-9]*_$/)
    expect(p.skillPrefix).toMatch(/^[a-z][a-z0-9]*-$/)
    expect(p.addonPrefix).toMatch(/^[a-z][a-z0-9]*-$/)
    expect(p.extensionGlobal).toMatch(/^[A-Za-z_$][\w$]*$/)
    expect(p.extensionParamPrefix).toMatch(/^[a-z][A-Za-z0-9]*$/)
    for (const scheme of [p.startPageScheme, p.artifactScheme, p.mediaScheme, p.runtimeLocatorScheme]) expect(scheme).toMatch(/^[a-z][a-z0-9+.-]*$/)
    expect(p.actorHeader).toMatch(/^X-[A-Za-z0-9-]+$/)
    expect(p.cliCommand).toMatch(/^[a-z][a-z0-9-]*$/)
  })
})

// Phase 20 (CoOperate Rename), REQ-020, REQ-021.
describe('links and services', () => {
  const fork = 'https://github.com/planoramadesign/cooperate'
  const allValues = (node: unknown): string[] =>
    typeof node === 'string' ? [node] : node && typeof node === 'object' ? Object.values(node).flatMap(allValues) : []

  it('T-U-20.1.40 links are the fork repo, issues, changelog and theme-guide pages', () => {
    expect(Object.keys(BRAND.links).sort()).toStrictEqual(['changelog', 'issues', 'repo', 'themeGuide'])
    expect(BRAND.links.repo).toBe(fork)
    expect(BRAND.links.issues).toBe(`${fork}/issues`)
    expect(BRAND.links.changelog).toBe(`${fork}/blob/main/CHANGELOG.md`)
    expect(applyBrandTokens(BRAND.links.themeGuide)).toBe(`${fork}/blob/main/resources/skills/${BRAND.pinned.skillPrefix}theme/SKILL.md`)
  })

  it('T-U-20.1.40 no upstream site, privacy, catalog or skills-index link, and no upstream value anywhere', () => {
    for (const gone of ['site', 'privacy', 'extensionCatalog', 'extensionsRepo', 'skillsIndex', 'releasesOwner', 'releasesRepo']) {
      expect(BRAND.links, gone).not.toHaveProperty(gone)
    }
    for (const value of allValues(BRAND)) expect(value).not.toMatch(/0-AI-UG|cero-ai\.com/i)
  })

  it('T-U-20.1.40 services are empty: no address of any service', () => {
    expect(BRAND.services).toStrictEqual({})
  })
})

// Phase 20 (CoOperate Rename), REQ-027 criterion 1. Test Plan: cooperate-rename
describe('the switch to the new names', () => {
  /** Requirements §7.1, "New value" column, written out here on purpose: the test
   *  checks the registry against the spec, not against another copy of itself. */
  const SPEC_NEW_VALUES = {
    appId: 'design.planorama.cooperate',
    userDataDirName: 'CoOperate',
    homeDirName: '.cooperate',
    projectDirName: '.cooperate',
    agentDirName: 'agent',
    cliCommand: 'cooperate',
    envPrefix: 'COOPERATE_',
    skillPrefix: 'cooperate-',
    addonPrefix: 'cooperate-',
    hookMarker: 'cooperate-hook',
    extensionGlobal: 'cooperate',
    extensionParamPrefix: 'cooperate',
    startPageScheme: 'cooperate',
    artifactScheme: 'cooperate-artifact',
    mediaScheme: 'cooperate-media',
    runtimeLocatorScheme: 'cooperate-runtime',
    themeFileSuffix: 'cooperate-theme',
    actorHeader: 'X-CoOperate-Actor-Token',
    cliMarkerHeader: 'X-CoOperate-Client',
    toolCallHeader: 'X-CoOperate-Tool-Call',
  }

  it('T-U-20.2.02 pinned holds exactly the new value of every renamed name', () => {
    expect(BRAND.pinned).toStrictEqual(SPEC_NEW_VALUES)
  })

  it('T-U-20.2.02 no pinned value is still an old one', () => {
    const OLD = ['com.cate.app', 'Cate', '.cate', 'cate-agent', 'cate', 'CATE_', 'cate-', 'cate-hook', 'cate-artifact', 'cate-media', 'cate-runtime', 'cate-theme', 'X-Cate-Actor-Token']
    for (const [key, value] of Object.entries(BRAND.pinned)) expect(OLD, key).not.toContain(value)
  })
})
