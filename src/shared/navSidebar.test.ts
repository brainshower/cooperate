import { describe, expect, it } from 'vitest'
import { DEFAULT_ARTIFACT_SORT, DEFAULT_NAV_SIDEBAR, NAV_SECTIONS, NAV_WIDTH, artifactSortForRoot, normalizeNavSidebar, sectionsForRoot } from './navSidebar'

describe(normalizeNavSidebar, () => {
  it('keeps a valid saved state', () => {
    const state = { width: 300, hidden: ['windows'], byRoot: { '/a': { files: { open: true, height: 240 }, changes: { open: false } } }, navigator: { two: { columns: [300, 500], stack: { files: 200, windows: 120 } }, side: { chats: 320, files: 280 } } }
    expect(normalizeNavSidebar(state)).toStrictEqual(state)
  })
  it('falls back to defaults for a missing or unusable value', () => {
    for (const raw of [undefined, null, 'x', 42, []]) expect(normalizeNavSidebar(raw)).toStrictEqual(DEFAULT_NAV_SIDEBAR)
  })
  it('drops what a hand edit got wrong and keeps the rest', () => {
    expect(normalizeNavSidebar({
      width: 'wide',
      hidden: ['windows', 'chats', 'bogus', 'windows', 3],
      byRoot: {
        '/a': { files: { open: 'yes', height: -5 }, chats: { open: true }, windows: { open: true, height: 'tall' }, changes: null },
        '': { files: { open: true } },
        '/b': 'nope',
      },
    })).toStrictEqual({ width: NAV_WIDTH.default, hidden: ['windows'], byRoot: { '/a': { files: { open: false }, windows: { open: true } }, '/b': {} }, navigator: { two: { stack: {} }, side: {} } })
  })
  it('clamps a width outside the allowed range', () => {
    expect(normalizeNavSidebar({ width: 5 }).width).toBe(NAV_WIDTH.min)
    expect(normalizeNavSidebar({ width: 99999 }).width).toBe(NAV_WIDTH.max)
  })
  it('keeps only usable Navigator sizes', () => {
    expect(normalizeNavSidebar({ navigator: { two: { columns: [300, 'x'], stack: { files: 200, chats: 50, windows: -1 } }, side: { chats: 320, bogus: 5, changes: 0 } } }).navigator)
      .toStrictEqual({ two: { stack: { files: 200 } }, side: { chats: 320 } })
    expect(normalizeNavSidebar({ navigator: 'broken' }).navigator).toStrictEqual({ two: { stack: {} }, side: {} })
  })
  it('drops a section height below the minimum', () => {
    expect(normalizeNavSidebar({ byRoot: { '/a': { files: { open: true, height: 10 } } } }).byRoot['/a']).toStrictEqual({ files: { open: true } })
  })
})

describe(sectionsForRoot, () => {
  it('gives a workspace never seen before the defaults', () => {
    expect(sectionsForRoot(DEFAULT_NAV_SIDEBAR, '/new')).toStrictEqual({ files: { open: false }, changes: { open: false }, windows: { open: false }, artifacts: { open: false } })
  })
  it('opens Files for a new workspace when "show files on launch" is on, but not over saved state', () => {
    expect(sectionsForRoot(DEFAULT_NAV_SIDEBAR, '/new', true).files.open).toBe(true)
    const saved = { ...DEFAULT_NAV_SIDEBAR, byRoot: { '/a': { files: { open: false } } } }
    expect(sectionsForRoot(saved, '/a', true).files.open).toBe(false)
  })
  it('keeps each workspace separate', () => {
    const state = { ...DEFAULT_NAV_SIDEBAR, byRoot: { '/a': { changes: { open: true, height: 300 } }, '/b': { windows: { open: true } } } }
    expect(sectionsForRoot(state, '/a').changes).toStrictEqual({ open: true, height: 300 })
    expect(sectionsForRoot(state, '/a').windows.open).toBe(false)
    expect(sectionsForRoot(state, '/b').windows.open).toBe(true)
  })
})

describe('the Artifacts section', () => {
  it('T-U-052 is the fourth section, collapsed until opened', () => {
    expect(NAV_SECTIONS).toStrictEqual(['files', 'changes', 'windows', 'artifacts'])
    expect(sectionsForRoot(DEFAULT_NAV_SIDEBAR, '/new').artifacts).toStrictEqual({ open: false })
    // "Show files on launch" opens Files only.
    expect(sectionsForRoot(DEFAULT_NAV_SIDEBAR, '/new', true).artifacts.open).toBe(false)
  })
  it('hides Artifacts when nothing was saved, and keeps a saved choice either way', () => {
    expect(DEFAULT_NAV_SIDEBAR.hidden).toStrictEqual(['artifacts'])
    expect(normalizeNavSidebar(undefined).hidden).toStrictEqual(['artifacts'])
    expect(normalizeNavSidebar({ width: 300 }).hidden).toStrictEqual(['artifacts'])
    expect(normalizeNavSidebar({ width: 300, hidden: [] }).hidden).toStrictEqual([])
    expect(normalizeNavSidebar({ width: 300, hidden: ['windows'] }).hidden).toStrictEqual(['windows'])
    expect(normalizeNavSidebar({ width: 300, hidden: 'artifacts' }).hidden).toStrictEqual(['artifacts'])
  })

  it('T-U-052 normalizes like the others: open, height, hidden, and its Navigator sizes', () => {
    const state = { width: 300, hidden: ['artifacts'], byRoot: { '/a': { artifacts: { open: true, height: 260 } } }, navigator: { two: { stack: { artifacts: 180 } }, side: { artifacts: 240 } } }
    expect(normalizeNavSidebar(state)).toStrictEqual(state)
    expect(normalizeNavSidebar({ byRoot: { '/a': { artifacts: { open: 'yes', height: 10 } } } }).byRoot['/a']).toStrictEqual({ artifacts: { open: false } })
    expect(normalizeNavSidebar({ hidden: ['artifacts', 'artifacts'] }).hidden).toStrictEqual(['artifacts'])
  })
  it('T-U-052 its open state, height and sort are kept per workspace root', () => {
    const state = normalizeNavSidebar({ byRoot: { '/a': { artifacts: { open: true, height: 300 }, artifactSort: { by: 'name', dir: 'asc' } }, '/b': { files: { open: true } } } })
    expect(sectionsForRoot(state, '/a').artifacts).toStrictEqual({ open: true, height: 300 })
    expect(sectionsForRoot(state, '/b').artifacts).toStrictEqual({ open: false })
    expect(artifactSortForRoot(state, '/a')).toStrictEqual({ by: 'name', dir: 'asc' })
    expect(artifactSortForRoot(state, '/b')).toStrictEqual(DEFAULT_ARTIFACT_SORT)
    expect(artifactSortForRoot(state, '/never-seen')).toStrictEqual(DEFAULT_ARTIFACT_SORT)
  })
  it('T-U-052 a saved sort that is the default, or not one we know, is not kept', () => {
    expect(normalizeNavSidebar({ byRoot: { '/a': { artifactSort: { by: 'updated', dir: 'desc' } }, '/b': { artifactSort: 'newest' }, '/c': { artifactSort: { by: 'created', dir: 'desc' } } } }).byRoot)
      .toStrictEqual({ '/a': {}, '/b': {}, '/c': { artifactSort: { by: 'created', dir: 'desc' } } })
  })
  it('T-U-052 state saved before the section existed still loads, with Artifacts collapsed and shown', () => {
    const old = normalizeNavSidebar({ width: 300, hidden: ['windows'], byRoot: { '/a': { files: { open: true } } } })
    expect(old.hidden).toStrictEqual(['windows'])
    expect(sectionsForRoot(old, '/a')).toStrictEqual({ files: { open: true }, changes: { open: false }, windows: { open: false }, artifacts: { open: false } })
  })
})
