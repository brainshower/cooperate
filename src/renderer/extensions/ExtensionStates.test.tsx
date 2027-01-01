// @vitest-environment jsdom
// Extensions REQ-018, REQ-013.2 (Build Spec C-5 – C-7): what an extension panel
// shows when the extension didn't load, was removed, works only locally, or
// its item is read-only. The whole panel is rendered, with the bridge stubbed.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/portalRegistry', () => ({ portalRegistry: { register: vi.fn(), unregister: vi.fn() } }))
vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { t } from '../../shared/i18n'
import { CATE_PANEL_CONTENT_SIZE, CATE_PANEL_READY } from '../../shared/ipc-channels'
import { PANEL_READY_TIMEOUT_MS } from '../../shared/extensionData'
import ExtensionPanel from '../panels/ExtensionPanel'
import { usePanelReloads } from '../panels/panelReload'
import { useExtensionFixRequests } from './askAgentToFixExtension'
import { listenForExtensionReloads } from './extensionPanelReload'
import { panelMenu } from '../panels/panelMenu'
import { usePanelContentSizes } from './panelContentSize'
import { createHost, emit, EXTENSION_ID, extensionView, guest, installBridge, ITEM_ID, itemView, resetWindow, type Bridge } from './extensionPanelHarness'

const host = createHost()
let bridge: Bridge
let stopReloads: (() => void) | undefined
const panel = () => <ExtensionPanel panelId="panel-1" workspaceId="ws" extensionId={EXTENSION_ID} extensionPanelId="main" extensionItemId={ITEM_ID} />
async function open() { await host.render(panel()); await host.settle() }
/** A page that failed once and was loaded again by itself: what fails now is shown. */
async function openAgain() {
  await open()
  emit(guest(host.element)!, 'render-process-gone', { details: { reason: 'first' } })
  await host.settle()
}
const mode = () => host.element.querySelector('[data-extension-frame]')!.getAttribute('data-extension-mode')
const state = () => host.element.querySelector('[data-extension-state]')?.getAttribute('data-extension-state') ?? null
/** The ⋯ menu lives on the panel's tab; the frame offers it through panelMenu. */
const more = () => panelMenu('panel-1') ?? null
const band = () => host.element.querySelector('[data-extension-band]')
const SHOW = t('extensions:states.broken.showError'), HIDE = t('extensions:states.broken.hideError'), FIX = t('extensions:states.broken.fix'), RELOAD = t('extensions:states.broken.reload')

beforeEach(() => { bridge = installBridge(); stopReloads = listenForExtensionReloads(); resetWindow() })
afterEach(() => { host.reset(); stopReloads?.(); vi.useRealTimers() })

describe('broken', () => {
  /** `late`: the page goes on loading behind the state. */
  async function expectBroken(error: string, { late = false } = {}) {
    expect(state()).toBe('broken')
    if (late) expect(guest(host.element)!.hasAttribute('inert')).toBe(true)
    else expect(guest(host.element)).toBeNull()
    expect(host.element.textContent).toContain("This extension didn't load")
    expect(host.element.textContent).toContain(t('extensions:states.broken.title'))
    expect(host.button(FIX)!.textContent).toBe('Ask the agent to fix')
    expect(host.button(RELOAD)!.textContent).toBe('Reload')
    expect(host.button(RELOAD)!.disabled).toBe(false)
    // The error stays out of sight until it is asked for.
    expect(host.element.querySelector('[data-extension-error]')).toBeNull()
    await host.click(host.button(SHOW))
    expect(host.element.querySelector('[data-extension-error]')!.textContent).toBe(error)
    expect(host.element.querySelector('[data-extension-error]')!.className).toContain('select-text')
    expect(host.element.querySelector('[data-extension-error]')!.className).toContain('overflow-auto')
    expect(host.button(HIDE)!.textContent).toBe('Hide error')
    await host.click(host.button(HIDE))
    expect(host.element.querySelector('[data-extension-error]')).toBeNull()
    expect(host.button(SHOW)!.textContent).toBe('Show error')
  }

  it('T-U-054 an error from the proxy shows the broken state with that error', async () => {
    bridge.proxy = async () => ({ error: 'Extension server failed to start' })
    await open()
    await expectBroken('Extension server failed to start')
  })

  it('T-U-054 a proxy request that fails, or finds no extension, shows the broken state', async () => {
    bridge.proxy = async () => { throw new Error('ipc closed') }
    await open()
    await expectBroken(t('extensions:states.broken.noPage'))
    host.reset()
    bridge.proxy = async () => null
    await open()
    await expectBroken(t('panels:extension.notFound'))
    // Extensions are installed or removed: nothing says one is "enabled" or not.
    expect(t('panels:extension.notFound')).toBe('This extension could not be found.')
  })

  it('T-U-054 an extension removed while its panel was starting says it was removed, not that it is "disabled"', async () => {
    const removed = t('panels:extension.errors.removed')
    expect(removed).toBe('This extension was removed.')
    bridge.proxy = async () => ({ error: removed, messageRef: { key: 'panels:extension.errors.removed' } })
    await open()
    await expectBroken(removed)
    expect(host.element.textContent).not.toMatch(/disabled|enabled/i)
    // No panel error names a state extensions do not have.
    for (const key of ['startFailed', 'removed', 'notServerBacked', 'provisionFailed', 'listenerFailed'] as const) expect(t(`panels:extension.errors.${key}`, { detail: 'x' })).not.toMatch(/disabled|enabled/i)
  })

  it('T-U-054 a failed load of the main frame shows the broken state; a sub-frame’s, or an aborted load, does not', async () => {
    await openAgain()
    emit(guest(host.element)!, 'did-fail-load', { errorCode: -3, errorDescription: 'ERR_ABORTED', isMainFrame: true })
    emit(guest(host.element)!, 'did-fail-load', { errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED', isMainFrame: false })
    expect(state()).toBeNull()
    emit(guest(host.element)!, 'did-fail-load', { errorCode: -102, errorDescription: 'ERR_CONNECTION_REFUSED', isMainFrame: true })
    await expectBroken(t('extensions:states.broken.loadFailed', { reason: 'ERR_CONNECTION_REFUSED' }))
  })

  it('T-U-054 a missing entry file (the page is answered with an error) shows the broken state', async () => {
    await openAgain()
    emit(guest(host.element)!, 'did-navigate', { httpResponseCode: 200, url: 'http://127.0.0.1:9/ext/tok/' })
    expect(state()).toBeNull()
    emit(guest(host.element)!, 'did-navigate', { httpResponseCode: 404, url: 'http://127.0.0.1:9/ext/tok/' })
    await expectBroken(t('extensions:states.broken.loadFailed', { reason: 'HTTP 404' }))
  })

  it('T-U-054 a crash of the page shows the broken state; a clean exit does not', async () => {
    await openAgain()
    emit(guest(host.element)!, 'render-process-gone', { details: { reason: 'clean-exit' } })
    expect(state()).toBeNull()
    emit(guest(host.element)!, 'render-process-gone', { details: { reason: 'oom' } })
    await expectBroken(t('extensions:states.broken.crashed', { reason: 'oom' }))
  })

  it('T-U-054 no ready signal within 15 s of the load starting shows the broken state', async () => {
    vi.useFakeTimers()
    expect(PANEL_READY_TIMEOUT_MS).toBe(15_000)
    await openAgain()
    await act(async () => { vi.advanceTimersByTime(PANEL_READY_TIMEOUT_MS - 1) })
    expect(state()).toBeNull()
    await act(async () => { vi.advanceTimersByTime(1) })
    vi.useRealTimers()
    await expectBroken(t('extensions:states.broken.notReady', { seconds: 15 }), { late: true })
  })

  it('T-U-054 a panel that threw while loading shows its own error, not only that it took too long', async () => {
    vi.useFakeTimers()
    await openAgain()
    emit(guest(host.element)!, 'console-message', { level: 'warning', message: 'just a warning' })
    emit(guest(host.element)!, 'console-message', { level: 'error', message: 'Uncaught TypeError: notes is undefined', sourceId: 'main.jsx', line: 12 })
    emit(guest(host.element)!, 'console-message', { level: 'error', message: 'a later error' })
    await act(async () => { vi.advanceTimersByTime(PANEL_READY_TIMEOUT_MS) })
    vi.useRealTimers()
    await expectBroken('Uncaught TypeError: notes is undefined', { late: true })
  })

  it('T-U-054 a panel that says it is ready in time stays', async () => {
    vi.useFakeTimers()
    await open()
    await act(async () => { vi.advanceTimersByTime(14_000) })
    emit(guest(host.element)!, 'ipc-message', { channel: CATE_PANEL_READY, args: [] })
    await act(async () => { vi.advanceTimersByTime(60_000) })
    expect(state()).toBeNull()
    expect(guest(host.element)).not.toBeNull()
  })

  it('T-U-054 another message from the page is not the ready signal', async () => {
    vi.useFakeTimers()
    await openAgain()
    emit(guest(host.element)!, 'ipc-message', { channel: 'cate:event', args: [] })
    await act(async () => { vi.advanceTimersByTime(PANEL_READY_TIMEOUT_MS) })
    expect(state()).toBe('broken')
  })

  it('accepts finite content sizes from the canvas guest and clears them on navigation or unmount', async () => {
    await host.render(<ExtensionPanel panelId="panel-1" nodeId="node-1" workspaceId="ws" extensionId={EXTENSION_ID} extensionPanelId="main" extensionItemId={ITEM_ID} />)
    await host.settle()
    const page = guest(host.element)!
    const size = () => usePanelContentSizes.getState()['panel-1']
    const report = (value: unknown) => emit(page, 'ipc-message', { channel: CATE_PANEL_CONTENT_SIZE, args: [value] })
    report({ width: 0, height: 500 })
    expect(size()).toBeUndefined()
    report({ width: 720, height: 500 })
    expect(size()).toEqual({ width: 720, height: 500 })
    report({ width: Infinity, height: 500 })
    expect(size()).toEqual({ width: 720, height: 500 })
    emit(page, 'did-start-navigation', { isMainFrame: true, isInPlace: false })
    expect(size()).toBeUndefined()
    report({ width: 600, height: 400 })
    report(null)
    expect(size()).toBeUndefined()
    report({ width: 600, height: 400 })
    host.reset()
    expect(size()).toBeUndefined()
  })

  it('T-U-054 an extension from before the agent built them never says ready, and is not held to the bound', async () => {
    vi.useFakeTimers()
    resetWindow({ installed: [extensionView({ origin: 'legacy' })] })
    await open()
    await act(async () => { vi.advanceTimersByTime(PANEL_READY_TIMEOUT_MS * 4) })
    expect(state()).toBeNull()
    expect(guest(host.element)).not.toBeNull()
  })

  /** Open a page and let the bound pass without it saying it is ready. */
  async function openLate() {
    vi.useFakeTimers()
    await openAgain()
    await act(async () => { vi.advanceTimersByTime(PANEL_READY_TIMEOUT_MS) })
    vi.useRealTimers()
    expect(state()).toBe('broken')
  }

  it('T-U-054 a page that is only late is kept, and shown once it says it is ready', async () => {
    await openLate()
    const page = guest(host.element)
    emit(page!, 'ipc-message', { channel: 'cate:event', args: [] })
    expect(state()).toBe('broken')
    emit(page!, 'ipc-message', { channel: CATE_PANEL_READY, args: [] })
    expect(state()).toBeNull()
    expect(guest(host.element)).toBe(page)
    expect(page!.hasAttribute('inert')).toBe(false)
    // Only its lateness is forgiven: what goes wrong after that still shows.
    emit(page!, 'render-process-gone', { details: { reason: 'oom' } })
    await expectBroken(t('extensions:states.broken.crashed', { reason: 'oom' }))
  })

  it('T-U-054 a late page that then fails shows how it failed', async () => {
    await openLate()
    emit(guest(host.element)!, 'did-fail-load', { errorCode: -102, errorDescription: 'ERR_CONNECTION_REFUSED', isMainFrame: true })
    await expectBroken(t('extensions:states.broken.loadFailed', { reason: 'ERR_CONNECTION_REFUSED' }))
  })

  it('T-U-054 Reload on a late page loads it again in place, and its time starts over', async () => {
    await openLate()
    const page = guest(host.element) as unknown as HTMLElement & { reload: () => void }
    vi.spyOn(page, 'reload').mockImplementation(() => {})
    vi.useFakeTimers()
    await host.click(host.button(RELOAD))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(page.reload).toHaveBeenCalledTimes(1)
    expect(guest(host.element)).toBe(page)
    expect(state()).toBeNull()
    await act(async () => { vi.advanceTimersByTime(PANEL_READY_TIMEOUT_MS - 1) })
    expect(state()).toBeNull()
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(state()).toBe('broken')
  })

  it('T-U-054 Reload opens a page that could not be opened, and is off while it is on its way', async () => {
    bridge.proxy = async () => ({ error: 'boom' })
    await open()
    let answer: (value: { url: string; preloadPath: string }) => void = () => {}
    bridge.proxy = () => new Promise(resolve => { answer = resolve })
    await host.click(host.button(RELOAD))
    await host.settle()
    expect(state()).toBe('broken')
    expect(host.button(RELOAD)!.disabled).toBe(true)
    // A crashed server gets a fresh start.
    expect(bridge.api.extensionServerRestart).toHaveBeenCalledTimes(1)
    await act(async () => { answer({ url: 'http://127.0.0.1:9/ext/tok/?x', preloadPath: '/p/extensionHost.js' }) })
    expect(state()).toBeNull()
    expect(guest(host.element)).not.toBeNull()
  })

  it('T-U-054 a Reload that fails again can be pressed again', async () => {
    bridge.proxy = async () => ({ error: 'boom' })
    await open()
    bridge.proxy = async () => ({ error: 'boom again' })
    await host.click(host.button(RELOAD))
    await host.settle()
    await expectBroken('boom again')
  })

  it('T-U-055 Ask the agent to fix is off once a fix was asked for this version, and on again after a reload or a new version', async () => {
    bridge.proxy = async () => ({ error: 'boom' })
    await open()
    expect(host.button(FIX)!.disabled).toBe(false)
    act(() => { useExtensionFixRequests.setState({ asked: { [EXTENSION_ID]: 3 }, sending: {} }) })
    expect(host.button(FIX)!.disabled).toBe(true)
    // Replaced: the installed version is no longer the one the fix was asked for.
    resetWindow({ installed: [extensionView({ version: 4 })] })
    useExtensionFixRequests.setState({ asked: { [EXTENSION_ID]: 3 }, sending: {} })
    await host.settle()
    expect(host.button(FIX)!.disabled).toBe(false)
    // Reloaded: asking again is allowed even at the same version.
    act(() => { useExtensionFixRequests.setState({ asked: { [EXTENSION_ID]: 4 }, sending: {} }) })
    expect(host.button(FIX)!.disabled).toBe(true)
    act(() => { bridge.reloadPanels() })
    await host.settle()
    expect(host.button(FIX)!.disabled).toBe(false)
  })
})

describe('the reload by itself', () => {
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const throws = (message: string) => { emit(guest(host.element)!, 'console-message', { level: 'error', message }) }

  // Requirement (draft): REQ-007: When a page fails, the app shall open it again once without restarting the extension's program, and show a second failure.
  it('T-I-004 opens a failed page again once, leaving the program alone, then shows the failure', async () => {
    await open()
    emit(guest(host.element)!, 'render-process-gone', { details: { reason: 'oom' } })
    await host.settle()
    expect(state()).toBeNull()
    expect(bridge.api.extensionProxyUrl).toHaveBeenCalledTimes(2)
    expect(bridge.api.extensionServerRestart).not.toHaveBeenCalled()

    emit(guest(host.element)!, 'render-process-gone', { details: { reason: 'oom' } })
    await host.settle()
    expect(state()).toBe('broken')
    expect(bridge.api.extensionProxyUrl).toHaveBeenCalledTimes(2)
  })

  // Requirement (draft): REQ-007: When the second load throws the uncaught error of the first, the window shall show the failure at once.
  describe('T-I-005 an uncaught error on the second load', () => {
    beforeEach(async () => {
      vi.useFakeTimers()
      await open()
      throws('Uncaught TypeError: notes is undefined')
      await pass(PANEL_READY_TIMEOUT_MS)
    })

    it('shows the failure at once when it is the error of the first load', () => {
      expect(state()).toBeNull()
      throws('Uncaught TypeError: notes is undefined')
      expect(state()).toBe('broken')
    })

    it('waits for the bound when it is another error', async () => {
      throws('Uncaught RangeError: something else')
      expect(state()).toBeNull()
      await pass(PANEL_READY_TIMEOUT_MS)
      expect(state()).toBe('broken')
    })
  })

  // Requirement (draft): REQ-007: If the first page throws its error again while the second load is being asked for, then the window shall still show the failure when the second load fails.
  it('T-I-010 shows a second load that never gets ready as failed, although the first page went on throwing', async () => {
    vi.useFakeTimers()
    await open()
    let answer = () => {}
    bridge.proxy = () => new Promise(resolve => { answer = () => resolve({ url: 'http://127.0.0.1:9/ext/tok/?x', preloadPath: '/p/extensionHost.js' }) })
    throws('Uncaught TypeError: notes is undefined')
    await pass(PANEL_READY_TIMEOUT_MS)

    throws('Uncaught TypeError: notes is undefined')
    await act(async () => { answer() })
    expect(state()).toBeNull()

    await pass(PANEL_READY_TIMEOUT_MS)
    expect(state()).toBe('broken')
  })

  // Requirement (draft): REQ-007: When a page that worked despite an uncaught error dies, the app shall not take that error on the second load for a failure.
  it('T-I-011 goes on loading when the second load throws an error the page had worked with', async () => {
    await open()
    throws('Uncaught Error: a picture is missing')
    emit(guest(host.element)!, 'ipc-message', { channel: CATE_PANEL_READY, args: [] })
    emit(guest(host.element)!, 'render-process-gone', { details: { reason: 'oom' } })
    await host.settle()

    throws('Uncaught Error: a picture is missing')
    expect(state()).toBeNull()
  })
})

describe('removed', () => {
  it('T-U-056 a removed extension shows the removed state, its records and its name, and no ⋯', async () => {
    resetWindow({ installed: [extensionView({ removed: true })] })
    await open()
    expect(mode()).toBe('removed')
    expect(state()).toBe('removed')
    expect(host.element.textContent).toContain('This extension was removed')
    expect(host.element.textContent).toContain('Your notes and groups are still saved in this workspace. Ask the agent to build Sticky Board again to open them.')
    expect(host.element.textContent).toContain(t('extensions:states.removed.line', { records: 'notes and groups', name: 'Sticky Board' }))
    expect(more()).toBeNull()
    expect(host.element.querySelector('button')).toBeNull()
    expect(guest(host.element)).toBeNull()
    expect(bridge.api.extensionProxyUrl).not.toHaveBeenCalled()
  })

  it('T-U-056 the body has the broken state\'s spacing, and the line under the title reads as text, not as a muted caption', async () => {
    resetWindow({ installed: [extensionView({ removed: true })] })
    await open()
    const body = host.element.querySelector('[data-extension-state="removed"]')!
    expect(body.className.split(/\s+/)).toContain('gap-[14px]')
    expect(body.className).not.toContain('gap-[10px]')
    const [title, line] = [...body.querySelectorAll('p')]
    expect(title.className).toContain('text-primary')
    const classes = line.className.split(/\s+/)
    for (const name of ['text-[12.5px]', 'leading-[18.75px]', 'text-secondary', 'max-w-[420px]']) expect(classes, name).toContain(name)
    expect(line.className).not.toContain('--text-muted')
  })

  it('T-U-056 an extension this computer never had (no tombstone) says it isn\'t installed here, never that it was removed, with only its title (C-19 "Not changed", DGAP-030)', async () => {
    resetWindow({ installed: [] })
    await open()
    expect(mode()).toBe('not-installed')
    expect(state()).toBe('not-installed')
    const title = host.element.querySelector('[data-extension-state] p')!
    // Named as its tab is, as the not-on-server state names it: this computer knows nothing more.
    expect(title.textContent).toBe('Vendor renewal isn\'t installed on this computer.')
    expect(title.textContent).toBe(t('extensions:states.notInstalled.title', { name: 'Vendor renewal' }))
    expect(host.element.textContent).not.toContain(t('extensions:states.removed.title'))
    expect(host.element.querySelector('[data-extension-state] p:nth-of-type(2)')).toBeNull()
    expect(host.element.querySelector('[data-extension-state] button')).toBeNull()
    expect(more()).toBeNull()
  })

  it('T-U-056 an extension removed here (its tombstone) still shows the removed state', async () => {
    resetWindow({ installed: [extensionView({ removed: true })] })
    await open()
    expect(mode()).toBe('removed')
    expect(state()).toBe('removed')
  })

  it('T-U-056 nothing is decided before the installed list has loaded', async () => {
    resetWindow({ installed: [] })
    const { useExtensionsStore } = await import('../stores/extensionsStore')
    useExtensionsStore.setState({ installedLoaded: false })
    await open()
    expect(mode()).toBe('pending')
    expect(state()).toBeNull()
  })
})

describe('works only in local workspaces', () => {
  beforeEach(() => resetWindow({ installed: [extensionView({ serverBacked: true })], rootPath: 'cooperate-runtime://ssh-box/home/me/work' }))

  it('T-U-039 a server-backed extension in a remote workspace says so, and none of the extension is shown', async () => {
    await open()
    expect(mode()).toBe('local-only')
    expect(state()).toBe('local-only')
    expect(host.element.querySelector('[data-extension-state]')!.textContent).toBe('Sticky Board works only in local workspaces.')
    expect(host.element.querySelector('[data-extension-state]')!.textContent).toBe(t('extensions:states.localOnly.title', { name: 'Sticky Board' }))
    expect(guest(host.element)).toBeNull()
    expect(bridge.api.extensionProxyUrl).not.toHaveBeenCalled()
  })

  it('T-U-039 the body has the same spacing as the removed and broken states', async () => {
    await open()
    expect(host.element.querySelector('[data-extension-state="local-only"]')!.className.split(/\s+/)).toContain('gap-[14px]')
  })

  it('T-U-151 the panel is named by the item, has no header of its own, and offers no ⋯', async () => {
    await open()
    expect(host.element.querySelector('[data-extension-frame]')!.getAttribute('aria-label')).toBe('Vendor renewal')
    expect(host.element.querySelector('header')).toBeNull()
    expect(more()).toBeNull()
    expect(host.element.querySelector('button')).toBeNull()
  })

  it('T-U-039 the same extension in a local workspace, and a frontend-only one in a remote workspace, load', async () => {
    resetWindow({ installed: [extensionView({ serverBacked: true })] })
    await open()
    expect(mode()).toBe('content')
    host.reset()
    resetWindow({ installed: [extensionView()], rootPath: 'cooperate-runtime://ssh-box/home/me/work' })
    await open()
    expect(mode()).toBe('content')
    expect(guest(host.element)).not.toBeNull()
  })
})

describe('read-only bands', () => {
  it('T-U-057 an archived item shows the archived band with Restore, above the extension’s content', async () => {
    bridge.item = itemView({ archived: true, readOnly: 'archived' })
    await open()
    expect(band()!.getAttribute('data-extension-band')).toBe('archived')
    expect(band()!.querySelector('p')!.textContent).toBe('This board is archived.')
    expect(guest(host.element)).not.toBeNull()
    expect(band()!.compareDocumentPosition(guest(host.element)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await host.click(host.button(t('extensions:bands.restore')))
    expect(bridge.api.extensionItemAction).toHaveBeenCalledWith({ action: 'restore', workspaceId: 'ws', itemId: ITEM_ID })
  })

  it('T-U-057 an item archived while its panel is open gets the band without the panel reloading, and loses it when restored', async () => {
    await open()
    expect(band()).toBeNull()
    const page = guest(host.element)!
    bridge.item = itemView({ archived: true, readOnly: 'archived' })
    act(() => { bridge.itemChanged() })
    await host.settle()
    expect(band()!.getAttribute('data-extension-band')).toBe('archived')
    expect(guest(host.element)).toBe(page)
    expect(page.reload).not.toHaveBeenCalled()
    bridge.item = itemView()
    act(() => { bridge.itemChanged() })
    await host.settle()
    expect(band()).toBeNull()
  })

  it('T-U-057 a failed upgrade and a newer version each show their band, with no button', async () => {
    bridge.item = itemView({ readOnly: 'upgrade-failed' })
    await open()
    expect(band()!.textContent).toBe("This board couldn't be updated for the new Sticky Board. You can read it, but not change it until this is fixed.")
    host.reset()
    bridge.item = itemView({ readOnly: 'newer-version' })
    await open()
    expect(band()!.textContent).toBe('This board was saved with a newer Sticky Board. You can read it here. To change it, ask the agent to update the extension.')
    expect(band()!.querySelector('button')).toBeNull()
    expect(guest(host.element)).not.toBeNull()
  })

  it('T-U-152 when a replace clears "saved with a newer version", the open panel\'s band gives way to the archived one, with Restore, without a reload', async () => {
    bridge.item = itemView({ archived: true, readOnly: 'newer-version' })
    await open()
    expect(band()!.getAttribute('data-extension-band')).toBe('newer-version')
    expect(band()!.querySelector('button')).toBeNull()
    const page = guest(host.element)!
    // What main says of the item once the installed format reaches its own, and the event it sends.
    bridge.item = itemView({ archived: true, readOnly: 'archived' })
    act(() => { bridge.itemChanged() })
    await host.settle()
    expect(host.element.querySelectorAll('[data-extension-band]')).toHaveLength(1)
    expect(band()!.getAttribute('data-extension-band')).toBe('archived')
    expect(band()!.querySelector('button')!.textContent).toBe(t('extensions:bands.restore'))
    expect(guest(host.element)).toBe(page)
    expect(page.reload).not.toHaveBeenCalled()
  })

  it('T-U-152 when a replace clears it on an item with no other reason, the band goes; without the event it stays', async () => {
    bridge.item = itemView({ readOnly: 'newer-version' })
    await open()
    bridge.item = itemView()
    // The item changed in main, but nothing was announced: the frame has no reason to read it again.
    await host.settle()
    expect(band()!.getAttribute('data-extension-band')).toBe('newer-version')
    act(() => { bridge.itemChanged() })
    await host.settle()
    expect(band()).toBeNull()
  })

  it('T-U-057 a change to another item leaves this panel as it is', async () => {
    await open()
    bridge.api.extensionItem.mockClear()
    act(() => { bridge.itemChanged('changed', 'itm_ffffff') })
    await host.settle()
    expect(bridge.api.extensionItem).not.toHaveBeenCalled()
  })
})

describe('the item is gone', () => {
  it('an item that no longer exists shows not found, with no ⋯ and none of the extension', async () => {
    bridge.item = null
    await open()
    expect(mode()).toBe('not-found')
    expect(host.element.textContent).toContain(t('extensions:states.notFound.title'))
    expect(more()).toBeNull()
    expect(guest(host.element)).toBeNull()
    // Its look is its own: the tighter spacing and the muted line, whatever the removed state's line is.
    const body = host.element.querySelector('[data-extension-state="not-found"]')!
    expect(body.className.split(/\s+/)).toContain('gap-[10px]')
    expect(body.querySelectorAll('p')[1].className).toContain('text-[var(--text-muted)]')
  })

  it('an item whose folder is missing says its files are missing', async () => {
    bridge.item = itemView({ missing: true })
    await open()
    expect(mode()).toBe('not-found')
    expect(host.element.textContent).toContain(t('extensions:states.notFound.missingTitle'))
  })

  it('one that no longer exists has nothing to reload; one whose folder is missing is looked for again, from its ⋯ menu or from outside', async () => {
    bridge.item = null
    await open()
    expect(reload()).toBeNull()
    host.reset()
    bridge.item = itemView({ missing: true })
    await open()
    expect(more()!.items().map(entry => entry.id)).toEqual(['reload'])
    bridge.item = itemView()
    await act(async () => { await reload()!() })
    await host.settle()
    expect(mode()).toBe('content')
  })
})

/** What the Windows section offers for this panel. */
function reload() { return usePanelReloads.getState().reloads['panel-1'] }

describe('the item could not be read', () => {
  const unreadable = () => { bridge.api.extensionItem.mockImplementation(async () => { throw new Error('This workspace has no folder') }) }
  const readable = () => { bridge.api.extensionItem.mockImplementation(async () => bridge.item) }
  const passes = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

  it('a window restored before its workspace has its folder keeps asking, and shows the extension by itself', async () => {
    vi.useFakeTimers()
    unreadable()
    await host.render(panel())
    await passes(5_000)
    expect(mode()).toBe('pending')
    readable()
    await passes(1_000)
    expect(mode()).toBe('content')
  })

  it('one that stays unreadable says it didn\'t load, not that it was deleted, with Reload everywhere and nothing to ask the agent', async () => {
    vi.useFakeTimers()
    unreadable()
    await host.render(panel())
    await passes(16_000)
    expect(mode()).toBe('unread')
    expect(state()).toBe('broken')
    expect(host.button(FIX)).toBeFalsy()
    expect(more()!.items().map(entry => entry.id)).toEqual(['reload'])
    expect(reload()).toBeTypeOf('function')
    await host.click(host.button(SHOW))
    expect(host.element.querySelector('[data-extension-error]')!.textContent).toBe('This workspace has no folder')
    // It stopped asking.
    const asked = bridge.api.extensionItem.mock.calls.length
    await passes(10_000)
    expect(bridge.api.extensionItem).toHaveBeenCalledTimes(asked)
    readable()
    await host.click(host.button(RELOAD))
    await passes(0)
    expect(mode()).toBe('content')
  })

  it('Reload from outside reads it again', async () => {
    vi.useFakeTimers()
    unreadable()
    await host.render(panel())
    await passes(16_000)
    readable()
    await act(async () => { await reload()!() })
    await passes(0)
    expect(mode()).toBe('content')
  })

  it('a later read that fails leaves the open extension as it is; a closed window stops asking', async () => {
    vi.useFakeTimers()
    await host.render(panel())
    await passes(20_000)
    unreadable()
    act(() => { bridge.itemChanged() })
    await passes(1_000)
    expect(mode()).toBe('content')
    host.reset()
    const asked = bridge.api.extensionItem.mock.calls.length
    await host.render(panel())
    await passes(1_000)
    host.reset()
    const then = bridge.api.extensionItem.mock.calls.length
    expect(then).toBeGreaterThan(asked)
    await passes(5_000)
    expect(bridge.api.extensionItem).toHaveBeenCalledTimes(then)
  })
})
