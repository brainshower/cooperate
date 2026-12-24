// @vitest-environment jsdom
// Canvas and tab creation menus — built-in actions and ready extensions.
// Extensions REQ-051.2, .3 (Build Spec C-21): the canvas right-click menu and
// the tab bar's New tab ▸ carry one submenu per ready extension, with the same
// entries as its toolbar button, and what they make lands where the menu was
// used. The canvas takes its tool entries from ToolCreationProvider (Board ▸,
// Map ▸, then the extensions), so that is what is driven here.
// NO-TRACE: Canvas creation dialog routing is covered end-to-end in the sections-and-arranging Test Plan.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ reveal: vi.fn(async () => true), ensure: vi.fn(async (id: string) => id as string | null), located: null as null | { kind: string } }))
vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { entries: () => [], panelIdForPty: () => null, ptyIdForPanel: () => null, has: () => false, getEntry: () => undefined, dispose: vi.fn(), release: vi.fn(), disposeWorkspace: vi.fn(), resetRendering: vi.fn() },
}))
vi.mock(import('../lib/runAction'), () => ({ ensureWorkspaceFolder: h.ensure }))
vi.mock('../lib/workspace/panelReveal', () => ({ revealPanel: h.reveal, resolvePanelLocation: () => h.located }))

import type { NativeContextMenuItem } from '../../shared/electron-api'
import type { DockTabStack } from '../../shared/types'
import { extensionView, itemView } from '../extensions/extensionPanelHarness'
import { extensionMenuEntries, menuExtensions } from '../extensions/extensionCreateMenu'
import { useAppStore } from '../stores/appStore'
import { createDockStore } from '../stores/dockStore'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { createCanvasStore, getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { useExtensionsStore } from '../stores/extensionsStore'
import { useUIStore } from '../stores/uiStore'
import { useDockTabActions } from '../docking/useDockTabActions'
import { ToolCreationProvider, useToolCreation } from './ToolCreation'
import { canvasMenuItems } from './canvasContextMenu'

const ACTIONS = ['new', 'open', 'rename', 'archive', 'delete'] as const
const kind = (id: string, label: string, plural: string, single = false) => ({ kind: id, label, plural, actions: single ? ['open' as const] : [...ACTIONS], single, records: [] })
const STICKY = extensionView()
const TRACKER = extensionView({ id: 'client-tracker', name: 'Client Tracker', icon: 'address-book', itemKinds: [kind('pipeline', 'pipeline', 'pipelines'), kind('contact-list', 'contact list', 'contact lists')] })
const DASHBOARD = extensionView({ id: 'team-dashboard', name: 'Team Dashboard', icon: 'chart-bar', itemKinds: [kind('dashboard', 'dashboard', 'dashboards', true)] })
const SERVER = extensionView({ id: 'build-log', name: 'Build Log', serverBacked: true })
const manifest = (id: string, name: string) => ({ manifest: { id, name, panels: [{ id: 'main', label: name }] }, enabled: true, installed: true, source: 'sideload', rootDir: `/x/${id}` }) as never
const SUBMENUS = [
  { label: 'Sticky Board', submenu: [{ id: 'extension:sticky-board:new:board', label: 'New board…' }, { id: 'extension:sticky-board:open', label: 'Open…' }] },
  { label: 'Client Tracker', submenu: [
    { label: 'New', submenu: [{ id: 'extension:client-tracker:new:pipeline', label: 'Pipeline…' }, { id: 'extension:client-tracker:new:contact-list', label: 'Contact list…' }] },
    { id: 'extension:client-tracker:open', label: 'Open…' },
  ] },
  { label: 'Team Dashboard', submenu: [{ id: 'extension:team-dashboard:single:dashboard', label: 'Open' }] },
]

let host: HTMLDivElement, root: Root
const createPanel = vi.fn((..._args: unknown[]) => 'panel-new')
const itemAction = vi.fn(async (_request: unknown): Promise<unknown> => null)
const appInitial = useAppStore.getState()
let shown: NativeContextMenuItem[][]
let pick: string | null

function install(installed = [STICKY, extensionView({ id: 'being-checked', name: 'Being Checked', state: 'checking' }), TRACKER, DASHBOARD, SERVER]) {
  act(() => { useExtensionsStore.setState({ installed, entries: installed.map(view => manifest(view.id, view.name)), installedLoaded: true }) })
}

beforeEach(() => {
  shown = []; pick = null; createPanel.mockClear(); itemAction.mockReset(); itemAction.mockResolvedValue(null); h.reveal.mockClear(); h.located = null
  window.electronAPI = {
    showContextMenu: vi.fn(async (items: NativeContextMenuItem[]) => { shown.push(items); return pick }),
    mapState: vi.fn().mockResolvedValue({ workspaceId: 'ws', maps: {}, actors: [], humanActorId: 'human:one' }),
    boardState: vi.fn().mockResolvedValue({ workspaceId: 'ws', boards: [], templates: [] }),
    extensionList: vi.fn(async () => useExtensionsStore.getState().entries), extensionInstalled: vi.fn(async () => useExtensionsStore.getState().installed),
    extensionApprovals: vi.fn(async () => []), onExtensionsChanged: vi.fn(() => () => {}),
    extensionItemAction: itemAction, contextWindowId: () => 1,
  } as never
  useAppStore.setState({ workspaces: [{ id: 'ws', name: 'Proj', color: '', rootPath: '/tmp/proj', panels: {} } as never, { id: 'remote', name: 'Host', color: '', rootPath: 'cooperate-runtime://srv_1/home/me/proj', panels: {} } as never],
    selectedWorkspaceId: 'ws', createExtensionPanel: createPanel as never })
  useUIStore.setState({ extensionItemDialog: null })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); useAppStore.setState(appInitial, true); useExtensionsStore.setState({ installed: [], entries: [] }); useUIStore.setState({ extensionItemDialog: null }) })

describe('the canvas right-click menu', () => {
  let tools: ReturnType<typeof useToolCreation>
  function Probe() { tools = useToolCreation(); return null }
  const draw = (workspaceId = 'ws') => act(() => root.render(<ToolCreationProvider workspaceId={workspaceId} canvasPanelId="canvas-2"><Probe /></ToolCreationProvider>))

  it.each([
    { label: 'New Board…', form: 'New board' },
    { label: 'New Map…', form: 'New map' },
  ])('opens the $form form from its top-level canvas action', async ({ label, form }) => {
    draw()
    const menu = canvasMenuItems(createCanvasStore().getState(), false, null, [], await tools.menus())

    const action = menu.find(item => item.label === label)
    expect(action?.id).toBeDefined()
    // eslint-disable-next-line testing-library/no-unnecessary-act -- A provider action updates React outside Testing Library.
    await act(async () => { await tools.act(action?.id, { x: 123, y: 456 }) })

    expect(screen.getByRole('form', { name: form })).toBeInTheDocument()
  })

  it('T-U-128 has one submenu per ready extension after Board and Map, with the toolbar\'s entries', async () => {
    install(); draw()
    const menu = await tools.menus()
    expect(menu.map(item => item.label)).toEqual(['Board', 'Map', 'Sticky Board', 'Client Tracker', 'Team Dashboard', 'Build Log'])
    expect(menu.slice(2, 5)).toEqual(SUBMENUS)
    // The same entries as the toolbar button's menu, below its header.
    for (const extension of menuExtensions(useExtensionsStore.getState().installed, false)) {
      expect(menu.find(item => item.label === extension.name)!.submenu).toEqual(extensionMenuEntries(extension))
    }
  })

  it('T-U-128 with no ready extension the menu is Board and Map as before', async () => {
    install([extensionView({ state: 'checking' }), extensionView({ id: 'gone', name: 'Gone', removed: true })]); draw()
    expect((await tools.menus()).map(item => item.label)).toEqual(['Board', 'Map'])
  })

  it('T-U-128 an extension that declares no kinds has no submenu, and its old panel entry opens nothing', async () => {
    install([STICKY, extensionView({ id: 'old-tools', name: 'Old Tools', origin: 'legacy', itemKinds: [], recordKinds: [] })]); draw()
    expect((await tools.menus()).map(item => item.label)).toEqual(['Board', 'Map', 'Sticky Board'])
    await act(async () => { await tools.act('extension:old-tools:panel:main', { x: 1, y: 2 }) })
    expect(createPanel).not.toHaveBeenCalled()
  })

  it('T-U-128 in a remote workspace a server-backed extension is left out (REQ-013.2)', async () => {
    install(); draw('remote')
    expect((await tools.menus()).map(item => item.label)).toEqual(['Board', 'Map', 'Sticky Board', 'Client Tracker', 'Team Dashboard'])
  })

  it('T-U-128 New <kind>… and Open… carry the canvas and the point that was right-clicked; Open opens there', async () => {
    install(); draw()
    const place = { placement: { target: 'canvas', canvasPanelId: 'canvas-2' }, position: { x: 123, y: 456 } }
    await act(async () => { await expect(tools.act('extension:client-tracker:new:contact-list', { x: 123, y: 456 })).resolves.toBe(true) })
    expect(useUIStore.getState().extensionItemDialog).toEqual({ type: 'new', workspaceId: 'ws', extensionId: 'client-tracker', kind: 'contact-list', place })
    await act(async () => { await expect(tools.act('extension:sticky-board:open', { x: 123, y: 456 })).resolves.toBe(true) })
    expect(useUIStore.getState().extensionItemDialog).toEqual({ type: 'open', workspaceId: 'ws', extensionId: 'sticky-board', place })
    itemAction.mockResolvedValue(itemView({ id: 'itm_d00001', name: 'Team Dashboard', kind: 'dashboard', extension: 'team-dashboard' }))
    h.located = { kind: 'canvas' }
    await act(async () => { await expect(tools.act('extension:team-dashboard:single:dashboard', { x: 123, y: 456 })).resolves.toBe(true) })
    expect(createPanel).toHaveBeenCalledWith('ws', 'team-dashboard', 'main', { x: 123, y: 456 }, { target: 'canvas', canvasPanelId: 'canvas-2' }, 'Team Dashboard', { itemId: 'itm_d00001', recordId: null })
    // Anything else in the menu is not an extension's.
    await act(async () => { await expect(tools.act('auto-layout')).resolves.toBe(false) })
  })
})

describe('the tab bar\'s New tab ▸', () => {
  const STACK: DockTabStack = { type: 'tabs', id: 'stack-1', panelIds: ['term-1'], activeIndex: 0 }
  const dockStore = createDockStore()
  const dockPanel = vi.fn()
  let actions: ReturnType<typeof useDockTabActions>
  function Harness({ workspaceId }: { workspaceId: string }) {
    actions = useDockTabActions({ stack: STACK, zone: 'center', dockStoreApi: dockStore, workspaceId, getPanelProp: () => undefined })
    return null
  }
  const draw = (workspaceId = 'ws') => act(() => root.render(<CanvasStoreProvider store={getOrCreateCanvasStoreForPanel('new-tab-menu-cv')}><Harness workspaceId={workspaceId} /></CanvasStoreProvider>))
  const bar = () => { const el = document.createElement('div'); return { target: el, currentTarget: el, preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as React.MouseEvent }
  const SPLIT = [{ type: 'terminal' as const, label: 'Terminal' }, { type: 'editor' as const, label: 'Editor' }]
  async function rightClick(choose: string | null = null) {
    pick = choose
    await act(async () => { await actions.handleTabBarContextMenu(bar(), SPLIT) })
    return shown.at(-1)!.find(item => item.label === 'New Tab')!.submenu!
  }
  beforeEach(() => { dockPanel.mockClear(); dockStore.setState({ dockPanel: dockPanel as never }) })
  afterEach(() => { releaseCanvasStoreForPanel('new-tab-menu-cv') })

  it('T-U-128 lists the panel types, then the same submenu per ready extension', async () => {
    install(); draw()
    const submenu = await rightClick()
    expect(submenu.slice(0, 3)).toEqual([{ id: 'new:terminal', label: 'New Terminal', accelerator: 'CmdOrCtrl+T' }, { id: 'new:editor', label: 'New Document', accelerator: 'CmdOrCtrl+Shift+E' }, { type: 'separator' }])
    expect(submenu.slice(3, 6)).toEqual(SUBMENUS)
    expect(submenu.map(item => item.label ?? item.type)).toEqual(['New Terminal', 'New Document', 'separator', 'Sticky Board', 'Client Tracker', 'Team Dashboard', 'Build Log'])
  })

  it('T-U-128 with no ready extension New tab ▸ is the panel types only, and in a remote workspace a server-backed one is left out', async () => {
    install([]); draw()
    await expect(rightClick()).resolves.toEqual([{ id: 'new:terminal', label: 'New Terminal', accelerator: 'CmdOrCtrl+T' }, { id: 'new:editor', label: 'New Document', accelerator: 'CmdOrCtrl+Shift+E' }])
    install(); draw('remote')
    expect((await rightClick()).map(item => item.label ?? item.type)).toEqual(['New Terminal', 'New Document', 'separator', 'Sticky Board', 'Client Tracker', 'Team Dashboard'])
  })

  it('T-U-128 New <kind>… asks for the dialog; what it makes becomes a tab of the stack whose bar was clicked, with focus (no canvas needed)', async () => {
    install(); draw()
    await rightClick('extension:sticky-board:new:board')
    const dialog = useUIStore.getState().extensionItemDialog!
    expect(dialog).toMatchObject({ type: 'new', workspaceId: 'ws', extensionId: 'sticky-board', kind: 'board', place: { placement: { target: 'dock', zone: 'center' } } })
    expect(dialog.place.position).toBeUndefined()
    dialog.place.placed!('panel-new')
    expect(dockPanel).toHaveBeenCalledWith('panel-new', 'center', { type: 'tab', stackId: 'stack-1' })
  })

  it('T-U-128 Open for a kind with one item per workspace opens it as a tab of that stack and brings it forward', async () => {
    install(); draw()
    itemAction.mockResolvedValue(itemView({ id: 'itm_d00001', name: 'Team Dashboard', kind: 'dashboard', extension: 'team-dashboard' }))
    h.located = { kind: 'dock' }
    await rightClick('extension:team-dashboard:single:dashboard')
    await vi.waitFor(() => expect(h.reveal).toHaveBeenCalledWith('ws', 'panel-new', { retry: true }))
    expect(createPanel).toHaveBeenCalledWith('ws', 'team-dashboard', 'main', undefined, { target: 'dock', zone: 'center' }, 'Team Dashboard', { itemId: 'itm_d00001', recordId: null })
    expect(dockPanel).toHaveBeenCalledWith('panel-new', 'center', { type: 'tab', stackId: 'stack-1' })
  })
})
