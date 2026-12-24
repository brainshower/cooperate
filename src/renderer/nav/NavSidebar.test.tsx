// @vitest-environment jsdom
// Navigation Consolidation, phase 2: the docked left sidebar.
// Test Plans: voice-chats-in-nav §4, settings-reorg §4.4.1
// NO-TRACE: Existing navigation layout and interaction regressions.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'

const voiceMocks = vi.hoisted(() => ({
  prepareWorkspace: vi.fn(async () => {}), runVoiceAction: vi.fn(async () => {}),
  recording: { value: null as null | { mode: 'new' | 'continue'; chatId: string | null; seconds: number } },
}))
vi.mock('../voice/voiceRuntime', async (original) => ({ ...await original<Record<string, unknown>>(), runVoiceAction: voiceMocks.runVoiceAction }))
vi.mock('./voiceRecording', async (original) => ({ ...await original<Record<string, unknown>>(), useNavVoiceRecording: () => voiceMocks.recording.value }))
vi.mock('../../agent/renderer/voice/voiceConversations', async (original) => ({ ...await original<Record<string, unknown>>(), prepareWorkspace: voiceMocks.prepareWorkspace }))
const mocks = vi.hoisted(() => ({ openFiles: vi.fn(async () => {}), searchContents: vi.fn(), openChat: vi.fn(async () => 'p'), runAction: vi.fn(async () => {}), git: { isRepo: true, statusFiles: [{}, {}, {}], tracked: new Set(), branch: 'main', ahead: 0, behind: 0 } }))
vi.mock('../sidebar/FileExplorer', () => ({ FileExplorer: ({ rootPath, activeFilePath }: { rootPath: string; activeFilePath?: string }) => <div data-stub="files" data-active-file={activeFilePath}>{rootPath}</div> }))
vi.mock('../sidebar/SourceControlView', () => ({ SourceControlView: () => <div data-stub="changes" /> }))
vi.mock('../sidebar/WorkspaceContents', () => ({ WorkspaceContents: () => <div data-stub="windows" /> }))
vi.mock('../interrupts/NeedsInputSection', () => ({ NeedsInputSection: () => <div data-stub="needs-input" /> }))
vi.mock('../lib/agent/openChat', () => ({ openChat: mocks.openChat }))
vi.mock('../lib/runAction', () => ({ runAction: mocks.runAction }))
vi.mock('../sidebar/openExplorerFiles', () => ({ openExplorerFiles: mocks.openFiles }))
vi.mock('../workspaceSearch/entryPoint', () => ({ searchWorkspaceFor: mocks.searchContents }))
vi.mock('../stores/gitStatusStore', () => ({ useGitStatusSnapshot: () => mocks.git }))

import type { Chat } from '../../shared/types'
import type { AgentOverview } from '../../shared/agentOverview'
import { DEFAULT_NAV_SIDEBAR, NAV_SECTION_HEIGHT } from '../../shared/navSidebar'
import { useAppStore } from '../stores/appStore'
import { useActivePanelStore } from '../lib/activePanel'
import { useUIStore } from '../stores/uiStore'
import { useChatsStore } from '../stores/chatsStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useAgentOverviewStore } from '../stores/agentOverviewStore'
import { NavSidebar } from './NavSidebar'
import { useNavStore } from './navStore'
import { detectShortcutPlatform } from '../../shared/shortcutPlatform'
import { enqueueWorkspaceSync } from '../lib/workspace/workspaceSync'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const appInitial = useAppStore.getState()
let host: HTMLDivElement
let root: Root
const ws = (id: string, rootPath: string, panels: Record<string, unknown> = {}) => ({ id, name: id, rootPath, panels, color: '' })
const chat = (id: string, patch: Partial<Chat> = {}): Chat => ({ id, title: `Chat ${id}`, createdAt: 1, updatedAt: 1, lastMessageAt: 1, ...patch })

function seed({ chats = [] as Chat[], rootPath = '/repo', panels = {} as Record<string, unknown> } = {}) {
  useAppStore.setState({ workspaces: [ws('ws', rootPath, panels), ws('other', '/other')] as never, selectedWorkspaceId: 'ws' })
  useChatsStore.setState({ chatsByRoot: { [rootPath]: chats, '/other': [] }, loadedRoots: { [rootPath]: true, '/other': true } })
}
function render() {
  act(() => root.render(<NavSidebar />))
}
const $ = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T>(selector)
const $$ = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)]
const click = (el: Element | null, init: MouseEventInit = {}) => act(() => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init })) })
const key = (el: Element | null, k: string) => act(() => { el!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) })
function type(text: string) {
  const input = $<HTMLInputElement>('[data-nav-search]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const settleSearch = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
const overview = (id: string, status: AgentOverview['status']) => ({ actor: { id, name: id, host: 'pi', workspaceId: 'ws', panelId: '' }, status }) as unknown as AgentOverview

beforeEach(() => {
  vi.clearAllMocks()
  ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
    ...(window as unknown as { electronAPI?: Record<string, unknown> }).electronAPI,
    navSidebarGet: vi.fn(async () => DEFAULT_NAV_SIDEBAR), navSidebarSet: vi.fn(async () => {}), projectChatsLoad: vi.fn(async () => []),
    openFolderDialog: vi.fn(async () => null),
  }
  useNavStore.setState({ nav: { ...DEFAULT_NAV_SIDEBAR, hidden: [], byRoot: {} }, loaded: true, searchFocusRequest: 0 })
  useUIStore.setState({ leftSidebarHidden: false, fileTreeReveal: null })
  useSettingsStore.setState({ showFileExplorerOnLaunch: false })
  useAgentOverviewStore.setState({ workspaces: {} })
  useActivePanelStore.getState().setActivePanel(null)
  voiceMocks.recording.value = null
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useAppStore.setState(appInitial, true)
})

describe('layout', () => {
  it('passes the focused window’s file or conversation to the open navigation section', () => {
    useSettingsStore.setState({ showFileExplorerOnLaunch: true })
    seed({
      chats: [chat('linked', { hostPanelId: 'agent' }), chat('other')],
      panels: {
        video: { id: 'video', type: 'document', filePath: '/repo/video.mp4' },
        editor: { id: 'editor', type: 'editor', filePath: '/repo/note.md' },
        agent: { id: 'agent', type: 'cateAgent' },
        terminal: { id: 'terminal', type: 'terminal' },
      },
    })
    render()
    const files = $('[data-stub="files"]')!
    const linked = $('[data-chat-row="linked"]')!
    const focus = (id: string) => act(() => useActivePanelStore.getState().setActivePanel(id))

    focus('video')
    expect(files.dataset.activeFile).toBe('/repo/video.mp4')
    expect(linked.hasAttribute('aria-current')).toBe(false)
    focus('editor')
    expect(files.dataset.activeFile).toBe('/repo/note.md')
    focus('agent')
    expect(files.dataset.activeFile).toBeUndefined()
    expect(linked.getAttribute('aria-current')).toBe('true')
    expect($('[data-chat-row="other"]')!.hasAttribute('aria-current')).toBe(false)
    focus('terminal')
    expect(linked.hasAttribute('aria-current')).toBe(false)
    expect(files.dataset.activeFile).toBeUndefined()
  })

  it('shows the workspace name, Search and New chat, the chat list, the three sections and the footer, with no rail', () => {
    seed()
    render()
    expect($('[data-nav-workspace-id][aria-current]')!.textContent).toContain('ws')
    expect($('[data-nav-search]')).not.toBeNull()
    expect($('[data-nav-new-chat]')!.getAttribute('aria-label')).toBe('New Agent Chat')
    expect($$('[data-nav-section]').map(s => s.dataset.navSection)).toStrictEqual(['files', 'changes', 'windows'])
    expect($('[data-nav-sections-menu]')).not.toBeNull()
    expect($('[data-nav-settings-menu]')).not.toBeNull()
    expect($('[data-sidebar-icon]')).toBeNull()
    expect($('[data-sidebar-flyout]')).toBeNull()
  })

  it('shows activity on a background workspace independently of selection', () => {
    seed()
    render()
    const row = $('[data-nav-workspace-id="other"]')!
    act(() => useAgentOverviewStore.setState({ workspaces: { other: [overview('agent', 'working')] } }))
    expect(row.querySelector('[aria-label="Agent working"]')).not.toBeNull()
    expect(row.hasAttribute('aria-current')).toBe(false)
    act(() => useAgentOverviewStore.setState({ workspaces: { other: [overview('agent', 'idle')] } }))
    expect(row.querySelector('[aria-label="Agent working"]')).toBeNull()
  })

  it('shows only this window’s workspaces and remembers collapse after a switch', () => {
    seed()
    const api = window.electronAPI
    const original = api.contextWindowId
    api.contextWindowId = () => 7
    try {
      const [first, second] = useAppStore.getState().workspaces
      useAppStore.setState({ workspaces: [{ ...first, holderWindowId: 7 }, { ...second, holderWindowId: 7 },
        { ...second, id: 'elsewhere', holderWindowId: 8 }] })
      render()
      expect($$('[data-nav-workspace-id]').map(el => el.dataset.navWorkspaceId)).toStrictEqual(['ws', 'other'])
      act(() => $('[data-nav-workspaces-toggle]')!.click())
      act(() => useAppStore.setState({ selectedWorkspaceId: 'other' }))
      expect($('[data-nav-workspaces]')).toBeNull()
      expect($('[data-nav-workspaces-toggle]')!.textContent).toContain('other')
      expect($('[data-nav-workspaces-toggle]')!.textContent).toContain('2')
      expect(sessionStorage.getItem('nav.workspaces.expanded')).toBe('false')
    } finally {
      api.contextWindowId = original
      sessionStorage.removeItem('nav.workspaces.expanded')
    }
  })

  it('takes its saved width, and none while hidden', () => {
    seed()
    useNavStore.setState({ nav: { ...DEFAULT_NAV_SIDEBAR, width: 333, hidden: [], byRoot: {} } })
    render()
    expect($('[data-nav-sidebar]')!.style.width).toBe('333px')
    act(() => useUIStore.setState({ leftSidebarHidden: true }))
    expect($('[data-nav-sidebar]')!.style.width).toBe('0px')
  })

  it('paints a solid background when docked', () => {
    seed()
    render()
    expect($('[data-nav-sidebar]')!.style.backgroundColor).toBe('var(--surface-1)')
  })

  it('resizes its width with the arrow keys on the edge, within the limits', () => {
    seed()
    render()
    key($('[data-nav-width-grip]'), 'ArrowRight')
    expect(useNavStore.getState().nav.width).toBe(296)
    for (let i = 0; i < 40; i++) key($('[data-nav-width-grip]'), 'ArrowRight')
    expect(useNavStore.getState().nav.width).toBe(520)
  })

  it('New chat runs the same action as ⇧⌘A', () => {
    seed()
    render()
    click($('[data-nav-new-chat]'))
    expect(mocks.runAction).toHaveBeenCalledWith('newAgent')
  })

  it('focuses Search when ⌘B asks for it', async () => {
    seed()
    render()
    act(() => useNavStore.getState().requestSearchFocus())
    await act(async () => { await new Promise(r => setTimeout(r, 50)) })
    expect(document.activeElement).toBe($('[data-nav-search]'))
  })


})

describe('footer settings menu', () => {
  const openMenu = () => click($('[data-nav-settings-menu]'))
  const items = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
  // The Global settings entry also shows its shortcut; compare the label only.
  const labels = () => items().map(item => item.firstChild?.textContent)
  const closeSettings = () =>
    useUIStore.setState({ showSettings: false, settingsTarget: null, showLayoutsDialog: false })
  const listed = ['Global Settings…', 'Workspace Configuration', 'Saved layouts']

  // Requirement: REQ-030. The footer menu shall offer global settings, workspace configuration and saved layouts, disabling the last two without a workspace.
  it('T-I-100 the footer settings menu disables workspace configuration and saved layouts without a workspace', () => {
    closeSettings()
    seed()
    render()
    openMenu()
    expect(labels()).toStrictEqual(listed)
    expect(items().map(item => item.disabled)).toStrictEqual([false, false, false])
    click(items()[1])
    expect(useUIStore.getState().settingsTarget).toStrictEqual({ screen: 'workspace', workspaceId: 'ws' })
    closeSettings()
    openMenu()
    click(items()[0])
    expect(useUIStore.getState().settingsTarget).toStrictEqual({ screen: 'global' })
    closeSettings()
    openMenu()
    click(items()[2])
    expect(useUIStore.getState().showLayoutsDialog).toBe(true)
    closeSettings()

    act(() => root.unmount())
    root = createRoot(host)
    useAppStore.setState({ workspaces: [], selectedWorkspaceId: null } as never)
    render()
    openMenu()
    expect(labels()).toStrictEqual(listed)
    expect(items().map(item => item.disabled)).toStrictEqual([false, true, true])
    click(items()[1])
    click(items()[2])
    expect(useUIStore.getState().showSettings).toBe(false)
    expect(useUIStore.getState().showLayoutsDialog).toBe(false)
  })
})

describe('sections', () => {
  it('open and collapse from the header, per workspace', () => {
    seed()
    render()
    const toggle = $('[data-nav-section-toggle="files"]')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect($('[data-stub="files"]')!.textContent).toBe('/repo')
    act(() => useAppStore.setState({ selectedWorkspaceId: 'other' }))
    // A workspace never seen before gets the defaults.
    expect($('[data-nav-section-toggle="files"]')!.getAttribute('aria-expanded')).toBe('false')
    act(() => useAppStore.setState({ selectedWorkspaceId: 'ws' }))
    expect($('[data-nav-section-toggle="files"]')!.getAttribute('aria-expanded')).toBe('true')
  })

  it('shows a count on Changes but not Windows or Files', () => {
    seed({ panels: { a: { id: 'a', type: 'editor' }, b: { id: 'b', type: 'terminal' }, c: { id: 'c', type: 'canvas' } } })
    render()
    expect($('[data-nav-section="changes"] [data-nav-section-count]')!.textContent).toBe('3')
    expect($('[data-nav-section="windows"] [data-nav-section-count]')).toBeNull()
    expect($('[data-nav-section="files"] [data-nav-section-count]')).toBeNull()
  })

  it('Hide takes a section out; the Sections menu brings it back; Reset layout restores everything', () => {
    seed()
    render()
    click($('[data-nav-section-hide="windows"]'))
    expect($('[data-nav-section="windows"]')).toBeNull()
    click($('[data-nav-sections-menu]'))
    const item = document.querySelector<HTMLElement>('[data-nav-sections-item="windows"]')!
    expect(item.getAttribute('aria-checked')).toBe('false')
    click(item)
    expect($('[data-nav-section="windows"]')).not.toBeNull()
    click(document.querySelector('[data-nav-sections-item="files"]'))
    click(document.querySelector('[data-nav-sections-item="changes"]'))
    click(document.querySelector('[data-nav-sections-item="windows"]'))
    // Every optional section hidden: Chats remains and fills the sidebar.
    expect($$('[data-nav-section]')).toHaveLength(0)
    expect($('[data-nav-chats]')).not.toBeNull()
    click(document.querySelector('[data-nav-reset-layout]'))
    expect($$('[data-nav-section]')).toHaveLength(3)
  })

  it('with no folder, Files offers Open folder and Changes is not shown', () => {
    seed({ rootPath: '' })
    render()
    click($('[data-nav-section-toggle="files"]'))
    expect($('[data-nav-open-folder]')).not.toBeNull()
    expect($('[data-nav-section="changes"]')).toBeNull()
  })

  it('keeps Files open when a workspace with no folder gets one, but not for a workspace switch', () => {
    seed({ rootPath: '' })
    render()
    click($('[data-nav-section-toggle="files"]'))
    act(() => useAppStore.setState({ workspaces: [ws('ws', '/picked'), ws('other', '/other')] as never }))
    expect($('[data-nav-section-toggle="files"]')!.getAttribute('aria-expanded')).toBe('true')
    // Switching to another workspace does not carry anything over.
    act(() => useAppStore.setState({ selectedWorkspaceId: 'other' }))
    expect($('[data-nav-section-toggle="files"]')!.getAttribute('aria-expanded')).toBe('false')
  })

  it('reveal in file tree brings Files back and opens it, even when hidden and collapsed', () => {
    seed()
    useNavStore.getState().setHidden('files', true)
    render()
    expect($('[data-nav-section="files"]')).toBeNull()
    act(() => useUIStore.getState().revealInFileTree('/repo/a.ts'))
    expect($('[data-nav-section-toggle="files"]')!.getAttribute('aria-expanded')).toBe('true')
  })

  it('opens Files for a new workspace when "show files on launch" is on', () => {
    seed()
    useSettingsStore.setState({ showFileExplorerOnLaunch: true })
    render()
    expect($('[data-nav-section-toggle="files"]')!.getAttribute('aria-expanded')).toBe('true')
  })

  it('resizes an open section from its top edge with the keyboard, keeping the chat list\'s room', () => {
    seed()
    const rect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function () {
      // A 600px column: the section body as tall as it is styled, the chat list the rest.
      const body = useNavStore.getState().nav.byRoot['/repo']?.changes?.height ?? 200
      const h = this.hasAttribute('data-nav-section-body') ? body : this.hasAttribute('data-nav-chats-region') ? 600 - body : 0
      return { height: h, width: 0, top: 0, left: 0, right: 0, bottom: h, x: 0, y: 0, toJSON() {} } as DOMRect
    }
    try {
      render()
      click($('[data-nav-section-toggle="changes"]'))
      const grip = $('[data-nav-section-grip="changes"]')!
      expect(grip.getAttribute('role')).toBe('separator')
      key(grip, 'ArrowUp')
      expect(useNavStore.getState().nav.byRoot['/repo'].changes).toStrictEqual({ open: true, height: 216 })
      // A huge drag up stops where the chat list keeps its minimum.
      for (let i = 0; i < 40; i++) key(grip, 'ArrowUp')
      expect(useNavStore.getState().nav.byRoot['/repo'].changes!.height).toBe(200 + 400 - 120)
      key(grip, 'ArrowDown')
      for (let i = 0; i < 40; i++) key(grip, 'ArrowDown')
      expect(useNavStore.getState().nav.byRoot['/repo'].changes!.height).toBe(NAV_SECTION_HEIGHT.min)
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect
    }
  })
})

describe('chat list', () => {
  it('says "No chats yet" with no chats, and "No matches" for a search that finds nothing', async () => {
    seed()
    render()
    expect($('[data-nav-chats-empty]')!.textContent).toBe('No chats yet')
    act(() => useChatsStore.setState({ chatsByRoot: { '/repo': [chat('a')] } }))
    type('zzz')
    await settleSearch()
    expect($('[data-nav-chats-empty]')!.textContent).toBe('No matches')
    // The "Search workspace" row stays, so a miss still has a next step.
    expect($('[data-search-contents]')).not.toBeNull()
    type('')
    expect($('[data-chat-row="a"]')).not.toBeNull()
  })

  it('lists Pinned then Recents, voice conversations among the typed chats', () => {
    const voice = { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 0, overviewAutoOpened: false } as const
    seed({ chats: [chat('old', { lastMessageAt: 1 }), chat('new', { lastMessageAt: 9 }), chat('pin', { pinned: true, pinOrder: 0 }), chat('v', { voice, lastMessageAt: 5 })] })
    render()
    expect($$('[data-nav-chat-group="pinned"] [data-chat-row]').map(r => r.dataset.chatRow)).toStrictEqual(['pin'])
    expect($$('[data-nav-chat-group="recents"] [data-chat-row]').map(r => r.dataset.chatRow)).toStrictEqual(['new', 'v', 'old'])
  })

  it('opens a chat on click, and as a tab on Option-click or Option-Return', () => {
    seed({ chats: [chat('a')] })
    render()
    click($('[data-chat-row="a"]'))
    expect(mocks.openChat).toHaveBeenLastCalledWith('ws', '/repo', 'a', { asTab: false })
    click($('[data-chat-row="a"]'), { altKey: true })
    expect(mocks.openChat).toHaveBeenLastCalledWith('ws', '/repo', 'a', { asTab: true })
    act(() => { $('[data-chat-row="a"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true })) })
    expect(mocks.openChat).toHaveBeenLastCalledWith('ws', '/repo', 'a', { asTab: true })
  })

  it('shows the dot and "needs you" chip, rolled up from workers, with the time only on hover', () => {
    seed({ chats: [chat('lead'), chat('w', { workerManaged: true, workerIdentity: { actorId: 'actor-w', displayName: 'w', parentActorId: 'cate-agent:ws:cate-direct:lead' } }), chat('busy'), chat('broken'), chat('quiet')] })
    useAgentOverviewStore.setState({ workspaces: { ws: [
      overview('cate-agent:ws:cate-direct:lead', 'idle'), overview('actor-w', 'needs-input'),
      overview('cate-agent:ws:cate-direct:busy', 'working'), overview('cate-agent:ws:cate-direct:broken', 'failed'),
    ] } })
    render()
    const row = (id: string) => $(`[data-chat-row="${id}"]`)!
    expect(row('lead').querySelector('[data-chat-tone]')!.getAttribute('data-chat-tone')).toBe('needs-you')
    expect(row('lead').querySelector('[data-needs-you]')!.textContent).toBe('needs you')
    expect(row('busy').querySelector('[data-chat-tone]')!.getAttribute('data-chat-tone')).toBe('working')
    expect(row('busy').querySelector('[data-needs-you]')).toBeNull()
    expect(row('broken').querySelector('[data-chat-tone]')!.getAttribute('aria-label')).toBe('Failed')
    expect(row('quiet').querySelector('[data-chat-tone]')).toBeNull()
    expect(row('quiet').querySelector('[data-chat-time]')!.className).toContain('hidden')
    expect(row('quiet').querySelector('[data-chat-time]')!.className).toContain('group-hover/chat:inline')
  })

  it('nests workers under their chat behind a count, and shows them on click', () => {
    seed({ chats: [chat('lead'), chat('w', { workerManaged: true, workerIdentity: { actorId: 'actor-w', displayName: 'w', parentActorId: 'cate-agent:ws:cate-direct:lead' } })] })
    render()
    expect($('[data-chat-row="w"]')).toBeNull()
    const count = $('[data-chat-workers]')!
    expect(count.textContent).toBe('1')
    click(count)
    expect($('[data-chat-row="w"]')).not.toBeNull()
    // The count is its own button: it does not open the chat.
    expect(mocks.openChat).not.toHaveBeenCalled()
  })

  it('lists a worker whose parent chat was deleted as its own row', () => {
    seed({ chats: [chat('orphan', { workerManaged: true, workerIdentity: { actorId: 'actor-o', displayName: 'o', parentActorId: 'gone' } })] })
    render()
    expect($('[data-nav-chat-group="recents"] [data-chat-row="orphan"]')).not.toBeNull()
  })

  it('clears the search when switching workspace', () => {
    seed({ chats: [chat('a')] })
    render()
    type('a')
    act(() => useAppStore.setState({ selectedWorkspaceId: 'other' }))
    expect($<HTMLInputElement>('[data-nav-search]')!.value).toBe('')
  })
})

describe('search', () => {
  const hit = (relativePath: string, isDirectory = false) => ({ name: relativePath.split('/').pop()!, path: `/repo/${relativePath}`, relativePath, isDirectory, nameMatch: true })
  const withFiles = (results: unknown[] | Error) => {
    const fsSearch = vi.fn(async () => { if (results instanceof Error) throw results; return results })
    Object.assign((window as unknown as { electronAPI: Record<string, unknown> }).electronAPI, { fsSearch })
    return fsSearch
  }

  it('results replace the sections: Chats, then Files, then Search workspace', async () => {
    const fsSearch = withFiles([hit('src/notes.md'), hit('docs', true)])
    seed({ chats: [chat('a', { title: 'Release notes' }), chat('b', { title: 'Other' })] })
    render()
    type('notes')
    expect($('[data-nav-section]')).toBeNull()
    await settleSearch()
    expect(fsSearch).toHaveBeenCalledWith('/repo', 'notes', expect.anything(), 'ws')
    const groups = $$('[data-nav-search-group]').map(group => group.getAttribute('data-nav-search-group'))
    expect(groups).toStrictEqual(['chats', 'files'])
    expect($$('[data-chat-row]').map(row => row.getAttribute('data-chat-row'))).toStrictEqual(['a'])
    expect($$('[data-search-file]').map(row => row.textContent)).toStrictEqual(['notes.mdsrc', 'docs'])
    // Clearing the search brings the sections back.
    type('')
    expect($('[data-nav-section="files"]')).not.toBeNull()
  })

  it('Return opens the first result, Option-Return as a tab; Down moves into the results', async () => {
    withFiles([hit('notes.md')])
    seed()
    render()
    type('notes')
    await settleSearch()
    const input = $<HTMLInputElement>('[data-nav-search]')!
    key(input, 'ArrowDown')
    expect(document.activeElement).toBe($('[data-search-file="/repo/notes.md"]'))
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(mocks.openFiles).toHaveBeenLastCalledWith('ws', ['/repo/notes.md'], 'auto')
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true })) })
    expect(mocks.openFiles).toHaveBeenLastCalledWith('ws', ['/repo/notes.md'], 'tab')
  })

  it('a chat match comes first, so Return opens the chat', async () => {
    withFiles([hit('notes.md')])
    seed({ chats: [chat('a', { title: 'notes about release' })] })
    render()
    type('notes')
    await settleSearch()
    key($('[data-nav-search]'), 'Enter')
    expect(mocks.openChat).toHaveBeenCalledWith('ws', '/repo', 'a', { asTab: false })
  })

  it('a folder result reveals it in Files', async () => {
    withFiles([hit('docs', true)])
    seed()
    render()
    type('docs')
    await settleSearch()
    click($('[data-search-file="/repo/docs"]'))
    expect(useUIStore.getState().fileTreeReveal).toMatchObject({ path: '/repo/docs' })
    expect(mocks.openFiles).not.toHaveBeenCalled()
  })

  it('Search workspace searches the workspace for the same text; Escape clears', async () => {
    withFiles([])
    seed()
    render()
    type('  needle  ')
    await settleSearch()
    expect($('[data-search-contents]')!.textContent).toMatch(/^Search workspace/)
    click($('[data-search-contents]'))
    expect(mocks.searchContents).toHaveBeenCalledWith('needle')
    key($('[data-nav-search]'), 'Escape')
    expect($<HTMLInputElement>('[data-nav-search]')!.value).toBe('')
  })

  it('a failed file search still shows the chat matches', async () => {
    withFiles(new Error('walk failed'))
    seed({ chats: [chat('a', { title: 'notes' })] })
    render()
    type('notes')
    await settleSearch()
    expect($('[data-chat-row="a"]')).not.toBeNull()
    expect($('[data-search-file]')).toBeNull()
    expect($('[data-nav-chats-empty]')).toBeNull()
  })

  it('with no folder, Search lists only chats and has no file contents row', async () => {
    const fsSearch = withFiles([hit('x.md')])
    seed({ rootPath: '', chats: [] })
    render()
    type('x')
    await settleSearch()
    expect(fsSearch).not.toHaveBeenCalled()
    expect($('[data-search-contents]')).toBeNull()
  })

  it('special characters and very long text match literally without errors', async () => {
    withFiles([])
    seed({ chats: [chat('a', { title: 'a.b*(c)' }), chat('b', { title: 'abc' })] })
    render()
    type('.b*(')
    await settleSearch()
    expect($$('[data-chat-row]').map(row => row.getAttribute('data-chat-row'))).toStrictEqual(['a'])
    type('x'.repeat(5000))
    await settleSearch()
    expect($('[data-nav-chats-empty]')!.textContent).toBe('No matches')
  })
})

describe('Changes and git', () => {
  afterEach(() => { mocks.git.isRepo = true })

  it('waits for workspace registration before discovering repos', async () => {
    mocks.git.isRepo = false
    const gitFindRepos = vi.fn(async () => ['/pending-registration/a'])
    Object.assign(window.electronAPI, { gitFindRepos })
    let registered!: () => void
    const registration = new Promise<void>(resolve => { registered = resolve })
    const sync = enqueueWorkspaceSync('test registration', () => registration)
    try {
      seed({ rootPath: '/pending-registration' })
      render()
      await act(async () => { await Promise.resolve() })
      expect(gitFindRepos).not.toHaveBeenCalled()
    } finally {
      await act(async () => { registered(); await sync })
    }
    expect(gitFindRepos).toHaveBeenCalledWith('/pending-registration', undefined, 'ws')
    expect($('[data-nav-section="changes"]')).not.toBeNull()
  })

  it('a folder that is not a git repository hides Changes; the Sections menu shows it greyed with a note', async () => {
    mocks.git.isRepo = false
    Object.assign((window as unknown as { electronAPI: Record<string, unknown> }).electronAPI, { gitFindRepos: vi.fn(async () => []) })
    seed({ rootPath: '/plain-no-repo' })
    render()
    await act(async () => { await Promise.resolve() })
    expect($('[data-nav-section="changes"]')).toBeNull()
    click($('[data-nav-sections-menu]'))
    const item = document.querySelector<HTMLButtonElement>('[data-nav-sections-item="changes"]')!
    expect(item.disabled).toBe(true)
    expect(item.textContent).toContain('no git repository')
  })

  it('a plain folder holding repos shows Changes', async () => {
    mocks.git.isRepo = false
    Object.assign((window as unknown as { electronAPI: Record<string, unknown> }).electronAPI, { gitFindRepos: vi.fn(async () => ['/plain-with-repos/a']) })
    seed({ rootPath: '/plain-with-repos' })
    render()
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect($('[data-nav-section="changes"]')).not.toBeNull()
  })
})

test('a refused repo lookup (workspace not trusted yet) is tried again', async () => {
  vi.useFakeTimers()
  try {
    mocks.git.isRepo = false
    const gitFindRepos = vi.fn().mockRejectedValueOnce(new Error('untrusted')).mockResolvedValue(['/plain-retry/a'])
    Object.assign((window as unknown as { electronAPI: Record<string, unknown> }).electronAPI, { gitFindRepos })
    seed({ rootPath: '/plain-retry' })
    render()
    await act(async () => { await Promise.resolve() })
    expect($('[data-nav-section="changes"]')).toBeNull()
    await act(async () => { vi.advanceTimersByTime(1000); await Promise.resolve(); await Promise.resolve() })
    expect(gitFindRepos).toHaveBeenCalledTimes(2)
    expect($('[data-nav-section="changes"]')).not.toBeNull()
  } finally {
    vi.useRealTimers()
    mocks.git.isRepo = true
  }
})

describe('the Conversations header (Voice Chats in Nav REQ-002, REQ-003, REQ-004)', () => {
  const voice = { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 0, overviewAutoOpened: false } as const
  const header = () => $('[data-nav-conversations-header]')!
  const grouping = () => $<HTMLButtonElement>('[data-nav-chat-grouping]')!
  /** The tooltip a hover shows (the app's own Tooltip, a portal in the body). */
  const tooltipOf = async (target: Element) => {
    act(() => { target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    const tip = [...document.body.querySelectorAll<HTMLElement>('div.fixed.pointer-events-none')].at(-1)?.textContent ?? null
    act(() => { target.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })) })
    return tip
  }

  it('T-U-1A.1.07 the header sits between Needs Input and the chat list, with a caret, an icon and "Conversations", and Hide', () => {
    seed({ chats: [chat('a')] })
    render()
    const region = [...$('[data-nav-chats-region]')!.children]
    expect(region.map(el => el.getAttribute('data-stub') ?? (el.hasAttribute('data-nav-conversations-header') ? 'header' : el.hasAttribute('data-nav-chats') ? 'list' : '?'))).toStrictEqual(['needs-input', 'header', 'list'])
    const toggle = $('[data-nav-conversations-toggle]')!
    expect(toggle.textContent).toBe('Conversations')
    expect(toggle.querySelectorAll('svg')).toHaveLength(2)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(header().querySelector('[data-nav-section-hide]')).not.toBeNull()
  })

  it('T-U-1A.1.08 the Sections menu lists Conversations', () => {
    seed({ chats: [chat('a')] })
    render()
    click($('[data-nav-sections-menu]'))
    const items = [...document.querySelectorAll('[data-nav-sections-item]')].map(el => el.getAttribute('data-nav-sections-item'))
    expect(items).toStrictEqual(['conversations', 'files', 'changes', 'windows'])
    expect([...document.querySelectorAll('[role="menu"] button')].some(el => /Conversations/.test(el.textContent ?? ''))).toBe(true)
  })

  it('hides Conversations and prevents hiding the last available section', () => {
    seed({ chats: [chat('a')] })
    useNavStore.setState({ nav: { ...DEFAULT_NAV_SIDEBAR, hidden: ['changes', 'artifacts'], byRoot: {} } })
    render()
    click($('[data-nav-section-hide="conversations"]'))
    expect($('[data-nav-conversations-header]')).toBeNull()
    click($('[data-nav-section-hide="files"]'))
    expect($('[data-nav-section-hide="windows"]')).toBeNull()
    click($('[data-nav-sections-menu]'))
    expect((document.querySelector('[data-nav-sections-item="windows"]') as HTMLButtonElement).disabled).toBe(true)
    click(document.querySelector('[data-nav-sections-item="conversations"]'))
    expect($('[data-nav-conversations-header]')).not.toBeNull()
  })

  it('T-U-1A.1.10 collapsing hides the list and leaves the region only its header; the open sections take the room; reopening restores the list', () => {
    seed({ chats: [chat('a')] })
    useNavStore.setState({ nav: { ...DEFAULT_NAV_SIDEBAR, hidden: [], byRoot: { '/repo': { files: { open: true, height: 300 } } } } })
    render()
    const region = $('[data-nav-chats-region]')!
    expect(region.style.minHeight).toBe('120px')
    click($('[data-nav-conversations-toggle]'))
    expect($('[data-nav-chats]')).toBeNull()
    expect($('[data-chat-row]')).toBeNull()
    expect(header()).not.toBeNull()
    expect($('[data-nav-conversations-toggle]')!.getAttribute('aria-expanded')).toBe('false')
    // No reserved height: the region is as tall as its header (and Needs Input).
    expect(region.getAttribute('style')).toMatch(/flex: 0 1 auto/)
    expect(region.style.minHeight).toBe('')
    // The open section below now grows into the space.
    expect($('[data-nav-section="files"]')!.style.flexGrow).toBe('300')
    expect(useNavStore.getState().nav.byRoot['/repo']).toMatchObject({ conversationsOpen: false })
    click($('[data-nav-conversations-toggle]'))
    expect($('[data-chat-row="a"]')).not.toBeNull()
    expect($('[data-nav-section="files"]')!.style.flexGrow).toBe('')
  })

  it('collapse is kept per workspace', () => {
    seed({ chats: [chat('a')] })
    render()
    click($('[data-nav-conversations-toggle]'))
    act(() => useAppStore.setState({ selectedWorkspaceId: 'other' }))
    expect($('[data-nav-conversations-toggle]')!.getAttribute('aria-expanded')).toBe('true')
    act(() => useAppStore.setState({ selectedWorkspaceId: 'ws' }))
    expect($('[data-nav-conversations-toggle]')!.getAttribute('aria-expanded')).toBe('false')
  })

  it('T-U-1A.1.16 the grouping button says what a click will do, in its name and its tooltip, reports pressed when grouped, and switches the list', async () => {
    seed({ chats: [chat('t'), chat('v', { voice })] })
    render()
    expect(grouping().getAttribute('aria-label')).toBe('Group voice and chats')
    expect(grouping().getAttribute('aria-pressed')).toBe('false')
    await expect(tooltipOf(grouping())).resolves.toBe('Group voice and chats')
    // Like other sections' buttons: shown on hover or focus within the header.
    expect(grouping().parentElement!.closest('.hidden')!.className).toContain('group-hover/section:flex')
    expect(grouping().parentElement!.closest('.hidden')!.className).toContain('group-focus-within/section:flex')
    click(grouping())
    expect(grouping().getAttribute('aria-label')).toBe('Show all together')
    expect(grouping().getAttribute('aria-pressed')).toBe('true')
    await expect(tooltipOf(grouping())).resolves.toBe('Show all together')
    expect($$('[data-nav-chat-group]').map(g => g.dataset.navChatGroup)).toStrictEqual(['voice', 'typed'])
    click(grouping())
    expect(grouping().getAttribute('aria-pressed')).toBe('false')
    expect($$('[data-nav-chat-group]').map(g => g.dataset.navChatGroup)).toStrictEqual(['recents'])
  })

  it('T-U-1A.1.22 showing a workspace takes up its watched conversation once per workspace, not on every render', () => {
    seed({ chats: [chat('a')] })
    render()
    render()
    click($('[data-nav-conversations-toggle]'))
    expect(voiceMocks.prepareWorkspace.mock.calls).toStrictEqual([['ws', '/repo']])
    act(() => useAppStore.setState({ selectedWorkspaceId: 'other' }))
    expect(voiceMocks.prepareWorkspace.mock.calls).toStrictEqual([['ws', '/repo'], ['other', '/other']])
  })

  it('a workspace with no folder asks for none', () => {
    seed({ rootPath: '' })
    render()
    expect(voiceMocks.prepareWorkspace).not.toHaveBeenCalled()
  })

  it('T-U-1A.1.26 the header is inside the chat region\'s scroller, after Needs Input, and sticks to its top', () => {
    seed({ chats: [chat('a')] })
    render()
    const region = $('[data-nav-chats-region]')!
    expect(region.className).toContain('overflow-y-auto')
    expect(header().parentElement).toBe(region)
    expect(header().previousElementSibling!.getAttribute('data-stub')).toBe('needs-input')
    expect(header().className.split(' ')).toStrictEqual(expect.arrayContaining(['sticky', 'top-0']))
  })
})

describe('the New voice button (Voice Chats in Nav REQ-008, REQ-010)', () => {
  const button = () => $<HTMLButtonElement>('[data-nav-new-voice]')
  const tooltipOf = async (target: Element) => {
    act(() => { target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    const tip = [...document.body.querySelectorAll<HTMLElement>('div.fixed.pointer-events-none')].at(-1)
    const read = tip ? { text: tip.textContent, key: tip.querySelector('[data-testid="tooltip-key"]')?.textContent ?? null } : null
    act(() => { target.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })) })
    return read
  }
  const recordingNow = (value: typeof voiceMocks.recording.value) => { voiceMocks.recording.value = value; render() }

  // Requirement: REQ-008. The New voice tip shall show its current binding when available, changing the label to Send while recording.
  it('T-U-1B.3.01 New voice follows New chat; its tooltip names the action and its key, or no key when none is bound; while its recording runs it is Send, with the time', async () => {
    seed()
    useSettingsStore.setState({ customShortcuts: {} as never })
    render()
    const row = $('[data-nav-search]')!.closest('label')!.parentElement!
    expect([...row.querySelectorAll('label,button')].map(el => el.matches('label') ? 'search' : el.hasAttribute('data-nav-new-chat') ? 'new-chat' : 'new-voice')).toStrictEqual(['search', 'new-chat', 'new-voice'])
    expect(button()!.getAttribute('aria-label')).toBe('New voice conversation')
    expect(button()!.textContent).toBe('')
    expect(button()!.querySelectorAll('svg')).toHaveLength(1)
    const bound = await tooltipOf(button()!)
    expect(bound!.text).toContain('New Voice Conversation')
    expect(bound!.key).toBeTruthy()
    expect(bound!.text).toBe(`New Voice Conversation${bound!.key}`)

    // No key bound: the words alone.
    act(() => useSettingsStore.setState({ customShortcuts: { voiceNew: { key: '', command: false, control: false, option: false, shift: false, platform: detectShortcutPlatform() } } as never }))
    await expect(tooltipOf(button()!)).resolves.toStrictEqual({ text: 'New Voice Conversation', key: null })
    act(() => useSettingsStore.setState({ customShortcuts: {} as never }))

    recordingNow({ mode: 'new', chatId: null, seconds: 64 })
    expect(button()!.getAttribute('data-voice-send')).toBe('new')
    expect(button()!.getAttribute('aria-label')).toBe('Send')
    expect(button()!.textContent).toBe('1:04')
    expect(button()!.style.getPropertyValue('--voice-mode')).toBe('var(--voice-new)')
    await expect(tooltipOf(button()!)).resolves.toStrictEqual({ text: `Send${bound!.key}`, key: bound!.key })
  })

  it('T-U-1B.3.02 a click runs the new-conversation key\'s action once, at rest and while recording; pressing it with the pointer does not take focus; it is a real button in the tab order, so Enter reaches it', () => {
    seed()
    render()
    expect(button()!.tagName).toBe('BUTTON')
    expect(button()!.getAttribute('type')).toBe('button')
    expect(button()!.tabIndex).toBe(0)
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => { button()!.dispatchEvent(down) })
    expect(down.defaultPrevented).toBe(true)
    click(button())
    expect(voiceMocks.runVoiceAction.mock.calls).toStrictEqual([['voiceNew']])
    recordingNow({ mode: 'new', chatId: null, seconds: 2 })
    click(button())
    expect(voiceMocks.runVoiceAction.mock.calls).toStrictEqual([['voiceNew'], ['voiceNew']])
  })

  // Requirement: REQ-008. At its default width navigation shall protect search space and show the named New Agent Chat icon.
  it('T-U-1B.3.03 the default width reserves space for Search with a compact named New Agent Chat button', () => {
    seed()
    render()
    expect($('[data-nav-sidebar]')!.style.width).toBe('280px')
    const search = $('[data-nav-search]')!.closest('label')!
    expect(search.className.split(' ')).toStrictEqual(expect.arrayContaining(['min-w-0', 'flex-1']))
    expect($('[data-nav-new-chat]')!.getAttribute('aria-label')).toBe('New Agent Chat')
    expect($('[data-nav-new-chat]')!.textContent).toBe('')
    expect($('[data-nav-new-chat]')!.className.split(' ')).toContain('flex-none')
    expect(button()!.className.split(' ')).toStrictEqual(expect.arrayContaining(['flex-none', 'aspect-square', 'self-stretch']))
  })

  // Requirement: REQ-008. Below 336px navigation shall collapse the new chat button to a named icon.
  it('T-U-1B.3.15 in a nav narrower than 336px New chat is its icon alone, at rest and while Send shows, keeping its name and a tooltip; at 336px and above it keeps the label', () => {
    seed()
    const widthOf = (width: number) => act(() => useNavStore.setState({ nav: { ...DEFAULT_NAV_SIDEBAR, width, hidden: [], byRoot: {} } }))
    const newChat = () => $('[data-nav-new-chat]')!
    const compact = () => {
      expect(newChat().textContent).toBe('')
      expect(newChat().getAttribute('aria-label')).toBe('New Agent Chat')
      expect(newChat().getAttribute('title')).toBeNull()
      expect(newChat().dataset.compact).toBe('true')
      expect(newChat().querySelectorAll('svg')).toHaveLength(1)
    }
    const labelled = () => {
      expect(newChat().textContent).toBe('New Agent Chat')
      expect(newChat().getAttribute('title')).toBeNull()
      expect(newChat().dataset.compact).toBeUndefined()
    }
    widthOf(220)
    render()
    compact()
    recordingNow({ mode: 'new', chatId: null, seconds: 1 })
    compact()
    widthOf(335)
    compact()
    widthOf(336)
    labelled()
    recordingNow(null)
    labelled()
    widthOf(335)
    compact()
  })

  it('T-U-1B.3.16 when the conversation being continued is no longer in the list (deleted mid-recording), the words will land in a new one: New voice is that recording\'s Send', () => {
    seed({ chats: [chat('other')] })
    render()
    recordingNow({ mode: 'continue', chatId: 'deleted', seconds: 9 })
    expect(button()!.getAttribute('data-voice-send')).toBe('new')
    expect(button()!.textContent).toBe('0:09')
    click(button())
    expect(voiceMocks.runVoiceAction.mock.calls).toStrictEqual([['voiceNew']])
  })

  it('T-U-1B.3.17 a hidden control does not drop keyboard focus on the page: when New voice hides while focused, New chat takes the focus', () => {
    seed({ chats: [chat('c1', { voice: { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 0, overviewAutoOpened: false } })] })
    render()
    act(() => button()!.focus())
    expect(document.activeElement).toBe(button())
    // The nav renders again before the recording is reported: the focus is still remembered.
    render()
    act(() => useNavStore.getState().setWidth(300))
    expect(document.activeElement).toBe(button())
    recordingNow({ mode: 'continue', chatId: 'c1', seconds: 1 })
    expect(button()).toBeNull()
    expect(document.activeElement).toBe($('[data-nav-new-chat]'))
    // Not focused: nothing moves.
    recordingNow(null)
    act(() => $<HTMLElement>('[data-nav-search]')!.focus())
    recordingNow({ mode: 'continue', chatId: 'c1', seconds: 1 })
    expect(document.activeElement).toBe($('[data-nav-search]'))
  })

  it('T-U-1B.3.07 while a conversation is being continued New voice is not drawn; a dictation leaves it at rest', () => {
    seed({ chats: [chat('c1', { voice: { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 0, overviewAutoOpened: false } })] })
    render()
    expect(button()).not.toBeNull()
    recordingNow({ mode: 'continue', chatId: 'c1', seconds: 5 })
    expect(button()).toBeNull()
    // Search and New chat stay.
    expect($('[data-nav-search]')).not.toBeNull()
    expect($('[data-nav-new-chat]')).not.toBeNull()
    // A dictation is no voice-mode recording: the nav hears of none.
    recordingNow(null)
    expect(button()!.hasAttribute('data-voice-send')).toBe(false)
    expect(button()!.getAttribute('aria-label')).toBe('New voice conversation')
  })
})
