import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.hoisted(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: vi.fn(() => null),
  })
})

const portalMocks = vi.hoisted(() => ({
  register: vi.fn(),
  unregister: vi.fn(),
  registerController: vi.fn(),
  unregisterController: vi.fn(),
}))

vi.mock('../lib/portalRegistry', () => ({ portalRegistry: portalMocks }))
vi.mock('../ui/Tooltip', () => ({ Tooltip: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('./UrlSuggestions', () => ({ UrlSuggestions: () => null }))
vi.mock('./StartPage', () => ({ StartPage: () => <div>Start page</div> }))
vi.mock('./BrowserPasswordManagerPage', () => ({
  BrowserPasswordManagerPage: () => <div>Password manager page</div>,
}))
vi.mock('./BrowserBookmarksSidebar', () => ({ BrowserBookmarksSidebar: () => null }))

import { markRestoredTab } from '../lib/browser/restoredTab'
import * as agentCursor from '../lib/browser/agentCursor'
import BrowserPanel, { BROWSER_OCCLUDER_SELECTOR, browserNativeZoomFactor, browserViewportScale } from './BrowserPanel'
import { Modal } from '../ui/Modal'
import { usePanelReloads } from './panelReload'
import { useAppStore } from '../stores/appStore'
import { useBrowserStore } from '../stores/browserStore'
import { useSettingsStore } from '../stores/settingsStore'
import type { BrowserViewEvent, BrowserViewState } from '../../shared/electron-api'
import type { BrowserJar, BrowserTab, Interrupt } from '../../shared/types'
import { emitBrowserContentChanged } from '../lib/browser/agentCursor'
import { BROWSER_PARTITION, partitionFor } from '../../shared/browserPartition'
import { createCanvasStore } from '../stores/canvasStore'
import { browserLivePagesSnapshot, useBrowserLivePageStore } from '../stores/browserLivePageStore'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { PanelChromeProvider } from './panelChrome'
import { getOrCreateWorkspaceDockStore, releaseWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { BROWSER_PASSWORD_MANAGER_URL } from '../lib/browser/internalPages'

import { QuestionSlideoutHost } from '../questionSlideout/QuestionSlideout'
import { useAnswerSessions } from '../interrupts/answerSessions'
import { useInterruptStore, panelNeedsInput } from '../interrupts/interruptStore'

const initialAppState = useAppStore.getState()
const initialBrowserState = useBrowserStore.getState()
const initialSettingsState = useSettingsStore.getState()

const updatePanelTitle = vi.fn()
const updateBrowserActiveTabUrl = vi.fn()
const updatePanelTabs = vi.fn()
const recordVisit = vi.fn()
const unsubscribeShortcut = vi.fn()
const onBrowserShortcut = vi.fn(() => unsubscribeShortcut)
const browserSetProxy = vi.fn<(partition: string, proxyUrl: string) => Promise<void>>(async () => undefined)
const browserControl = vi.fn(async () => ({ ok: true }))
const browserCredentialSuggestions = vi.fn(async () => ({
  suggestions: [{ id: 'credential-1', username: 'person@example.com', origin: 'https://initial.example' }],
}))
const browserCredentialFill = vi.fn(async () => ({ ok: true }))
const browserViewCreate = vi.fn()
const browserViewCommand = vi.fn()
const browserViewDestroy = vi.fn(async () => undefined)
const browserViewSetBounds = vi.fn()
const panelHumanWrite = vi.fn()
const panelTakeOver = vi.fn(async () => ({ ok: true }))

let browserViewEventCallback: ((event: BrowserViewEvent) => void) | null = null
let nextWebContentsId = 41
let nativeState: BrowserViewState
let host: HTMLDivElement
let root: Root
let canvasStore: ReturnType<typeof createCanvasStore> | null = null

function mount(options?: {
  tabs?: BrowserTab[]
  activeTabId?: string
  panelId?: string
  browserJar?: BrowserJar
  creatorActorId?: string
  focusedNodeId?: string
}): void {
  const tabs = options?.tabs ?? [{ id: 'tab-1', url: 'https://initial.example', title: 'Initial' }]
  canvasStore = options?.focusedNodeId ? createCanvasStore() : null
  canvasStore?.setState({ selection: [options!.focusedNodeId!], selectionActive: true })
  const panel = (
    <BrowserPanel
      panelId={options?.panelId ?? 'browser-1'}
      workspaceId="ws-1"
      nodeId="node-1"
      tabs={tabs}
      activeTabId={options?.activeTabId ?? tabs[0].id}
      browserJar={options?.browserJar}
      creatorActorId={options?.creatorActorId ?? 'human:test'}
    />
  )
  act(() => {
    root.render(canvasStore ? <CanvasStoreProvider store={canvasStore}>{panel}</CanvasStoreProvider> : panel)
  })
}

async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
}

/** Flush until `browserViewCommand` stops receiving calls, so a case that counts
 *  the calls ONE step causes is not also counting the tail of the step before
 *  it.
 *
 *  Each pass spans microtasks, a macrotask AND an animation frame, because the
 *  three things that can arrive late all use different queues: `capturePreview`
 *  re-queues itself through a microtask when a request lands mid-flight, and the
 *  view-creation effect defers its initial `loadURL` into a
 *  `requestAnimationFrame`. Draining only microtasks let that `loadURL` land
 *  inside a later step's counted window — intermittently, since jsdom's frame is
 *  a real ~16ms timer and the steps before it are much faster than that. */
async function settleCommands(): Promise<void> {
  let seen = -1
  for (let pass = 0; pass < 20 && seen !== browserViewCommand.mock.calls.length; pass += 1) {
    seen = browserViewCommand.mock.calls.length
    await act(async () => { await Promise.resolve() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    await act(async () => { await new Promise((resolve) => requestAnimationFrame(() => resolve(null))) })
  }
}

function emit(type: BrowserViewEvent['type'], fields: Partial<BrowserViewEvent> = {}): void {
  if (fields.url) nativeState.url = fields.url
  if (fields.title) nativeState.title = fields.title
  if (type === 'did-start-loading') nativeState.loading = true
  if (type === 'did-stop-loading' || type === 'did-fail-load') nativeState.loading = false
  act(() => browserViewEventCallback?.({
    panelId: 'browser-1',
    webContentsId: nativeState.webContentsId,
    type,
    ...fields,
  }))
}

function placeholder(): HTMLElement {
  const element = host.querySelector<HTMLElement>('[data-browser-native-view]')
  if (!element) throw new Error('native browser placeholder not mounted')
  return element
}

beforeEach(() => {
  vi.clearAllMocks()
  panelTakeOver.mockReset().mockResolvedValue({ ok: true })
  useInterruptStore.setState({ pending: [], resolvedIds: [] })
  nextWebContentsId = 41
  nativeState = {
    webContentsId: nextWebContentsId,
    url: 'about:blank',
    title: '',
    loading: false,
    canGoBack: true,
    canGoForward: false,
  }
  browserViewCreate.mockImplementation(async () => {
    nativeState = { ...nativeState, webContentsId: nextWebContentsId++ }
    return { ...nativeState }
  })
  browserViewCommand.mockImplementation(async (_panelId, _webContentsId, command) => {
    if (command.op === 'getState') return { ...nativeState }
    if (command.op === 'loadURL') nativeState.url = command.url
    return command.op === 'capturePage' ? null : undefined
  })

  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAppStore.setState({ updatePanelTitle, updateBrowserActiveTabUrl, updatePanelTabs })
  useBrowserStore.setState({
    bookmarks: [], recordVisit, toggleBookmark: vi.fn(), querySuggestions: vi.fn(() => []),
  })
  useSettingsStore.setState({
    browserHomepage: 'https://home.example',
    browserSearchEngine: 'google',
    browserProxyUrl: '',
    browserNewTabBehavior: 'startPage',
    setSetting: vi.fn(),
  })
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    interruptRespond: vi.fn(async () => undefined),
    onBrowserShortcut,
    onBrowserViewEvent: (callback: (event: BrowserViewEvent) => void) => {
      browserViewEventCallback = callback
      return vi.fn()
    },
    browserViewCreate,
    browserViewCommand,
    browserViewDestroy,
    browserViewSetBounds,
    panelHumanWrite,
    panelTakeOver,
    browserSetProxy,
    browserControl,
    browserCredentialSuggestions,
    browserCredentialFill,
    browserCredentialProfiles: vi.fn(async () => ({
      directImportSupported: false, secureStorageAvailable: true, profiles: [], importedCount: 0,
    })),
    browserCredentialList: vi.fn(async () => []),
    webviewScreenshot: vi.fn(async () => null),
    browserClearData: vi.fn(async () => undefined),
    showContextMenu: vi.fn(async () => null),
  }
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  useAppStore.setState(initialAppState, true)
  useBrowserStore.setState(initialBrowserState, true)
  useSettingsStore.setState(initialSettingsState, true)
})

describe('BrowserPanel component', () => {
  function agentOwned() {
    useAppStore.setState({ workspaces: [{ id: 'ws-1', panels: { 'browser-1': { id: 'browser-1', type: 'browser', owner: 'agent:test' } } }] as any })
  }

  it.each([
    ['a page', 'https://initial.example'],
    ['the start page', 'cooperate://newtab'],
  ])('the address is left-aligned on %s', async (_label, url) => {
    mount({ tabs: [{ id: 'tab-1', url, title: '' }] })
    await settleCommands()
    const input = host.querySelector('[data-browser-address] input')!
    expect(input.classList.contains('text-left')).toBe(true)
    expect(input.classList.contains('text-center')).toBe(false)
  })

  it('offers its Reload outside the panel, taking over as its button does; none on the start page', async () => {
    agentOwned(); mount(); await settleCommands()
    await act(async () => { await usePanelReloads.getState().reloads['browser-1']!() })
    expect(panelTakeOver).toHaveBeenCalledWith({ workspaceId: 'ws-1', panelId: 'browser-1' })
    act(() => root.unmount()); root = createRoot(host)
    mount({ tabs: [{ id: 'tab-1', url: 'cooperate://newtab', title: '' }] })
    await settleCommands()
    expect(usePanelReloads.getState().reloads['browser-1']).toBeNull()
  })

  it('inspection and address draft key presses do not request takeover', async () => {
    agentOwned(); mount(); await settleCommands()
    const input = host.querySelector('input')!
    act(() => {
      input.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true }))
      host.querySelector('[aria-label="Browser settings"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flush()
    expect(panelTakeOver).not.toHaveBeenCalled()
    expect(panelHumanWrite).not.toHaveBeenCalled()
  })

  it('awaits takeover before reloading and does not reload if transfer fails', async () => {
    agentOwned(); mount(); await settleCommands()
    browserViewCommand.mockClear()
    let resolve!: (value: { ok: boolean }) => void
    panelTakeOver.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    act(() => host.querySelector('[aria-label="Reload"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(panelTakeOver).toHaveBeenCalledWith({ workspaceId: 'ws-1', panelId: 'browser-1' })
    expect(browserViewCommand.mock.calls.some(call => call[2].op === 'reload')).toBe(false)
    await act(async () => resolve({ ok: false }))
    expect(browserViewCommand.mock.calls.some(call => call[2].op === 'reload')).toBe(false)
    expect(host.textContent).toContain('Could not take control')
    act(() => host.querySelector('[aria-label="Reload"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await flush()
    expect(browserViewCommand.mock.calls.some(call => call[2].op === 'reload')).toBe(true)
  })

  it.each(['Reload', 'Back'])('human %s transfers before changing shared browser context', async label => {
    agentOwned()
    mount()
    await settleCommands()
    emit('did-navigate', { webContentsId: 41, url: 'https://initial.example', state: { ...nativeState, webContentsId: 41, canGoBack: true } })
    await act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click())
    expect(panelTakeOver).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws-1', panelId: 'browser-1' })
    expect(panelHumanWrite).toHaveBeenCalledWith('ws-1', 'browser-1', 'navigate')
  })

  it('browser shortcuts distinguish focus from navigation', async () => {
    agentOwned(); mount(); await settleCommands()
    const panel = host.firstElementChild!
    await act(async () => panel.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'l', code: 'KeyL', metaKey: true })))
    expect(panelTakeOver).not.toHaveBeenCalled()
    await act(async () => panel.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'r', code: 'KeyR', metaKey: true, shiftKey: true })))
    expect(panelTakeOver).toHaveBeenCalledTimes(1)
    expect(browserViewCommand).toHaveBeenCalledWith('browser-1', expect.any(Number), { op: 'reloadIgnoringCache' })
  })

  it('finds text, ignores stale results, navigates matches and clears on close', async () => {
    mount(); await settleCommands()
    const panel = host.firstElementChild!
    act(() => panel.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, code: 'KeyF', metaKey: true })))
    const input = host.querySelector<HTMLInputElement>('[data-browser-find] input')!
    expect(input).toBeTruthy()
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'needle')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const search = browserViewCommand.mock.calls.filter(call => call[2].op === 'findInPage').at(-1)![2]
    expect(search).toMatchObject({ text: 'needle', forward: true, findNext: true })
    emit('found-in-page', { findResult: { token: search.token - 1, matches: 8, activeMatchOrdinal: 1 } })
    expect(host.querySelector('[data-browser-find]')!.textContent).not.toContain('8')
    emit('found-in-page', { findResult: { token: search.token, matches: 3, activeMatchOrdinal: 1 } })
    expect(host.querySelector('[data-browser-find]')!.textContent).toContain('1 / 3')
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', shiftKey: true })))
    expect(browserViewCommand.mock.calls.at(-1)![2]).toMatchObject({ op: 'findInPage', forward: false, findNext: false })
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
    expect(host.querySelector('[data-browser-find]')).toBeNull()
    expect(browserViewCommand.mock.calls.some(call => call[2].op === 'stopFindInPage')).toBe(true)
  })

  it('resets find on page navigation', async () => {
    mount(); await settleCommands()
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Find in page"]')!.click())
    expect(host.querySelector('[data-browser-find]')).toBeTruthy()
    emit('did-navigate', { url: 'https://other.example' })
    expect(host.querySelector('[data-browser-find]')).toBeNull()
  })

  it('switching browser session awaits takeover', async () => {
    agentOwned()
    const updatePanelJar = vi.fn()
    useAppStore.setState({ updatePanelJar })
    mount({ browserJar: 'research' }); await settleCommands()
    panelTakeOver.mockResolvedValueOnce({ ok: false })
    await act(async () => host.querySelector<HTMLButtonElement>('[data-browser-jar]')!.click())
    expect(panelTakeOver).toHaveBeenCalledTimes(1)
    expect(updatePanelJar).not.toHaveBeenCalled()
  })

  it('agent controller navigation never requests human takeover', async () => {
    agentOwned(); mount(); await settleCommands()
    const controller = portalMocks.registerController.mock.calls.at(-1)![1]
    await act(async () => { controller.navigate('https://agent.example') })
    expect(panelTakeOver).not.toHaveBeenCalled()
    expect(panelHumanWrite).not.toHaveBeenCalled()
  })

  it('shows guest takeover failure without replacing the live page', async () => {
    mount(); await settleCommands()
    emit('human-write-error', { errorDescription: 'Could not take control of this browser panel.' })
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not take control')
    expect(placeholder()).not.toBeNull()
  })

  it('checks authoritative ownership even when the renderer owner projection is missing', async () => {
    mount(); await settleCommands()
    panelTakeOver.mockResolvedValueOnce({ ok: false })
    browserViewCommand.mockClear()
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Reload"]')!.click())
    expect(panelTakeOver).toHaveBeenCalledTimes(1)
    expect(browserViewCommand.mock.calls.some(call => call[2].op === 'reload')).toBe(false)
  })

  it('hides the native browser while Settings covers it and restores it on close', async () => {
    mount()
    await act(async () => { await Promise.resolve() })
    vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue({
      x: 20, y: 20, left: 20, top: 20, right: 620, bottom: 420,
      width: 600, height: 400, toJSON: () => ({}),
    })
    act(() => window.dispatchEvent(new Event('resize')))
    await settleCommands()
    expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: true }))

    const overlayHost = document.createElement('div')
    document.body.appendChild(overlayHost)
    const overlayRoot = createRoot(overlayHost)
    try {
      act(() => overlayRoot.render(<Modal title="Settings" onClose={() => {}}>Settings content</Modal>))
      const backdrop = document.querySelector<HTMLElement>('.modal-backdrop-in')!
      vi.spyOn(backdrop, 'getBoundingClientRect').mockReturnValue({
        x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 800,
        width: 1000, height: 800, toJSON: () => ({}),
      })
      act(() => window.dispatchEvent(new Event('resize')))
      await settleCommands()
      expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: false }))
    } finally {
      act(() => overlayRoot.unmount())
      overlayHost.remove()
    }
    await settleCommands()
    expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: true }))
  })

  it('hides the native browser under an overlapping menu', async () => {
    mount()
    await act(async () => { await Promise.resolve() })
    vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue({
      x: 20, y: 20, left: 20, top: 20, right: 620, bottom: 420,
      width: 600, height: 400, toJSON: () => ({}),
    })
    act(() => window.dispatchEvent(new Event('resize')))
    await settleCommands()
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    vi.spyOn(menu, 'getBoundingClientRect').mockReturnValue({
      x: 500, y: 100, left: 500, top: 100, right: 700, bottom: 300,
      width: 200, height: 200, toJSON: () => ({}),
    })
    try {
      act(() => document.body.appendChild(menu))
      await settleCommands()
      expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: false }))
    } finally {
      menu.remove()
    }
  })

  it('keeps the native browser visible when a menu does not overlap it', async () => {
    mount()
    await act(async () => { await Promise.resolve() })
    vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue({
      x: 20, y: 20, left: 20, top: 20, right: 620, bottom: 420,
      width: 600, height: 400, toJSON: () => ({}),
    })
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    vi.spyOn(menu, 'getBoundingClientRect').mockReturnValue({
      x: 700, y: 100, left: 700, top: 100, right: 900, bottom: 300,
      width: 200, height: 200, toJSON: () => ({}),
    })
    try {
      act(() => document.body.appendChild(menu))
      act(() => window.dispatchEvent(new Event('resize')))
      await settleCommands()
      expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: true }))
    } finally {
      menu.remove()
    }
  })

  it('keeps existing dialog occlusion working', async () => {
    mount()
    await act(async () => { await Promise.resolve() })
    vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue({
      x: 20, y: 20, left: 20, top: 20, right: 620, bottom: 420,
      width: 600, height: 400, toJSON: () => ({}),
    })
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
      x: 500, y: 100, left: 500, top: 100, right: 700, bottom: 300,
      width: 200, height: 200, toJSON: () => ({}),
    })
    try {
      act(() => document.body.appendChild(dialog))
      await settleCommands()
      expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: false }))
    } finally {
      dialog.remove()
    }
  })

  it('restores the native browser when an overlapping menu moves away', async () => {
    mount()
    await act(async () => { await Promise.resolve() })
    vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue({
      x: 20, y: 20, left: 20, top: 20, right: 620, bottom: 420,
      width: 600, height: 400, toJSON: () => ({}),
    })
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    const menuRect = vi.spyOn(menu, 'getBoundingClientRect').mockReturnValue({
      x: 500, y: 100, left: 500, top: 100, right: 700, bottom: 300,
      width: 200, height: 200, toJSON: () => ({}),
    })
    try {
      act(() => document.body.appendChild(menu))
      await settleCommands()
      expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: false }))

      menuRect.mockReturnValue({
        x: 700, y: 100, left: 700, top: 100, right: 900, bottom: 300,
        width: 200, height: 200, toJSON: () => ({}),
      })
      act(() => { menu.style.left = '700px' })
      await settleCommands()
      expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: true }))
    } finally {
      menu.remove()
    }
  })

  it('AUX-2.6.07 keeps an agent-opened panel live without stealing focus from its driving terminal', async () => {
    mount({ creatorActorId: 'agent:codex:driver', focusedNodeId: 'terminal-node' })
    await act(async () => { await Promise.resolve() })
    vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue({
      x: 20, y: 20, left: 20, top: 20, right: 620, bottom: 420,
      width: 600, height: 400, toJSON: () => ({}),
    })

    act(() => window.dispatchEvent(new Event('resize')))
    await settleCommands()

    expect(browserViewSetBounds).toHaveBeenLastCalledWith(
      'browser-1', 41, expect.objectContaining({ visible: true }),
    )
    expect(canvasStore?.getState().selection).toStrictEqual(['terminal-node'])
    expect(canvasStore?.getState().selectionActive).toBe(true)
  })

  describe('focus handed to a page that loads after its panel was focused', () => {
    const focusCommands = (): number => browserViewCommand.mock.calls.filter(call => call[2].op === 'focus').length

    it('keeps the chat composer focused when a background browser opens its start page', async () => {
      const composer = document.createElement('textarea')
      document.body.appendChild(composer)
      try {
        composer.focus()
        mount({ focusedNodeId: 'terminal-node', tabs: [{ id: 'tab-1', url: 'cooperate://newtab', title: '' }] })
        await settleCommands()
        expect(document.activeElement).toBe(composer)
      } finally {
        composer.remove()
      }
    })

    it('focuses the page when it becomes ready while its panel is focused', async () => {
      mount({ focusedNodeId: 'node-1' }); await settleCommands()
      const before = focusCommands()
      emit('dom-ready')
      expect(focusCommands()).toBe(before + 1)
    })

    it('leaves focus alone when another panel is focused', async () => {
      mount({ focusedNodeId: 'terminal-node' }); await settleCommands()
      const before = focusCommands()
      emit('dom-ready')
      expect(focusCommands()).toBe(before)
    })

    it('leaves focus alone when the URL bar has it', async () => {
      mount({ focusedNodeId: 'node-1' }); await settleCommands()
      const urlInput = host.querySelector<HTMLInputElement>('input[placeholder="Enter a URL"]')!
      act(() => urlInput.focus())
      expect(document.activeElement).toBe(urlInput)
      const before = focusCommands()
      emit('dom-ready')
      expect(focusCommands()).toBe(before)
      expect(document.activeElement).toBe(urlInput)
    })
  })

  it('T-I-009 publishes {live, rect} for a canvas browser and updates it when sync() changes visibility', async () => {
    canvasStore = createCanvasStore()
    canvasStore.setState({ zoomLevel: 2, selection: ['node-1'], selectionActive: true,
      nodes: { 'node-1': { id: 'node-1', origin: { x: 100, y: 50 }, size: { width: 400, height: 300 }, zOrder: 0, creationIndex: 0, dockLayout: null } } } as never)
    act(() => root.render(<CanvasStoreProvider store={canvasStore!}><div data-node-id="node-1">
      <BrowserPanel panelId="browser-1" workspaceId="ws-1" nodeId="node-1" tabs={[{ id: 'tab-1', url: 'https://initial.example', title: 'Initial' }]} activeTabId="tab-1" creatorActorId="human:test" />
    </div></CanvasStoreProvider>))
    await act(async () => { await Promise.resolve() })
    vi.spyOn(host.querySelector<HTMLElement>('[data-node-id="node-1"]')!, 'getBoundingClientRect').mockReturnValue({
      x: 10, y: 10, left: 10, top: 10, right: 810, bottom: 610, width: 800, height: 600, toJSON: () => ({}),
    })
    vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue({
      x: 20, y: 90, left: 20, top: 90, right: 620, bottom: 490, width: 600, height: 400, toJSON: () => ({}),
    })
    act(() => window.dispatchEvent(new Event('resize')))
    await settleCommands()
    expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: true }))
    // Screen offsets within the window ÷ zoom 2, placed on the window's world origin.
    const live = { panelId: 'browser-1', nodeId: 'node-1', live: true, rect: { origin: { x: 105, y: 90 }, size: { width: 300, height: 200 } } }
    expect(browserLivePagesSnapshot()).toStrictEqual([live])
    expect(useBrowserLivePageStore.getState().pages['browser-1']).toMatchObject({ canvas: canvasStore, offset: { origin: { x: 5, y: 40 } } })
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    vi.spyOn(menu, 'getBoundingClientRect').mockReturnValue({ x: 500, y: 100, left: 500, top: 100, right: 700, bottom: 300, width: 200, height: 200, toJSON: () => ({}) })
    try {
      act(() => document.body.appendChild(menu))
      await settleCommands()
      expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: false }))
      expect(browserLivePagesSnapshot()).toStrictEqual([{ ...live, live: false }])
    } finally {
      menu.remove()
    }
    await settleCommands()
    expect(browserLivePagesSnapshot()).toStrictEqual([live])
    act(() => root.unmount())
    root = createRoot(host)
    expect(browserLivePagesSnapshot()).toStrictEqual([])
  })

  it('uses a main-owned native browser surface and keeps viewport scale math', async () => {
    mount()
    await act(async () => { await Promise.resolve() })

    expect(browserViewCreate).toHaveBeenCalledWith({ panelId: 'browser-1', partition: 'persist:browser-shared', workspaceId: 'ws-1', jar: 'authenticated' })
    expect(placeholder().dataset.browserSrc).toBe('https://initial.example')
    expect(browserViewportScale(
      { preset: 'desktop', width: 1280, height: 800 },
      { width: 800, height: 500 },
    )).toBe(0.625)
    expect(browserNativeZoomFactor(0.9, 0.625, 0.8)).toBeCloseTo(0.45)
  })

  it('does not poll native layout while the browser is idle', async () => {
    let nextFrameId = 1
    const frames = new Map<number, FrameRequestCallback>()
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = nextFrameId++
      frames.set(id, callback)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
    mount()
    await act(async () => { await Promise.resolve() })

    for (let pass = 0; pass < 5 && frames.size > 0; pass += 1) {
      const batch = [...frames.values()]
      frames.clear()
      act(() => batch.forEach((callback) => callback(performance.now())))
      await act(async () => { await Promise.resolve() })
    }

    expect(frames.size).toBe(0)
  })

  it('captures a preview only when renderer chrome must cover the native view', async () => {
    browserViewCommand.mockImplementation(async (_panelId, _webContentsId, command) => {
      if (command.op === 'getState') return { ...nativeState }
      if (command.op === 'loadURL') nativeState.url = command.url
      return command.op === 'capturePage' ? 'data:image/jpeg;base64,preview' : undefined
    })
    mount()
    await act(async () => { await Promise.resolve() })
    vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue({ x: 20, y: 20, left: 20, top: 20, right: 620, bottom: 420, width: 600, height: 400, toJSON: () => ({}) })
    act(() => window.dispatchEvent(new Event('resize')))
    await settleCommands()
    browserViewCommand.mockClear()
    emit('did-stop-loading')
    await act(async () => { await Promise.resolve() })
    expect(browserViewCommand).not.toHaveBeenCalledWith(
      'browser-1',
      41,
      { op: 'capturePage' },
    )

    const popup = document.createElement('div')
    popup.setAttribute('data-browser-occluder', '')
    vi.spyOn(popup, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 500, width: 500, height: 500, toJSON: () => ({}) })
    act(() => host.appendChild(popup))
    await settleCommands()
    expect(browserViewCommand).toHaveBeenCalledWith('browser-1', 41, { op: 'capturePage' })

    await settleCommands()
    browserViewCommand.mockClear()
    act(() => emitBrowserContentChanged('browser-1'))
    await settleCommands()
    // The owner popup keeps the captured frame frozen until it closes.
    expect(browserViewCommand).not.toHaveBeenCalled()
    act(() => popup.remove())
    await settleCommands()
    expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: true }))
  })

  it('hides the native browser only while a rail tooltip overlaps it', async () => {
    mount()
    await settleCommands()
    vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue({ left: 20, top: 20, right: 620, bottom: 420, width: 600, height: 400 } as DOMRect)
    act(() => window.dispatchEvent(new Event('resize')))
    await settleCommands()
    const lastVisibility = () => browserViewSetBounds.mock.calls.at(-1)?.[2].visible
    expect(lastVisibility()).toBe(true)

    const tooltip = document.createElement('div')
    tooltip.setAttribute('role', 'tooltip')
    tooltip.dataset.browserOccluder = ''
    let left = 630
    vi.spyOn(tooltip, 'getBoundingClientRect').mockImplementation(() => ({ left, top: 40, right: left + 140, bottom: 64, width: 140, height: 24 }) as DOMRect)
    try {
      act(() => document.body.appendChild(tooltip))
      await settleCommands()
      expect(lastVisibility()).toBe(true)

      left = 580
      act(() => { tooltip.style.left = '580px' })
      await settleCommands()
      expect(lastVisibility()).toBe(false)
    } finally {
      act(() => tooltip.remove())
    }
    await settleCommands()
    expect(lastVisibility()).toBe(true)
  })

  it('hides the native view when its clipping boundary covers the page and restores it when widened', async () => {
    host.style.overflowX = 'hidden'
    let right = 700
    vi.spyOn(host, 'getBoundingClientRect').mockImplementation(() => ({ left: 0, top: 0, right, bottom: 500, width: right, height: 500 }) as DOMRect)
    mount()
    await settleCommands()
    vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue({ left: 20, top: 20, right: 620, bottom: 420, width: 600, height: 400 } as DOMRect)
    act(() => window.dispatchEvent(new Event('resize')))
    await settleCommands()
    expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: true }))
    right = 400
    act(() => window.dispatchEvent(new Event('resize')))
    await settleCommands()
    expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: false }))
    browserViewCommand.mockClear()
    emit('did-start-loading')
    emit('did-stop-loading')
    await settleCommands()
    expect(browserViewCommand).toHaveBeenCalledWith('browser-1', 41, { op: 'capturePage' })
    right = 700
    act(() => window.dispatchEvent(new Event('resize')))
    await settleCommands()
    expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: true }))
  })

  // Canvas zoom leaves nested frames a rounding error apart: 0.00006 px kept a
  // loaded page hidden for good. Page: x 20-620, y 20-420.
  const edgeRect = (left: number, top: number, right: number, bottom: number): DOMRect =>
    ({ x: left, y: top, left, top, right, bottom, width: right - left, height: bottom - top, toJSON: () => ({}) })
  async function mountPageAt(rect: DOMRect): Promise<void> {
    mount()
    await settleCommands()
    vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue(rect)
    act(() => window.dispatchEvent(new Event('resize')))
    await settleCommands()
  }
  const lastVisible = () => browserViewSetBounds.mock.calls.at(-1)?.[2].visible

  it.each([
    ['left', edgeRect(20.0001, 0, 700, 500)],
    ['top', edgeRect(0, 20.0001, 700, 500)],
    ['right', edgeRect(0, 0, 619.9999, 500)],
    ['bottom', edgeRect(0, 0, 700, 419.9999)],
  ])('keeps the native view when its clip is a rounding error inside the page at the %s', async (_edge, clip) => {
    host.style.overflowX = 'hidden'
    host.style.overflowY = 'hidden'
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(clip)
    await mountPageAt(edgeRect(20, 20, 620, 420))
    expect(lastVisible()).toBe(true)
  })

  it.each([
    ['left', edgeRect(22, 0, 700, 500)],
    ['top', edgeRect(0, 22, 700, 500)],
    ['right', edgeRect(0, 0, 618, 500)],
    ['bottom', edgeRect(0, 0, 700, 418)],
  ])('hides the native view when its clip cuts the page off at the %s', async (_edge, clip) => {
    host.style.overflowX = 'hidden'
    host.style.overflowY = 'hidden'
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(clip)
    await mountPageAt(edgeRect(20, 20, 620, 420))
    expect(lastVisible()).toBe(false)
  })

  it.each([
    ['a rounding error', 0.0001, true],
    ['two pixels', 2, false],
  ])('with the page past the window edge by %s (%s), native view visible is %s', async (_label, by, visible) => {
    await mountPageAt(edgeRect(-by, -by, window.innerWidth + by, window.innerHeight + by))
    expect(lastVisible()).toBe(visible)
  })

  it.each([
    ['a rounding error', 619.9999, true],
    ['two pixels', 618, false],
  ])('with a toolbar overlapping the page by %s (%s), native view visible is %s', async (_label, left, visible) => {
    const toolbar = document.createElement('div')
    toolbar.dataset.toolbarCard = ''
    vi.spyOn(toolbar, 'getBoundingClientRect').mockReturnValue(edgeRect(left, 20, 800, 60))
    document.body.append(toolbar)
    try {
      await mountPageAt(edgeRect(20, 20, 620, 420))
      expect(lastVisible()).toBe(visible)
    } finally {
      toolbar.remove()
    }
  })

  it.each([
    ['a rounding error', 619.9999, true],
    ['two pixels', 618, false],
  ])('with a window above overlapping the page by %s (%s), native view visible is %s', async (_label, left, visible) => {
    host.dataset.nodeId = 'browser-node'
    host.style.zIndex = '10'
    const neighbor = document.createElement('div')
    neighbor.dataset.nodeId = 'neighbor'
    neighbor.style.zIndex = '11'
    vi.spyOn(neighbor, 'getBoundingClientRect').mockReturnValue(edgeRect(left, 20, 900, 420))
    document.body.append(neighbor)
    try {
      await mountPageAt(edgeRect(20, 20, 620, 420))
      expect(lastVisible()).toBe(visible)
    } finally {
      neighbor.remove()
    }
  })

  // An unfocused canvas browser shows a still picture; with none, its panel is blank.
  const clickHint = () => host.querySelector('[data-browser-click-hint]')
  async function afterHintDelay(): Promise<void> {
    await settleCommands()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)) })
  }
  const withStillPicture = () => browserViewCommand.mockImplementation(async (_panelId, _webContentsId, command) => {
    if (command.op === 'getState') return { ...nativeState }
    return command.op === 'capturePage' ? 'data:image/jpeg;base64,still' : undefined
  })

  it('a blank unfocused canvas browser says to click, and stops once focused', async () => {
    mount({ focusedNodeId: 'another-node' })
    await afterHintDelay()
    expect(clickHint()?.textContent).toBe('Click to show this page')
    act(() => canvasStore!.setState({ selection: ['node-1'], selectionActive: true }))
    await settleCommands()
    expect(clickHint()).toBeNull()
  })

  it('an unfocused canvas browser with a still picture does not say to click', async () => {
    withStillPicture()
    mount({ focusedNodeId: 'another-node' })
    await afterHintDelay()
    expect(placeholder().querySelector('img')).not.toBeNull()
    expect(clickHint()).toBeNull()
  })

  it.each([
    ['focused', { focusedNodeId: 'node-1' }],
    ['not on a canvas', {}],
    ['opened by an agent', { focusedNodeId: 'another-node', creatorActorId: 'agent:test' }],
    ['on the start page', { focusedNodeId: 'another-node', tabs: [{ id: 'tab-1', url: 'cooperate://newtab', title: '' }] }],
  ])('a blank browser that is %s does not say to click', async (_label, options) => {
    mount(options)
    await afterHintDelay()
    expect(clickHint()).toBeNull()
  })

  it('a failed page shows its error, not the click hint', async () => {
    mount({ focusedNodeId: 'another-node' })
    await settleCommands()
    emit('did-fail-load', { errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED', isMainFrame: true })
    await afterHintDelay()
    expect(host.textContent).toContain('ERR_NAME_NOT_RESOLVED')
    expect(clickHint()).toBeNull()
  })

  const notFullyVisible = () => host.querySelector<HTMLElement>('[data-browser-not-fully-visible]')
  async function focusedPageAt(rect: DOMRect, focusedNodeId = 'node-1'): Promise<(next: DOMRect) => Promise<void>> {
    mount({ focusedNodeId })
    await settleCommands()
    const spy = vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue(rect)
    const move = async (next: DOMRect) => {
      spy.mockReturnValue(next)
      act(() => window.dispatchEvent(new Event('resize')))
      await settleCommands()
    }
    await move(rect)
    return move
  }

  it('a focused browser partly off screen says it must be fully visible, until it is', async () => {
    const move = await focusedPageAt(edgeRect(-200, 20, 400, 420))
    expect(notFullyVisible()?.textContent).toBe('This browser must be fully visible before you can interact with it.')
    await move(edgeRect(20, 20, 620, 420))
    expect(notFullyVisible()).toBeNull()
  })

  it('a focused browser cut off by its surroundings says so inside the part still showing', async () => {
    host.style.overflowX = 'hidden'
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(edgeRect(220, 0, 900, 500))
    await focusedPageAt(edgeRect(20, 20, 620, 420))
    // Page x 20-620, showing from 220: the message starts a third of the way in.
    expect(notFullyVisible()?.style.left).toMatch(/^33\.33/)
    expect(notFullyVisible()?.style.width).toMatch(/^66\.66/)
  })

  it('a focused browser under a toolbar says it must be fully visible', async () => {
    const toolbar = document.createElement('div')
    toolbar.dataset.toolbarCard = ''
    vi.spyOn(toolbar, 'getBoundingClientRect').mockReturnValue(edgeRect(100, 380, 500, 440))
    document.body.append(toolbar)
    try {
      await focusedPageAt(edgeRect(20, 20, 620, 420))
      expect(notFullyVisible()).not.toBeNull()
    } finally {
      toolbar.remove()
    }
  })

  it('a focused browser under a menu or dialog does not say it must be fully visible', async () => {
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    vi.spyOn(menu, 'getBoundingClientRect').mockReturnValue(edgeRect(100, 100, 300, 300))
    document.body.append(menu)
    try {
      await focusedPageAt(edgeRect(20, 20, 620, 420))
      expect(lastVisible()).toBe(false)
      expect(notFullyVisible()).toBeNull()
    } finally {
      menu.remove()
    }
  })

  it.each([
    ['unfocused and partly off screen', edgeRect(-200, 20, 400, 420), 'another-node'],
    ['focused and off screen by a rounding error', edgeRect(-0.0001, 20, 600, 420), 'node-1'],
    ['focused and wholly off screen', edgeRect(-900, 20, -300, 420), 'node-1'],
  ])('a browser %s does not say it must be fully visible', async (_label, rect, focusedNodeId) => {
    await focusedPageAt(rect, focusedNodeId)
    expect(notFullyVisible()).toBeNull()
  })

  it('a focused browser partly off screen with a failed page shows only its error', async () => {
    await focusedPageAt(edgeRect(-200, 20, 400, 420))
    emit('did-fail-load', { errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED', isMainFrame: true })
    await settleCommands()
    expect(host.textContent).toContain('ERR_NAME_NOT_RESOLVED')
    expect(notFullyVisible()).toBeNull()
  })

  it('respects the stacking and movement of overlapping canvas nodes', async () => {
    host.dataset.nodeId = 'browser-node'
    host.style.zIndex = '10'
    mount()
    await settleCommands()
    vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue({ left: 20, top: 20, right: 620, bottom: 420, width: 600, height: 400 } as DOMRect)
    const neighbor = document.createElement('div')
    neighbor.dataset.nodeId = 'neighbor'
    neighbor.style.zIndex = '9'
    let left = 300
    vi.spyOn(neighbor, 'getBoundingClientRect').mockImplementation(() => ({ left, top: 20, right: left + 300, bottom: 420, width: 300, height: 400 }) as DOMRect)
    act(() => document.body.append(neighbor))
    await settleCommands()
    expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: true }))
    act(() => { neighbor.style.zIndex = '11' })
    await settleCommands()
    expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: false }))
    left = 700
    act(() => { neighbor.style.left = '700px' })
    await settleCommands()
    expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: true }))
    act(() => neighbor.remove())
  })

  it('keeps the last preview after a null capture and updates it after recovery', async () => {
    let captured: string | null = 'data:image/jpeg;base64,first'
    browserViewCommand.mockImplementation(async (_panelId, _webContentsId, command) => {
      if (command.op === 'getState') return { ...nativeState }
      if (command.op === 'loadURL') nativeState.url = command.url
      return command.op === 'capturePage' ? captured : undefined
    })
    mount()
    await settleCommands()
    vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue({ left: 20, top: 20, right: 620, bottom: 420, width: 600, height: 400 } as DOMRect)
    act(() => window.dispatchEvent(new Event('resize')))
    await settleCommands()
    const popup = document.createElement('div')
    popup.dataset.browserOccluder = ''
    vi.spyOn(popup, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 500, bottom: 500, width: 500, height: 500 } as DOMRect)
    act(() => host.appendChild(popup))
    await settleCommands()
    const previewSource = () => placeholder().querySelector('img')?.getAttribute('src')
    expect(previewSource()).toBe('data:image/jpeg;base64,first')

    act(() => popup.remove())
    await settleCommands()
    captured = null
    browserViewCommand.mockClear()
    act(() => host.appendChild(popup))
    await settleCommands()
    expect(browserViewCommand).toHaveBeenCalledWith('browser-1', 41, { op: 'capturePage' })
    expect(previewSource()).toBe('data:image/jpeg;base64,first')

    act(() => popup.remove())
    await settleCommands()
    captured = 'data:image/jpeg;base64,recovered'
    act(() => host.appendChild(popup))
    await settleCommands()
    expect(previewSource()).toBe('data:image/jpeg;base64,recovered')
  })

  it('T-I-081 an animating neighboring slideout resamples native occlusion until its final position', async () => {
    mount()
    await act(async () => { await Promise.resolve() })
    vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue({left:20,top:20,right:620,bottom:420,width:600,height:400} as DOMRect)
    act(() => window.dispatchEvent(new Event('resize')))
    await settleCommands()
    const popup=document.createElement('div');popup.dataset.browserOccluder=''
    let left=700, running=true
    Object.assign(popup,{getAnimations:()=>running ? [{playState:'running'}] : []})
    vi.spyOn(popup,'getBoundingClientRect').mockImplementation(()=>({left,top:20,right:left+330,bottom:420,width:330,height:400}) as DOMRect)
    act(()=>host.append(popup));await settleCommands()
    expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toMatchObject({visible:true})
    left=500;running=false
    await settleCommands()
    expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toMatchObject({visible:false})
    act(()=>popup.remove());await settleCommands()
    expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toMatchObject({visible:true})
  })

  it('lets the agent switch the placeholder to a fixed mobile viewport', async () => {
    mount()
    await act(async () => { await Promise.resolve() })
    const controller = portalMocks.registerController.mock.calls.at(-1)?.[1]

    act(() => controller.setViewport({ preset: 'mobile', width: 390, height: 844 }))

    expect(placeholder().style.width).toBe('195px')
    expect(placeholder().style.height).toBe('422px')
  })

  it('keeps the start page hidden from native content', async () => {
    mount({ tabs: [{ id: 'tab-1', url: 'cooperate://newtab', title: '' }] })
    await act(async () => { await Promise.resolve() })

    expect((host.querySelector('input') as HTMLInputElement).value).toBe('')
    expect(host.textContent).toContain('Start page')
    expect(placeholder().dataset.browserSrc).toBe('about:blank')
  })

  it('AUX-2.2.16 does not attribute agent controller navigation to the human', async () => {
    mount({ tabs: [{ id: 'tab-1', url: 'cooperate://newtab', title: '' }] })
    await act(async () => { await Promise.resolve() })
    const controller = portalMocks.registerController.mock.calls.at(-1)?.[1]

    act(() => controller.navigate('https://destination.example'))
    await act(async () => { await Promise.resolve() })

    expect(browserViewCommand).toHaveBeenCalledWith(
      'browser-1',
      41,
      { op: 'loadURL', url: 'https://destination.example' },
    )
    expect(panelHumanWrite).not.toHaveBeenCalled()
  })

  it('T-I-039 opens password management in a sibling browser panel', async () => {
    const store = getOrCreateWorkspaceDockStore('ws-1')
    useAppStore.setState({ workspaces: [{
      id: 'ws-1', rootPath: '/tmp', name: 'Work', color: '',
      panels: { 'browser-1': { id: 'browser-1', type: 'browser', title: 'Initial', isDirty: false, owner: null, creatorActorId: 'human:test', browserJar: 'research' } },
    }] })
    store.getState().dockPanel('browser-1', 'center')
    try {
      mount()
      await flush()
      await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Browser settings"]')!.click() })
      await act(async () => { [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Passwords'))!.click() })
      const stack = store.getState().zones.center.layout
      if (stack?.type !== 'tabs') throw new Error('Expected a tab stack')
      const [original, opened] = stack.panelIds
      expect(original).toBe('browser-1')
      expect(opened).toBeTruthy()
      expect(stack.activeIndex).toBe(1)
      expect(useAppStore.getState().workspaces[0].panels[opened]).toMatchObject({
        type: 'browser', browserJar: 'research', tabs: [{ url: BROWSER_PASSWORD_MANAGER_URL }],
      })
      expect(host.textContent).not.toContain('Password manager page')
    } finally {
      releaseWorkspaceDockStore('ws-1')
    }
  })

  it('persists native navigation events and updates navigation controls', async () => {
    mount()
    await act(async () => { await Promise.resolve() })
    nativeState = { ...nativeState, title: 'Navigated title', canGoBack: true, canGoForward: false }
    emit('page-title-updated', { title: 'Navigated title' })
    recordVisit.mockClear()
    emit('did-navigate', { url: 'https://navigated.example/page' })
    await act(async () => { await Promise.resolve() })

    expect(updateBrowserActiveTabUrl).toHaveBeenCalledWith('ws-1', 'browser-1', 'https://navigated.example/page')
    expect(recordVisit).toHaveBeenCalledWith('https://navigated.example/page', 'Navigated title')
    expect((host.querySelector('button[aria-label="Back"]') as HTMLButtonElement).disabled).toBe(false)
    expect((host.querySelector('button[aria-label="Forward"]') as HTMLButtonElement).disabled).toBe(true)
  })

  it('does not overwrite navigation issued before the initial animation frame', async () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback)
      return frames.length
    })
    mount({ tabs: [{ id: 'tab-1', url: 'about:blank', title: 'Browser' }] })
    await act(async () => { await Promise.resolve() })
    const view = portalMocks.register.mock.calls.at(-1)![1]
    view.loadURL('https://destination.example')
    // Main-process navigation events can arrive after the pending first frame.
    act(() => { for (const frame of frames.splice(0)) frame(16) })
    await act(async () => { await Promise.resolve() })
    const loads = browserViewCommand.mock.calls.filter(call => call[2].op === 'loadURL')
    expect(loads.at(-1)?.[2]).toStrictEqual({ op: 'loadURL', url: 'https://destination.example' })
  })

  it('reconciles the final title at load stop when the title event was missed', async () => {
    mount()
    await act(async () => { await Promise.resolve() })
    nativeState = { ...nativeState, title: 'Recovered title', loading: false }
    emit('did-stop-loading', { state: { ...nativeState } })
    await act(async () => { await Promise.resolve() })

    expect(updatePanelTitle).toHaveBeenCalledWith('ws-1', 'browser-1', 'Recovered title')
    expect(updatePanelTabs).toHaveBeenCalledWith(
      'ws-1',
      'browser-1',
      expect.arrayContaining([expect.objectContaining({ id: 'tab-1', title: 'Recovered title' })]),
      'tab-1',
    )
  })

  it('marks only the first load of a hydrated tab, even with identical URLs in new panels', async () => {
    const tab = { id: 'saved', title: 'Saved', url: 'https://saved.example/' }
    markRestoredTab(tab)
    mount({ tabs: [tab] })
    await settleCommands()
    mount({ panelId: 'new-panel', tabs: [{ ...tab }] })
    await settleCommands()
    mount({ tabs: [tab] })
    await settleCommands()
    const loads = browserViewCommand.mock.calls.map(call => call[2]).filter(command => command.op === 'loadURL')
    expect(loads).toStrictEqual([
      { op: 'loadURL', url: tab.url, restoring: true },
      { op: 'loadURL', url: tab.url },
      { op: 'loadURL', url: tab.url },
    ])
  })

  it('shows a pending restoration retry until a successful load or final failure', async () => {
    mount()
    await settleCommands()
    const failure = { errorCode: -7, errorDescription: 'ERR_TIMED_OUT', isMainFrame: true }
    emit('did-fail-load', { ...failure, retryAttempt: 1 })
    emit('did-stop-loading')
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Retrying… (1 of 2)')
    expect(host.textContent).not.toContain('ERR_TIMED_OUT')
    expect(host.textContent).not.toContain('Failed to load page')
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Try Again')!.click())
    expect(browserViewCommand).toHaveBeenCalledWith('browser-1', 41, { op: 'reload' })
    emit('did-start-loading')
    emit('did-navigate', { url: 'https://initial.example' })
    expect(host.textContent).not.toContain('Retrying')
    emit('did-fail-load', failure)
    expect(host.textContent).toContain('Failed to load page')
    expect(host.textContent).toContain('ERR_TIMED_OUT')
  })

  it('ignores subframe failures and retries a main-frame failure', async () => {
    mount()
    await act(async () => { await Promise.resolve() })
    emit('did-fail-load', { errorCode: -105, errorDescription: 'Tracker failed', isMainFrame: false })
    expect(host.textContent).not.toContain('Tracker failed')
    emit('did-fail-load', { errorCode: -105, errorDescription: 'DNS lookup failed', isMainFrame: true })
    expect(host.textContent).toContain('DNS lookup failed')

    const retry = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Try Again')!
    await act(async () => retry.click())
    expect(browserViewCommand).toHaveBeenCalledWith('browser-1', 41, { op: 'reload' })
    expect(panelHumanWrite).toHaveBeenCalledWith('ws-1', 'browser-1', 'navigate')
  })

  it('uses the final URL and history after a failed navigation', async () => {
    const original = 'file:///workspace/index.html#different'
    const missing = 'file:///workspace/origins.html'
    mount({ tabs: [{ id: 'tab-1', url: original, title: 'Original page' }] })
    await settleCommands()
    const address = host.querySelector<HTMLInputElement>('input[placeholder="Enter a URL"]')!
    const back = host.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!
    const forward = host.querySelector<HTMLButtonElement>('button[aria-label="Forward"]')!
    nativeState = { ...nativeState, url: original, canGoBack: false }
    emit('did-navigate', { url: original, state: { ...nativeState } })
    emit('did-start-loading', { state: { ...nativeState, loading: true } })
    emit('did-fail-load', { url: missing, errorCode: -6, errorDescription: 'ERR_FILE_NOT_FOUND', isMainFrame: true })
    expect(back.disabled).toBe(true)
    expect(address.value).toBe(original)

    nativeState = { ...nativeState, url: missing, canGoBack: true }
    emit('did-stop-loading', { state: { ...nativeState } })
    expect(host.textContent).toContain('ERR_FILE_NOT_FOUND')
    expect(address.value).toBe(missing)
    expect(back.disabled).toBe(false)
    await act(async () => back.click())
    expect(browserViewCommand).toHaveBeenCalledWith('browser-1', 41, { op: 'goBack' })

    nativeState = { ...nativeState, url: original, canGoBack: false, canGoForward: true }
    emit('did-navigate', { url: original, state: { ...nativeState } })
    expect(host.textContent).not.toContain('ERR_FILE_NOT_FOUND')
    expect(address.value).toBe(original)
    expect(back.disabled).toBe(true)
    expect(forward.disabled).toBe(false)
  })

  it('waits for proxy configuration before creating the native view', async () => {
    let releaseProxy!: () => void
    browserSetProxy.mockReturnValueOnce(new Promise<void>((resolve) => { releaseProxy = resolve }))
    useSettingsStore.setState({ browserProxyUrl: ' http://proxy.example:8080 ' })
    mount()

    expect(host.querySelector('[data-browser-native-view]')).toBeNull()
    expect(browserViewCreate).not.toHaveBeenCalled()
    await act(async () => { releaseProxy(); await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    expect(browserViewCreate.mock.calls[0][0].partition).toMatch(/^persist:browser-proxy-/)
  })

  it('unregisters and destroys the native view on unmount', async () => {
    mount()
    await act(async () => { await Promise.resolve() })
    expect(portalMocks.register).toHaveBeenCalledWith('browser-1', expect.any(Object))
    act(() => root.unmount())
    expect(portalMocks.unregister).toHaveBeenCalledWith('browser-1')
    expect(portalMocks.unregisterController).toHaveBeenCalledWith('browser-1')
    expect(browserViewDestroy).toHaveBeenCalledWith('browser-1', 41)
    expect(unsubscribeShortcut).toHaveBeenCalledTimes(1)
    root = createRoot(host)
  })

  it('keeps each browser window tab’s guest alive when the tab is hidden', async () => {
    const chrome = { setCornerClaimed: vi.fn() }
    const show = (activeId: string) => act(() => root.render(<>
      {['one', 'two'].map(id => <PanelChromeProvider key={id} api={chrome} enabled={activeId === id}>
        <BrowserPanel panelId={`browser-${id}`} workspaceId="ws-1" creatorActorId="human:test"
          tabs={[{ id, title: id, url: `https://${id}.example` }]} activeTabId={id} />
      </PanelChromeProvider>)}
    </>))
    show('one')
    await settleCommands()
    expect(browserViewCreate).toHaveBeenCalledTimes(2)
    expect(browserViewCommand).toHaveBeenCalledWith('browser-one', 41, { op: 'loadURL', url: 'https://one.example' })
    expect(browserViewCommand).toHaveBeenCalledWith('browser-two', 42, { op: 'loadURL', url: 'https://two.example' })

    browserViewCommand.mockClear()
    show('two')
    await settleCommands()
    expect(browserViewCreate).toHaveBeenCalledTimes(2)
    expect(browserViewDestroy).not.toHaveBeenCalled()
    expect(browserViewCommand.mock.calls.filter(([, , command]) => command.op === 'loadURL')).toHaveLength(0)
  })

  it('forwards password-focus metadata through the native view bridge', async () => {
    mount()
    await act(async () => { await Promise.resolve() })
    emit('password-focus', {
      payload: {
        targetId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        rect: { left: 20, bottom: 80, width: 200, height: 30 },
      },
    })
    await act(async () => { await Promise.resolve() })

    expect(browserCredentialSuggestions).toHaveBeenCalledWith(41)
    expect(host.textContent).toContain('person@example.com')
    const choice = [...host.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('person@example.com'))!
    act(() => choice.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    await act(async () => { await Promise.resolve() })
    expect(browserCredentialFill).toHaveBeenCalledWith({
      webContentsId: 41,
      credentialId: 'credential-1',
      targetId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    })
  })
})

// ---------------------------------------------------------------------------
// Partition selection — Test Plan §3.4 (T-U-034 … T-U-038).
//
// Asserted against a *mounted* panel rather than against partitionFor alone:
// resolution that is correct but never reaches NativeBrowserView.create is the
// failure these cases exist to catch. `partitionFor` is imported only to prove
// the proxy case's arithmetic without hard-coding a hash.
// ---------------------------------------------------------------------------

/** The partition the mounted panel actually opened its guest session with. */
function createdPartition(callIndex = 0): string {
  return browserViewCreate.mock.calls[callIndex][0].partition as string
}

describe('BrowserPanel partition selection', () => {
  it('T-U-034: an agent-opened panel resolves to the research partition', async () => {
    mount({ browserJar: 'research' })
    await act(async () => { await Promise.resolve() })

    expect(createdPartition()).toBe('persist:browser-research')
    expect(placeholder().dataset.browserPartition).toBe('persist:browser-research')
    // The research jar is its own session, not a relabelling of the shared one.
    expect(createdPartition()).not.toBe(BROWSER_PARTITION)
    // Persistent, per REQ-026 — an in-memory partition would lose the jar on
    // every restart, which is the whole point of naming it.
    expect(createdPartition().startsWith('persist:')).toBe(true)
  })

  it('T-U-035: a user-created panel resolves to the authenticated partition', async () => {
    mount({ browserJar: 'authenticated' })
    await act(async () => { await Promise.resolve() })

    expect(createdPartition()).toBe('persist:browser-shared')

    // A panel persisted before the jar field existed was using the shared
    // session, so no recorded jar must resolve there too — not to research.
    browserViewCreate.mockClear()
    act(() => root.unmount())
    root = createRoot(host)
    mount({ browserJar: undefined })
    await act(async () => { await Promise.resolve() })
    expect(createdPartition()).toBe('persist:browser-shared')
  })

  it('T-U-036: the authenticated partition constant is still exactly persist:browser-shared', () => {
    // REQ-026: existing logins survive the upgrade only if this string is
    // byte-identical to what shipped before the split. Asserted on the exported
    // constant AND on what every consumer resolves to.
    expect(BROWSER_PARTITION).toBe('persist:browser-shared')
    expect(partitionFor()).toBe('persist:browser-shared')
    expect(partitionFor(undefined, 'authenticated')).toBe('persist:browser-shared')
    expect(partitionFor('')).toBe('persist:browser-shared')
    expect(partitionFor('   ')).toBe('persist:browser-shared')
  })

  it('T-U-037: a proxied panel resolves to its proxy-keyed partition regardless of jar', async () => {
    const proxy = 'http://proxy.example:8080'
    useSettingsStore.setState({ browserProxyUrl: proxy })
    const expected = partitionFor(proxy)
    expect(expected).toMatch(/^persist:browser-proxy-[0-9a-z]+$/)

    // Proxy wins over BOTH jars (REQ-029) — same partition either way.
    for (const jar of ['research', 'authenticated'] as const) {
      browserViewCreate.mockClear()
      mount({ browserJar: jar })
      await act(async () => { await Promise.resolve() })
      expect(createdPartition(), `jar=${jar}`).toBe(expected)
      act(() => root.unmount())
      root = createRoot(host)
    }

    // ...and it is neither jar's session, so the conflict really was resolved
    // in the proxy's favour rather than by coincidence.
    expect(expected).not.toBe('persist:browser-shared')
    expect(expected).not.toBe('persist:browser-research')
  })

  it('T-U-038: no partition name derives from panelId (issue #220)', async () => {
    // The regression: `persist:browser-${panelId}` looks fine for one run and
    // silently mints an empty jar on every restart, because panelId is a fresh
    // UUID each restore. Behavioural form — two panelIds, identical partitions.
    const cases: Array<{ jar: BrowserJar | undefined; proxy: string }> = [
      { jar: 'research', proxy: '' },
      { jar: 'authenticated', proxy: '' },
      { jar: undefined, proxy: '' },
      { jar: 'research', proxy: 'http://proxy.example:8080' },
    ]

    for (const { jar, proxy } of cases) {
      const label = `jar=${jar} proxy=${proxy || 'none'}`
      const resolved: string[] = []
      for (const panelId of ['browser-restore-a', 'browser-restore-b']) {
        browserViewCreate.mockClear()
        useSettingsStore.setState({ browserProxyUrl: proxy })
        mount({ panelId, browserJar: jar })
        await act(async () => { await Promise.resolve() })
        const partition = createdPartition()
        expect(partition, `${label} must not contain ${panelId}`).not.toContain(panelId)
        resolved.push(partition)
        act(() => root.unmount())
        root = createRoot(host)
      }
      expect(resolved[0], `${label} must be stable across panelIds`).toBe(resolved[1])
    }
  })
})


it('T-U-4.2.02 projects only this workspace/panel pending Acquire, responds through IPC, and preserves the jar on every resolution', async () => {
  const record: Interrupt = {
    id: 'login', actor: { id: 'agent', displayName: 'Ada', kind: 'agent', color: '#123456' },
    workspaceId: 'ws-1', surfaceId: 'browser-1', source: 'cate-ask', reason: 'acquire',
    blocking: true, reversibility: 'reversible', tier: 'timeSensitive',
    affordances: { accept: true, decline: true, cancel: true },
    payload: { site: 'archive.example', panelId: 'browser-1' }, createdAt: 1, state: 'pending',
  }
  const updatePanelJar = vi.fn()
  useAppStore.setState({ updatePanelJar })
  useAnswerSessions.setState({ sessions: [] })
  useAppStore.setState({ workspaces: [{ id: 'ws-1', name: 'Work', rootPath: '/tmp', color: '#123', panels: { 'browser-1': { id: 'browser-1', type: 'browser', title: 'Archive', isDirty: false, owner: null, creatorActorId: 'human:test' } } }] })
  mount({ browserJar: 'research' })
  host.dataset.panelHost = 'browser-1'; host.dataset.workspaceId = 'ws-1'
  const chrome = document.createElement('div'); document.body.append(chrome); const chromeRoot = createRoot(chrome)
  act(() => chromeRoot.render(<QuestionSlideoutHost />))
  await settleCommands()
  const native = placeholder()
  const banner = () => document.querySelector('[data-question-slideout]')
  const jar = () => host.querySelector('[data-browser-jar]')?.getAttribute('data-browser-jar')
  expect(banner()).toBeNull()
  for (const unrelated of [
    { ...record, workspaceId: 'other' }, { ...record, surfaceId: 'other' },
    { ...record, state: 'answered' as const },
  ]) {
    act(() => useInterruptStore.setState({ pending: [unrelated] }))
    expect(banner()).toBeNull()
    act(() => useInterruptStore.setState({ pending: [], resolvedIds: [record.id] }))
  }
  for (const resolution of ['accept', 'decline', 'cancel', 'timeout'] as const) {
    act(() => useInterruptStore.setState({ pending: [record], resolvedIds: [] }))
    expect(banner()?.textContent).toContain('Ada needs you to log in to archive.example.')
    expect(panelNeedsInput(useInterruptStore.getState().pending, 'ws-1', 'browser-1')).toBe(true)
    expect(jar()).toBe('research')
    browserViewCommand.mockClear()
    if (resolution === 'accept' || resolution === 'decline') {
      const label = resolution === 'accept' ? 'Done' : 'Decline'
      act(() => [...banner()!.querySelectorAll('button')].find(button => button.textContent === label)!.click())
      await act(async () => { await Promise.resolve() })
      expect(window.electronAPI.interruptRespond).toHaveBeenLastCalledWith({ id: 'login', resolution })
      expect(banner()).not.toBeNull() // Wait for main's snapshot, no optimistic resolution.
      expect(browserViewCommand).not.toHaveBeenCalled()
    }
    act(() => useInterruptStore.setState({ pending: [], resolvedIds: ['login'] }))
    await act(async () => { await Promise.resolve() })
    expect(banner()).toBeNull()
    expect(panelNeedsInput(useInterruptStore.getState().pending, 'ws-1', 'browser-1')).toBe(false)
    expect(jar()).toBe('research')
    expect(placeholder()).toBe(native)
    expect(placeholder().dataset.browserPartition).toBe('persist:browser-research')
    expect(browserViewCreate).toHaveBeenCalledTimes(1)
    expect(browserViewDestroy).not.toHaveBeenCalled()
    expect(updatePanelJar).not.toHaveBeenCalled()
  }
  act(() => chromeRoot.unmount()); chrome.remove()
})

it('T-U-5.2.20 real BrowserPanel inspection preserves ownership and still releases the agent cursor', async () => {
  const take = vi.fn(async () => ({ ok: true }))
  window.electronAPI.panelTakeOver = take
  useAppStore.setState({ workspaces: [{ id: 'ws-1', name: 'Work', color: '#123456', rootPath: '/tmp', panels: { 'browser-1': { id: 'browser-1', type: 'browser', title: 'Sources', isDirty: false, owner: 'agent:worker', creatorActorId: 'human:test', tabs: [{ id: 'tab-1', url: 'https://initial.example', title: 'Initial' }], activeTabId: 'tab-1' } } }] })
  mount()
  const release = vi.spyOn(agentCursor, 'releaseAgentCursor')
  const panel = host.querySelector('[data-browser-panel-id]') ?? host.firstElementChild!
  await act(async () => { panel.dispatchEvent(new Event('pointerdown', { bubbles: true })); panel.dispatchEvent(new Event('keydown', { bubbles: true })) })
  expect(take).not.toHaveBeenCalled()
  expect(release).toHaveBeenCalledWith('browser-1')
  release.mockRestore()
})


it('T-I-038 T-I-004 T-I-058 T-I-059 T-I-070: Browser address row owns settings, session and tools', async () => {
  mount()
  await act(async () => { await Promise.resolve() })
  expect(host.querySelector('[data-panel-header]')).toBeNull()
  expect(host.querySelector('[role="tablist"]')).toBeNull()
  const toolbar = host.querySelector('[data-browser-toolbar]')!
  expect(toolbar.classList.contains('h-[36px]')).toBe(true)
  for (const label of ['Back', 'Forward', 'Reload']) {
    const button = toolbar.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
    expect(button).not.toBeNull()
    expect(button.classList.contains('text-muted')).toBe(true)
    expect(button.querySelector('svg')?.getAttribute('width')).toBe('13')
  }
  expect([...host.querySelectorAll('button')].some(button => /more|⋮/i.test(`${button.getAttribute('aria-label') ?? ''} ${button.textContent}`))).toBe(false)
  const address = host.querySelector('[data-browser-address]')!
  expect(address.querySelector('[data-browser-jar]')).not.toBeNull()
  expect(address.querySelector('[aria-label="Screenshot"]')).not.toBeNull()
  expect(address.querySelector('[aria-label="Bookmark this page"]')).not.toBeNull()
  const gear = address.querySelector<HTMLButtonElement>('[aria-label="Browser settings"]')!
  expect([...toolbar.querySelectorAll('button')].at(-1)).toBe(gear)
  act(() => gear.click())
  const sheet = host.querySelector('[data-settings-sheet]')!
  expect(sheet).not.toBeNull()
  expect(sheet.matches('[data-browser-occluder], [role="dialog"]')).toBe(false)
  expect(sheet.querySelector('[data-browser-jar]')).toBeNull()
  expect(sheet.textContent).toContain('Bookmarks')
  expect(sheet.textContent).toContain('Passwords')
  expect(sheet.textContent).toContain('Browser settings…')
  expect(sheet.textContent).not.toContain('Claim Panel')
  act(() => (sheet.querySelector('[aria-label="Close browser settings"]') as HTMLButtonElement).click())
  expect(host.querySelector('[data-settings-sheet]')).toBeNull()
})

it.each(['research', 'authenticated'] as const)('T-I-059: %s jar switches to the other jar; Proxy is not clickable', async jar => {
  const updatePanelJar = vi.fn()
  useAppStore.setState({ updatePanelJar })
  mount({ browserJar: jar })
  await flush()
  const chip = host.querySelector<HTMLButtonElement>('[data-browser-jar]')!
  expect(chip.tagName).toBe('BUTTON')
  await act(async () => chip.click())
  expect(updatePanelJar).toHaveBeenCalledExactlyOnceWith('ws-1', 'browser-1', jar === 'research' ? 'authenticated' : 'research')
  updatePanelJar.mockClear()
  await act(async () => useSettingsStore.setState({ browserProxyUrl: 'http://proxy.example:8080' }))
  const proxy = host.querySelector<HTMLElement>('[data-browser-jar="proxy"]')!
  expect(proxy.textContent).toBe('Proxy')
  expect(proxy.tagName).toBe('SPAN')
  expect(proxy.getAttribute('role')).not.toBe('button')
  expect(proxy.tabIndex).toBe(-1)
  await act(async () => proxy.click())
  expect(updatePanelJar).not.toHaveBeenCalled()
})

it('ignores unrelated DOM churn when discovering browser occluders', async () => {
  mount()
  await settleCommands()
  const query = vi.spyOn(document, 'querySelectorAll')
  const message = document.createElement('div')
  try {
    document.body.appendChild(message)
    message.appendChild(document.createTextNode('streamed paragraph'))
    await settleCommands()
    expect(query.mock.calls.filter(([selector]) => selector === BROWSER_OCCLUDER_SELECTOR)).toHaveLength(0)
  } finally { query.mockRestore(); message.remove() }
})

it('discovers multiple overlay mutations in one frame and hides the native view in that frame', async () => {
  mount()
  await settleCommands()
  vi.spyOn(placeholder(), 'getBoundingClientRect').mockReturnValue({ left: 20, top: 20, right: 620, bottom: 420, width: 600, height: 400 } as DOMRect)
  const frames = new Map<number, FrameRequestCallback>()
  let next = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++next, callback); return next })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  const query = vi.spyOn(document, 'querySelectorAll')
  const wrapper = document.createElement('div')
  const menu = document.createElement('div')
  menu.setAttribute('role', 'menu')
  vi.spyOn(menu, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 100, right: 300, bottom: 300, width: 200, height: 200 } as DOMRect)
  wrapper.append(menu)
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  try {
    document.body.append(wrapper)
    await flush()
    document.body.append(dialog)
    await flush()
    expect(query.mock.calls.filter(([selector]) => selector === BROWSER_OCCLUDER_SELECTOR)).toHaveLength(0)
    const pending = [...frames.values()]; frames.clear()
    act(() => pending.forEach(callback => callback(16)))
    expect(query.mock.calls.filter(([selector]) => selector === BROWSER_OCCLUDER_SELECTOR)).toHaveLength(1)
    expect(browserViewSetBounds.mock.calls.at(-1)?.[2]).toStrictEqual(expect.objectContaining({ visible: false }))
  } finally { query.mockRestore(); wrapper.remove(); dialog.remove() }
})

// ---------------------------------------------------------------------------
// A remote workspace's browser goes through its server — phase 23 REQ-017
// (Remote Connection Test Plan §4.6.3). Main picks the store and route; the
// panel only waits, says when the route failed, and never goes direct.
// ---------------------------------------------------------------------------

describe('BrowserPanel in a remote workspace (phase 23 REQ-017)', () => {
  const connection = { kind: 'server', runtimeId: 'srv_a', host: 'nas.local', user: 'fixture-user', port: 22, remotePath: '/fixture/remote-account/a' } as const
  function remoteWorkspace(phase: 'connecting' | 'connected' | 'reconnecting'): void {
    useAppStore.setState({ workspaces: [{ id: 'ws-1', panels: {}, connection, runtime: { phase } }] as any })
  }
  const routeReason = "Couldn't load this page through fixture-user@nas.local."

  it('T-I-23.1.17 waits while not connected, then makes its view from the workspace with no proxy of its own', async () => {
    useSettingsStore.setState({ browserProxyUrl: 'http://proxy.example:8080' })
    remoteWorkspace('connecting')
    mount()
    await settleCommands()
    // Restored or new, nothing is made or loaded before the workspace connects.
    expect(browserViewCreate).not.toHaveBeenCalled()
    expect(host.querySelector('[data-browser-native-view]')).toBeNull()

    act(() => remoteWorkspace('connected'))
    await settleCommands()
    expect(browserViewCreate).toHaveBeenCalledTimes(1)
    // Main gets the workspace and jar; the proxy setting doesn't apply here.
    expect(browserViewCreate.mock.calls[0][0]).toStrictEqual({ panelId: 'browser-1', partition: BROWSER_PARTITION, workspaceId: 'ws-1', jar: 'authenticated' })
    expect(browserSetProxy).not.toHaveBeenCalled()
    expect(browserViewCommand).toHaveBeenCalledWith('browser-1', 41, { op: 'loadURL', url: 'https://initial.example' })
  })

  it('T-I-23.1.17 a route failure shows the load error naming the server, and nothing loads directly', async () => {
    remoteWorkspace('connected')
    mount()
    await settleCommands()
    emit('did-fail-load', { errorCode: -120, errorDescription: 'ERR_SOCKS_CONNECTION_FAILED', isMainFrame: true })
    expect(host.textContent).toContain(routeReason)
    expect(host.textContent).not.toContain('ERR_SOCKS_CONNECTION_FAILED')
    expect(host.textContent).not.toContain('Failed to apply proxy settings')
    // A failure that isn't the route keeps Chromium's own words.
    emit('did-fail-load', { errorCode: -105, errorDescription: 'DNS lookup failed', isMainFrame: true })
    expect(host.textContent).toContain('DNS lookup failed')
    // Nothing ever set a direct proxy for this panel.
    expect(browserSetProxy).not.toHaveBeenCalled()
  })

  it('T-I-23.1.17 a server program without the browser route: the load error says the server needs an update, and nothing loads directly', async () => {
    remoteWorkspace('connected')
    mount()
    await settleCommands()
    const loads = browserViewCommand.mock.calls.filter(([, , command]) => command.op === 'loadURL').length
    emit('did-fail-load', { errorCode: -130, errorDescription: 'ERR_PROXY_CONNECTION_FAILED', isMainFrame: true, serverNeedsUpdate: true })
    expect(host.textContent).toMatch(/\S+ on this server needs an update for this\./)
    expect(host.textContent).not.toContain(routeReason)
    expect(host.textContent).not.toContain('ERR_PROXY_CONNECTION_FAILED')
    expect(host.textContent).not.toContain('{{appName}}')
    // No retry of its own, and never a direct proxy for this panel.
    expect(browserViewCommand.mock.calls.filter(([, , command]) => command.op === 'loadURL')).toHaveLength(loads)
    expect(browserSetProxy).not.toHaveBeenCalled()
  })

  it('T-I-23.1.17 when the route can\'t start the view isn\'t made: the load error names the server, and Try Again makes it again', async () => {
    remoteWorkspace('connected')
    browserViewCreate.mockResolvedValueOnce(null)
    mount()
    await settleCommands()
    expect(host.textContent).toContain(routeReason)
    expect(browserViewCommand.mock.calls.filter(([, , command]) => command.op === 'loadURL')).toHaveLength(0)
    expect(browserSetProxy).not.toHaveBeenCalled()

    const retry = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Try Again')!
    await act(async () => retry.click())
    await settleCommands()
    expect(browserViewCreate).toHaveBeenCalledTimes(2)
    expect(host.textContent).not.toContain(routeReason)
    expect(browserViewCommand).toHaveBeenCalledWith('browser-1', 41, { op: 'loadURL', url: 'https://initial.example' })
  })

  it('T-I-23.1.17 its settings sheet draws no bookmark icon this window would fetch directly (INV-03)', async () => {
    useBrowserStore.setState({ bookmarks: [{ url: 'https://intranet.example/docs', title: 'Intranet', addedAt: 1 }] })
    remoteWorkspace('connected')
    mount()
    await settleCommands()
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Browser settings"]')!.click() })
    expect(host.textContent).toContain('Intranet')
    expect(host.innerHTML).not.toContain('intranet.example/favicon.ico')
  })

  it('T-I-23.1.17 a drop keeps the panel; after the reconnect its reload goes through the same view', async () => {
    remoteWorkspace('connected')
    mount()
    await settleCommands()
    act(() => remoteWorkspace('reconnecting'))
    await settleCommands()
    act(() => remoteWorkspace('connected'))
    await settleCommands()
    expect(browserViewDestroy).not.toHaveBeenCalled()
    expect(browserViewCreate).toHaveBeenCalledTimes(1)
    await act(async () => { await usePanelReloads.getState().reloads['browser-1']!() })
    expect(browserViewCommand).toHaveBeenCalledWith('browser-1', 41, { op: 'reload' })
  })

  it('T-I-23.1.17 a local panel keeps today\'s proxy behaviour: a failed proxy shows the proxy reason and the page still loads', async () => {
    useSettingsStore.setState({ browserProxyUrl: 'http://proxy.example:8080' })
    browserSetProxy.mockRejectedValueOnce(new Error('bad proxy'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mount()
    await settleCommands()
    expect(browserSetProxy).toHaveBeenCalledWith(partitionFor('http://proxy.example:8080'), 'http://proxy.example:8080')
    expect(host.textContent).toContain('Failed to apply proxy settings')
    expect(browserViewCreate.mock.calls[0][0].partition).toBe(partitionFor('http://proxy.example:8080'))
    emit('did-fail-load', { errorCode: -120, errorDescription: 'ERR_SOCKS_CONNECTION_FAILED', isMainFrame: true })
    expect(host.textContent).toContain('ERR_SOCKS_CONNECTION_FAILED')
  })
})
