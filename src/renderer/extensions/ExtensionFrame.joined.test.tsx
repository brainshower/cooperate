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
import { createHost, EXTENSION_ID, extensionView, guest, installBridge, ITEM_ID, resetWindow, type Bridge } from './extensionPanelHarness'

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

  it('GAP-056: an extension on the server\'s list that the server can\'t serve shows the server\'s error with Reload, not not-on-server, and asks once', async () => {
    bridge.proxy = async () => ({ error: t('panels:extension.notFound'), messageRef: { key: 'panels:extension.notFound' } }) as never
    await open()
    expect(mode()).toBe('content')
    expect(host.element.querySelector('[data-extension-state="broken"]')).not.toBeNull()
    expect(host.element.querySelector('[data-extension-state="not-on-server"]')).toBeNull()
    expect(host.button(t('extensions:states.broken.reload'))).toBeDefined()
    expect(bridge.api.extensionProxyUrl).toHaveBeenCalledOnce()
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
