// @vitest-environment jsdom
// Test Plans: window-top-declutter §4.4.1, remote-connection §4.1.1, always-on-server-fixes §4.1.1, agent-ui-redesign §5.2
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import type { Chat } from '../../shared/types'
import { useSettingsStore } from './settingsStore'
import { useAppStore } from './appStore'
import { getOrCreateWorkspaceDockStore, releaseWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import {
  chatView,
  followChatListChanges,
  isPanelChat,
  isSidebarChat,
  useChatsStore,
} from './chatsStore'
import { useCodingStore } from '../../agent/renderer/codingStore'

const ROOT = '/repo'
const save = vi.fn()
const load = vi.fn(async () => [] as Chat[])

function chat(id: string, hostPanelId?: string): Chat {
  return {
    id,
    title: id,
    createdAt: 1,
    updatedAt: 1,
    ...(hostPanelId ? { hostPanelId } : {}),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(window, { electronAPI: { projectChatsSave: save, projectChatsLoad: load } })
  useChatsStore.setState({
    chatsByRoot: { [ROOT]: [chat('sidebar'), chat('panel-a', 'agent-a'), chat('panel-b', 'agent-b')] },
    loadedRoots: { [ROOT]: true },
  })
})

describe('chat host ownership', () => {
  it('treats legacy chats as sidebar-owned and panel chats as exclusive', () => {
    const [sidebar, panelA, panelB] = useChatsStore.getState().getChats(ROOT)

    expect(isSidebarChat(sidebar)).toBe(true)
    expect(isPanelChat(sidebar, 'agent-a')).toBe(false)
    expect(isPanelChat(panelA, 'agent-a')).toBe(true)
    expect(isPanelChat(panelA, 'agent-b')).toBe(false)
    expect(isPanelChat(panelB, 'agent-b')).toBe(true)
  })

  it('moves one durable record between panels and the sidebar', () => {
    const store = useChatsStore.getState()

    store.moveChat(ROOT, 'sidebar', 'empty-a')
    expect(store.getChat(ROOT, 'sidebar')?.hostPanelId).toBe('empty-a')

    useChatsStore.getState().moveChat(ROOT, 'sidebar', 'empty-b')
    expect(useChatsStore.getState().getChat(ROOT, 'sidebar')?.hostPanelId).toBe('empty-b')

    useChatsStore.getState().moveChat(ROOT, 'sidebar', null)
    expect(useChatsStore.getState().getChat(ROOT, 'sidebar')?.hostPanelId).toBeUndefined()
    expect(save).toHaveBeenCalledTimes(3)
  })

  it('keeps siblings when adding and removing one attachment', () => {
    const store = useChatsStore.getState()
    for (const id of ['a', 'b', 'c']) store.setAttachedChat(ROOT, 'editor', { ...chat(id), attachedToPanelId: 'editor' })
    store.setAttachedChat(ROOT, 'editor', null, 'b')
    expect(store.getChats(ROOT).filter(c => c.attachedToPanelId).map(c => c.id)).toStrictEqual(['a', 'c'])
  })

  it('keeps one live quick chat across a reload and unrelated saves', async () => {
    const store = useChatsStore.getState()
    const saved = { ...chat('quick'), quick: true }
    store.setAttachedChat(ROOT,'editor',{ ...saved, attachedToPanelId:'editor' })
    vi.mocked(window.electronAPI.projectChatsLoad).mockResolvedValueOnce([saved])
    await store.loadChats(ROOT,true)
    expect(store.getChats(ROOT).filter(c=>c.id === 'quick')).toHaveLength(1)
    store.createChat(ROOT,'Other')
    expect(save.mock.calls.at(-1)![1]).toContainEqual(expect.objectContaining({id:'quick'}))
  })

  it('keeps Attached Chat metadata in memory and refuses to move the chat on its own', () => {
    const store = useChatsStore.getState()
    store.setAttachedChat(ROOT, 'editor', { ...chat('attached'), attachedToPanelId: 'editor' })
    store.setChatModel(ROOT, 'attached', { provider: 'p', model: 'm' })
    store.patchChat(ROOT, 'attached', { sessionFile: '/tmp/session.jsonl' })
    store.moveChat(ROOT, 'attached', 'empty-a')
    expect(store.getChat(ROOT, 'attached')).toMatchObject({ attachedToPanelId: 'editor', model: { provider: 'p', model: 'm' } })
    expect(store.getChat(ROOT, 'attached')?.hostPanelId).toBeUndefined()
    expect(save).not.toHaveBeenCalled()
    store.createChat(ROOT, 'New chat')
    expect(save.mock.calls[0][1].map((record: Chat) => record.id)).not.toContain('attached')
  })

  it('returns only a closing panel’s chats to the sidebar', () => {
    useChatsStore.getState().releasePanelChats(ROOT, ['agent-a'])

    expect(useChatsStore.getState().getChat(ROOT, 'panel-a')?.hostPanelId).toBeUndefined()
    expect(useChatsStore.getState().getChat(ROOT, 'panel-b')?.hostPanelId).toBe('agent-b')
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('creates new chats in the requested host', () => {
    const sidebar = useChatsStore.getState().createChat(ROOT, 'Sidebar chat')
    const panel = useChatsStore.getState().createChat(ROOT, 'Panel chat', 'empty', 'wt-feature')

    expect(sidebar.hostPanelId).toBeUndefined()
    expect(panel.hostPanelId).toBe('empty')
    expect(panel.worktreeId).toBe('wt-feature')
  })

  it('coalesces concurrent loads so a late response cannot overwrite a move', async () => {
    useChatsStore.setState({ chatsByRoot: {}, loadedRoots: {} })
    load.mockResolvedValueOnce([chat('loaded')])

    await Promise.all([
      useChatsStore.getState().loadChats(ROOT),
      useChatsStore.getState().loadChats(ROOT),
    ])

    expect(load).toHaveBeenCalledTimes(1)
    expect(useChatsStore.getState().getChats(ROOT).map((candidate) => candidate.id)).toStrictEqual(['loaded'])
  })
})

test('T-U-009 sends a second chat to a new panel beside the occupied tab', () => {
  const initial = useAppStore.getState()
  const workspaceId = 'chat-tab-workspace'
  const dock = getOrCreateWorkspaceDockStore(workspaceId)
  useAppStore.setState({
    workspaces: [{ id: workspaceId, name: 'Chat tabs', color: '', rootPath: ROOT, panels: {
      'agent-a': { id: 'agent-a', type: 'cateAgent', title: 'Agent', isDirty: false, owner: null, creatorActorId: 'human:test' },
    } }],
  })
  try {
    dock.getState().dockPanel('agent-a', 'left')
    const store = useChatsStore.getState()
    store.moveChat(ROOT, 'sidebar', 'agent-a')
    const moved = store.getChat(ROOT, 'sidebar')?.hostPanelId
    const created = store.createChat(ROOT, 'Fresh conversation', 'agent-a')
    expect(moved).toBeTruthy()
    expect(created.hostPanelId).toBeTruthy()
    expect(new Set(['agent-a', moved, created.hostPanelId]).size).toBe(3)
    expect(dock.getState().zones.left.layout).toMatchObject({ panelIds: ['agent-a', moved, created.hostPanelId], activeIndex: 2 })
    expect(store.getChat(ROOT, 'panel-a')?.hostPanelId).toBe('agent-a')
  } finally {
    releaseWorkspaceDockStore(workspaceId)
    useAppStore.setState(initial, true)
  }
})

test('REQ-029 publishes the worker-managed flag atomically with chat creation', () => {
  const observed: Chat[] = []
  const off = useChatsStore.subscribe(state => {
    const created = state.chatsByRoot[ROOT].find(candidate => candidate.title === 'Worker')
    if (created) observed.push(created)
  })
  const created = useChatsStore.getState().createChat(ROOT, 'Worker', 'physical', undefined, { workerManaged: true })
  off()
  expect(observed).toStrictEqual([created])
  expect(created.workerManaged).toBe(true)
  expect(save).toHaveBeenCalledWith(ROOT, expect.arrayContaining([created]), true)
})

describe('patchChats', () => {
  it('patches several chats and saves once', () => {
    useChatsStore.getState().patchChats(ROOT, { sidebar: { pinned: true, pinOrder: 0 }, 'panel-a': { pinned: true, pinOrder: 1 } })
    const chats = useChatsStore.getState().getChats(ROOT)
    expect(chats.find(c => c.id === 'sidebar')).toMatchObject({ pinned: true, pinOrder: 0 })
    expect(chats.find(c => c.id === 'panel-a')).toMatchObject({ pinned: true, pinOrder: 1 })
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('saves nothing when no listed chat exists, and never changes an id', () => {
    useChatsStore.getState().patchChats(ROOT, { missing: { pinned: true } })
    expect(save).not.toHaveBeenCalled()
    useChatsStore.getState().patchChats(ROOT, { sidebar: { id: 'other' } as Partial<Chat> })
    expect(useChatsStore.getState().getChat(ROOT, 'sidebar')).toBeDefined()
  })

  it('does nothing for a root that is not loaded', () => {
    useChatsStore.getState().patchChats('/elsewhere', { sidebar: { pinned: true } })
    expect(save).not.toHaveBeenCalled()
  })
})

describe('REQ-001 a failed chat-list load is retried', () => {
  const REMOTE = 'cooperate-runtime://srv_a/home/dev/p'
  beforeEach(() => {
    useChatsStore.setState({ chatsByRoot: {}, loadedRoots: {}, loadFailures: {} })
  })

  it('T-U-23.1.01 a rejected load leaves the root not loaded, records a failure, and a later trigger loads it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    load.mockRejectedValueOnce(new Error('runtimeNotRegistered'))
    await useChatsStore.getState().loadChats(REMOTE)
    expect(useChatsStore.getState().loadedRoots[REMOTE]).toBeUndefined()
    expect(useChatsStore.getState().loadFailures[REMOTE]).toBe(1)
    expect(useChatsStore.getState().getChats(REMOTE)).toStrictEqual([])

    load.mockResolvedValueOnce([chat('saved')])
    await useChatsStore.getState().loadChats(REMOTE)
    expect(useChatsStore.getState().loadedRoots[REMOTE]).toBe(true)
    expect(useChatsStore.getState().loadFailures[REMOTE]).toBeUndefined()
    expect(useChatsStore.getState().getChats(REMOTE).map(c => c.id)).toStrictEqual(['saved'])
  })

  it('T-U-23.1.01 a chat made before the list loaded is never saved alone: the list loads first, and both are kept', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const serverList = [chat('saved-1'), chat('saved-2')]
    load.mockRejectedValueOnce(new Error('runtimeNotRegistered'))
    await useChatsStore.getState().loadChats(REMOTE)

    // The first message in an agent panel, while the list is not loaded. Its
    // own load fails too; nothing is saved.
    load.mockRejectedValueOnce(new Error('runtimeNotRegistered'))
    const created = useChatsStore.getState().createChat(REMOTE, 'First message', 'agent-a')
    expect(useChatsStore.getState().getChat(REMOTE, created.id)).toBeDefined()
    await vi.waitFor(() => expect(useChatsStore.getState().loadFailures[REMOTE]).toBe(2))
    expect(save).not.toHaveBeenCalled()
    expect(useChatsStore.getState().loadedRoots[REMOTE]).toBeUndefined()

    // The retry reads the server's list: the new chat joins it, and the saved
    // list is the server's plus the new one, never the new one alone.
    load.mockResolvedValueOnce(serverList)
    await useChatsStore.getState().loadChats(REMOTE, true)
    expect(useChatsStore.getState().getChats(REMOTE).map(c => c.id)).toStrictEqual(['saved-1', 'saved-2', created.id])
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0][1].map((c: Chat) => c.id)).toStrictEqual(['saved-1', 'saved-2', created.id])
  })

  it('T-U-23.1.01 a patch or removal on a root whose list is not loaded saves nothing until it loads', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    useChatsStore.setState({ chatsByRoot: { [REMOTE]: [chat('held')] }, loadedRoots: {}, loadFailures: {} })
    load.mockRejectedValueOnce(new Error('down'))
    useChatsStore.getState().patchChat(REMOTE, 'held', { title: 'renamed' })
    await vi.waitFor(() => expect(useChatsStore.getState().loadFailures[REMOTE]).toBe(1))
    expect(save).not.toHaveBeenCalled()
  })

  it('counts consecutive failures', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    load.mockRejectedValue(new Error('down'))
    await useChatsStore.getState().loadChats(REMOTE)
    await useChatsStore.getState().loadChats(REMOTE)
    expect(useChatsStore.getState().loadFailures[REMOTE]).toBe(2)
    load.mockReset()
    load.mockImplementation(async () => [] as Chat[])
  })
})

describe('Always-On Server Fixes REQ-001 a list reload from the server', () => {
  const REMOTE = 'cooperate-runtime://srv_a/home/dev/p'
  let changed: ((rootPath: string) => void) | undefined
  let stop: () => void = () => {}
  beforeEach(() => {
    Object.assign(window.electronAPI, { onProjectChatsChanged: (listener: (rootPath: string) => void) => { changed = listener; return () => { changed = undefined } } })
    stop = followChatListChanges()
  })

  it('T-I-23.3.02 a reload while a draft is typed keeps the draft and the chats made here, and adds the server\'s chat', async () => {
    useChatsStore.setState({ chatsByRoot: { [REMOTE]: [chat('saved')] }, loadedRoots: { [REMOTE]: true }, loadFailures: {} })
    useCodingStore.getState().init('cate-direct:saved')
    useCodingStore.getState().setDraft('cate-direct:saved', 'half a thought')
    // A chat made here whose save is still on its way joins on the next read, not lost.
    const created = useChatsStore.getState().createChat(REMOTE, 'mine', 'agent-a')
    const attached = { ...chat('attached'), attachedToPanelId: 'doc-1' }
    useChatsStore.setState(state => ({ chatsByRoot: { ...state.chatsByRoot, [REMOTE]: [...state.chatsByRoot[REMOTE], attached] } }))
    load.mockResolvedValueOnce([chat('saved'), { ...chat(created.id, 'agent-a') }, chat('server-new', 'agent-b')])
    changed?.(REMOTE)
    await vi.waitFor(() => expect(useChatsStore.getState().getChat(REMOTE, 'server-new')?.hostPanelId).toBe('agent-b'))
    expect(useChatsStore.getState().getChats(REMOTE).map(c => c.id)).toStrictEqual(['saved', created.id, 'server-new', 'attached'])
    expect(useCodingStore.getState().panels['cate-direct:saved']?.draft).toBe('half a thought')
    stop()
  })

  it('T-I-23.3.02 a failed reload keeps the list shown; a root this window never read is not read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    useChatsStore.setState({ chatsByRoot: { [REMOTE]: [chat('saved'), chat('panel', 'agent-a')] }, loadedRoots: { [REMOTE]: true }, loadFailures: {} })
    load.mockRejectedValueOnce(new Error('down'))
    changed?.(REMOTE)
    await vi.waitFor(() => expect(useChatsStore.getState().loadFailures[REMOTE]).toBe(1))
    expect(useChatsStore.getState().getChats(REMOTE).map(c => c.id)).toStrictEqual(['saved', 'panel'])
    load.mockClear()
    changed?.('cooperate-runtime://srv_b/other')
    expect(load).not.toHaveBeenCalled()
    stop()
  })
})

describe('new chat preferences', () => {
  const initial = useSettingsStore.getState()
  afterEach(() => useSettingsStore.setState(initial))

  it('T-I-26.1.02 only new chats and records without a view follow changed defaults', () => {
    const store = useChatsStore.getState()
    const before = store.createChat(ROOT, 'Before', 'first')
    useSettingsStore.setState({ agentDetailsDefault: 'shown', agentTextWidth: 'narrow' })
    const after = store.createChat(ROOT, 'After', 'second')
    const settings = useSettingsStore.getState()
    expect(after.view).toStrictEqual({ details: 'shown', width: 'narrow' })
    expect(chatView(store.getChat(ROOT, before.id), settings)).toStrictEqual({ details: 'hidden', width: 'medium' })
    expect(chatView(store.getChat(ROOT, 'panel-a'), settings)).toStrictEqual(after.view)
  })

  it('T-I-26.1.08 eligibility is fixed at creation', () => {
    const store = useChatsStore.getState()
    const marked = store.createChat(ROOT, 'On', 'first')
    useSettingsStore.setState({ agentTimeline: false })
    const unmarked = store.createChat(ROOT, 'Off', 'second')
    useSettingsStore.setState({ agentTimeline: true })
    expect(store.getChat(ROOT, marked.id)?.timeline).toBe(true)
    expect(store.getChat(ROOT, unmarked.id)).not.toHaveProperty('timeline')
  })

  it('T-I-26.1.09 helpers and voice conversations stay unmarked', () => {
    const store = useChatsStore.getState()
    expect(store.createChat(ROOT, 'Helper', 'helper', undefined, { workerManaged: true })).not.toHaveProperty('timeline')
    expect(store.createChat(ROOT, 'Voice', undefined, undefined, { voice: {
      model: { provider: 'local', id: 'test' }, thinkingLevel: null, createdVia: 'plus',
      lastActiveAt: 1, overviewAutoOpened: false,
    } })).not.toHaveProperty('timeline')
  })
})
