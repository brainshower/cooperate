import { describe, expect, it } from 'vitest'
import {
  EMPTY_FILE_TREES, absoluteInRoot, isEmptyFileTrees, normalizeFileTrees, normalizeRelativePath, pinFolder, pinName, pinParent,
  relativeToRoot, setPinOpen, setPinShown, setTreeExpanded, setWorkspaceTreeOpen, shownPins, unpinFolder,
} from './filePins'
import { fileTreesForRoot, navRootExtras, normalizeNavSidebar } from './navSidebar'

describe('Pinned Folders: saved state', () => {
  it('T-U-001 keeps valid pins in order and drops unusable paths, duplicates and unknown fields', () => {
    const state = normalizeFileTrees({
      pins: [
        { path: 'docs/development/Smaller Features', shown: true, open: false, expanded: ['docs/development/Smaller Features/nav', '../escape', '/abs'] },
        { path: 'cate\\src\\renderer\\sidebar/', shown: false },
        { path: 'docs/development/Smaller Features' },
        { path: '/etc' }, { path: '../outside' }, { path: 'a//b' }, { path: './here' }, { path: 'C:/x' }, { path: 42 }, null, 'docs',
      ],
      workspace: { open: false, expanded: ['docs', 'docs', 7] },
      extra: true,
    })
    expect(state).toStrictEqual({
      pins: [
        { path: 'docs/development/Smaller Features', shown: true, open: false, expanded: ['docs/development/Smaller Features/nav'] },
        { path: 'cate/src/renderer/sidebar', shown: false, open: true, expanded: [] },
      ],
      workspace: { open: false, expanded: ['docs'] },
    })
  })

  it('T-U-001 an old or broken saved file loads as no pins, the workspace tree open', () => {
    for (const raw of [undefined, null, 'pins', [], { pins: 'x', workspace: 3 }]) {
      expect(normalizeFileTrees(raw)).toStrictEqual(EMPTY_FILE_TREES)
    }
    expect(normalizeNavSidebar({ byRoot: { '/repo': { files: { open: true } } } }).byRoot['/repo'].fileTrees).toBeUndefined()
    expect(fileTreesForRoot(normalizeNavSidebar(undefined), '/repo')).toBe(EMPTY_FILE_TREES)
  })

  it('T-U-001 the sidebar state keeps pins through a save and load, and drops an empty set', () => {
    const saved = normalizeNavSidebar({ byRoot: {
      '/repo': { fileTrees: { pins: [{ path: 'docs' }], workspace: { open: false } } },
      '/empty': { fileTrees: { pins: [], workspace: { open: true, expanded: [] } } },
    } })
    expect(saved.byRoot['/repo'].fileTrees?.pins.map((pin) => pin.path)).toStrictEqual(['docs'])
    expect(saved.byRoot['/empty'].fileTrees).toBeUndefined()
    expect(navRootExtras(saved.byRoot['/repo']).fileTrees).toBe(saved.byRoot['/repo'].fileTrees)
    expect(normalizeNavSidebar(JSON.parse(JSON.stringify(saved)))).toStrictEqual(saved)
  })

  it('T-U-002 a pin goes to the end, shown and open; only the first pin closes the workspace tree', () => {
    const first = pinFolder(EMPTY_FILE_TREES, 'docs')
    expect(first.pins).toStrictEqual([{ path: 'docs', shown: true, open: true, expanded: [] }])
    expect(first.workspace.open).toBe(false)
    const reopened = setWorkspaceTreeOpen(first, true)
    const second = pinFolder(reopened, 'cate/src')
    expect(second.pins.map((pin) => pin.path)).toStrictEqual(['docs', 'cate/src'])
    expect(second.workspace.open).toBe(true)
    expect(pinFolder(second, 'docs')).toBe(second)
  })

  it('T-U-003 hiding keeps a pin and its place, showing brings it back, unpinning removes it', () => {
    const state = pinFolder(pinFolder(pinFolder(EMPTY_FILE_TREES, 'a'), 'b'), 'c')
    const hidden = setPinShown(state, 'b', false)
    expect(hidden.pins.map((pin) => [pin.path, pin.shown])).toStrictEqual([['a', true], ['b', false], ['c', true]])
    expect(shownPins(hidden).map((pin) => pin.path)).toStrictEqual(['a', 'c'])
    expect(setPinShown(hidden, 'b', true).pins.map((pin) => pin.path)).toStrictEqual(['a', 'b', 'c'])
    expect(unpinFolder(hidden, 'b').pins.map((pin) => pin.path)).toStrictEqual(['a', 'c'])
    // Changes that change nothing return the same state, so nothing is saved.
    expect(setPinShown(hidden, 'b', false)).toBe(hidden)
    expect(setPinShown(hidden, 'missing', true)).toBe(hidden)
    expect(unpinFolder(hidden, 'missing')).toBe(hidden)
    expect(setPinOpen(hidden, 'a', true)).toBe(hidden)
    expect(setPinOpen(hidden, 'a', false).pins[0].open).toBe(false)
  })

  it('T-U-008 each tree keeps its own open folders, sorted, and an unchanged set is not a change', () => {
    const state = pinFolder(EMPTY_FILE_TREES, 'docs')
    const withWorkspace = setTreeExpanded(state, { kind: 'workspace' }, ['src', 'docs', 'docs'])
    expect(withWorkspace.workspace.expanded).toStrictEqual(['docs', 'src'])
    const withPin = setTreeExpanded(withWorkspace, { kind: 'pin', path: 'docs' }, ['docs/b', 'docs/a'])
    expect(withPin.pins[0].expanded).toStrictEqual(['docs/a', 'docs/b'])
    expect(setTreeExpanded(withPin, { kind: 'pin', path: 'docs' }, ['docs/b', 'docs/a'])).toBe(withPin)
    expect(setTreeExpanded(withPin, { kind: 'pin', path: 'gone' }, ['x'])).toBe(withPin)
    expect(isEmptyFileTrees(setTreeExpanded(EMPTY_FILE_TREES, { kind: 'workspace' }, []))).toBe(true)
  })

  it('T-U-003 paths are relative to the workspace folder, so they follow a moved workspace', () => {
    expect(relativeToRoot('/repo/', '/repo/docs/dev')).toBe('docs/dev')
    expect(relativeToRoot('/repo', '/repo')).toBeNull()
    expect(relativeToRoot('/repo', '/repository/docs')).toBeNull()
    expect(relativeToRoot('/repo', '/other/docs')).toBeNull()
    expect(absoluteInRoot('/moved/repo/', 'docs/dev')).toBe('/moved/repo/docs/dev')
    expect(pinName('docs/development/Smaller Features')).toBe('Smaller Features')
    expect(pinParent('docs/development/Smaller Features')).toBe('docs/development')
    expect(pinParent('docs')).toBe('')
    expect(normalizeRelativePath('a/./b')).toBeNull()
  })
})
