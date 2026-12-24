import { describe, it, expect } from 'vitest'
import {
  EXTENSION_CATEGORIES,
  extensionCategoryLabel,
  normalizeManifest,
  resolveExtensionCategory,
} from './extensions'

// A minimal valid manifest body, parameterised by id/version, so each test can
// vary only the field under scrutiny.
function manifest(overrides: Record<string, unknown> = {}) {
  return {
    id: 'acme.example',
    name: 'Acme Example',
    panels: [{ id: 'main', label: 'Main' }],
    ...overrides,
  }
}

const SEPARATOR = /[/\\]/

describe('normalizeManifest — id validation', () => {
  it('accepts real dotted ids', () => {
    for (const id of ['acme.example', 'cooperate.frontend-test', 'cooperate.example']) {
      const m = normalizeManifest(manifest({ id }))
      expect(m).not.toBeNull()
      expect(m?.id).toBe(id)
    }
  })

  it('rejects path-traversal ids by returning null', () => {
    for (const id of ['../evil', 'a/../b', '/abs', '..\\win', '..', '.', '']) {
      expect(normalizeManifest(manifest({ id }))).toBeNull()
    }
  })

  it('rejects leading-dot (hidden) ids', () => {
    expect(normalizeManifest(manifest({ id: '.hidden' }))).toBeNull()
  })

  it('rejects ids containing a NUL byte', () => {
    expect(normalizeManifest(manifest({ id: 'a\u0000b' }))).toBeNull()
  })
})

describe('normalizeManifest — category validation', () => {
  it('keeps every known category id', () => {
    for (const { id } of EXTENSION_CATEGORIES) {
      expect(normalizeManifest(manifest({ category: id }))?.category).toBe(id)
    }
  })

  it('drops an unknown or non-string category, filing it under Other', () => {
    for (const category of ['frontend', 'url', '', 42, null, {}]) {
      const m = normalizeManifest(manifest({ category }))
      expect(m).not.toBeNull()
      expect(m?.category).toBeUndefined()
      expect(resolveExtensionCategory(m ?? undefined)).toBe('other')
    }
  })

  it('resolves a missing manifest/category to other', () => {
    expect(resolveExtensionCategory(undefined)).toBe('other')
    expect(resolveExtensionCategory(normalizeManifest(manifest()) ?? undefined)).toBe('other')
  })

  it('labels known ids and falls back to the raw id', () => {
    expect(extensionCategoryLabel('sales')).toBe('Sales & CRM')
    expect(extensionCategoryLabel('nope')).toBe('nope')
  })
})

describe('normalizeManifest — version validation', () => {
  it('preserves a valid semver version (including build metadata)', () => {
    const m = normalizeManifest(manifest({ version: '1.2.3+build.5' }))
    expect(m).not.toBeNull()
    expect(m?.version).toBe('1.2.3+build.5')
  })

  it('drops an unsafe version but keeps the manifest usable', () => {
    for (const version of ['../x', 'a/../b', '/abs', '..\\win', '..']) {
      const m = normalizeManifest(manifest({ version }))
      // Manifest still returned (unsafe version degrades to unversioned)...
      expect(m).not.toBeNull()
      // ...but the unsafe string never survives, and no separator can reach a path.
      expect(m?.version).not.toBe(version)
      if (m?.version) expect(SEPARATOR.test(m.version)).toBe(false)
      expect(m?.version).toBeUndefined()
    }
  })
})
