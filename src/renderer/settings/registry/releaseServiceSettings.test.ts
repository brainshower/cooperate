// Phase 20 (CoOperate Rename), REQ-020. Test Plan: cooperate-rename
// Settings search must not find the Updates and Privacy rows no build shows
// (T-U-20.1.39); the filter itself still works if the services come back.
import { describe, expect, it } from 'vitest'
import { t } from '../../../shared/i18n'
import { RELEASE_SERVICE_ANCHORS, SETTINGS_REGISTRY, SKILLS_CATALOG_ANCHORS, searchSettings, settingsRegistryFor } from './index'

const anchors = (entries: readonly { anchor: string }[]) => entries.map((e) => e.anchor)

describe('release-service settings in search', () => {
  it('a release build lists every release-service setting', () => {
    const release = anchors(settingsRegistryFor(true, true))
    for (const anchor of RELEASE_SERVICE_ANCHORS) expect(release, anchor).toContain(anchor)
  })

  it('a local build drops exactly those settings and keeps every other one', () => {
    const release = settingsRegistryFor(true, true)
    const local = settingsRegistryFor(false, true)
    for (const anchor of RELEASE_SERVICE_ANCHORS) expect(anchors(local), anchor).not.toContain(anchor)
    expect(local).toStrictEqual(release.filter((e) => !RELEASE_SERVICE_ANCHORS.has(e.anchor)))
    expect(local).toHaveLength(release.length - RELEASE_SERVICE_ANCHORS.size)
  })
})

describe('release-service settings in this build', () => {
  it('T-U-20.1.39 the registry used by search has no Updates or Privacy entries', () => {
    for (const anchor of RELEASE_SERVICE_ANCHORS) expect(anchors(SETTINGS_REGISTRY), anchor).not.toContain(anchor)
  })

  it('T-U-20.1.39 searching for them finds nothing, while other General settings are still found', () => {
    for (const query of ['updates', 'beta builds', 'privacy']) {
      expect(searchSettings(query, t).map((e) => e.anchor).filter((a) => RELEASE_SERVICE_ANCHORS.has(a)), query).toStrictEqual([])
    }
    expect(searchSettings('quit', t).map((e) => e.anchor)).toContain('warn-before-quit')
  })
})

describe('hidden skills catalog in search', () => {
  it('T-U-20.1.43 Settings search finds no catalog or GitHub-token entry', () => {
    for (const anchor of SKILLS_CATALOG_ANCHORS) expect(anchors(SETTINGS_REGISTRY), anchor).not.toContain(anchor)
    for (const query of ['GitHub token', 'catalog']) {
      expect(searchSettings(query, t).filter((e) => SKILLS_CATALOG_ANCHORS.has(e.anchor) || /catalog/i.test(t(e.labelKey))), query).toStrictEqual([])
    }
    expect(anchors(settingsRegistryFor(false, true))).toContain('github-token')
  })
})
