// @vitest-environment jsdom
// Extensions REQ-051.1, .6 (Build Spec C-20): the toolbar's button per ready
// extension and the native menu it opens.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ reveal: vi.fn(async () => true), ensure: vi.fn(async (id: string) => id as string | null) }))
vi.mock('../lib/runAction', () => ({ ensureWorkspaceFolder: h.ensure }))
vi.mock('../lib/workspace/panelReveal', () => ({ revealPanel: h.reveal, resolvePanelLocation: () => ({ kind: 'canvas', canvasPanelId: 'canvas-2' }) }))
vi.mock('../ui/Tooltip', () => ({ Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</> }))

import type { NativeContextMenuItem } from '../../shared/electron-api'
import type { ExtensionView } from '../../shared/extensionData'
import { extensionView, itemView } from '../extensions/extensionPanelHarness'
import { useAppStore } from '../stores/appStore'
import { useExtensionsStore } from '../stores/extensionsStore'
import { useUIStore } from '../stores/uiStore'
import { ExtensionToolButtons } from './ExtensionToolButtons'

const ACTIONS = ['new', 'open', 'rename', 'archive', 'delete'] as const
const kind = (id: string, label: string, plural: string, single = false) => ({ kind: id, label, plural, actions: single ? ['open' as const] : [...ACTIONS], single, records: [] })
const STICKY = extensionView()
const TRACKER = extensionView({ id: 'client-tracker', name: 'Client Tracker', icon: 'address-book', itemKinds: [kind('pipeline', 'pipeline', 'pipelines'), kind('contact-list', 'contact list', 'contact lists')] })
const DASHBOARD = extensionView({ id: 'team-dashboard', name: 'Team Dashboard', icon: 'chart-bar', itemKinds: [kind('dashboard', 'dashboard', 'dashboards', true)] })
const manifest = (id: string, name: string, panels = [{ id: 'main', label: name }]) => ({ manifest: { id, name, panels }, enabled: true, installed: true, source: 'sideload', rootDir: `/x/${id}` }) as never

let host: HTMLDivElement, root: Root
let shown: NativeContextMenuItem[][]
let pick: string | null
const createPanel = vi.fn((..._args: unknown[]) => 'panel-new')
const itemAction = vi.fn(async (_request: unknown): Promise<unknown> => null)
const appInitial = useAppStore.getState()

function install(installed: ExtensionView[], entries = installed.map(view => manifest(view.id, view.name))) {
  act(() => { useExtensionsStore.setState({ installed, entries, installedLoaded: true }) })
}
const buttons = () => [...host.querySelectorAll<HTMLButtonElement>('[data-extension-tool]')]
const button = (id: string) => host.querySelector<HTMLButtonElement>(`[data-extension-tool="${id}"]`)!
async function click(id: string, choose: string | null = null) {
  pick = choose
  await act(async () => { button(id).click(); await new Promise(resolve => setTimeout(resolve, 0)) })
  return shown.at(-1)!
}

beforeEach(() => {
  shown = []; pick = null; createPanel.mockClear(); itemAction.mockReset(); itemAction.mockResolvedValue(null); h.reveal.mockClear(); h.ensure.mockClear()
  window.electronAPI = {
    showContextMenu: vi.fn(async (items: NativeContextMenuItem[]) => { shown.push(items); return pick }),
    extensionList: vi.fn(async () => useExtensionsStore.getState().entries), extensionInstalled: vi.fn(async () => useExtensionsStore.getState().installed),
    extensionApprovals: vi.fn(async () => []), onExtensionsChanged: vi.fn(() => () => {}),
    extensionItemAction: itemAction, contextWindowId: () => 1,
  } as never
  useAppStore.setState({ workspaces: [{ id: 'ws', name: 'Proj', color: '', rootPath: '/tmp/proj', panels: {} } as never, { id: 'remote', name: 'Host', color: '', rootPath: 'cooperate-runtime://srv_1/home/me/proj', panels: {} } as never],
    selectedWorkspaceId: 'ws', createExtensionPanel: createPanel as never })
  useUIStore.setState({ extensionItemDialog: null })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root.render(<ExtensionToolButtons workspaceId="ws" canvasPanelId="canvas-2" />))
})
afterEach(() => { act(() => root.unmount()); host.remove(); useAppStore.setState(appInitial, true); useExtensionsStore.setState({ installed: [], entries: [] }); useUIStore.setState({ extensionItemDialog: null }) })

describe('the toolbar\'s extension buttons', () => {
  it('T-U-127 one kind → the extension\'s name, New <kind>… and Open…', async () => {
    install([STICKY])
    expect(buttons().map(item => item.getAttribute('aria-label'))).toStrictEqual(['Sticky Board'])
    await expect(click('sticky-board')).resolves.toStrictEqual([
      { label: 'Sticky Board', enabled: false },
      { id: 'extension:sticky-board:new:board', label: 'New board…' },
      { id: 'extension:sticky-board:open', label: 'Open…' },
    ])
  })

  it('T-U-127 several kinds → New ▸ with <Kind>… per kind in declared order, then Open…', async () => {
    install([TRACKER])
    await expect(click('client-tracker')).resolves.toStrictEqual([
      { label: 'Client Tracker', enabled: false },
      { label: 'New', submenu: [
        { id: 'extension:client-tracker:new:pipeline', label: 'Pipeline…' },
        { id: 'extension:client-tracker:new:contact-list', label: 'Contact list…' },
      ] },
      { id: 'extension:client-tracker:open', label: 'Open…' },
    ])
  })

  it('T-U-127 a kind with one item per workspace → only Open, which opens that item on this canvas', async () => {
    install([DASHBOARD])
    itemAction.mockResolvedValue(itemView({ id: 'itm_d00001', name: 'Team Dashboard', kind: 'dashboard', extension: 'team-dashboard' }))
    await expect(click('team-dashboard', 'extension:team-dashboard:single:dashboard')).resolves.toStrictEqual([
      { label: 'Team Dashboard', enabled: false },
      { id: 'extension:team-dashboard:single:dashboard', label: 'Open' },
    ])
    await vi.waitFor(() => expect(createPanel).toHaveBeenCalledTimes(1))
    expect(itemAction).toHaveBeenCalledWith({ action: 'single', workspaceId: 'ws', extensionId: 'team-dashboard', kind: 'dashboard' })
    expect(createPanel).toHaveBeenCalledWith('ws', 'team-dashboard', 'main', undefined, { target: 'canvas', canvasPanelId: 'canvas-2' }, 'Team Dashboard', { itemId: 'itm_d00001', recordId: null })
    expect(useUIStore.getState().extensionItemDialog).toBeNull()
  })

  it('T-U-127 a kind that can\'t be made new has no New entry; one beside a kind with one item says which it opens', async () => {
    install([extensionView({ itemKinds: [{ ...kind('board', 'board', 'boards'), actions: ['open', 'rename'] }, kind('inbox', 'inbox', 'inboxes', true)] })])
    await expect(click('sticky-board')).resolves.toStrictEqual([
      { label: 'Sticky Board', enabled: false },
      { id: 'extension:sticky-board:open', label: 'Open…' },
      { id: 'extension:sticky-board:single:inbox', label: 'Open inbox' },
    ])
  })

  it('T-U-127 New <kind>… and Open… ask for their dialog with this canvas as the place; a dismissed menu does nothing', async () => {
    install([STICKY])
    await click('sticky-board', null)
    expect(useUIStore.getState().extensionItemDialog).toBeNull()
    await click('sticky-board', 'extension:sticky-board:new:board')
    expect(useUIStore.getState().extensionItemDialog).toStrictEqual({ type: 'new', workspaceId: 'ws', extensionId: 'sticky-board', kind: 'board', place: { placement: { target: 'canvas', canvasPanelId: 'canvas-2' } } })
    await click('sticky-board', 'extension:sticky-board:open')
    expect(useUIStore.getState().extensionItemDialog).toStrictEqual({ type: 'open', workspaceId: 'ws', extensionId: 'sticky-board', place: { placement: { target: 'canvas', canvasPanelId: 'canvas-2' } } })
    expect(createPanel).not.toHaveBeenCalled()
  })

  it('T-U-127 only ready extensions get a button: none while one is being checked, none once it is removed, none when nothing is installed', () => {
    expect(buttons()).toStrictEqual([])
    install([extensionView({ state: 'checking' }), extensionView({ id: 'gone', name: 'Gone', removed: true }), TRACKER])
    expect(buttons().map(item => item.dataset.extensionTool)).toStrictEqual(['client-tracker'])
    install([extensionView({ state: 'ready' }), TRACKER])
    expect(buttons().map(item => item.dataset.extensionTool)).toStrictEqual(['sticky-board', 'client-tracker'])
  })

  it('T-U-127 the button and its menu follow the name and icon the user saved, at once', async () => {
    install([STICKY])
    const before = button('sticky-board').querySelector('svg')!.innerHTML
    install([{ ...STICKY, name: 'Loose notes', icon: 'lightbulb' }])
    expect(button('sticky-board').getAttribute('aria-label')).toBe('Loose notes')
    expect(button('sticky-board').querySelector('svg')!.innerHTML).not.toBe(before)
    expect((await click('sticky-board'))[0]).toStrictEqual({ label: 'Loose notes', enabled: false })
    // An icon name the library doesn't have still draws a button.
    install([{ ...STICKY, icon: 'no-such-glyph' }])
    expect(button('sticky-board').querySelector('svg')).not.toBeNull()
  })

  it('T-U-127 in a remote workspace a server-backed extension has no button; a frontend-only one has (REQ-013.1, .2)', () => {
    const SERVER = extensionView({ id: 'build-log', name: 'Build Log', serverBacked: true })
    install([STICKY, SERVER])
    expect(buttons().map(item => item.dataset.extensionTool)).toStrictEqual(['sticky-board', 'build-log'])
    act(() => root.render(<ExtensionToolButtons workspaceId="remote" canvasPanelId="canvas-2" />))
    expect(buttons().map(item => item.dataset.extensionTool)).toStrictEqual(['sticky-board'])
  })

  it('T-U-127 an extension that declares no kinds (one from before items existed) has no button, enabled with panels or not', () => {
    const OLD = extensionView({ id: 'old-tools', name: 'Old Tools', origin: 'legacy', itemKinds: [], recordKinds: [] })
    install([OLD, STICKY], [manifest('old-tools', 'Old Tools', [{ id: 'graph', label: 'Graph' }, { id: 'table', label: 'Table' }]), manifest('sticky-board', 'Sticky Board')])
    expect(buttons().map(item => item.dataset.extensionTool)).toStrictEqual(['sticky-board'])
    install([OLD], [])
    expect(buttons()).toStrictEqual([])
  })

  it('T-U-127 a panel entry id of the old kind opens nothing', async () => {
    install([STICKY])
    await click('sticky-board', 'extension:old-tools:panel:table')
    expect(createPanel).not.toHaveBeenCalled()
    expect(useUIStore.getState().extensionItemDialog).toBeNull()
  })

  it('T-U-020 with no canvas (the tabs-only rail) the dialog is asked for with no place, so the item opens as a tab', async () => {
    act(() => root.render(<ExtensionToolButtons workspaceId="ws" canvasPanelId={null} tooltipPlacement="left" size="rail" />))
    install([STICKY])
    expect(button('sticky-board').className).toContain('w-8 h-8')
    await click('sticky-board', 'extension:sticky-board:new:board')
    expect(useUIStore.getState().extensionItemDialog).toStrictEqual({ type: 'new', workspaceId: 'ws', extensionId: 'sticky-board', kind: 'board', place: {} })
  })
})
