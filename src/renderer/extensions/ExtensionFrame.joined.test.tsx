// @vitest-environment jsdom
// Always-On Server REQ-030 (AC1, AC6–AC8, AC11, AC12), Build Spec C-19; Test Plan §4.11
// T-I-23.2.48: an extension panel in a workspace joined to a server that serves its
// extensions reads the server's list (the served overlay), never this computer's.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/portalRegistry', () => ({ portalRegistry: { register: vi.fn(), unregister: vi.fn() } }))
vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../interrupts/ParticipationRequests', () => ({ default: () => null }))

import { t } from '../../shared/i18n'
import type { ServedExtensions, ServedExtensionView } from '../../shared/extensionData'
import ExtensionPanel from '../panels/ExtensionPanel'
import { useAppStore } from '../stores/appStore'
import { ensureExtensionsStarted, resetServedExtensionsForTests, useExtensionsStore } from '../stores/extensionsStore'
import type { ExtensionLoadProgress } from '../../shared/extensionLoadProgress'
import { CATE_PANEL_READY } from '../../shared/ipc-channels'
import { canReloadPanel, reloadPanel } from '../panels/panelReload'
import { createHost, emit, EXTENSION_ID, extensionView, guest, installBridge, ITEM_ID, resetWindow, type Bridge } from './extensionPanelHarness'

const host = createHost()
let bridge: Bridge
let served: ServedExtensions | Promise<ServedExtensions>
let servedChanged: ((payload: { workspaceId?: string; reset?: boolean }) => void) | undefined
let servedViews: ReturnType<typeof vi.fn>

const JOINED_ROOT = 'cooperate-runtime://srv-1/home/me/work'

function servedView(overrides: Partial<ServedExtensionView> = {}): ServedExtensionView {
  const { id, name, icon, version, state, removed, whenToUse, serverBacked, itemKinds, recordKinds } = extensionView({ name: 'Server Board', version: 7, serverBacked: true })
  return { id, name, icon, version, state, removed, whenToUse, serverBacked, itemKinds, recordKinds, origin: 'legacy', panel: 'main', ...overrides }
}

/** The window as a joined workspace's panel finds it: the workspace joined to `home-mac`. */
function joinedWindow(options: { installed?: ReturnType<typeof extensionView>[]; panelTitle?: string; joined?: boolean } = {}) {
  resetWindow({ installed: options.installed ?? [], rootPath: JOINED_ROOT, ...(options.panelTitle ? { panelTitle: options.panelTitle } : {}) })
  act(() => {
    useAppStore.setState(state => ({
      selectedWorkspaceId: 'ws',
      workspaces: state.workspaces.map(ws => ({ ...ws, connection: options.joined === false
        ? { kind: 'server', runtimeId: 'srv-1', host: 'box.local', port: 22, remotePath: '/home/me/work' }
        : { kind: 'server', runtimeId: 'srv-1', host: 'box.local', port: 22, remotePath: '/home/me/work', serverId: 'srv-id', serverName: 'home-mac' } })),
    }) as never)
  })
}

const mode = () => host.element.querySelector('[data-extension-frame]')?.getAttribute('data-extension-mode')
const panel = () => <ExtensionPanel panelId="panel-1" workspaceId="ws" extensionId={EXTENSION_ID} extensionPanelId="main" extensionItemId={ITEM_ID} />
async function open() { await host.render(panel()); await host.settle(); await host.settle() }

beforeEach(() => {
  bridge = installBridge()
  resetServedExtensionsForTests()
  servedChanged = undefined
  served = { kind: 'served', views: [servedView()] }
  servedViews = vi.fn(async () => served)
  Object.assign(bridge.api, {
    extensionServedViews: servedViews,
    onExtensionServedViewsChanged: vi.fn((listener: (payload: { workspaceId?: string; reset?: boolean }) => void) => { servedChanged = listener; return () => {} }),
  })
  joinedWindow()
})
afterEach(() => { host.reset() })

describe('T-I-23.2.48 the panel\'s states while joined (C-19)', () => {
  it('waits (pending) while the server\'s list is not here, then shows the content of an extension only the server has', async () => {
    let answer!: (value: ServedExtensions) => void
    served = new Promise(resolve => { answer = resolve })
    await open()
    expect(mode()).toBe('pending')
    expect(guest(host.element)).toBeNull()
    expect(bridge.api.extensionProxyUrl).not.toHaveBeenCalled()
    await act(async () => { answer({ kind: 'served', views: [servedView()] }) })
    await host.settle(); await host.settle()
    expect(mode()).toBe('content')
    expect(guest(host.element)).not.toBeNull()
    // This computer's list has no such extension: it was never read for the state.
    expect(useExtensionsStore.getState().installed).toStrictEqual([])
    expect(host.element.querySelector('[data-extension-mode="local-only"], [data-extension-mode="removed"]')).toBeNull()
  })

  it('shows the removed state for the server\'s tombstone, whatever this computer has', async () => {
    joinedWindow({ installed: [extensionView()] })
    served = { kind: 'served', views: [servedView({ removed: true })] }
    await open()
    expect(mode()).toBe('removed')
    expect(guest(host.element)).toBeNull()
  })

  it('says it isn\'t installed on the server, naming the panel\'s last name and the server, even when this computer has it', async () => {
    joinedWindow({ installed: [extensionView({ name: 'My Own Board' })], panelTitle: 'Vendor renewal' })
    served = { kind: 'served', views: [] }
    await open()
    expect(mode()).toBe('not-on-server')
    const state = host.element.querySelector('[data-extension-state="not-on-server"]')!
    expect(state.querySelector('p')!.textContent).toBe(t('extensions:states.notOnServer.title', { name: 'Vendor renewal', server: 'home-mac' }))
    expect(state.querySelectorAll('p')[1]!.textContent).toBe(t('extensions:states.notOnServer.line', { server: 'home-mac' }))
    expect(state.textContent).not.toContain('My Own Board')
    expect(state.querySelector('button')).toBeNull()
    expect(bridge.api.extensionProxyUrl).not.toHaveBeenCalled()
  })

  it('shows the server\'s error with Reload, which asks the server to start it again, and Ask the agent to fix', async () => {
    bridge.proxy = async () => ({ error: 'the program exited (code 1)' })
    await open()
    expect(host.element.querySelector('[data-extension-state="broken"]')).not.toBeNull()
    expect(host.button(t('extensions:states.broken.fix'))).toBeDefined()
    await host.click(host.button(t('extensions:states.broken.reload')))
    await host.settle()
    expect(bridge.api.extensionServerRestart).toHaveBeenCalledOnce()
    expect(bridge.api.extensionServerRestart).toHaveBeenCalledWith({ extensionId: EXTENSION_ID, workspaceId: 'ws' })
  })

  it('GAP-056: an extension on the server\'s list that the server can\'t serve shows the server\'s error with Reload, not not-on-server, and asks no more than once again', async () => {
    bridge.proxy = async () => ({ error: t('panels:extension.notFound'), messageRef: { key: 'panels:extension.notFound' } }) as never
    await open()
    expect(mode()).toBe('content')
    expect(host.element.querySelector('[data-extension-state="broken"]')).not.toBeNull()
    expect(host.element.querySelector('[data-extension-state="not-on-server"]')).toBeNull()
    expect(host.button(t('extensions:states.broken.reload'))).toBeDefined()
    expect(bridge.api.extensionProxyUrl).toHaveBeenCalledTimes(2)
  })

  it('never shows local-only for a server extension with a program while the server serves it', async () => {
    joinedWindow({ installed: [extensionView({ serverBacked: true })] })
    await open()
    expect(mode()).toBe('content')
  })

  it('shows local-only, as shipped, when the server is older (this computer\'s list, AC11)', async () => {
    joinedWindow({ installed: [extensionView({ serverBacked: true })] })
    served = { kind: 'local' }
    await open()
    expect(mode()).toBe('local-only')
  })

  it('adds nothing of its own while the server can\'t be reached, and opens again by itself and asks for its item when it is back (AC8)', async () => {
    ensureExtensionsStarted()
    await open()
    expect(mode()).toBe('content')
    const opens = bridge.api.extensionProxyUrl.mock.calls.length
    const reads = bridge.api.extensionItem.mock.calls.length
    served = { kind: 'unreachable' }
    await act(async () => { servedChanged?.({}) })
    await host.settle(); await host.settle()
    expect(mode()).toBe('pending')
    expect(host.element.querySelector('[data-extension-state]')).toBeNull()
    served = { kind: 'served', views: [servedView()] }
    await act(async () => { servedChanged?.({ workspaceId: 'ws' }) })
    await host.settle(); await host.settle()
    expect(mode()).toBe('content')
    expect(bridge.api.extensionProxyUrl).toHaveBeenCalledTimes(opens + 1)
    expect(bridge.api.extensionItem.mock.calls.length).toBeGreaterThan(reads)
  })

  it('opens again with a new route after a leave and rejoin that never went through unreachable', async () => {
    ensureExtensionsStarted()
    await open()
    expect(mode()).toBe('content')
    const opens = bridge.api.extensionProxyUrl.mock.calls.length
    await act(async () => { servedChanged?.({ workspaceId: 'ws', reset: true }) })
    await host.settle(); await host.settle()
    expect(mode()).toBe('content')
    expect(bridge.api.extensionProxyUrl).toHaveBeenCalledTimes(opens + 1)
  })

  it('a workspace not joined to a server app never asks for the server\'s list', async () => {
    joinedWindow({ joined: false, installed: [extensionView()] })
    await open()
    expect(servedViews).not.toHaveBeenCalled()
    expect(mode()).toBe('content')
  })
})

// Remote Window Loading: what the window says while the server's page is on its way.
describe('the loading status', () => {
  const status = () => host.element.querySelector('[data-testid="extension-loading"]')
  const text = () => status()?.textContent ?? ''
  const steps = () => [...host.element.querySelectorAll('[data-load-step]')].map(step => step.getAttribute('data-state'))
  const fileRows = () => [...host.element.querySelectorAll('[data-load-file]')].map(row => [row.getAttribute('data-load-file'), row.getAttribute('data-state')])
  const broken = () => host.element.querySelector('[data-extension-state="broken"]')
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const received = (overrides: Partial<ExtensionLoadProgress> = {}): ExtensionLoadProgress => ({
    files: [{ name: 'main.jsx', kind: 'code', bytes: 2_000, state: 'done' }, { name: 'lucide-react', kind: 'code', bytes: 400_000, state: 'loading' }, { name: 'react', kind: 'code', bytes: 0, state: 'waiting' }],
    done: 1, failed: 0, total: 3, bytes: 1_400_000, bytesPerSecond: 52_000, quietMs: 0, reading: false, callsOpen: 0, callsFailed: 0, startedAt: Number.MAX_SAFE_INTEGER, ...overrides })
  const everything = { files: [], done: 3, total: 3, bytesPerSecond: 0 }
  function connected(phase = 'connected') {
    act(() => useAppStore.setState(state => ({ workspaces: state.workspaces.map(ws => ({ ...ws, runtime: { phase } })) }) as never))
  }
  async function openContent() {
    served = { kind: 'served', views: [servedView({ origin: 'agent' })] }
    await open()
    expect(mode()).toBe('content')
    guest(host.element) // attached, as a real one is: it has its page's id
  }
  /** A page that failed once and was loaded again by itself: what fails now is shown. */
  async function contentAgain() {
    await openContent()
    emit(guest(host.element)!, 'render-process-gone', { details: { reason: 'first' } })
    await host.settle()
    guest(host.element)
  }
  const showDetails = () => host.click(host.button('Show details'))
  beforeEach(() => { vi.useFakeTimers(); connected(); return () => { host.reset(); vi.useRealTimers() } })

  it('waits a second, then says it waits for the server, and which step it is on', async () => {
    served = new Promise(() => {})
    await open()
    await pass(500)
    expect(status()).toBeNull()
    await pass(1_000)
    await showDetails()
    expect(text()).toContain('Loading Vendor renewal from home-mac')
    expect(steps()).toStrictEqual(['active', 'waiting', 'waiting', 'waiting'])
  })

  it('says nothing while the connection card covers the workspace', async () => {
    connected('reconnecting')
    served = { kind: 'unreachable' }
    await open()
    await pass(5_000)
    expect(status()).toBeNull()
  })

  it('offers Reload once waiting is long, in the window and from outside, which asks the server again', async () => {
    served = new Promise(() => {})
    await open()
    await pass(14_000)
    expect(host.button('Reload')).toBeUndefined()
    await pass(1_500)
    expect(text()).toContain('taking longer than usual')
    const asked = servedViews.mock.calls.length
    await host.click(host.button('Reload'))
    expect(servedViews.mock.calls.length).toBe(asked + 1)
    const record = useAppStore.getState().workspaces[0].panels['panel-1']
    expect(canReloadPanel(record)).toBe(true)
    await act(async () => { await reloadPanel('ws', 'panel-1') })
    expect(servedViews.mock.calls.length).toBe(asked + 2)
  })

  it('lists the files as they come, with how many, how much and how fast, until the page is ready', async () => {
    bridge.progress = received()
    await openContent()
    await pass(1_500)
    await showDetails()
    expect(steps()).toStrictEqual(['done', 'done', 'active', 'waiting'])
    expect(text()).toContain('1 of 3')
    expect(text()).toContain('1.4 MB')
    expect(text()).toContain('52 KB/s')
    expect(fileRows()).toStrictEqual([['main.jsx', 'done'], ['lucide-react', 'loading'], ['react', 'waiting']])
    bridge.progress = received({ done: 2, bytes: 2_000_000 })
    await pass(500)
    expect(text()).toContain('2 of 3')
    expect(guest(host.element)).not.toBeNull()
    emit(guest(host.element)!, 'ipc-message', { channel: CATE_PANEL_READY, args: [] })
    expect(status()).toBeNull()
  })

  it('keeps the list short: it moves on with the files, and says how many more there are', async () => {
    const files = Array.from({ length: 30 }, (_, index) => ({ name: `f${index}`, kind: 'code' as const, bytes: 1, state: index < 10 ? 'done' as const : 'waiting' as const }))
    bridge.progress = received({ files, done: 10, total: 30 })
    await openContent()
    await pass(1_500)
    await showDetails()
    expect(fileRows().map(([name]) => name)).toStrictEqual(['f8', 'f9', 'f10', 'f11'])
    expect(text()).toContain('18 more')
  })

  it('files of one name are rows of their own, and none stays behind as the list moves on', async () => {
    const files = (done: number) => Array.from({ length: 12 }, (_, index) => ({ name: 'part', kind: 'code' as const, bytes: 1, state: index < done ? 'done' as const : 'waiting' as const }))
    bridge.progress = received({ files: files(2), done: 2, total: 12 })
    await openContent()
    await pass(1_500)
    await showDetails()
    for (const done of [4, 7]) {
      bridge.progress = received({ files: files(done), done, total: 12 })
      await pass(1_000)
    }
    expect(fileRows().map(([, state]) => state)).toStrictEqual(['done', 'done', 'waiting', 'waiting'])
  })

  it('past 15 seconds Reload comes before the files, so a small window shows it', async () => {
    bridge.progress = received()
    await openContent()
    await pass(16_000)
    await showDetails()
    const status = host.element.querySelector('[data-testid="extension-loading"]')!
    const reload = [...status.querySelectorAll('button')].find(button => button.textContent === 'Reload')!
    expect(reload.compareDocumentPosition(status.querySelector('[data-load-file]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('moves on to its data once every file is here', async () => {
    bridge.progress = received({ ...everything, reading: true, callsOpen: 1 })
    await openContent()
    await pass(1_500)
    await showDetails()
    expect(steps()).toStrictEqual(['done', 'done', 'done', 'active'])
  })

  it('a slow page is not a broken one: past 15 seconds it still says what arrives, with Reload', async () => {
    bridge.progress = received()
    await openContent()
    emit(guest(host.element)!, 'console-message', { level: 'error', message: 'Warning: a key is missing' })
    await pass(40_000)
    expect(broken()).toBeNull()
    expect(text()).toContain('taking longer than usual')
    expect(host.button('Reload')).toBeDefined()
    expect(host.button(t('extensions:states.broken.fix'))).toBeUndefined()
  })

  it('says for how long nothing has arrived', async () => {
    bridge.progress = received({ quietMs: 23_400, bytesPerSecond: 0 })
    await openContent()
    await pass(16_000)
    expect(text()).toContain('Nothing received for 23 seconds')
    expect(text()).not.toContain('KB/s')
  })

  it('files the link lost are the connection\'s failure: named, with Reload and nothing to ask the agent', async () => {
    bridge.progress = received({ failed: 1, files: [{ name: 'lucide-react', kind: 'code', bytes: 0, state: 'failed' }] })
    await contentAgain()
    emit(guest(host.element)!, 'console-message', { level: 'error', message: 'Uncaught TypeError: Failed to fetch' })
    await pass(16_000)
    expect(broken()!.textContent).toContain('Couldn\'t load Vendor renewal from home-mac')
    expect(host.button(t('extensions:states.broken.fix'))).toBeUndefined()
    await host.click(host.button(t('extensions:states.broken.showError')))
    expect(host.element.querySelector('[data-extension-error]')!.textContent).toContain('lucide-react')
    // The server's program is not at fault: it is not started again.
    bridge.progress = received()
    await host.click(host.button('Reload'))
    await pass(1_500)
    expect(bridge.api.extensionServerRestart).not.toHaveBeenCalled()
    expect(broken()).toBeNull()
    expect(text()).toContain('1 of 3')
  })

  it('data the server never answered is the connection\'s failure too, once waiting is long', async () => {
    bridge.progress = received({ ...everything, reading: true, callsFailed: 1 })
    await contentAgain()
    await pass(5_000)
    expect(broken()).toBeNull()
    await pass(11_000)
    expect(broken()!.textContent).toContain('Couldn\'t load Vendor renewal from home-mac')
  })

  it('an extension that throws, or has everything and still isn\'t ready, didn\'t load', async () => {
    bridge.progress = received()
    await contentAgain()
    emit(guest(host.element)!, 'console-message', { level: 'error', message: 'Uncaught TypeError: notes is undefined' })
    await pass(15_500)
    expect(broken()!.textContent).toContain(t('extensions:states.broken.title'))
    expect(host.button(t('extensions:states.broken.fix'))).toBeDefined()

    host.reset()
    bridge.progress = received({ ...everything, reading: true, quietMs: 15_000 })
    await contentAgain()
    await pass(15_500)
    expect(broken()!.textContent).toContain(t('extensions:states.broken.title'))
  })

  const bar = () => host.element.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow')

  // Requirement (draft): REQ-003: The status shall hide its steps and files until Show details, and keep them as the user set them while the window moves from step to step.
  it('T-I-001 keeps the details out of sight until asked for, and open from step to step', async () => {
    let answer!: (value: ServedExtensions) => void
    served = new Promise(resolve => { answer = resolve })
    bridge.progress = received()
    await open()
    await pass(1_500)
    expect(steps()).toStrictEqual([])
    await host.click(host.button('Show details'))
    expect(steps()).toHaveLength(4)

    await act(async () => { answer({ kind: 'served', views: [servedView({ origin: 'agent' })] }) })
    await host.settle(); await host.settle()
    guest(host.element)
    await pass(1_000)
    expect(fileRows()).toHaveLength(3)
    await host.click(host.button('Hide details'))
    expect(fileRows()).toStrictEqual([])
  })

  // Requirement (draft): REQ-002: While the total grows, the bar shall not move back.
  it('T-I-002 holds the bar still when the total grows, then moves on', async () => {
    bridge.progress = received({ done: 2, total: 4 })
    await openContent()
    await pass(1_500)
    expect(bar()).toBe('50')
    bridge.progress = received({ done: 3, total: 30 })
    await pass(500)
    expect(text()).toContain('3 of 30')
    expect(bar()).toBe('50')
    bridge.progress = received({ done: 27, total: 30 })
    await pass(500)
    expect(bar()).toBe('90')
  })

  // Requirement (draft): REQ-007: When the link loses a file, the app shall load the page again once by itself before it asks the user to.
  it('T-I-003 loads a page that lost a file again by itself, says so, and shows it with no click', async () => {
    bridge.progress = lost()
    await openContent()
    await pass(500)
    bridge.progress = received()
    await pass(1_500)
    expect(bridge.api.extensionProxyUrl).toHaveBeenCalledTimes(2)
    expect(broken()).toBeNull()
    expect(text()).toContain('It didn\'t load the first time. Trying again…')
    emit(guest(host.element)!, 'ipc-message', { channel: CATE_PANEL_READY, args: [] })
    expect(status()).toBeNull()
  })

  const lost = (kind: 'code' | 'data' | 'media' = 'code', name = 'main.js') => received({ failed: 1, files: [{ name, kind, bytes: 0, state: 'failed' }] })
  const linkFailure = () => expect(broken()?.textContent).toContain('Couldn\'t load Vendor renewal from home-mac')

  it('a page whose own address was lost on the link is the connection\'s failure; one the server answered with an error isn\'t', async () => {
    await contentAgain()
    bridge.progress = lost('code', 'index.html')
    emit(guest(host.element)!, 'did-navigate', { httpResponseCode: 502 })
    await host.settle()
    linkFailure()
    expect(host.button(t('extensions:states.broken.fix'))).toBeUndefined()
    bridge.progress = received()
    await host.click(host.button('Reload'))
    await host.settle()
    expect(bridge.api.extensionServerRestart).not.toHaveBeenCalled()
    expect(guest(host.element)).not.toBeNull()

    emit(guest(host.element)!, 'did-navigate', { httpResponseCode: 502 })
    await host.settle()
    expect(broken()!.textContent).toContain(t('extensions:states.broken.title'))
    expect(host.button(t('extensions:states.broken.fix'))).toBeDefined()
  })

  it('a page that never says it is ready keeps saying what the link lost, once it stops loading', async () => {
    await open()
    emit(guest(host.element)!, 'render-process-gone', { details: { reason: 'first' } })
    await host.settle()
    bridge.progress = lost()
    emit(guest(host.element)!, 'dom-ready')
    emit(guest(host.element)!, 'did-stop-loading')
    await pass(30_000)
    linkFailure()
    expect(host.button('Reload')).toBeDefined()
  })

  it('a page that never says it is ready is shown once it can be used, though a picture is lost or still on its way', async () => {
    await open()
    bridge.progress = lost('media', 'photo.png')
    await pass(1_500)
    expect(status()).not.toBeNull()
    emit(guest(host.element)!, 'dom-ready')
    await pass(20_000)
    expect(status()).toBeNull()
    expect(broken()).toBeNull()
  })

  it('what an earlier load of the page lost isn\'t the new one\'s', async () => {
    bridge.progress = lost()
    await contentAgain()
    await pass(1_500)
    linkFailure()
    bridge.progress = { ...lost(), startedAt: Date.now() - 1_000 }
    await host.click(host.button('Reload'))
    await pass(1_500)
    expect(broken()).toBeNull()
  })

  it('an extension that waits without asking for a file it names didn\'t load', async () => {
    bridge.progress = received({ files: [{ name: 'main.jsx', kind: 'code', bytes: 9, state: 'done' }, { name: 'icon.svg', kind: 'code', bytes: 0, state: 'waiting' }], done: 1, total: 2, quietMs: 15_000 })
    await contentAgain()
    await pass(15_500)
    expect(broken()!.textContent).toContain(t('extensions:states.broken.title'))
  })

  it('Reload keeps the page known to the rest of the app until a new one takes its place', async () => {
    const { portalRegistry } = await import('../lib/portalRegistry')
    await openContent()
    emit(guest(host.element)!, 'dom-ready')
    emit(guest(host.element)!, 'ipc-message', { channel: CATE_PANEL_READY, args: [] })
    vi.mocked(portalRegistry.unregister).mockClear()
    await pass(2_000)
    const record = useAppStore.getState().workspaces[0].panels['panel-1']
    expect(canReloadPanel(record)).toBe(true)
    await act(async () => { await reloadPanel('ws', 'panel-1') })
    await host.settle()
    expect(guest(host.element)!.reload).toHaveBeenCalledTimes(1)
    expect(portalRegistry.unregister).not.toHaveBeenCalled()
  })
})
