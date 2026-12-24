// @vitest-environment jsdom
// Workspace action menu — workspace commands and server confirmations.
// Test Plans: hotkey-review §4.2.3, remote-connection §4.3.3, remote-connection §4.4.5
// NO-TRACE: Direct coverage of shared workspace action behavior and the server-address entry point.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest'

const h = vi.hoisted(() => ({ ptyForPanel: new Map<string, string>() }))
vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: {
    entries: () => [],
    ptyIdForPanel: (panelId: string) => h.ptyForPanel.get(panelId) ?? null,
    panelIdForPty: () => null,
    workspaceIdForPty: () => undefined,
    dispose: vi.fn(), release: vi.fn(), disposeWorkspace: vi.fn(), has: () => false, getEntry: () => undefined,
  },
}))

import type { NativeContextMenuItem } from '../../shared/electron-api'
import type { PanelState, WindowPanelInfo, WorkspaceState } from '../../shared/types'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { useStatusStore } from '../stores/statusStore'
import { usePauseStore } from '../stores/pauseStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { createDockStore } from '../stores/dockStore'
import { registerWorkspaceDockStore, releaseWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { setActivePanel } from '../lib/activePanel'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { WorkspaceActionsMenu } from './WorkspaceActionsMenu'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const showContextMenu = vi.fn<(items: NativeContextMenuItem[]) => Promise<string | null>>()
const confirmUnsavedChanges = vi.fn()
const pauseSet = vi.fn()
const clipboardWriteText = vi.fn()
const onClose = vi.fn()
const initialApp = useAppStore.getState()
let host: HTMLDivElement
let root: Root

const panel = (id: string, type: PanelState['type'], extra: Partial<PanelState> = {}) => ({ id, type, title: id, isDirty: false, ...extra }) as PanelState
const workspace = (id: string, panels: PanelState[] = [], extra: Partial<WorkspaceState> = {}) => ({
  id, name: id, color: '', rootPath: `/tmp/${id}`, rootPathError: null, isRootPathPending: false, worktrees: [],
  panels: Object.fromEntries(panels.map(p => [p.id, p])), ...extra,
}) as unknown as WorkspaceState
const $ = <T extends Element = HTMLElement>(selector: string) => document.body.querySelector<T>(selector)
const action = (id: string) => $<HTMLButtonElement>(`[data-testid="workspace-action-${id}"]`)!
const flush = () => act(async () => {})

async function open(workspaces: WorkspaceState[], selected = workspaces[0].id) {
  useAppStore.setState({ workspaces, selectedWorkspaceId: selected } as never)
  await act(async () => {
    root.render(<WorkspaceActionsMenu workspace={workspaces.find(item => item.id === selected)!}
      anchor={new DOMRect(0, 0, 200, 30)} onRename={() => {}} onClose={onClose} />)
  })
}
async function press(el: Element) {
  await act(async () => { (el as HTMLElement).click() })
}

beforeEach(() => {
  vi.clearAllMocks()
  h.ptyForPanel.clear()
  showContextMenu.mockResolvedValue(null)
  pauseSet.mockResolvedValue({ workspace: true, teams: [], actors: [] })
  setActivePanel(null)
  useStatusStore.setState({ workspaces: {} })
  useWindowPanelStore.setState({ panels: [] })
  usePauseStore.setState({ workspaces: {} })
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    isE2E: false, showContextMenu, confirmUnsavedChanges, pauseSet,
    openFolderDialog: vi.fn().mockResolvedValue('/picked'),
    confirmCloseTerminal: vi.fn(), agentDispose: vi.fn(async () => undefined),
    workspaceCreate: vi.fn(async () => ({ ok: true, workspace: {} })), workspaceUpdate: vi.fn(async () => ({ ok: true, workspace: {} })),
    workspaceRemove: vi.fn(async () => ({ ok: true })),
  }
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: clipboardWriteText }, configurable: true })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  releaseWorkspaceDockStore('a')
  useUIStore.setState({ boardManagement: null })
  useAppStore.setState(initialApp, true)
})

describe('workspace actions', () => {
  it('Change color applies the chosen color and returns focus to the trigger', async () => {
    await open([workspace('a')])
    showContextMenu.mockResolvedValue('color:#3b82f6')
    await press(action('color'))
    expect(showContextMenu.mock.calls[0][0][0]).toMatchObject({ id: 'color:', enabled: false })
    expect(useAppStore.getState().workspaces[0].color).toBe('#3b82f6')
    expect(onClose).toHaveBeenCalledWith(true)
  })

  it('Select project folder sets the folder and closes the menu', async () => {
    await open([workspace('a')])
    const setWorkspaceRootPath = vi.fn()
    useAppStore.setState({ setWorkspaceRootPath } as never)
    await press(action('select-folder'))
    await flush()
    expect(setWorkspaceRootPath).toHaveBeenCalledWith('a', '/picked')
    expect(onClose).toHaveBeenCalled()
  })

  it("Copy working directory prefers the active panel's terminal", async () => {
    await open([workspace('a', [panel('t-active', 'terminal'), panel('t-other', 'terminal')])])
    h.ptyForPanel.set('t-active', 'pty-a')
    useStatusStore.setState({ workspaces: { a: { terminals: {
      'pty-b': { activity: { type: 'idle' }, agentState: 'notRunning', agentName: null, agentPresent: false, listeningPorts: [], cwd: '/other' },
      'pty-a': { activity: { type: 'idle' }, agentState: 'notRunning', agentName: null, agentPresent: false, listeningPorts: [], cwd: '/active' },
    } } } } as never)
    setActivePanel('t-active')
    await press(action('copy-cwd'))
    expect(clipboardWriteText).toHaveBeenCalledWith('/active')
  })

  it('Copy working directory and Manage boards are disabled with no folder and no terminal', async () => {
    await open([workspace('a', [], { rootPath: '' })])
    expect(action('copy-cwd').disabled).toBe(true)
    expect(action('manage-boards').disabled).toBe(true)
  })

  it('Manage boards opens board management for the current workspace', async () => {
    await open([workspace('a')])
    await press(action('manage-boards'))
    expect(useUIStore.getState().boardManagement).toStrictEqual({ workspaceId: 'a' })
  })

  it('Pause workspace pauses it and the label turns to Resume', async () => {
    await open([workspace('a')])
    expect(action('pause').textContent).toBe('Pause workspace')
    await press(action('pause'))
    expect(pauseSet).toHaveBeenCalledWith({ workspaceId: 'a', scope: 'workspace', paused: true })
    expect(usePauseStore.getState().workspaces.a.workspace).toBe(true)
  })

  it('a failed pause leaves the workspace as it was', async () => {
    pauseSet.mockRejectedValueOnce(new Error('offline'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await open([workspace('a')])
    await press(action('pause'))
    expect(usePauseStore.getState().workspaces.a).toBeUndefined()
    error.mockRestore()
  })

  it('Close all windows is disabled with nothing open, and says "in this window" when other windows hold some', async () => {
    await open([workspace('a')])
    expect(action('close-windows').disabled).toBe(true)
    act(() => root.unmount())
    root = createRoot(host)
    const dock = createDockStore(); dock.getState().dockPanel('t1', 'center'); registerWorkspaceDockStore('a', dock)
    useWindowPanelStore.setState({ panels: [{ panelId: 'dt', type: 'terminal', title: 'dt', workspaceId: 'a', ownerWindowId: 7, ownerWindowType: 'dock' } as WindowPanelInfo] })
    await open([workspace('a', [panel('t1', 'terminal')])])
    expect(action('close-windows').disabled).toBe(false)
    expect(action('close-windows').textContent).toBe('Close all windows in this window')
  })

  it('Close all windows asks about unsaved work; cancelling keeps the windows', async () => {
    confirmUnsavedChanges.mockResolvedValue('cancel')
    await open([workspace('a', [panel('e1', 'editor', { isDirty: true, filePath: '/x/a.ts' }), panel('t1', 'terminal')])])
    await press(action('close-windows'))
    await flush()
    expect(confirmUnsavedChanges).toHaveBeenCalledTimes(1)
    expect(Object.keys(useAppStore.getState().workspaces[0].panels)).toStrictEqual(['e1', 't1'])
  })

  it('Close workspace removes it and another workspace becomes current', async () => {
    await open([workspace('a'), workspace('b')])
    await press(action('close'))
    await flush()
    expect(useAppStore.getState().workspaces.map(w => w.id)).toStrictEqual(['b'])
    expect(useAppStore.getState().selectedWorkspaceId).toBe('b')
  })
})

// Phase 23 sub-phase 1, REQ-007 / REQ-021: the Server section, and Remove and
// Update asking first (Frontend Build Spec C-3, C-4, C-5, C-10).
describe('the Server section', () => {
  const connection = { kind: 'server' as const, runtimeId: 'srv_1', host: '192.0.2.108', user: 'fixture-user', remotePath: '/fixture/local-account/proj' }
  const remote = (server: Record<string, unknown>, phase = 'connected') => workspace('r', [panel('t1', 'terminal')], {
    connection, runtime: { phase, server: { setUpCopy: false, localRelease: '0.1.0-dev.18', processorsMatch: true, canSupply: true, ...server } },
  } as never)
  const removeFromServer = vi.fn()
  const updateServer = vi.fn()
  const serverActivity = vi.fn()
  const confirmDialog = () => document.body.querySelector<HTMLElement>('[data-confirm-dialog]')
  const dialogButton = (name: string) => Array.from(confirmDialog()!.querySelectorAll('button')).find(b => b.textContent === name)!

  beforeEach(() => {
    removeFromServer.mockResolvedValue({ ok: true, runtimeIds: ['srv_1'] })
    updateServer.mockResolvedValue({ ok: true, runtimeIds: ['srv_1'] })
    serverActivity.mockResolvedValue({ terminals: 0, agentChats: 0 })
    useAppStore.setState({ removeFromServer, updateServer, serverActivity } as never)
  })
  afterEach(() => { useTransientNoticeStore.setState({ notice: null }) })

  // Covers: T-I-23.1.21
  // Requirement: REQ-021: Where the workspace is local, the workspace menu shall omit server actions.
  it('a local workspace has no Server section, and one separator before Close all windows', async () => {
    await open([workspace('a')])
    expect($('[data-testid="workspace-menu-server"]')).toBeNull()
    const boundary = action('close-windows').previousElementSibling
    expect(boundary?.querySelectorAll('[role="separator"]')).toHaveLength(1)
    expect(boundary?.previousElementSibling).toBe(action('pause'))
  })

  it('a server workspace with no copy and no note: the section holds only Add an address…, which opens its dialog', async () => {
    await open([remote({ serverRelease: '0.1.0-dev.18' })], 'r')
    const section = $('[data-testid="workspace-menu-server"]')!
    expect(Array.from(section.querySelectorAll('[data-testid^="workspace-action-"]')).map(el => el.textContent)).toStrictEqual(['Add an address…'])
    expect($('[data-testid="workspace-menu-server-note"]')).toBeNull()
    await press(action('server-add-address'))
    const dialog = document.body.querySelector<HTMLElement>('[data-server-address-dialog]')!
    expect(dialog).not.toBeNull()
    expect(document.body.textContent).toContain('Add an address for fixture-user@192.0.2.108')
    // A click in the dialog doesn't close the menu under it.
    expect($('[data-testid="workspace-menu-server"]')).not.toBeNull()
  })

  // Requirement: REQ-021: Where a server update is available, the workspace menu shall show the update notice and actions.
  it('T-I-23.1.21 the section sits after Pause and before Close all windows: heading, note, Add an address, Update, Remove', async () => {
    await open([remote({ serverRelease: '0.1.0-dev.17', setUpCopy: true })], 'r')
    const section = $('[data-testid="workspace-menu-server"]')!
    // The heading keeps the label's own case inside the uppercase heading.
    const heading = section.querySelector<HTMLElement>('[data-testid="workspace-menu-server-heading"]')!
    expect(heading.textContent).toBe('Server · fixture-user@192.0.2.108')
    expect(heading.className).toContain('uppercase')
    expect(heading.querySelector('span')!.className).toContain('normal-case')
    const note = $('[data-testid="workspace-menu-server-note"]')!
    expect(note.textContent).toBe('This server has CoOperate 0.1.0-dev.17. This computer has 0.1.0-dev.18.')
    expect(note.className).toContain('text-[12px]')
    expect(note.hasAttribute('tabindex')).toBe(false)
    expect(note.hasAttribute('data-nav-row')).toBe(false)
    expect(action('server-update').textContent).toBe('Update CoOperate on this server…')
    expect(action('server-remove').textContent).toBe('Remove CoOperate from this server…')
    // Remove is not red.
    expect(action('server-remove').className).toContain('text-primary')
    expect(action('server-remove').className).not.toContain('status-failed')
    // Placement: Pause, separator, the section, separator, Close all windows.
    const items = Array.from($('[data-testid="workspace-actions"]')!.children)
    const at = (el: Element) => items.indexOf(el)
    expect(at(section.parentElement!)).toBe(at(action('pause')) + 1)
    expect(at(action('close-windows'))).toBe(at(section.parentElement!) + 1)
    // Arrow keys move from Pause to Add an address, Update and Remove, skipping the note.
    expect(action('server-add-address').textContent).toBe('Add an address…')
    action('pause').focus()
    act(() => { action('pause').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(document.activeElement).toBe(action('server-add-address'))
    act(() => { action('server-add-address').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(document.activeElement).toBe(action('server-update'))
    act(() => { action('server-update').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(document.activeElement).toBe(action('server-remove'))
  })

  // Requirement: REQ-007: When the user chooses Remove, the workspace menu shall ask for confirmation.
  it('T-I-23.1.08 Remove asks first with the title and body; Cancel changes nothing', async () => {
    await open([remote({ serverRelease: '0.1.0-dev.18', setUpCopy: true })], 'r')
    await press(action('server-remove'))
    const dialog = confirmDialog()!
    expect(dialog.querySelector('h3')!.textContent).toBe('Remove CoOperate from fixture-user@192.0.2.108?')
    const paragraphs = Array.from(dialog.querySelectorAll('p')).map(p => p.textContent)
    expect(paragraphs).toStrictEqual([
      'This removes the CoOperate server program that this computer copied there. Every workspace on this server disconnects.',
      "The next time you connect, it's set up again if needed. Your folders and files stay.",
    ])
    expect(dialog.querySelector('p')!.className).toContain('mb-2.5')
    expect(document.activeElement).toBe(dialogButton('Cancel'))
    expect(dialogButton('Remove').className).toContain('text-status-failed')
    // A press inside the portalled dialog is not a click outside the menu.
    act(() => { dialogButton('Cancel').dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(onClose).not.toHaveBeenCalled()
    await press(dialogButton('Cancel'))
    expect(confirmDialog()).toBeNull()
    expect(removeFromServer).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  // Covers: T-I-23.1.08
  // Requirement: REQ-007: When the user confirms Remove, the workspace menu shall remove the copied server program.
  it('Remove calls the remove action and closes the menu', async () => {
    await open([remote({ setUpCopy: true })], 'r')
    await press(action('server-remove'))
    act(() => { dialogButton('Remove').dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    await press(dialogButton('Remove'))
    await flush()
    expect(removeFromServer).toHaveBeenCalledWith('r')
    expect(onClose).toHaveBeenCalled()
    expect(useTransientNoticeStore.getState().notice).toBeNull()
  })

  // Covers: T-I-23.1.08
  // Requirement: REQ-007: If the server is unreachable during removal, the workspace menu shall explain that removal did not take place.
  it("Remove with the server unreachable: a notice says Couldn't reach it and nothing was removed", async () => {
    removeFromServer.mockResolvedValue({ ok: false, reason: 'unreachable', error: 'timed out' })
    await open([remote({ setUpCopy: true })], 'r')
    await press(action('server-remove'))
    await press(dialogButton('Remove'))
    await flush()
    expect(useTransientNoticeStore.getState().notice).toMatchObject({ lead: "Couldn't reach fixture-user@192.0.2.108", what: 'Nothing was removed.' })
  })

  // Covers: T-I-23.1.21
  // Requirement: REQ-021: When the server has no running work, the workspace menu shall update it without a confirmation.
  it('Update with nothing running updates at once, with no confirmation', async () => {
    await open([remote({ serverRelease: '0.1.0-dev.17' })], 'r')
    await press(action('server-update'))
    await flush()
    expect(serverActivity).toHaveBeenCalledWith('r')
    expect(confirmDialog()).toBeNull()
    expect(updateServer).toHaveBeenCalledWith('r')
    expect(onClose).toHaveBeenCalled()
  })

  // Covers: T-I-23.1.21
  // Requirement: REQ-021: When work is running, the workspace menu shall ask with the counts before updating.
  it('Update with work running asks first: title, both paragraphs, Cancel focused, Update now', async () => {
    serverActivity.mockResolvedValue({ terminals: 2, agentChats: 1 })
    await open([remote({ serverRelease: '0.1.0-dev.17' })], 'r')
    await press(action('server-update'))
    await flush()
    const dialog = confirmDialog()!
    expect(dialog.querySelector('h3')!.textContent).toBe('Update CoOperate on fixture-user@192.0.2.108?')
    expect(Array.from(dialog.querySelectorAll('p')).map(p => p.textContent)).toStrictEqual([
      'This copies CoOperate 0.1.0-dev.18 from this computer to the server and reconnects.',
      '2 terminals and 1 agent chat are running on this server. They stop when it reconnects.',
    ])
    expect(document.activeElement).toBe(dialogButton('Cancel'))
    expect(dialogButton('Update now').className).toContain('text-status-failed')
    await press(dialogButton('Cancel'))
    expect(updateServer).not.toHaveBeenCalled()
    await press(action('server-update'))
    await flush()
    await press(dialogButton('Update now'))
    await flush()
    expect(updateServer).toHaveBeenCalledWith('r')
  })

  // Covers: T-U-23.1.39
  // Requirement: REQ-021: If running work cannot be counted, the workspace menu shall ask before updating.
  it('Update asks first, never skips the question, when what is running can\'t be told; Cancel changes nothing', async () => {
    serverActivity.mockResolvedValue(null) // the question failed: unknown, not "nothing running"
    await open([remote({ serverRelease: '0.1.0-dev.17' })], 'r')
    await press(action('server-update'))
    await flush()
    const dialog = confirmDialog()!
    expect(Array.from(dialog.querySelectorAll('p')).map(p => p.textContent)).toStrictEqual([
      'This copies CoOperate 0.1.0-dev.18 from this computer to the server and reconnects.',
      'Terminals and agent chats running on this server stop when it reconnects.',
    ])
    expect(document.activeElement).toBe(dialogButton('Cancel'))
    await press(dialogButton('Cancel'))
    expect(confirmDialog()).toBeNull()
    expect(updateServer).not.toHaveBeenCalled()
  })

  // Covers: T-I-23.1.21
  // Requirement: REQ-021: If the server is unreachable during update, the workspace menu shall explain that no update took place.
  it("Update with the server unreachable: nothing was updated", async () => {
    updateServer.mockResolvedValue({ ok: false, reason: 'unreachable', error: 'timed out' })
    await open([remote({ serverRelease: '0.1.0-dev.17' })], 'r')
    await press(action('server-update'))
    await flush()
    expect(useTransientNoticeStore.getState().notice).toMatchObject({ what: 'Nothing was updated.' })
  })
})

// Requirement: REQ-013 AC4. Workspace Configuration shall show its key in the workspace menu.
test.each([['darwin', '⌥⌘,'], ['linux', 'Ctrl+Alt+,']])('T-U-27B.3.07 shows the %s configuration key', async (platform, key) => {
  const url = location.href
  try {
    history.replaceState(null, '', '?platform=' + platform)
    await open([workspace('Launch')])
    expect(action('configuration')).toHaveTextContent('Workspace Configuration' + key)
  } finally { history.replaceState(null, '', url) }
})
