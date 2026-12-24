import { expect, test } from 'vitest'
// Independent literal outline contract, reviewed against Research full outline,
// structure tables and anchor rules. Never regenerate it from the registry.
import SETTINGS_OUTLINE from './settingsOutline.fixture.json'
import { SETTINGS_REGISTRY, settingsRegistryFor } from './index'
import { GLOBAL_SECTION_IDS, WORKSPACE_SECTION_IDS } from '../settingsSections'
import { englishText, i18n, type AppKey } from '../../../shared/i18n'
import { BUILTIN_API_KEY_PROVIDERS } from '../../../shared/connectionProviders'
test('phase17 T-U-002 indexes both screens with unique, stable anchors and existing translation keys', () => {
  const seen = new Set<string>()
  for (const entry of SETTINGS_REGISTRY) {
    const key = `${entry.screen}:${entry.section}:${entry.anchor}`
    expect(seen.has(key), key).toBe(false); seen.add(key)
    expect(['global', 'workspace'], key).toContain(entry.screen)
    expect(['row', 'group'], key).toContain(entry.kind)
    for (const flag of [entry.needsFolder, entry.gitOnly, entry.localOnly]) if (flag !== undefined) expect(flag).toBeTypeOf('boolean')
    if (entry.platforms) {
      expect(Array.isArray(entry.platforms), key).toBe(true)
      for (const platform of entry.platforms) expect(['mac', 'windows', 'linux'], key).toContain(platform)
    }
    if (entry.keywordsKey) expect(i18n.exists(entry.keywordsKey), key).toBe(true)
    expect(entry.anchor, key).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    expect(entry.screen === 'global' ? GLOBAL_SECTION_IDS : WORKSPACE_SECTION_IDS).toContain(entry.section)
    expect(i18n.exists(entry.labelKey), key).toBe(true)
    expect(i18n.exists(entry.descriptionKey), key).toBe(true)
    if (entry.group) expect(SETTINGS_REGISTRY.some(group => group.screen === entry.screen && group.section === entry.section && group.anchor === entry.group && group.kind === 'group'), key).toBe(true)
  }
})
test('phase17 T-U-002 labels every Connections key provider row with its provider name', () => {
  const english = (key: AppKey) => englishText({ key })
  for (const provider of BUILTIN_API_KEY_PROVIDERS) {
    const entry = SETTINGS_REGISTRY.find((item) =>
      item.screen === 'global' && item.section === 'connections' && item.anchor === provider.id)
    expect(entry, provider.id).toBeDefined()
    expect(entry!.kind, provider.id).toBe('row')
    expect(entry!.group, provider.id).toBe('ai-models')
    expect(entry!.labelKey, provider.id).toBe(`settings:connections.providerNames.${provider.id}`)
    // A label names the service; status sentences such as "Uses your … key ✓" are not labels.
    expect(english(entry!.labelKey), provider.id).not.toMatch(/✓|Uses your|saved|key from/i)
  }
  const groq = SETTINGS_REGISTRY.filter((item) => item.section === 'connections' && item.anchor === 'groq')
  expect(groq).toHaveLength(1)
  expect(english(groq[0].labelKey)).toBe('Groq')
})
test('phase17 T-U-002 labels each group with its own name rather than its section title', () => {
  const english = (key: AppKey) => englishText({ key })
  const sectionTitle = (screen: 'global' | 'workspace', section: string) =>
    screen === 'global'
      ? english(`settings:sections.${section.replace(/-(\w)/g, (_, c: string) => c.toUpperCase())}` as AppKey)
      : english(`workspaceConfig:sections.${section}` as AppKey)
  const groups = SETTINGS_REGISTRY.filter((entry) => entry.kind === 'group')
  expect(groups.length).toBeGreaterThan(10)
  for (const group of groups) {
    const key = `${group.screen}/${group.section}#${group.anchor}`
    // A group whose anchor is the section itself stands for the whole section.
    if (group.anchor === group.section) continue
    expect(english(group.labelKey), key).not.toBe(sectionTitle(group.screen, group.section))
  }
  const permissions = groups.find((entry) => entry.anchor === 'permissions')!
  expect(english(permissions.labelKey)).toBe('Permissions')
})
test.each(['global', 'workspace'] as const)('phase17 T-U-003 %s anchors are unique, lowercase-hyphenated and exactly match the independent outline per section', screen => {
  const outline=SETTINGS_OUTLINE[screen]
  expect(Object.keys(outline)).toStrictEqual(screen==='global'?GLOBAL_SECTION_IDS:WORKSPACE_SECTION_IDS)
  for(const [section, expected] of Object.entries(outline)) {
    // The outline lists every setting the code defines, including ones this build hides (release services, skills catalog).
    const anchors=settingsRegistryFor(true,true).filter(entry=>entry.screen===screen&&entry.section===section).map(entry=>entry.anchor)
    expect(anchors.every(anchor=>/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(anchor)),`${screen}/${section} syntax`).toBe(true)
    expect(new Set(anchors).size,`${screen}/${section} duplicates`).toBe(anchors.length)
    expect([...anchors].sort(),`${screen}/${section} exact outline`).toStrictEqual(expected.split(' ').sort())
  }
})


test('phase17 T-U-015 no Global entry is a row that Research moves out of Global Settings', () => {
  const english = (key: AppKey) => englishText({ key })
  const global = SETTINGS_REGISTRY.filter((entry) => entry.screen === 'global')
  const globalAnchors = new Set(global.map((entry) => entry.anchor))
  const globalLabels = new Set(global.map((entry) => english(entry.labelKey)))
  // Labels must resolve to text, or the label comparison below would compare keys.
  expect(globalLabels.has('Zoom speed')).toBe(true)
  const leaving = Object.entries(SETTINGS_OUTLINE.leavesGlobal)
  expect(leaving).toHaveLength(8)
  for (const [item, { oldAnchors, workspace }] of leaving) {
    for (const anchor of oldAnchors.split(' '))
      expect(globalAnchors.has(anchor), `${item}: ${anchor}`).toBe(false)
    for (const target of workspace.split(' ').filter(Boolean)) {
      const [section, anchor] = target.split('#')
      const moved = SETTINGS_REGISTRY.find((entry) =>
        entry.screen === 'workspace' && entry.section === section && entry.anchor === anchor)
      // The fixture names where each row went; it must still be there.
      expect(moved, `${item}: ${target}`).toBeDefined()
      expect(globalAnchors.has(anchor), `${item}: ${target} anchor`).toBe(false)
      expect(globalLabels.has(english(moved!.labelKey)), `${item}: ${target} label`).toBe(false)
      const sameKey = global.some((entry) => entry.labelKey === moved!.labelKey)
      expect(sameKey, `${item}: ${target} key`).toBe(false)
    }
  }
})
