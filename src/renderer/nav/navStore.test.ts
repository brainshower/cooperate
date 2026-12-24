import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import { windowGroupingForRoot, chatGroupingForRoot, conversationsOpenForRoot, DEFAULT_NAV_SIDEBAR, normalizeNavSidebar, sectionsForRoot } from '../../shared/navSidebar'
import { flushNavSave, takeSavedNav, useNavStore } from './navStore'

const navSidebarSet = vi.fn(async (_nav: unknown) => {})
const navSidebarGet = vi.fn()
beforeEach(() => {
  vi.useFakeTimers()
  navSidebarSet.mockClear()
  ;(globalThis as unknown as { window: unknown }).window = { electronAPI: { navSidebarGet, navSidebarSet } }
  useNavStore.setState({ nav: { ...DEFAULT_NAV_SIDEBAR, hidden: [], byRoot: {} }, loaded: false })
})
afterEach(() => vi.useRealTimers())

const sections = (root = '/a') => sectionsForRoot(useNavStore.getState().nav, root)

describe('navStore', () => {
  it('loads the saved state, normalizing it', async () => {
    navSidebarGet.mockResolvedValueOnce({ width: 5000, hidden: ['files', 'nope'], byRoot: {} })
    await useNavStore.getState().load()
    expect(useNavStore.getState()).toMatchObject({ loaded: true, nav: { width: 520, hidden: ['files'] } })
  })

  it('starts from the defaults when loading fails', async () => {
    useNavStore.setState({ nav: DEFAULT_NAV_SIDEBAR })
    navSidebarGet.mockRejectedValueOnce(new Error('ipc down'))
    await useNavStore.getState().load()
    expect(useNavStore.getState()).toMatchObject({ loaded: true, nav: DEFAULT_NAV_SIDEBAR })
  })

  it('opens, collapses and resizes sections per workspace', () => {
    const store = useNavStore.getState()
    store.toggleSection('/a', 'files')
    store.setSectionHeights('/a', { files: 260.4 })
    expect(sections('/a').files).toStrictEqual({ open: true, height: 260 })
    expect(sections('/b').files).toStrictEqual({ open: false })
    store.toggleSection('/a', 'files')
    expect(sections('/a').files).toStrictEqual({ open: false, height: 260 })
  })

  it('hides and shows sections, never twice', () => {
    const store = useNavStore.getState()
    store.setHidden('windows', true)
    store.setHidden('windows', true)
    store.setHidden('changes', true)
    expect(useNavStore.getState().nav.hidden).toStrictEqual(['windows', 'changes'])
    store.setHidden('windows', false)
    expect(useNavStore.getState().nav.hidden).toStrictEqual(['changes'])
  })

  it('Reset layout brings back every section, the default width and this workspace\'s defaults only', () => {
    const store = useNavStore.getState()
    store.setWidth(400)
    store.setHidden('files', true)
    store.setSectionOpen('/a', 'changes', true)
    store.setSectionOpen('/b', 'changes', true)
    store.resetLayout('/a')
    expect(useNavStore.getState().nav.width).toBe(DEFAULT_NAV_SIDEBAR.width)
    // Artifacts goes back to hidden: Files lists every artifact.
    expect(useNavStore.getState().nav.hidden).toStrictEqual(['artifacts'])
    expect(sections('/a').changes.open).toBe(false)
    expect(sections('/b').changes.open).toBe(true)
  })

  it('clamps the width', () => {
    useNavStore.getState().setWidth(10)
    expect(useNavStore.getState().nav.width).toBe(220)
  })

  it('saves once after a burst of changes, such as a drag', () => {
    const store = useNavStore.getState()
    for (let w = 300; w < 340; w += 5) store.setWidth(w)
    expect(navSidebarSet).not.toHaveBeenCalled()
    vi.advanceTimersByTime(300)
    expect(navSidebarSet).toHaveBeenCalledTimes(1)
    expect(navSidebarSet).toHaveBeenLastCalledWith(expect.objectContaining({ width: 335 }))
  })

  it('flushes a pending save at once', () => {
    useNavStore.getState().setWidth(333)
    flushNavSave()
    expect(navSidebarSet).toHaveBeenCalledWith(expect.objectContaining({ width: 333 }))
    vi.advanceTimersByTime(300)
    expect(navSidebarSet).toHaveBeenCalledTimes(1)
  })

  it('T-U-052 keeps the Artifacts sort per workspace, through other section changes, and drops it on reset', () => {
    const store = useNavStore.getState()
    store.setArtifactSort('/a', { by: 'name', dir: 'asc' })
    store.toggleSection('/a', 'artifacts')
    store.setSectionHeights('/a', { artifacts: 200 })
    store.setHidden('artifacts', true)
    const nav = () => useNavStore.getState().nav
    expect(nav().byRoot['/a']).toMatchObject({ artifactSort: { by: 'name', dir: 'asc' }, artifacts: { open: true, height: 200 } })
    expect(nav().byRoot['/b']).toBeUndefined()
    expect(nav().hidden).toStrictEqual(['artifacts'])
    vi.advanceTimersByTime(300)
    expect(navSidebarSet).toHaveBeenLastCalledWith(nav())
    store.setArtifactSort('/a', { by: 'updated', dir: 'desc' })
    expect(nav().byRoot['/a'].artifactSort).toBeUndefined()
    expect(nav().byRoot['/a'].artifacts).toStrictEqual({ open: true, height: 200 })
    store.setArtifactSort('/a', { by: 'created', dir: 'asc' })
    store.resetLayout('/a')
    expect(nav().byRoot['/a']).toBeUndefined()
    expect(nav().hidden).toStrictEqual(['artifacts'])
  })

  it('T-U-052 a workspace that gets a folder carries its Artifacts sort with its sections', () => {
    const store = useNavStore.getState()
    store.setArtifactSort('', { by: 'name', dir: 'desc' })
    store.carrySections('', '/new')
    expect(useNavStore.getState().nav.byRoot['/new'].artifactSort).toStrictEqual({ by: 'name', dir: 'desc' })
  })
})

describe('the sort survives quitting and other windows (REQ-026.3)', () => {
  it('T-U-052 a choice made just before the window closes is saved as it closes', async () => {
    const listeners = new Map<string, () => void>()
    ;(globalThis as unknown as { window: unknown }).window = { electronAPI: { navSidebarGet, navSidebarSet }, addEventListener: (name: string, listener: () => void) => listeners.set(name, listener) }
    navSidebarGet.mockResolvedValueOnce({ width: 280, hidden: [], byRoot: {} })
    await useNavStore.getState().load()
    navSidebarSet.mockClear()
    useNavStore.getState().setArtifactSort('/a', { by: 'name', dir: 'asc' })
    expect(navSidebarSet).not.toHaveBeenCalled()
    listeners.get('beforeunload')!()
    expect(navSidebarSet).toHaveBeenCalledTimes(1)
    expect(navSidebarSet.mock.calls[0][0]).toMatchObject({ byRoot: { '/a': { artifactSort: { by: 'name', dir: 'asc' } } } })
  })

  it('T-U-052 another window\'s save is taken in, so this window\'s next save keeps that window\'s sort; this window keeps its width', async () => {
    let changed: ((nav: unknown) => void) | undefined
    ;(globalThis as unknown as { window: unknown }).window = { electronAPI: { navSidebarGet, navSidebarSet, onNavSidebarChanged: (callback: (nav: unknown) => void) => { changed = callback; return () => {} } }, addEventListener: () => {} }
    navSidebarGet.mockResolvedValueOnce({ width: 300, hidden: [], byRoot: {} })
    await useNavStore.getState().load()
    // Window A chose Name for /a and saved; main tells this window (B).
    changed!({ width: 410, hidden: [], byRoot: { '/a': { artifactSort: { by: 'name', dir: 'asc' } } } })
    expect(useNavStore.getState().nav.width).toBe(300)
    // B toggles a section on /b and saves its copy: A's sort is still in it.
    navSidebarSet.mockClear()
    useNavStore.getState().toggleSection('/b', 'files')
    vi.advanceTimersByTime(1_000)
    expect(navSidebarSet.mock.calls.at(-1)![0]).toMatchObject({ byRoot: { '/a': { artifactSort: { by: 'name', dir: 'asc' } } } })
  })

  it('T-U-052 a change of this window\'s own that is still waiting to be saved is not overwritten', () => {
    useNavStore.getState().setArtifactSort('/a', { by: 'name', dir: 'desc' })
    takeSavedNav({ width: 280, hidden: [], byRoot: {} })
    vi.advanceTimersByTime(1_000)
    expect(navSidebarSet.mock.calls.at(-1)![0]).toMatchObject({ byRoot: { '/a': { artifactSort: { by: 'name', dir: 'desc' } } } })
  })
})

describe('Conversations: collapsed and grouped, per workspace (Voice Chats in Nav REQ-002, REQ-003)', () => {
  const nav = () => useNavStore.getState().nav

  it('T-U-1A.1.09 Conversations is open by default, collapses per workspace, and a saved value that is not false means open', () => {
    expect(conversationsOpenForRoot(nav(), '/a')).toBe(true)
    useNavStore.getState().setConversationsOpen('/a', false)
    expect(conversationsOpenForRoot(nav(), '/a')).toBe(false)
    expect(conversationsOpenForRoot(nav(), '/b')).toBe(true)
    // Other section changes keep it; reopening drops the saved field.
    useNavStore.getState().setSectionOpen('/a', 'files', true)
    expect(conversationsOpenForRoot(nav(), '/a')).toBe(false)
    useNavStore.getState().setConversationsOpen('/a', true)
    expect(nav().byRoot['/a']).not.toHaveProperty('conversationsOpen')
    useNavStore.getState().toggleConversations('/a')
    expect(conversationsOpenForRoot(nav(), '/a')).toBe(false)
    useNavStore.getState().toggleConversations('/a')
    expect(conversationsOpenForRoot(nav(), '/a')).toBe(true)
    for (const bad of ['no', 0, null, 'false', {}]) {
      expect(conversationsOpenForRoot(normalizeNavSidebar({ byRoot: { '/a': { conversationsOpen: bad } } }), '/a'), String(bad)).toBe(true)
    }
    expect(conversationsOpenForRoot(normalizeNavSidebar({ byRoot: { '/a': { conversationsOpen: false } } }), '/a')).toBe(false)
  })

  it('T-U-1A.1.17 the chat list is mixed by default, grouped per workspace, and a missing or unknown saved value means mixed', () => {
    expect(chatGroupingForRoot(nav(), '/a')).toBe('mixed')
    useNavStore.getState().setChatGrouping('/a', 'kind')
    expect(chatGroupingForRoot(nav(), '/a')).toBe('kind')
    expect(chatGroupingForRoot(nav(), '/b')).toBe('mixed')
    // The Artifacts sort and section changes do not undo it, nor it them.
    useNavStore.getState().setArtifactSort('/a', { by: 'name', dir: 'asc' })
    useNavStore.getState().toggleSection('/a', 'windows')
    expect(nav().byRoot['/a']).toMatchObject({ chatGrouping: 'kind', artifactSort: { by: 'name', dir: 'asc' } })
    useNavStore.getState().setChatGrouping('/a', 'mixed')
    expect(nav().byRoot['/a']).not.toHaveProperty('chatGrouping')
    expect(nav().byRoot['/a']).toMatchObject({ artifactSort: { by: 'name', dir: 'asc' } })
    for (const bad of ['voice', 'mixed', true, 3, null]) {
      expect(chatGroupingForRoot(normalizeNavSidebar({ byRoot: { '/a': { chatGrouping: bad } } }), '/a'), String(bad)).toBe('mixed')
    }
    expect(chatGroupingForRoot(normalizeNavSidebar({ byRoot: { '/a': { chatGrouping: 'kind' } } }), '/a')).toBe('kind')
  })

  it('keeps window grouping per workspace through section changes and normalization', () => {
    expect(windowGroupingForRoot(nav(), '/a')).toBe('kind')
    useNavStore.getState().setWindowGrouping('/a', 'mixed')
    useNavStore.getState().setChatGrouping('/a', 'kind')
    useNavStore.getState().toggleSection('/a', 'windows')
    expect(windowGroupingForRoot(nav(), '/b')).toBe('kind')
    expect(nav().byRoot['/a']).toMatchObject({ windowGrouping: 'mixed', chatGrouping: 'kind' })
    flushNavSave()
    expect(windowGroupingForRoot(normalizeNavSidebar(navSidebarSet.mock.calls.at(-1)![0]), '/a')).toBe('mixed')
    useNavStore.getState().setWindowGrouping('/a', 'kind')
    expect(nav().byRoot['/a']).not.toHaveProperty('windowGrouping')
    for (const value of ['kind', true]) {
      const normalized = normalizeNavSidebar({ byRoot: { '/a': { windowGrouping: value } } })
      expect(windowGroupingForRoot(normalized, '/a')).toBe('kind')
      expect(normalized.byRoot['/a']).not.toHaveProperty('windowGrouping')
    }
    useNavStore.getState().setWindowGrouping('/a', 'mixed')
    useNavStore.getState().setWindowGrouping('/b', 'mixed')
    useNavStore.getState().resetLayout('/a')
    expect(windowGroupingForRoot(nav(), '/a')).toBe('kind')
    expect(windowGroupingForRoot(nav(), '/b')).toBe('mixed')
    flushNavSave()
  })

  it('both are saved with the sidebar, and Reset layout returns this workspace to open and mixed', () => {
    useNavStore.getState().setConversationsOpen('/a', false)
    useNavStore.getState().setChatGrouping('/a', 'kind')
    flushNavSave()
    expect(navSidebarSet.mock.calls.at(-1)![0]).toMatchObject({ byRoot: { '/a': { conversationsOpen: false, chatGrouping: 'kind' } } })
    useNavStore.getState().resetLayout('/a')
    expect(conversationsOpenForRoot(nav(), '/a')).toBe(true)
    expect(chatGroupingForRoot(nav(), '/a')).toBe('mixed')
  })
})

describe('"Show files on launch" and a workspace with no saved sections', () => {
  it('T-U-1A.1.29 collapsing Conversations, grouping the chats or sorting Artifacts does not count as saved sections: Files still opens by default', () => {
    const filesOpen = (root: string) => sectionsForRoot(useNavStore.getState().nav, root, true).files.open
    expect(filesOpen('/a')).toBe(true)
    useNavStore.getState().setChatGrouping('/a', 'kind')
    expect(filesOpen('/a')).toBe(true)
    useNavStore.getState().setConversationsOpen('/a', false)
    expect(filesOpen('/a')).toBe(true)
    useNavStore.getState().setChatGrouping('/a', 'mixed')
    useNavStore.getState().setConversationsOpen('/a', true)
    expect(filesOpen('/a')).toBe(true)
    useNavStore.getState().setArtifactSort('/b', { by: 'name', dir: 'asc' })
    expect(filesOpen('/b')).toBe(true)
    // Closing Files is a saved section, and is kept.
    useNavStore.getState().setSectionOpen('/a', 'files', false)
    expect(filesOpen('/a')).toBe(false)
    useNavStore.getState().setChatGrouping('/a', 'kind')
    expect(filesOpen('/a')).toBe(false)
  })
})


test('keeps one section visible and repairs an all-hidden saved state', () => {
  useNavStore.setState({ nav: normalizeNavSidebar({ hidden: ['files', 'changes', 'artifacts'] }) })
  useNavStore.getState().setHidden('conversations', true)
  useNavStore.getState().setHidden('windows', true)
  expect(useNavStore.getState().nav.hidden).not.toContain('windows')
  expect(normalizeNavSidebar({ hidden: ['conversations', 'files', 'changes', 'windows', 'artifacts'] }).hidden).not.toContain('conversations')
})
