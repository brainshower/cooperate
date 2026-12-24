// @vitest-environment jsdom
// The sidebar drawn in the Navigator window: divider drags listen on the
// Navigator's own window, and menus and dialogs open in its own document.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock(import('../sidebar/FileExplorer'), () => ({ FileExplorer: () => <div data-stub="files" /> }))
vi.mock(import('../sidebar/SourceControlView'), () => ({ SourceControlView: () => <div data-stub="changes" /> }))
vi.mock(import('../sidebar/WorkspaceContents'), () => ({ WorkspaceContents: () => <div data-stub="windows" /> }))
vi.mock(import('../interrupts/NeedsInputSection'), () => ({ NeedsInputSection: () => null }))
vi.mock(import('../lib/runAction'), () => ({ runAction: vi.fn(async () => {}) }))
vi.mock('../stores/gitStatusStore', () => ({ useGitStatusSnapshot: () => ({ isRepo: true, statusFiles: [], tracked: new Set(), branch: 'main', ahead: 0, behind: 0 }) }))
vi.mock(import('./useHasRepo'), () => ({ useHasRepo: () => true }))
vi.mock(import('../lib/workspace/canvasAccess'), () => ({ getPreferredWorkspaceCanvasPanelId: () => null }))

import type { Chat } from '../../shared/types'
import { DEFAULT_NAV_SIDEBAR } from '../../shared/navSidebar'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { useChatsStore } from '../stores/chatsStore'
import { useSettingsStore } from '../stores/settingsStore'
import { HostWindowContext, type HostWindow } from '../lib/hostWindow'
import { NavSidebar } from './NavSidebar'
import { useNavStore } from './navStore'
import { useNavigatorStore } from './navigatorStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const appInitial = useAppStore.getState()
let navDoc: Document
let navWin: Window
let container: HTMLElement
let root: Root
let api: Record<string, ReturnType<typeof vi.fn>>
const observers: Array<(entries: Array<{ contentRect: { width: number } }>) => void> = []

const $ = <T extends Element = HTMLElement>(selector: string) => navDoc.querySelector<T>(selector)
const click = (el: Element | null) => act(() => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
const pointer = (target: EventTarget, type: string, at: { clientX?: number; clientY?: number }) =>
  act(() => { target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...at })) })
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
function resizeTo(width: number) {
  Object.assign(navWin, { innerWidth: width })
  act(() => navWin.dispatchEvent(new Event('resize')))
}

function renderInNavigator() {
  const context: HostWindow = { win: navWin, doc: navDoc }
  act(() => root.render(
    <HostWindowContext.Provider value={context}><NavSidebar mode="navigator" /></HostWindowContext.Provider>,
  ))
}

const chat = (id: string): Chat => ({ id, title: `Chat ${id}`, createdAt: 1, updatedAt: 1, lastMessageAt: 1 })

beforeEach(() => {
  api = {
    navSidebarGet: vi.fn(async () => DEFAULT_NAV_SIDEBAR), navSidebarSet: vi.fn(async () => {}), projectChatsLoad: vi.fn(async () => []),
    navigatorSetPoppedOut: vi.fn(async () => {}), navigatorSetFollow: vi.fn(async () => {}),
    showContextMenu: vi.fn(async () => null), projectChatsSave: vi.fn(),
    pauseSet: vi.fn(async () => ({ workspace: false, teams: [], actors: [] })),
    teamSpawnOptions: vi.fn(() => new Promise(() => {})), boardState: vi.fn(() => new Promise(() => {})),
  }
  ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = { ...(window as unknown as { electronAPI?: Record<string, unknown> }).electronAPI, ...api }
  observers.length = 0
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    constructor(private fire: (entries: Array<{ contentRect: { width: number } }>) => void) { observers.push(fire) }
    observe() {}
    disconnect() {}
  }
  // Every region measures 400 wide and 300 tall.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(({ width: 400, height: 300, top: 0, left: 0, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect)
  // The Navigator: its own document, and a window-like object that isn't the
  // global window, so a listener on the wrong one shows up.
  navDoc = document.implementation.createHTMLDocument('navigator')
  navWin = Object.assign(new EventTarget(), { document: navDoc, innerWidth: 400, innerHeight: 800, focus: vi.fn() }) as unknown as Window
  container = navDoc.createElement('div')
  navDoc.body.appendChild(container)
  root = createRoot(container)
  useNavStore.setState({
    nav: { ...DEFAULT_NAV_SIDEBAR, hidden: [], byRoot: { '/repo': { files: { open: true }, windows: { open: true } } } },
    loaded: true, searchFocusRequest: 0,
  })
  useNavigatorStore.setState({ status: { poppedOut: true, follow: true, mainWindows: 1 }, host: { generation: 1 }, focusAfterMove: null })
  useUIStore.setState({ leftSidebarHidden: false, fileTreeReveal: null })
  useSettingsStore.setState({ showFileExplorerOnLaunch: false })
  useAppStore.setState({ workspaces: [{ id: 'ws', name: 'ws', rootPath: '/repo', panels: {}, color: '' }] as never, selectedWorkspaceId: 'ws' })
  useChatsStore.setState({ chatsByRoot: { '/repo': [chat('a')] }, loadedRoots: { '/repo': true } })
})
afterEach(() => {
  act(() => root.unmount())
  vi.restoreAllMocks()
  useAppStore.setState(appInitial, true)
})

describe('divider drags listen on the Navigator window', () => {
  it('uses the child viewport for its layout on mount and after a child resize', () => {
    resizeTo(1200)
    renderInNavigator()
    expect($('[data-nav-layout="side"]')).not.toBeNull()
    resizeTo(760)
    expect($('[data-nav-layout="two"]')).not.toBeNull()
  })

  it('two columns: dragging the column divider moves with the Navigator window\'s pointer events', () => {
    renderInNavigator()
    resizeTo(760)
    pointer($('[data-nav-column-grip]')!, 'pointerdown', { clientX: 100 })
    pointer(navWin, 'pointermove', { clientX: 150 })
    expect(useNavStore.getState().nav.navigator.two.columns).toEqual([450, 350])
    pointer(navWin, 'pointerup', { clientX: 150 })
    pointer(navWin, 'pointermove', { clientX: 300 })
    expect(useNavStore.getState().nav.navigator.two.columns).toEqual([450, 350])
  })

  it('two columns: a section\'s top edge in the stack drags on the Navigator window', () => {
    renderInNavigator()
    resizeTo(760)
    pointer($('[data-nav-section-grip="windows"]')!, 'pointerdown', { clientY: 100 })
    pointer(navWin, 'pointermove', { clientY: 140 })
    pointer(navWin, 'pointerup', { clientY: 140 })
    expect(useNavStore.getState().nav.navigator.two.stack).toMatchObject({ files: 340, windows: 260 })
  })

  it('side by side: a column edge drags on the Navigator window', () => {
    renderInNavigator()
    resizeTo(1200)
    pointer($('[data-nav-section-grip="files"]')!, 'pointerdown', { clientX: 500 })
    pointer(navWin, 'pointermove', { clientX: 450 })
    pointer(navWin, 'pointerup', { clientX: 450 })
    expect(useNavStore.getState().nav.navigator.side).toMatchObject({ chats: 350, files: 450 })
  })

  it('one column: a section\'s top edge drags on the Navigator window', () => {
    renderInNavigator()
    pointer($('[data-nav-section-grip="windows"]')!, 'pointerdown', { clientY: 100 })
    pointer(navWin, 'pointermove', { clientY: 140 })
    pointer(navWin, 'pointerup', { clientY: 140 })
    expect(useNavStore.getState().nav.byRoot['/repo']).toMatchObject({ files: { height: 340 }, windows: { height: 260 } })
  })

  it('pointer events on the main window do nothing to a Navigator drag', () => {
    renderInNavigator()
    resizeTo(760)
    const before = useNavStore.getState().nav.navigator
    pointer($('[data-nav-column-grip]')!, 'pointerdown', { clientX: 100 })
    pointer(window, 'pointermove', { clientX: 150 })
    pointer(window, 'pointerup', { clientX: 150 })
    expect(useNavStore.getState().nav.navigator).toEqual(before)
    // The drag is still live on the Navigator window.
    pointer(navWin, 'pointermove', { clientX: 120 })
    expect(useNavStore.getState().nav.navigator.two.columns).toEqual([420, 380])
    pointer(navWin, 'pointerup', { clientX: 120 })
  })

  it('a move with no drag started changes nothing', () => {
    renderInNavigator()
    resizeTo(760)
    const before = useNavStore.getState().nav.navigator
    pointer(navWin, 'pointermove', { clientX: 300 })
    expect(useNavStore.getState().nav.navigator).toEqual(before)
  })
})

describe('menus drawn in the Navigator document', () => {
  it('the Settings menu opens in the Navigator document, not the main one', () => {
    renderInNavigator()
    click($('[data-nav-settings-menu]'))
    const menu = $('[role="menu"]')
    expect(menu).not.toBeNull()
    expect(menu!.getAttribute('aria-label')).toBe('Settings')
    expect(document.querySelector('[role="menu"]')).toBeNull()
  })

  it('the Settings menu closes on a click elsewhere in the Navigator, and on Escape in the Navigator window', () => {
    renderInNavigator()
    click($('[data-nav-settings-menu]'))
    act(() => { navDoc.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect($('[role="menu"]')).toBeNull()
    click($('[data-nav-settings-menu]'))
    act(() => { navWin.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })) })
    expect($('[role="menu"]')).toBeNull()
  })

  it('a click or Escape in the main window leaves the Navigator\'s Settings menu open', () => {
    renderInNavigator()
    click($('[data-nav-settings-menu]'))
    act(() => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })) })
    expect($('[role="menu"]')).not.toBeNull()
  })

  it('Open settings from the Navigator menu acts on the main window\'s state and closes the menu', () => {
    const openSettings = vi.fn()
    useUIStore.setState({ openSettings } as never)
    renderInNavigator()
    click($('[data-nav-settings-menu]'))
    click($('[role="menu"] [role="menuitem"]'))
    expect(openSettings).toHaveBeenCalledWith()
    expect($('[role="menu"]')).toBeNull()
  })

  it('a chat row\'s Rename field opens in the Navigator document', async () => {
    api.showContextMenu.mockResolvedValue('rename')
    renderInNavigator()
    act(() => { $('[data-chat-row="a"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    await flush()
    expect(api.showContextMenu).toHaveBeenCalledWith(expect.any(Array), 'navigator')
    expect($('[data-chat-rename]')).not.toBeNull()
    expect(document.querySelector('[data-chat-rename]')).toBeNull()
  })

  // Fixed: Modal draws in its host window (useHostWindow).
  it('a chat row\'s Spawn workers dialog opens in the Navigator document', async () => {
    api.showContextMenu.mockResolvedValue('spawn')
    renderInNavigator()
    act(() => { $('[data-chat-row="a"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    await flush()
    expect($('[role="dialog"]')).not.toBeNull()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('a dismissed chat row menu opens nothing in either document', async () => {
    api.showContextMenu.mockResolvedValue(null)
    renderInNavigator()
    act(() => { $('[data-chat-row="a"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    await flush()
    expect($('[data-chat-rename]')).toBeNull()
    expect($('[role="dialog"]')).toBeNull()
    expect(document.querySelector('[role="dialog"], [role="menu"]')).toBeNull()
  })
})
