// @vitest-environment jsdom
// Navigation Consolidation, phase 4: the same sidebar popped out into the
// Navigator window. Footer button, Follow switch, layout by width, divider
// sizes per layout, and menus drawn in the Navigator's own document.
// Test Plan: voice-chats-in-nav §4
// NO-TRACE: Existing navigation layout and interaction regressions.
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

import { DEFAULT_NAV_SIDEBAR } from '../../shared/navSidebar'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { useChatsStore } from '../stores/chatsStore'
import { useSettingsStore } from '../stores/settingsStore'
import { HostWindowContext } from '../lib/hostWindow'
import { NavSidebar } from './NavSidebar'
import { flushNavSave, useNavStore } from './navStore'
import { useNavigatorStore } from './navigatorStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const appInitial = useAppStore.getState()
let host: HTMLDivElement
let root: Root
let api: Record<string, ReturnType<typeof vi.fn>>
let observedWidth = 320
const observers: Array<(entries: Array<{ contentRect: { width: number } }>) => void> = []

const $ = <T extends Element = HTMLElement>(selector: string, doc: ParentNode = host) => doc.querySelector<T>(selector)
const click = (el: Element | null) => act(() => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
const key = (el: Element | null, k: string) => act(() => { el!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) })
function render(node: React.ReactElement) { act(() => root.render(node)) }
function resizeTo(width: number) {
  observedWidth = width
  act(() => { for (const fire of observers) fire([{ contentRect: { width } }]) })
}

beforeEach(() => {
  api = {
    navSidebarGet: vi.fn(async () => DEFAULT_NAV_SIDEBAR), navSidebarSet: vi.fn(async () => {}), projectChatsLoad: vi.fn(async () => []),
    navigatorSetPoppedOut: vi.fn(async () => {}), navigatorSetFollow: vi.fn(async () => {}),
  }
  ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = { ...(window as unknown as { electronAPI?: Record<string, unknown> }).electronAPI, ...api }
  observers.length = 0
  observedWidth = 320
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    constructor(private fire: (entries: Array<{ contentRect: { width: number } }>) => void) { observers.push(fire) }
    observe() {}
    disconnect() {}
  }
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const wide = this.matches('aside')
    return { width: wide ? observedWidth : 400, height: 300, top: 0, left: 0, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
  })
  useNavStore.setState({ nav: { ...DEFAULT_NAV_SIDEBAR, hidden: [], byRoot: { '/repo': { files: { open: true }, windows: { open: true } } } }, loaded: true, searchFocusRequest: 0 })
  useNavigatorStore.setState({ status: { poppedOut: false, follow: true, mainWindows: 1 }, host: null, focusAfterMove: null })
  useUIStore.setState({ leftSidebarHidden: false, fileTreeReveal: null })
  useSettingsStore.setState({ showFileExplorerOnLaunch: false })
  useAppStore.setState({ workspaces: [{ id: 'ws', name: 'ws', rootPath: '/repo', panels: {}, color: '' }] as never, selectedWorkspaceId: 'ws' })
  useChatsStore.setState({ chatsByRoot: { '/repo': [] }, loadedRoots: { '/repo': true } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  flushNavSave() // A delayed save must not outlive the test.
  host.remove()
  vi.restoreAllMocks()
  useAppStore.setState(appInitial, true)
})

describe('footer: Pop out when docked, Dock back in the Navigator', () => {
  it('docked: the last footer button pops it out', () => {
    render(<NavSidebar />)
    expect($('[data-nav-dock-back]')).toBeNull()
    click($('[data-nav-pop-out]'))
    expect(api.navigatorSetPoppedOut).toHaveBeenCalledWith(true)
    expect(useNavigatorStore.getState().status.poppedOut).toBe(true)
  })

  it('in the Navigator: Dock back instead, and no width grip or hide button', () => {
    useNavigatorStore.setState({ status: { poppedOut: true, follow: true, mainWindows: 1 }, host: { generation: 1 } })
    render(<NavSidebar mode="navigator" />)
    expect($('[data-nav-pop-out]')).toBeNull()
    expect($('[data-nav-width-grip]')).toBeNull()
    expect(host.querySelector('[aria-label="Hide sidebar"]')).toBeNull()
    click($('[data-nav-dock-back]'))
    expect(api.navigatorSetPoppedOut).toHaveBeenCalledWith(false)
  })
})

describe('Follow main window', () => {
  it('is hidden with one main window', () => {
    render(<NavSidebar mode="navigator" />)
    expect($('[data-nav-follow]')).toBeNull()
  })

  it('shows with two or more, and turns off and on', () => {
    useNavigatorStore.setState({ status: { poppedOut: true, follow: true, mainWindows: 2 }, host: { generation: 1 } })
    render(<NavSidebar mode="navigator" />)
    const follow = $('[data-nav-follow]')!
    expect(follow.getAttribute('aria-checked')).toBe('true')
    click(follow)
    expect(api.navigatorSetFollow).toHaveBeenCalledWith(false)
    expect($('[data-nav-follow]')!.getAttribute('aria-checked')).toBe('false')
  })

  it('never shows in the docked sidebar', () => {
    useNavigatorStore.setState({ status: { poppedOut: false, follow: true, mainWindows: 3 }, host: null })
    render(<NavSidebar />)
    expect($('[data-nav-follow]')).toBeNull()
  })
})

describe('layout by width', () => {
  it('one column narrow, chats beside the sections at 600, every section side by side at 980', () => {
    render(<NavSidebar mode="navigator" />)
    expect($('[data-nav-layout]')!.getAttribute('data-nav-layout')).toBe('one')
    resizeTo(760)
    expect($('[data-nav-layout]')!.getAttribute('data-nav-layout')).toBe('two')
    expect($('[data-nav-layout="two"] [data-nav-region="stack"] [data-nav-section="files"]')).not.toBeNull()
    resizeTo(1200)
    expect($('[data-nav-layout]')!.getAttribute('data-nav-layout')).toBe('side')
    // Side by side: every shown section is open and has no collapse control.
    expect($('[data-nav-section="changes"]')!.getAttribute('data-open')).toBe('true')
    expect($('[data-nav-section-toggle]')).toBeNull()
    resizeTo(400)
    expect($('[data-nav-layout]')!.getAttribute('data-nav-layout')).toBe('one')
  })

  it('the docked sidebar is always one column', () => {
    observedWidth = 1200
    render(<NavSidebar />)
    expect($('[data-nav-layout]')!.getAttribute('data-nav-layout')).toBe('one')
  })

  it('with every section hidden, two columns falls back to the chat list alone', () => {
    useNavStore.setState(s => ({ nav: { ...s.nav, hidden: ['files', 'changes', 'windows'] } }))
    render(<NavSidebar mode="navigator" />)
    resizeTo(760)
    expect($('[data-nav-region="stack"]')).toBeNull()
    expect($('[data-nav-chats-region]')).not.toBeNull()
  })
})

describe('divider sizes are kept per layout', () => {
  it('two columns uses its saved weights; moving its divider saves only that layout', () => {
    useNavStore.setState(s => ({ nav: { ...s.nav, navigator: { two: { columns: [300, 500], stack: {} }, side: { chats: 111 } } } }))
    render(<NavSidebar mode="navigator" />)
    resizeTo(760)
    expect(($('[data-nav-chats-region]') as HTMLElement).style.flexGrow).toBe('300')
    key($('[data-nav-column-grip]'), 'ArrowRight')
    const sizes = useNavStore.getState().nav.navigator
    expect(sizes.two.columns).toEqual([416, 384])
    expect(sizes.side).toEqual({ chats: 111 })
  })

  it('side by side: moving a column edge saves the side widths only', () => {
    useNavStore.setState(s => ({ nav: { ...s.nav, navigator: { two: { columns: [300, 500], stack: {} }, side: {} } } }))
    render(<NavSidebar mode="navigator" />)
    resizeTo(1200)
    key($('[data-nav-section-grip="files"]'), 'ArrowLeft')
    const sizes = useNavStore.getState().nav.navigator
    expect(sizes.side).toMatchObject({ chats: 384, files: 416 })
    expect(sizes.two.columns).toEqual([300, 500])
  })

  it('Reset layout clears the Navigator sizes too', () => {
    useNavStore.setState(s => ({ nav: { ...s.nav, navigator: { two: { columns: [300, 500], stack: { files: 90 } }, side: { chats: 111 } } } }))
    useNavStore.getState().resetLayout('/repo')
    expect(useNavStore.getState().nav.navigator).toEqual({ two: { stack: {} }, side: {} })
  })
})

describe('drawn in the Navigator window', () => {
  it('sidebar and workspace action menus open in the Navigator document', () => {
    const other = document.implementation.createHTMLDocument('navigator')
    const container = other.createElement('div')
    other.body.appendChild(container)
    const otherRoot = createRoot(container)
    const context = { win: window, doc: other }
    act(() => otherRoot.render(
      <HostWindowContext.Provider value={context}><NavSidebar mode="navigator" /></HostWindowContext.Provider>,
    ))
    click($('[data-nav-sections-menu]', other))
    expect(other.querySelector('[role="menu"]')).not.toBeNull()
    expect(document.querySelector('[role="menu"]')).toBeNull()
    act(() => { other.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(other.querySelector('[role="menu"]')).toBeNull()
    const name = other.querySelector('[data-nav-workspace-id][aria-current="true"], [data-nav-workspaces-toggle][aria-expanded="false"]')!
    act(() => { name.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    expect(other.querySelector('[data-testid="workspace-actions"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="workspace-actions"]')).toBeNull()
    act(() => otherRoot.unmount())
  })
})

describe('focus after pop-out and dock-back returns to the item that had it', () => {
  it('Pop out from the button: the Navigator focuses Dock back', () => {
    render(<NavSidebar />)
    const popOut = $('[data-nav-pop-out]') as HTMLButtonElement
    popOut.focus()
    click(popOut)
    expect(useNavigatorStore.getState().focusAfterMove).toEqual({ selector: '[data-nav-dock-back]', in: 'navigator' })
    act(() => root.render(<NavSidebar mode="navigator" />))
    expect(document.activeElement).toBe($('[data-nav-dock-back]'))
    expect(useNavigatorStore.getState().focusAfterMove).toBeNull()
  })

  it('a focused item (the search field) is focused again in the other copy', () => {
    useNavigatorStore.setState({ focusAfterMove: { selector: '[data-nav-search]', in: 'docked' } })
    render(<NavSidebar />)
    expect(document.activeElement).toBe($('[data-nav-search]'))
  })

  it('a request for the Navigator is left alone by the docked sidebar', () => {
    useNavigatorStore.setState({ focusAfterMove: { selector: '[data-nav-search]', in: 'navigator' } })
    render(<NavSidebar />)
    expect(document.activeElement).not.toBe($('[data-nav-search]'))
    expect(useNavigatorStore.getState().focusAfterMove).not.toBeNull()
  })

  it('an item the other copy does not have is skipped without error', () => {
    useNavigatorStore.setState({ focusAfterMove: { selector: '[data-chat-row="gone"]', in: 'docked' } })
    render(<NavSidebar />)
    expect(useNavigatorStore.getState().focusAfterMove).toBeNull()
  })
})

describe('Conversations in the Navigator\'s layouts (Voice Chats in Nav REQ-002 c6)', () => {
  it('T-U-1A.1.11 side by side, the header has no caret and the list stays open even when saved collapsed; in two columns it collapses', () => {
    useChatsStore.setState({ chatsByRoot: { '/repo': [{ id: 'a', title: 'Chat a', createdAt: 1, updatedAt: 1, lastMessageAt: 1 }] }, loadedRoots: { '/repo': true } })
    render(<NavSidebar mode="navigator" />)
    resizeTo(760)
    expect($('[data-nav-layout]')!.getAttribute('data-nav-layout')).toBe('two')
    expect($('[data-nav-conversations-toggle]')).not.toBeNull()
    click($('[data-nav-conversations-toggle]'))
    expect($('[data-chat-row="a"]')).toBeNull()
    expect($('[data-nav-conversations-header]')).not.toBeNull()
    resizeTo(1200)
    expect($('[data-nav-layout]')!.getAttribute('data-nav-layout')).toBe('side')
    expect($('[data-nav-conversations-toggle]')).toBeNull()
    expect($('[data-nav-conversations-header] h2')!.textContent).toBe('Conversations')
    expect($('[data-chat-row="a"]')).not.toBeNull()
    // Back in one column the saved choice applies again.
    resizeTo(400)
    expect($('[data-nav-conversations-toggle]')!.getAttribute('aria-expanded')).toBe('false')
    expect($('[data-chat-row="a"]')).toBeNull()
  })
})

describe('New voice in the Navigator (Voice Chats in Nav REQ-008 c1)', () => {
  // Requirement: REQ-008. In the Navigator the new voice button shall follow the new chat button beside Search.
  it('T-U-1B.3.10 New voice follows New chat beside Search in wide and narrow layouts', () => {
    render(<NavSidebar mode="navigator" />)
    resizeTo(760)
    const row = $('[data-nav-search]')!.closest('label')!.parentElement!
    expect($('[data-nav-workspaces-toggle]')).not.toBeNull()
    expect(row.querySelector('[data-nav-workspaces-toggle]')).toBeNull()
    expect(row.querySelector('[data-nav-search]')).not.toBeNull()
    const order = [...row.querySelectorAll('[data-nav-new-chat], [data-nav-new-voice]')].map(el => el.hasAttribute('data-nav-new-voice') ? 'new-voice' : 'new-chat')
    expect(order).toEqual(['new-chat', 'new-voice'])
    // One column keeps the same order in the separate action row.
    resizeTo(400)
    const narrow = $('[data-nav-search]')!.closest('label')!.parentElement!
    expect(narrow.querySelector('[data-nav-search]')).not.toBeNull()
    expect([...narrow.querySelectorAll('[data-nav-new-chat], [data-nav-new-voice]')].map(el => el.hasAttribute('data-nav-new-voice') ? 'new-voice' : 'new-chat')).toEqual(['new-chat', 'new-voice'])
  })
})
