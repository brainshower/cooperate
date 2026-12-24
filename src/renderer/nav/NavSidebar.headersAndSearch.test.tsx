// @vitest-environment jsdom
// Navigation Consolidation, phases 2 and 3: Chats can't be
// hidden; section header actions also show on keyboard focus; Search's race,
// debounce, whitespace and no-match cases.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ openFiles: vi.fn(async () => {}), searchContents: vi.fn(), openChat: vi.fn(async () => 'p'), runAction: vi.fn(async () => {}), git: { isRepo: true, statusFiles: [{}], tracked: new Set(), branch: 'main', ahead: 0, behind: 0 } }))
vi.mock('../sidebar/FileExplorer', () => ({ FileExplorer: ({ rootPath }: { rootPath: string }) => <div data-stub="files">{rootPath}</div> }))
vi.mock('../sidebar/SourceControlView', () => ({ SourceControlView: () => <div data-stub="changes" /> }))
vi.mock('../sidebar/WorkspaceContents', () => ({ WorkspaceContents: () => <div data-stub="windows" /> }))
vi.mock('../interrupts/NeedsInputSection', () => ({ NeedsInputSection: () => null }))
vi.mock('../lib/agent/openChat', () => ({ openChat: mocks.openChat }))
vi.mock('../lib/runAction', () => ({ runAction: mocks.runAction }))
vi.mock('../sidebar/openExplorerFiles', () => ({ openExplorerFiles: mocks.openFiles }))
vi.mock('../workspaceSearch/entryPoint', () => ({ searchWorkspaceFor: mocks.searchContents }))
vi.mock('../stores/gitStatusStore', () => ({ useGitStatusSnapshot: () => mocks.git }))

import type { Chat, FileSearchResult } from '../../shared/types'
import { DEFAULT_NAV_SIDEBAR } from '../../shared/navSidebar'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { useChatsStore } from '../stores/chatsStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useAgentOverviewStore } from '../stores/agentOverviewStore'
import { NavSidebar } from './NavSidebar'
import { useNavStore } from './navStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const appInitial = useAppStore.getState()
let host: HTMLDivElement
let root: Root
const ws = (id: string, rootPath: string) => ({ id, name: id, rootPath, panels: {}, color: '' })
const chat = (id: string, patch: Partial<Chat> = {}): Chat => ({ id, title: `Chat ${id}`, createdAt: 1, updatedAt: 1, lastMessageAt: 1, ...patch })

function seed(chats: Chat[] = []) {
  useAppStore.setState({ workspaces: [ws('ws', '/repo')] as never, selectedWorkspaceId: 'ws' })
  useChatsStore.setState({ chatsByRoot: { '/repo': chats }, loadedRoots: { '/repo': true } })
}
const render = () => act(() => root.render(<NavSidebar />))
const $ = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T>(selector)
const $$ = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)]
const click = (el: Element | null) => act(() => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
function type(text: string) {
  const input = $<HTMLInputElement>('[data-nav-search]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const wait = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
const hit = (relativePath: string): FileSearchResult => ({ name: relativePath.split('/').pop()!, path: `/repo/${relativePath}`, relativePath, isDirectory: false } as FileSearchResult)
function setFsSearch(fn: (...args: unknown[]) => Promise<FileSearchResult[]>) {
  const fsSearch = vi.fn(fn)
  Object.assign((window as unknown as { electronAPI: Record<string, unknown> }).electronAPI, { fsSearch })
  return fsSearch
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}
const fileRows = () => $$('[data-search-file]').map(row => row.getAttribute('data-search-file'))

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
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useAppStore.setState(appInitial, true)
})

describe('Conversations section visibility', () => {
  it('Conversations and the other sections have a Hide control', () => {
    seed([chat('a')])
    render()
    expect($('[data-nav-section-hide="chats"]')).toBeNull()
    const region = $('[data-nav-chats-region]')!
    expect(region).not.toBeNull()
    expect(region.querySelector('[data-nav-section-hide="conversations"]')).not.toBeNull()
    expect($$('[data-nav-section-hide]').map(button => button.getAttribute('data-nav-section-hide'))).toStrictEqual(['conversations', 'files', 'changes', 'windows'])
  })

  it('the Sections menu lists Conversations, Files, Changes and Windows', () => {
    seed()
    render()
    click($('[data-nav-sections-menu]'))
    const items = [...document.querySelectorAll<HTMLElement>('[data-nav-sections-item]')].map(item => item.getAttribute('data-nav-sections-item'))
    expect(items).toStrictEqual(['conversations', 'files', 'changes', 'windows'])
  })

  it('a saved layout that names "chats" as hidden still shows the chat list', () => {
    seed([chat('a')])
    useNavStore.setState({ nav: { ...DEFAULT_NAV_SIDEBAR, hidden: ['chats' as never, 'files', 'changes', 'windows'], byRoot: {} } })
    render()
    expect($('[data-nav-chats]')).not.toBeNull()
    expect($('[data-chat-row="a"]')).not.toBeNull()
  })
})

describe('hover-only header actions also show on keyboard focus', () => {
  it('each section is a focus group; Hide and the action area show on hover and on focus within', () => {
    seed()
    render()
    for (const section of ['files', 'changes', 'windows']) {
      const frame = $(`[data-nav-section="${section}"]`)!
      expect(frame.className).toContain('group/section')
      const hide = $(`[data-nav-section-hide="${section}"]`)!
      expect(hide.className.split(' ')).toStrictEqual(expect.arrayContaining(['hidden', 'group-hover/section:inline-flex', 'group-focus-within/section:inline-flex']))
      // The view's own header buttons (New file, Filter, ⋯ …) are portalled into this area.
      const actions = hide.previousElementSibling as HTMLElement
      expect(actions.className.split(' ')).toStrictEqual(expect.arrayContaining(['hidden', 'group-hover/section:flex', 'group-focus-within/section:flex']))
    }
  })

  it('the Hide button is a real, focusable button, so Tab can reach it', () => {
    seed()
    render()
    const hide = $<HTMLButtonElement>('[data-nav-section-hide="files"]')!
    expect(hide.tagName).toBe('BUTTON')
    expect(hide.tabIndex).toBe(0)
    hide.focus()
    expect(document.activeElement).toBe(hide)
  })
})

describe('search', () => {
  it('a newer query wins over an older, slower file search that resolves later', async () => {
    const calls: Record<string, ReturnType<typeof deferred<FileSearchResult[]>>> = {}
    const fsSearch = setFsSearch(async (_root, query) => { calls[query as string] = deferred(); return calls[query as string].promise })
    seed()
    render()
    type('no')
    await wait(200)
    type('notes')
    await wait(200)
    expect(fsSearch.mock.calls.map(call => call[1])).toStrictEqual(['no', 'notes'])
    // The newer search answers first …
    await act(async () => { calls.notes.resolve([hit('notes.md')]) })
    expect(fileRows()).toStrictEqual(['/repo/notes.md'])
    // … and the older one's late answer is ignored.
    await act(async () => { calls.no.resolve([hit('nothing.ts'), hit('node.ts')]) })
    expect(fileRows()).toStrictEqual(['/repo/notes.md'])
  })

  it('a newer query wins even when the older search fails late', async () => {
    const calls: Record<string, { resolve: (v: FileSearchResult[]) => void; reject: (e: Error) => void }> = {}
    setFsSearch((_root, query) => new Promise((resolve, reject) => { calls[query as string] = { resolve, reject } }))
    seed()
    render()
    type('a')
    await wait(200)
    type('ab')
    await wait(200)
    await act(async () => { calls.ab.resolve([hit('ab.md')]) })
    await act(async () => { calls.a.reject(new Error('walk failed')) })
    expect(fileRows()).toStrictEqual(['/repo/ab.md'])
  })

  it('typing is debounced: one file search per pause, for the latest text', async () => {
    const fsSearch = setFsSearch(async () => [])
    seed()
    render()
    for (const text of ['n', 'no', 'not', 'note', 'notes']) type(text)
    await wait(50)
    expect(fsSearch).not.toHaveBeenCalled()
    await wait(200)
    expect(fsSearch).toHaveBeenCalledTimes(1)
    expect(fsSearch.mock.calls[0][1]).toBe('notes')
    // A second pause after more typing: one more search.
    type('notes.m')
    type('notes.md')
    await wait(200)
    expect(fsSearch).toHaveBeenCalledTimes(2)
    expect(fsSearch.mock.calls[1][1]).toBe('notes.md')
  })

  it('a whitespace-only query keeps the sections and does not search', async () => {
    const fsSearch = setFsSearch(async () => [hit('x.md')])
    seed([chat('a')])
    render()
    type('   ')
    await wait(200)
    expect($('[data-nav-search-results]')).toBeNull()
    expect($$('[data-nav-section]')).toHaveLength(3)
    expect($('[data-chat-row="a"]')).not.toBeNull()
    expect(fsSearch).not.toHaveBeenCalled()
  })

  it('erasing back to whitespace restores the sections', async () => {
    setFsSearch(async () => [hit('x.md')])
    seed()
    render()
    type('x')
    await wait(200)
    expect($('[data-nav-section]')).toBeNull()
    type('  ')
    expect($('[data-nav-search-results]')).toBeNull()
    expect($$('[data-nav-section]')).toHaveLength(3)
  })

  it('no chat or file matches: "No matches", and the "Search workspace" row still shows', async () => {
    setFsSearch(async () => [])
    seed([chat('a', { title: 'Release' })])
    render()
    type('zzz')
    await wait(200)
    expect($('[data-nav-chats-empty]')!.textContent).toBe('No matches')
    expect($('[data-search-file]')).toBeNull()
    const contents = $('[data-search-contents]')!
    expect(contents).not.toBeNull()
    click(contents)
    expect(mocks.searchContents).toHaveBeenCalledWith('zzz')
  })

  it('"No matches" does not flash while the file search is still running', async () => {
    const pending = deferred<FileSearchResult[]>()
    setFsSearch(() => pending.promise)
    seed()
    render()
    type('zzz')
    await wait(200)
    expect($('[data-nav-chats-empty]')).toBeNull()
    await act(async () => { pending.resolve([]) })
    expect($('[data-nav-chats-empty]')!.textContent).toBe('No matches')
  })
})

describe('voice conversations in Search (Voice Chats in Nav REQ-002 c7, REQ-005)', () => {
  const voice = (summary?: string) => ({ model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 0, overviewAutoOpened: false, ...(summary ? { summary } : {}) }) as Chat['voice']

  it('T-U-1A.1.12 with a query the Conversations header is not drawn, and Search\'s own "Chats" label is', async () => {
    setFsSearch(async () => [])
    seed([chat('a', { title: 'Release' })])
    render()
    expect($('[data-nav-conversations-header]')).not.toBeNull()
    type('rel')
    await wait(200)
    expect($('[data-nav-conversations-header]')).toBeNull()
    expect($('[data-nav-search-group="chats"]')!.textContent).toContain('Chats')
    type('')
    expect($('[data-nav-conversations-header]')).not.toBeNull()
  })

  it('T-U-1A.1.25 a voice conversation found only by its summary is listed and counted, marked as voice, and the summary is never shown', async () => {
    setFsSearch(async () => [])
    seed([chat('v', { title: 'Find rivals', voice: voice('Compared competitor pricing pages') }), chat('t', { title: 'Release' })])
    render()
    type('competitor')
    await wait(200)
    expect($$('[data-nav-search-group="chats"] [data-chat-row]').map(r => r.dataset.chatRow)).toStrictEqual(['v'])
    expect($('[data-chat-row="v"] [data-chat-voice-marker]')).not.toBeNull()
    // Counted as a chat match: "No matches" is not shown.
    expect($('[data-nav-chats-empty]')).toBeNull()
    expect(host.textContent).not.toContain('Compared competitor pricing pages')
    // Grouping does not apply to results.
    act(() => useNavStore.getState().setChatGrouping('/repo', 'kind'))
    expect($('[data-nav-chat-group]')).toBeNull()
    type('nothing like it')
    await wait(200)
    expect($('[data-nav-chats-empty]')!.textContent).toBe('No matches')
  })
})

describe('Search counts what the rows show (Voice Chats in Nav REQ-005 c2)', () => {
  const voice = { model: { provider: 'p', id: 'm' }, thinkingLevel: null, createdVia: 'key', lastActiveAt: 0, overviewAutoOpened: false } as Chat['voice']
  const overview = (id: string, goal: string) => ({ actor: { id: `cate-agent:ws:cate-direct:${id}`, name: id, host: 'pi', workspaceId: 'ws', panelId: '' }, status: 'idle', goal }) as never

  it('T-U-1A.1.27 a voice conversation whose goal is live but whose stored title is still the placeholder is found by its goal, with no "No matches" under it; its stale stored title finds nothing', async () => {
    setFsSearch(async () => [])
    Object.assign((window as unknown as { electronAPI: Record<string, unknown> }).electronAPI, { projectChatsSave: vi.fn() })
    seed([chat('v', { title: 'New conversation', titleIsDefault: true, voice })])
    act(() => useAgentOverviewStore.setState({ workspaces: { ws: [overview('v', 'Find competitor pricing pages')] } }))
    render()
    type('competitor')
    await wait(200)
    expect($$('[data-nav-search-group="chats"] [data-chat-row]').map(r => r.dataset.chatRow)).toStrictEqual(['v'])
    expect($('[data-nav-chats-empty]')).toBeNull()
    // The placeholder is not what the row shows, so it matches nothing — and says so.
    type('new conv')
    await wait(200)
    expect($('[data-nav-search-group="chats"]')).toBeNull()
    expect($('[data-nav-chats-empty]')!.textContent).toBe('No matches')
  })
})
