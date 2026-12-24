// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useNavStore } from './navStore'
import { fileTreesForRoot, normalizeNavSidebar } from '../../shared/navSidebar'
import { pinFolder, setPinShown } from '../../shared/filePins'

const trees = (root: string) => fileTreesForRoot(useNavStore.getState().nav, root)

beforeEach(() => {
  vi.useFakeTimers()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { navSidebarSet: vi.fn().mockResolvedValue(undefined) }
  useNavStore.setState({ nav: normalizeNavSidebar(undefined), loaded: true })
})

afterEach(() => {
  vi.runAllTimers()
  vi.useRealTimers()
})

describe('Pinned Folders: the sidebar store', () => {
  it('T-U-003 pins of one workspace are untouched by changes in another', () => {
    const { updateFileTrees } = useNavStore.getState()
    updateFileTrees('/a', (state) => pinFolder(state, 'docs'))
    updateFileTrees('/b', (state) => pinFolder(state, 'src'))
    updateFileTrees('/b', (state) => setPinShown(state, 'src', false))
    expect(trees('/a').pins).toStrictEqual([{ path: 'docs', shown: true, open: true, expanded: [] }])
    expect(trees('/b').pins.map((pin) => [pin.path, pin.shown])).toStrictEqual([['src', false]])
  })

  it('T-U-003 a change that changes nothing is not saved, and an emptied set is dropped', () => {
    const save = (window as unknown as { electronAPI: { navSidebarSet: ReturnType<typeof vi.fn> } }).electronAPI.navSidebarSet
    const before = useNavStore.getState().nav
    useNavStore.getState().updateFileTrees('/a', (state) => state)
    vi.runAllTimers()
    expect(useNavStore.getState().nav).toBe(before)
    expect(save).not.toHaveBeenCalled()
    useNavStore.getState().updateFileTrees('/a', (state) => pinFolder(state, 'docs'))
    vi.runAllTimers()
    expect(save).toHaveBeenCalledTimes(1)
    useNavStore.getState().updateFileTrees('/a', () => ({ pins: [], workspace: { open: true, expanded: [] } }))
    expect(useNavStore.getState().nav.byRoot['/a']?.fileTrees).toBeUndefined()
  })

  it('T-U-003 Reset Layout puts sections back and keeps pinned folders', () => {
    const store = useNavStore.getState()
    store.setSectionOpen('/a', 'files', true)
    store.updateFileTrees('/a', (state) => pinFolder(state, 'docs'))
    store.resetLayout('/a')
    expect(useNavStore.getState().nav.byRoot['/a'].files).toBeUndefined()
    expect(trees('/a').pins.map((pin) => pin.path)).toStrictEqual(['docs'])
  })

  it('T-U-003 a workspace that gets a folder keeps its pins, and other section changes keep them too', () => {
    const store = useNavStore.getState()
    store.updateFileTrees('/old', (state) => pinFolder(state, 'docs'))
    store.setSectionOpen('/old', 'files', true)
    store.setArtifactSort('/old', { by: 'name', dir: 'asc' })
    store.setConversationsOpen('/old', false)
    store.carrySections('/old', '/new')
    expect(trees('/new').pins.map((pin) => pin.path)).toStrictEqual(['docs'])
    expect(trees('/old').pins.map((pin) => pin.path)).toStrictEqual(['docs'])
  })
})
