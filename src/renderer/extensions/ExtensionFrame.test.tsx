// @vitest-environment jsdom
// Extensions REQ-015, REQ-019, INV-12 (Build Spec C-2 – C-4): the frame around
// an extension's page — no header of its own (its tab names it and carries the
// ⋯ menu), Reload — with the whole panel rendered.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/portalRegistry', () => ({ portalRegistry: { register: vi.fn(), unregister: vi.fn() } }))
vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
// Which requests show is ParticipationRequests' own rule; here it is a stand-in that says what it was asked for.
vi.mock('../interrupts/ParticipationRequests', () => ({ default: ({ workspaceId, itemId }: { workspaceId: string; itemId?: string }) => <div data-item-requests={`${workspaceId}:${itemId}`} /> }))

import { t } from '../../shared/i18n'
import { CATE_PANEL_READY } from '../../shared/ipc-channels'
import ExtensionPanel from '../panels/ExtensionPanel'
import { useAppStore } from '../stores/appStore'
import { useExtensionsStore } from '../stores/extensionsStore'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { panelMenu, showPanelMenu } from '../panels/panelMenu'
import { usePanelReloads } from '../panels/panelReload'
import { listenForExtensionReloads } from './extensionPanelReload'
import { createHost, emit, EXTENSION_ID, extensionView, guest, installBridge, ITEM_ID, itemView, resetWindow, type Bridge } from './extensionPanelHarness'

const host = createHost()
let bridge: Bridge
let stopReloads: (() => void) | undefined
const panel = (itemId: string | null = ITEM_ID) => <ExtensionPanel panelId="panel-1" workspaceId="ws" extensionId={EXTENSION_ID} extensionPanelId="main" extensionItemId={itemId ?? undefined} />
async function open(itemId: string | null = ITEM_ID) { await host.render(panel(itemId)); await host.settle() }
/** The ⋯ menu lives on the panel's tab; the frame offers it through panelMenu. */
const more = () => panelMenu('panel-1') ?? null
const openMore = () => act(async () => { void showPanelMenu('panel-1') })
/** The frame is named by the item, as its tab is. */
const label = () => host.element.querySelector('[data-extension-frame]')!.getAttribute('aria-label')
const panelTitle = () => useAppStore.getState().workspaces[0].panels['panel-1']?.title
/** Picks an entry of the ⋯ menu, as the native menu would. */
async function pick(choice: string | null) { bridge.menuChoice = choice; await openMore(); await host.settle() }
const menuLabels = () => bridge.menus[bridge.menus.length - 1].map(entry => entry.type === 'separator' ? '—' : entry.label)

beforeEach(() => { bridge = installBridge(); stopReloads = listenForExtensionReloads(); resetWindow() })
afterEach(() => { host.reset(); stopReloads?.() })

describe('the frame', () => {
  it('offers its Reload outside the panel while there is content, and it reloads the page in place', async () => {
    await open()
    const page = guest(host.element)!
    await act(async () => { await usePanelReloads.getState().reloads['panel-1']!() })
    await host.settle()
    expect(guest(host.element)).toBe(page)
    expect(page.reload).toHaveBeenCalledOnce()
    act(() => { useExtensionsStore.setState({ installed: [extensionView({ removed: true })], entries: [] }) })
    await host.settle()
    expect(host.element.querySelector('[data-extension-mode="removed"]')).not.toBeNull()
    expect(usePanelReloads.getState().reloads['panel-1']).toBeNull()
  })

  it('T-U-044 has no header of its own: it is named by the item, offers its ⋯ menu to its tab, and shows the extension’s webview', async () => {
    await open()
    expect(host.element.querySelector('[data-panel-header], header')).toBeNull()
    expect(label()).toBe('Vendor renewal')
    expect(more()).not.toBeNull()
    expect(guest(host.element)!.getAttribute('src')).toBe('http://127.0.0.1:9/ext/tok/?x')
  })

  it('T-U-018 keeps the extension open when a file is missing but its own data is available', async () => {
    const shared = { access: 'read-write' as const, canWrite: true, formats: ['csv'], unavailableActions: [] }
    bridge.item = itemView({ sourceRows: [
      { ...shared, id: 'contacts', title: 'Contacts', meaning: 'its contacts', state: 'missing', kind: 'file', path: '/work/contacts.csv' },
      { ...shared, id: 'own', title: 'Notes', meaning: 'its notes', state: 'connected', kind: 'own', path: '/work/items/clients' },
    ] })
    await open()
    expect(host.element.querySelector('[data-extension-band="source-missing"]')).not.toBeNull()
    expect(host.element.querySelector('[data-missing-source]')).toBeNull()
    expect(guest(host.element)).not.toBeNull()
  })

  it('T-U-018 looks for a missing file again when the user comes back to the window, so a suggestion whose file was deleted goes', async () => {
    const row = { id: 'contacts', kind: 'file' as const, title: 'Contacts', meaning: 'its contacts', state: 'missing' as const, path: '/work/contacts.csv',
      access: 'read-write' as const, canWrite: true, formats: ['csv'], unavailableActions: [] }
    bridge.item = itemView({ sourceRows: [{ ...row, suggestion: { path: '/work/contacts-2026.csv', reason: 'the same file, renamed' } }] })
    await open()
    expect(host.element.querySelector('.source-suggestion')).not.toBeNull()
    bridge.item = itemView({ sourceRows: [row] })
    window.dispatchEvent(new Event('focus'))
    await host.settle()
    expect(host.element.querySelector('.source-suggestion')).toBeNull()
    expect(host.element.querySelector('[data-missing-source]')).not.toBeNull()
    // Found again: coming back to the window reads nothing more.
    bridge.item = itemView({ sourceRows: [{ ...row, state: 'connected' }] })
    act(() => { bridge.itemChanged() })
    await host.settle()
    const reads = bridge.api.extensionItem.mock.calls.length
    window.dispatchEvent(new Event('focus'))
    await host.settle()
    expect(bridge.api.extensionItem).toHaveBeenCalledTimes(reads)
  })

  it('T-U-044 the name follows a rename by anyone, in the frame and in the tab', async () => {
    await open()
    bridge.item = itemView({ name: 'Vendor renewal 2027' })
    act(() => { bridge.itemChanged() })
    await host.settle()
    expect(label()).toBe('Vendor renewal 2027')
    expect(panelTitle()).toBe('Vendor renewal 2027')
  })

  it('T-U-044 a panel with no item keeps its own label and has only Reload in its menu', async () => {
    resetWindow({ installed: [extensionView({ origin: 'legacy', itemKinds: [], recordKinds: [] })], panelTitle: 'Kitchen sink' })
    await open(null)
    expect(label()).toBe('Kitchen sink')
    expect(bridge.api.extensionItem).not.toHaveBeenCalled()
    await pick(null)
    expect(menuLabels()).toStrictEqual([t('extensions:menu.reload')])
    expect(guest(host.element)).not.toBeNull()
  })

  it('T-U-044 an extension from before the installed list is known by its manifest, and still opens', async () => {
    resetWindow({ installed: [], panelTitle: '' })
    act(() => { useExtensionsStore.setState({ entries: [{ manifest: { id: EXTENSION_ID, name: 'Kitchen Sink', panels: [{ id: 'main', label: 'Main' }] }, enabled: true, installed: true }] } as never) })
    await open(null)
    expect(label()).toBe('Kitchen Sink')
    expect(guest(host.element)).not.toBeNull()
  })

  it('T-U-147 a removed extension offers no ⋯ menu', async () => {
    await open()
    expect(more()).not.toBeNull()
    resetWindow({ installed: [extensionView({ removed: true })] })
    await host.settle()
    expect(more()).toBeNull()
  })

  it('the requests for control of the item sit above the content, for this item only', async () => {
    await open()
    const requests = host.element.querySelector('[data-item-requests]')!
    expect(requests.getAttribute('data-item-requests')).toBe(`ws:${ITEM_ID}`)
    expect(requests.compareDocumentPosition(guest(host.element)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a panel with no item asks for no requests', async () => {
    resetWindow({ installed: [extensionView({ origin: 'legacy' })] })
    await open(null)
    expect(host.element.querySelector('[data-item-requests]')).toBeNull()
  })
})

describe('the ⋯ menu', () => {
  it('T-U-044 is built from the item’s kind', async () => {
    await open()
    await pick(null)
    expect(menuLabels()).toStrictEqual(['Reload', '—', 'Rename…', 'Data sources…', 'Keep in workspace…', '—', 'Archive', 'Delete…'])
  })

  it('Rename… opens the dialog with the name, and saving renames that item', async () => {
    await open()
    await pick('rename')
    const field = document.querySelector<HTMLInputElement>('[data-extension-rename-field]')!
    expect(field.value).toBe('Vendor renewal')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Renewals')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { field.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(bridge.api.extensionItemAction).toHaveBeenCalledWith({ action: 'rename', workspaceId: 'ws', itemId: ITEM_ID, name: 'Renewals' })
    expect(document.querySelector('[data-extension-rename-dialog]')).toBeNull()
  })

  it('Archive archives at once, with no dialog', async () => {
    await open()
    await pick('archive')
    expect(bridge.api.extensionItemAction).toHaveBeenCalledWith({ action: 'archive', workspaceId: 'ws', itemId: ITEM_ID })
    expect(document.querySelector('[data-confirm-dialog]')).toBeNull()
  })

  it('Keep in workspace… asks for a folder, then moves the item there; cancelling the picker changes nothing', async () => {
    await open()
    bridge.api.extensionItemAction.mockImplementation(async (request: unknown) => (request as { action: string }).action === 'pickFolder' ? '/work/boards/vendor' : { ok: true, path: 'boards/vendor' })
    await pick('relocate')
    expect(bridge.api.extensionItemAction.mock.calls.map(call => call[0])).toStrictEqual([
      { action: 'pickFolder', workspaceId: 'ws', itemId: ITEM_ID },
      { action: 'keep', workspaceId: 'ws', itemId: ITEM_ID, destination: '/work/boards/vendor' },
    ])
    expect(useTransientNoticeStore.getState().notice).toBeNull()
    bridge.api.extensionItemAction.mockClear()
    bridge.api.extensionItemAction.mockImplementation(async () => null)
    await pick('relocate')
    expect(bridge.api.extensionItemAction).toHaveBeenCalledTimes(1)
    expect(useTransientNoticeStore.getState().notice).toBeNull()
  })

  it.each([
    ['outside-workspace', 'extensions:menu.failed.outsideWorkspace'],
    ['inside-cate', 'extensions:menu.failed.insideCate'],
    ['workspace-root', 'extensions:menu.failed.workspaceRoot'],
    ['not-empty', 'extensions:menu.failed.notEmpty'],
    ['other-item', 'extensions:menu.failed.otherItem'],
  ] as const)('Keep in workspace… refused for %s shows one error notice saying why', async (reason, key) => {
    await open()
    bridge.api.extensionItemAction.mockImplementation(async (request: unknown) => (request as { action: string }).action === 'pickFolder' ? '/somewhere' : { ok: false, reason })
    await pick('relocate')
    expect(useTransientNoticeStore.getState().notice).toMatchObject({ state: 'error', lead: t('extensions:menu.failed.keepLead', { kind: 'board' }), what: t(key) })
  })

  it('T-U-049 Keep in workspace… where no folder can be picked (a remote workspace) shows one error notice saying why, and moves nothing', async () => {
    await open()
    bridge.api.extensionItemAction.mockImplementation(async () => ({ ok: false, code: 'not-local', reason: 'remote-workspace', message: 'A folder on a remote host can\'t be chosen here' }))
    await pick('relocate')
    expect(bridge.api.extensionItemAction.mock.calls.map(call => call[0])).toStrictEqual([{ action: 'pickFolder', workspaceId: 'ws', itemId: ITEM_ID }])
    expect(useTransientNoticeStore.getState().notice).toMatchObject({ state: 'error', lead: 'Couldn\'t move the board', what: 'A folder on a remote host can\'t be chosen here. It is where it was.' })
    // A refusal the notice has no words for still says something.
    useTransientNoticeStore.setState({ notice: null })
    bridge.api.extensionItemAction.mockImplementation(async () => ({ ok: false, code: 'write-failed', message: 'x' }))
    await pick('relocate')
    expect(useTransientNoticeStore.getState().notice).toMatchObject({ state: 'error', what: t('extensions:menu.failed.moveFailed') })
  })

  it('Delete… says what goes, and after Delete the panel closes', async () => {
    await open()
    bridge.api.extensionItemAction.mockImplementation(async (request: unknown) => (request as { action: string }).action === 'deleteInfo'
      ? { name: 'Vendor renewal', kindLabel: 'board', counts: [{ count: 14, label: 'note', plural: 'notes' }], savedIn: 'workspace', gitFolder: null, pointing: [] } : { ok: true })
    await pick('delete')
    expect(document.querySelector('[data-confirm-dialog] h3')!.textContent).toBe('Delete “Vendor renewal”?')
    expect(bridge.api.extensionItemAction).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'delete' }))
    await host.click(host.button(t('extensions:dialogs.delete.confirm')))
    await host.settle()
    expect(bridge.api.extensionItemAction).toHaveBeenCalledWith({ action: 'delete', workspaceId: 'ws', itemId: ITEM_ID })
    expect(useAppStore.getState().workspaces[0].panels['panel-1']).toBeUndefined()
  })

  it('Cancel in the Delete dialog deletes nothing and leaves the panel open', async () => {
    await open()
    bridge.api.extensionItemAction.mockImplementation(async () => ({ name: 'Vendor renewal', kindLabel: 'board', counts: [], savedIn: 'workspace', gitFolder: null, pointing: [] }))
    await pick('delete')
    await host.click(host.button(t('common:actions.cancel')))
    expect(bridge.api.extensionItemAction).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().workspaces[0].panels['panel-1']).toBeDefined()
  })

  it('an item deleted from elsewhere closes its panel', async () => {
    await open()
    act(() => { bridge.itemChanged('deleted') })
    await host.settle()
    expect(useAppStore.getState().workspaces[0].panels['panel-1']).toBeUndefined()
  })
})

describe('reloading', () => {
  it('waits for the new navigation, coalesces a manual reload and defers a panel without a guest', async () => {
    await open()
    const page = guest(host.element)!
    const requestId = 'update-1'
    const reply = bridge.api.extensionPanelReloadReply
    const ready = () => emit(page, 'ipc-message', { channel: CATE_PANEL_READY })
    act(() => {
      bridge.reloadPanels(EXTENSION_ID, { requestId, panelIds: ['panel-1', 'background'] })
      ready()
    })
    await host.settle()
    await pick('reload')
    expect(bridge.api.extensionProxyUrl).toHaveBeenCalledTimes(2)
    expect(page.reload).toHaveBeenCalledTimes(1)
    expect(reply.mock.calls.map(([result]) => result.status)).toStrictEqual(['accepted', 'deferred', 'address'])
    expect(reply).toHaveBeenCalledWith({ requestId, panelId: 'background', status: 'deferred' })
    act(() => {
      emit(page, 'did-start-navigation', { isMainFrame: true, isInPlace: false })
      ready()
    })
    expect(reply).toHaveBeenLastCalledWith({ requestId, panelId: 'panel-1', status: 'navigating' })
    act(() => { emit(page, 'did-navigate', { httpResponseCode: 200 }); ready(); ready() })
    expect(reply.mock.calls.filter(([result]) => result.status === 'ready')).toStrictEqual([[{ requestId, panelId: 'panel-1', status: 'ready' }]])
  })

  it('settles the superseded request and defers the current request if its guest unmounts', async () => {
    await open()
    const request = (requestId: string) => bridge.reloadPanels(EXTENSION_ID, { requestId, panelIds: ['panel-1'] })
    const reply = bridge.api.extensionPanelReloadReply
    act(() => { request('first'); request('second') })
    await host.settle()
    expect(reply).toHaveBeenCalledWith({ requestId: 'first', panelId: 'panel-1', status: 'failed', error: t('extensions:dataRefusals.reloadSuperseded') })
    host.reset()
    expect(reply).toHaveBeenLastCalledWith({ requestId: 'second', panelId: 'panel-1', status: 'deferred' })
  })

  it('T-U-047 Reload asks for the page again and reloads the webview in place, keeping the panel and its item', async () => {
    await open()
    const page = guest(host.element)!
    const before = useAppStore.getState().workspaces[0].panels['panel-1']
    await pick('reload')
    expect(bridge.api.extensionProxyUrl).toHaveBeenCalledTimes(2)
    // The open names the panel's mount, and Reload reuses it: the main side keeps one hold per
    // mount, so Reload is the same mount asking again, not a new one (GAP-062).
    const [[first], [again]] = bridge.api.extensionProxyUrl.mock.calls as Array<[{ mountId?: unknown }]>
    expect(first).toStrictEqual({ extensionId: EXTENSION_ID, workspaceId: 'ws', panelId: 'panel-1', mountId: expect.any(String) })
    expect(again).toStrictEqual(first)
    expect(page.reload).toHaveBeenCalledTimes(1)
    // The same element, the same panel record, the same item: nothing moved or was made again.
    expect(guest(host.element)).toBe(page)
    expect(useAppStore.getState().workspaces[0].panels['panel-1']).toBe(before)
    expect(before.extensionItemId).toBe(ITEM_ID)
    expect(bridge.api.extensionPanelClosed).not.toHaveBeenCalled()
    expect(bridge.api.extensionItem).toHaveBeenCalledTimes(1)
  })

  it('T-U-047 `extension reload` reloads every open panel of that extension, and none of another', async () => {
    await open()
    const page = guest(host.element)!
    act(() => { bridge.reloadPanels('other-extension') })
    await host.settle()
    expect(page.reload).not.toHaveBeenCalled()
    act(() => { bridge.reloadPanels() })
    await host.settle()
    expect(page.reload).toHaveBeenCalledTimes(1)
    expect(bridge.api.extensionProxyUrl).toHaveBeenCalledTimes(2)
  })

  it('T-U-047 a page served from a new address is navigated to it in the same webview', async () => {
    await open()
    const page = guest(host.element)!
    bridge.proxy = async () => ({ url: 'http://127.0.0.1:9/ext/tok2/?x', preloadPath: '/p/extensionHost.js' })
    await pick('reload')
    expect(guest(host.element)).toBe(page)
    expect(page.getAttribute('src')).toBe('http://127.0.0.1:9/ext/tok2/?x')
    expect(page.reload).not.toHaveBeenCalled()
  })

  it('T-U-047 Reload brings a broken panel back, restarting its server first', async () => {
    await open()
    emit(guest(host.element)!, 'render-process-gone', { details: { reason: 'crashed' } })
    expect(guest(host.element)).toBeNull()
    await pick('reload')
    expect(bridge.api.extensionServerRestart).toHaveBeenCalledWith({ extensionId: EXTENSION_ID, workspaceId: 'ws' })
    expect(guest(host.element)).not.toBeNull()
    expect(host.element.querySelector('[data-extension-state]')).toBeNull()
  })

  it('GAP-057: a broken panel following its program\'s restart loads again, without asking for a restart of its own', async () => {
    await open()
    bridge.proxy = async () => ({ error: 'Server crashed repeatedly; giving up.' })
    await pick('reload')
    expect(host.element.querySelector('[data-extension-state]')!.getAttribute('data-extension-state')).toBe('broken')
    bridge.api.extensionServerRestart.mockClear()
    bridge.proxy = async () => ({ url: 'http://127.0.0.1:9/ext/tok/?x', preloadPath: '/p/extensionHost.js' })
    act(() => { bridge.followProgram(['panel-1']) })
    await host.settle()
    expect(bridge.api.extensionServerRestart).not.toHaveBeenCalled()
    expect(guest(host.element)).not.toBeNull()
    expect(host.element.querySelector('[data-extension-state]')).toBeNull()
  })

  it('GAP-057: a panel following its program\'s give-up shows the server\'s error with Reload; a follow for other panels leaves it', async () => {
    await open()
    const asked = bridge.api.extensionProxyUrl.mock.calls.length
    bridge.proxy = async () => ({ error: 'Server crashed repeatedly; giving up.' })
    act(() => { bridge.followProgram(['background']) })
    await host.settle()
    expect(bridge.api.extensionProxyUrl).toHaveBeenCalledTimes(asked)
    act(() => { bridge.followProgram(['panel-1']) })
    await host.settle()
    expect(host.element.querySelector('[data-extension-state]')!.getAttribute('data-extension-state')).toBe('broken')
    expect(host.button(t('extensions:states.broken.reload'))).toBeDefined()
    expect(bridge.api.extensionServerRestart).not.toHaveBeenCalled()
  })

  it('T-U-047 a reload that fails shows the broken state', async () => {
    await open()
    bridge.proxy = async () => ({ error: 'Extension server failed to start' })
    await pick('reload')
    expect(host.element.querySelector('[data-extension-state]')!.getAttribute('data-extension-state')).toBe('broken')
  })

  it('T-U-060 source files changing without a reload do not reload any panel', async () => {
    await open()
    const page = guest(host.element)!
    // What the app hears when an extension's files or installed code change: the
    // installed list (a replace bumps the version), its items, a re-render.
    resetWindow({ installed: [extensionView({ version: 4 })] })
    act(() => { bridge.itemChanged() })
    await host.settle()
    await host.render(panel())
    await host.settle()
    expect(page.reload).not.toHaveBeenCalled()
    expect(guest(host.element)).toBe(page)
    expect(page.getAttribute('src')).toBe('http://127.0.0.1:9/ext/tok/?x')
    expect(bridge.api.extensionProxyUrl).toHaveBeenCalledTimes(1)
  })

  it('T-U-060 the panel listens for no file or extension-list event that could reload it', async () => {
    await open()
    // Only `extension reload` and the user's Reload reach the page.
    expect(bridge.api.onExtensionPanelReload).toHaveBeenCalledTimes(1)
    const source = (await import('node:fs')).readFileSync('src/renderer/panels/ExtensionPanel.tsx', 'utf8')
    expect(source).not.toMatch(/onExtensionsChanged|onFsChange|fsWatch|onExtensionItemsChanged/)
  })
})
