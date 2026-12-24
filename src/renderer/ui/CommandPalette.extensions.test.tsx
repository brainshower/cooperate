// @vitest-environment jsdom
// Extensions REQ-051.4, .6 (Build Spec C-22): the palette's commands for each
// ready extension, found by the extension's name.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ reveal: vi.fn(async () => true), ensure: vi.fn(async (id: string) => id as string | null) }))
vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { entries: () => [], panelIdForPty: () => null, getEntry: vi.fn(), has: () => false } }))
vi.mock('../lib/runAction', () => ({ runAction: vi.fn(async () => {}), ensureWorkspaceFolder: h.ensure }))
vi.mock('../lib/workspace/panelReveal', () => ({ revealPanel: h.reveal, resolvePanelLocation: () => ({ kind: 'dock' }) }))

import { CommandPalette } from './CommandPalette'
import { WindowTypeContext } from '../stores/WindowTypeContext'
import { useUIStore } from '../stores/uiStore'
import { useAppStore } from '../stores/appStore'
import { useExtensionsStore } from '../stores/extensionsStore'
import { extensionView, itemView } from '../extensions/extensionPanelHarness'

const ACTIONS = ['new', 'open', 'rename', 'archive', 'delete'] as const
const kind = (id: string, label: string, plural: string, single = false) => ({ kind: id, label, plural, actions: single ? ['open' as const] : [...ACTIONS], single, records: [] })
const STICKY = extensionView()
const TRACKER = extensionView({ id: 'client-tracker', name: 'Client Tracker', icon: 'address-book', itemKinds: [kind('pipeline', 'pipeline', 'pipelines'), kind('contact-list', 'contact list', 'contact lists')] })
const DASHBOARD = extensionView({ id: 'team-dashboard', name: 'Team Dashboard', icon: 'chart-bar', itemKinds: [kind('dashboard', 'dashboard', 'dashboards', true)] })
const SERVER = extensionView({ id: 'build-log', name: 'Build Log', serverBacked: true })
const manifest = (id: string, name: string) => ({ manifest: { id, name, panels: [{ id: 'main', label: name }] }, enabled: true, installed: true, source: 'sideload', rootDir: `/x/${id}` }) as never

let host: HTMLDivElement, root: Root
const appInitial = useAppStore.getState()
const createPanel = vi.fn((..._args: unknown[]) => 'panel-new')
const itemAction = vi.fn(async (_request: unknown): Promise<unknown> => null)
const input = () => host.querySelector('input')!
const rows = () => [...host.querySelectorAll<HTMLElement>('[data-palette-command^="extension:"]')]
const titles = () => rows().map(row => row.textContent)
const command = (id: string) => host.querySelector<HTMLElement>(`[data-palette-command="${id}"]`)!
function draw() { act(() => root.render(<WindowTypeContext.Provider value="main"><CommandPalette /></WindowTypeContext.Provider>)) }
function query(value: string) {
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value); input().dispatchEvent(new Event('input', { bubbles: true })) })
}
function install(installed = [STICKY, TRACKER, DASHBOARD]) {
  act(() => { useExtensionsStore.setState({ installed, entries: installed.map(view => manifest(view.id, view.name)), installedLoaded: true }) })
}

beforeEach(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn()
  createPanel.mockClear(); itemAction.mockReset(); itemAction.mockResolvedValue(null); h.reveal.mockClear()
  window.electronAPI = {
    extensionList: vi.fn(async () => useExtensionsStore.getState().entries), extensionInstalled: vi.fn(async () => useExtensionsStore.getState().installed),
    extensionApprovals: vi.fn(async () => []), onExtensionsChanged: vi.fn(() => () => {}), extensionItemAction: itemAction, contextWindowId: () => 1,
    fsSearch: vi.fn(async () => []),
  } as never
  useAppStore.setState({ workspaces: [{ id: 'ws', name: 'Proj', color: '', rootPath: '/tmp/p', panels: {} } as never, { id: 'remote', name: 'Host', color: '', rootPath: 'cooperate-runtime://srv_1/home/me/proj', panels: {} } as never],
    selectedWorkspaceId: 'ws', createExtensionPanel: createPanel as never })
  useUIStore.setState({ extensionItemDialog: null })
  useUIStore.getState().setShowCommandPalette(true)
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount()); host.remove()
  useUIStore.getState().setShowCommandPalette(false)
  useUIStore.setState({ extensionItemDialog: null })
  useExtensionsStore.setState({ installed: [], entries: [] })
  useAppStore.setState(appInitial, true)
})

describe('the palette\'s extension commands', () => {
  it('T-U-129: New per kind, Open… per extension, and Open for a kind with one item per workspace', () => {
    install(); draw()
    expect(titles()).toStrictEqual([
      'Sticky Board: New board…', 'Sticky Board: Open…',
      'Client Tracker: New pipeline…', 'Client Tracker: New contact list…', 'Client Tracker: Open…',
      'Team Dashboard: Open',
    ])
    expect(rows().map(row => row.dataset.paletteCommand)).toStrictEqual([
      'extension:sticky-board:new:board', 'extension:sticky-board:open',
      'extension:client-tracker:new:pipeline', 'extension:client-tracker:new:contact-list', 'extension:client-tracker:open',
      'extension:team-dashboard:single:dashboard',
    ])
    // Each row carries the extension's own icon.
    for (const row of rows()) expect(row.querySelector('svg')).not.toBeNull()
  })

  it('T-U-129: they are found by the extension\'s name, and by what they make', () => {
    install(); draw()
    query('client tr')
    expect(titles()).toStrictEqual(['Client Tracker: New pipeline…', 'Client Tracker: New contact list…', 'Client Tracker: Open…'])
    query('contact list')
    expect(titles()).toStrictEqual(['Client Tracker: New contact list…'])
    query('no extension is called this')
    expect(titles()).toStrictEqual([])
  })

  it('T-U-129: only ready extensions have commands, under the name the user saved; none are listed when nothing is installed', () => {
    draw()
    expect(titles()).toStrictEqual([])
    install([extensionView({ state: 'checking' }), extensionView({ id: 'gone', name: 'Gone', removed: true }), { ...TRACKER, name: 'Clients' }])
    expect(titles()).toStrictEqual(['Clients: New pipeline…', 'Clients: New contact list…', 'Clients: Open…'])
    query('client tracker')
    expect(titles()).toStrictEqual([])
    query('clients')
    expect(titles()).toHaveLength(3)
  })

  it('T-U-129: an extension that declares no kinds has no commands', () => {
    install([extensionView({ id: 'old-tools', name: 'Old Tools', origin: 'legacy', itemKinds: [], recordKinds: [] }), STICKY]); draw()
    expect(titles()).toStrictEqual(['Sticky Board: New board…', 'Sticky Board: Open…'])
    query('old tools')
    expect(titles()).toStrictEqual([])
  })

  it('T-U-129: in a remote workspace a server-backed extension has no commands; a frontend-only one has (REQ-013.1, .2)', () => {
    install([STICKY, SERVER]); draw()
    expect(titles()).toStrictEqual(['Sticky Board: New board…', 'Sticky Board: Open…', 'Build Log: New board…', 'Build Log: Open…'])
    act(() => { useAppStore.setState({ selectedWorkspaceId: 'remote' }) })
    expect(titles()).toStrictEqual(['Sticky Board: New board…', 'Sticky Board: Open…'])
  })

  it('T-U-129: New <kind>… and Open… ask for their dialog in the selected workspace; Open opens the one item', async () => {
    install(); draw()
    act(() => command('extension:client-tracker:new:pipeline').click())
    await vi.waitFor(() => expect(useUIStore.getState().extensionItemDialog).toMatchObject({ type: 'new', workspaceId: 'ws', extensionId: 'client-tracker', kind: 'pipeline' }))
    expect(useUIStore.getState().showCommandPalette).toBe(false)

    act(() => { useUIStore.getState().setShowCommandPalette(true) }); draw()
    act(() => command('extension:sticky-board:open').click())
    await vi.waitFor(() => expect(useUIStore.getState().extensionItemDialog).toMatchObject({ type: 'open', workspaceId: 'ws', extensionId: 'sticky-board' }))

    act(() => { useUIStore.getState().setShowCommandPalette(true); useUIStore.setState({ extensionItemDialog: null }) }); draw()
    itemAction.mockResolvedValue(itemView({ id: 'itm_d00001', name: 'Team Dashboard', kind: 'dashboard', extension: 'team-dashboard' }))
    act(() => command('extension:team-dashboard:single:dashboard').click())
    await vi.waitFor(() => expect(createPanel).toHaveBeenCalledTimes(1))
    expect(createPanel.mock.calls[0]!.slice(0, 3)).toStrictEqual(['ws', 'team-dashboard', 'main'])
    expect(createPanel.mock.calls[0]!.slice(5)).toStrictEqual(['Team Dashboard', { itemId: 'itm_d00001', recordId: null }])
    await vi.waitFor(() => expect(h.reveal).toHaveBeenCalledWith('ws', 'panel-new', { retry: true }))
    expect(useUIStore.getState().extensionItemDialog).toBeNull()
  })
})
