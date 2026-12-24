// =============================================================================
// Windows section rows — rendered component tests for the left sidebar's
// Windows section (WorkspaceContents, embedded):
//
//   • panel-row context menu: exact items, close behind the running-terminal
//     gate, and "Move into New Window" via movePanelToNewWindow.
//   • panel-row rename seed: committing the DERIVED label unchanged must not
//     freeze it as a user title (renamePanelByUser / titleUserOverridden).
//   • "Other windows" section: nesting under detached canvases, the orphan
//     child rendering top-level instead of being dropped, and the detached-row
//     context menu (Show in Window / Close).
//   • needs-input dismiss on local and detached rows.
// The workspace's own actions are tested in nav/WorkspaceActionsMenu.test.tsx.
// =============================================================================

import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ---------------------------------------------------------------------------
// Mocks for modules that explode under jsdom (xterm) or need controllable
// panelId↔ptyId lookups for the cwd/running-terminal paths.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  ptyForPanel: new Map<string, string>(),
  wsForPty: new Map<string, string>(),
}))

vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: {
    entries: () => [],
    ptyIdForPanel: (panelId: string) => h.ptyForPanel.get(panelId) ?? null,
    panelIdForPty: (ptyId: string) => {
      for (const [panelId, pty] of h.ptyForPanel) if (pty === ptyId) return panelId
      return null
    },
    workspaceIdForPty: (ptyId: string) => h.wsForPty.get(ptyId),
    dispose: vi.fn(),
    release: vi.fn(),
    disposeWorkspace: vi.fn(),
    has: () => false,
    getEntry: () => undefined,
  },
}))
import { WorkspaceContents } from './WorkspaceContents'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { useStatusStore } from '../stores/statusStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { useTeamStore } from '../stores/teamStore'
import { useAgentOverviewStore } from '../stores/agentOverviewStore'
import { overview } from '../../agent/renderer/test-support/overviewFixtures'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { createDockStore } from '../stores/dockStore'
import { registerWorkspaceDockStore, releaseWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { setActivePanel } from '../lib/activePanel'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import type { AgentOverview } from '../../shared/agentOverview'
import { projectTerminalActors } from '../lib/agent/terminalActor'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import type { PanelState, WindowPanelInfo, WorkspaceState } from '../../shared/types'

// ---------------------------------------------------------------------------
// Fixtures + helpers
// ---------------------------------------------------------------------------

const WS = 'ws-tab'

const showContextMenu = vi.fn<(items: NativeContextMenuItem[]) => Promise<string | null>>()
const confirmUnsavedChanges = vi.fn()
const confirmCloseTerminal = vi.fn()
const focusWindowPanel = vi.fn().mockResolvedValue(undefined)
const closeWindowPanel = vi.fn().mockResolvedValue(undefined)
const dragDetach = vi.fn()
const clipboardWriteText = vi.fn()

function panel(id: string, type: PanelState['type'], extra: Partial<PanelState> = {}): PanelState {
  return { id, type, title: id, isDirty: false, ...extra } as PanelState
}

function makeWorkspace(panels: PanelState[], extra: Partial<WorkspaceState> = {}): WorkspaceState {
  return {
    id: WS,
    name: 'Alpha',
    color: '',
    rootPath: '/tmp/proj',
    rootPathError: null,
    isRootPathPending: false,
    worktrees: [],
    panels: Object.fromEntries(panels.map((p) => [p.id, p])),
    ...extra,
  } as unknown as WorkspaceState
}

function seed(ws: WorkspaceState): WorkspaceState {
  useAppStore.setState({ workspaces: [ws], selectedWorkspaceId: WS } as never)
  return ws
}

function panelsOf(): Record<string, PanelState> {
  return useAppStore.getState().workspaces.find((w) => w.id === WS)?.panels ?? {}
}

function detached(panelId: string, type: WindowPanelInfo['type'], extra: Partial<WindowPanelInfo> = {}): WindowPanelInfo {
  return { panelId, type, title: panelId, workspaceId: WS, ownerWindowId: 7, ownerWindowType: 'dock', ...extra }
}

let host: HTMLDivElement
let root: Root
const initialAppState = useAppStore.getState()

async function renderTab(ws: WorkspaceState): Promise<void> {
  await act(async () => {
    root.render(<WorkspaceContents workspace={ws} onRename={() => {}} embedded />)
    // Flush the workspace tree's subscriptions inside act.
    await new Promise((r) => setTimeout(r, 0))
  })
}

/** Innermost element whose exact text is `text`. */
function byText(text: string): HTMLElement {
  const all = Array.from(host.querySelectorAll<HTMLElement>('*')).filter((el) => el.textContent === text)
  const el = all[all.length - 1]
  expect(el, `element with text "${text}"`).toBeTruthy()
  return el
}

/** Right-click `el` and drain the async menu handler. */
async function rightClick(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 0))
  })
}

function lastMenuItems(): NativeContextMenuItem[] {
  const calls = showContextMenu.mock.calls
  expect(calls.length).toBeGreaterThan(0)
  return calls[calls.length - 1][0]
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  showContextMenu.mockReset().mockResolvedValue(null)
  confirmUnsavedChanges.mockReset()
  confirmCloseTerminal.mockReset()
  focusWindowPanel.mockClear()
  closeWindowPanel.mockClear()
  dragDetach.mockReset()
  clipboardWriteText.mockClear()
  h.ptyForPanel.clear()
  h.wsForPty.clear()
  setActivePanel(null)
  useStatusStore.setState({ workspaces: {} })
  useWindowPanelStore.setState({ panels: [] })

  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    isE2E: false,
    showContextMenu,
    confirmUnsavedChanges,
    confirmCloseTerminal,
    focusWindowPanel,
    closeWindowPanel,
    dragDetach,
    openFolderDialog: vi.fn().mockResolvedValue(null),
    skillsListInstalled: vi.fn().mockResolvedValue([]),
    workspaceCreate: vi.fn(async () => ({ ok: true, workspace: {} })),
    workspaceUpdate: vi.fn(async () => ({ ok: true, workspace: {} })),
    workspaceRemove: vi.fn(async () => ({ ok: true })),
    agentDispose: vi.fn(async () => undefined),
  }
  Object.defineProperty(window.navigator, 'clipboard', {
    value: { writeText: clipboardWriteText },
    configurable: true,
  })

  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  releaseWorkspaceDockStore(WS)
  releaseCanvasStoreForPanel('cv')
  useTeamStore.setState({ workspaces: {} })
  useAgentOverviewStore.setState({ workspaces: {} })
  useAppStore.setState(initialAppState, true)
})

// ---------------------------------------------------------------------------
// Panel-row context menu
// ---------------------------------------------------------------------------

describe('panel-row context menu', () => {
  it('offers exactly Show / Rename / Move into New Window / Close', async () => {
    const ws = seed(makeWorkspace([panel('t1', 'terminal')]))
    await renderTab(ws)

    await rightClick(byText('t1'))

    expect(showContextMenu).toHaveBeenCalledTimes(1) // no bubbling into the workspace menu
    const items = lastMenuItems()
    expect(items).toStrictEqual([
      { id: 'show', label: 'Show' },
      { type: 'separator' },
      { id: 'rename', label: 'Rename' },
      { id: 'move-window', label: 'Move into New Window' },
      { type: 'separator' },
      { id: 'close', label: 'Close' },
    ])
  })

  it("'close' on a running terminal routes through the confirm flow", async () => {
    const ws = seed(makeWorkspace([panel('t1', 'terminal')]))
    h.ptyForPanel.set('t1', 'pty-1')
    h.wsForPty.set('pty-1', WS)
    useStatusStore.setState({
      workspaces: {
        [WS]: {
          terminals: {
            'pty-1': { activity: { type: 'running', processName: 'vim' }, agentState: 'notRunning', agentName: null, agentPresent: false, listeningPorts: [], cwd: '' },
          },
        },
      },
    })
    showContextMenu.mockResolvedValue('close')
    await renderTab(ws)

    // Cancel → the panel survives.
    confirmCloseTerminal.mockResolvedValueOnce('cancel')
    await rightClick(byText('t1'))
    expect(confirmCloseTerminal).toHaveBeenCalledWith({ count: 1, processName: 'vim' })
    expect(panelsOf()['t1']).toBeDefined()

    // Confirm → the panel is closed.
    confirmCloseTerminal.mockResolvedValueOnce('close')
    await rightClick(byText('t1'))
    expect(panelsOf()['t1']).toBeUndefined()
  })

  it("'move-window' detaches via dragDetach and drops the record", async () => {
    const ws = seed(makeWorkspace([panel('t1', 'terminal')]))
    const dock = createDockStore()
    dock.getState().dockPanel('t1', 'center')
    registerWorkspaceDockStore(WS, dock)
    dragDetach.mockResolvedValue(3)
    showContextMenu.mockResolvedValue('move-window')
    await renderTab(ws)

    await rightClick(byText('t1'))

    expect(dragDetach).toHaveBeenCalledTimes(1)
    expect(dragDetach).toHaveBeenCalledWith(expect.anything(), WS)
    expect(panelsOf()['t1']).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Panel-row rename seed regression
// ---------------------------------------------------------------------------

describe('panel-row rename seed', () => {
  it('committing the seeded DERIVED label unchanged does NOT rename', async () => {
    const renamePanelByUser = vi.fn()
    const ws = seed(makeWorkspace([panel('e1', 'editor', { title: '', filePath: '/x/notes.md' })]))
    useAppStore.setState({ renamePanelByUser } as never)
    await renderTab(ws)

    // The row label is the DERIVED file basename.
    const label = byText('notes.md')
    act(() => { label.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    const input = host.querySelector('input') as HTMLInputElement
    expect(input).not.toBeNull()
    expect(input.value).toBe('notes.md') // seeded with the derived label

    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })

    expect(renamePanelByUser).not.toHaveBeenCalled()
    expect(panelsOf()['e1'].title).toBe('') // no frozen user title
    expect(panelsOf()['e1'].titleUserOverridden).toBeUndefined()
    expect(host.querySelector('input')).toBeNull() // rename mode exits
  })

  it('committing an edited value DOES rename', async () => {
    const renamePanelByUser = vi.fn()
    const ws = seed(makeWorkspace([panel('e1', 'editor', { title: '', filePath: '/x/notes.md' })]))
    useAppStore.setState({ renamePanelByUser } as never)
    await renderTab(ws)

    const label = byText('notes.md')
    act(() => { label.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    const input = host.querySelector('input') as HTMLInputElement
    act(() => { setInputValue(input, 'My Notes') })
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })

    expect(renamePanelByUser).toHaveBeenCalledTimes(1)
    expect(renamePanelByUser).toHaveBeenCalledWith(WS, 'e1', 'My Notes')
  })
})

describe('agent terminal rename', () => {
  it('phase17 T-U-031 a name clash renames neither the panel nor its agent and shows ' +
    'the rename-failed notice', async () => {
    const actorRename = vi.fn(async () => { throw new Error('"Reviewer" is already taken') })
    Object.assign(window.electronAPI, { actorRename })
    const ws = seed(makeWorkspace([panel('t1', 'terminal', { title: 'Builder' })]))
    const agent = { actor: { id: 'agent-t1', host: 'terminal', panelId: 't1' }, subAgents: [] }
    projectTerminalActors(WS, [agent as unknown as AgentOverview])
    useTransientNoticeStore.setState({ notice: null })
    showContextMenu.mockResolvedValue('rename')
    await renderTab(ws)

    await rightClick(byText('Builder'))
    const input = host.querySelector('input') as HTMLInputElement
    act(() => { setInputValue(input, 'Reviewer') })
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(actorRename).toHaveBeenCalledWith('agent-t1', 'Reviewer')
    expect(panelsOf()['t1'].title).toBe('Builder')
    expect(panelsOf()['t1'].titleUserOverridden).toBeUndefined()
    expect(useTransientNoticeStore.getState().notice).toMatchObject({
      state: 'warning', text: 'Could not rename: "Reviewer" is already taken',
    })
  })
})

// ---------------------------------------------------------------------------
// "Other windows" (detached) section
// ---------------------------------------------------------------------------

describe('detached section', () => {
  it('omits Outline from local and detached navigation and counts, while retaining editors', async () => {
    const ws = seed(makeWorkspace([
      panel('cv', 'canvas'),
      panel('editor', 'editor'),
      panel('local-outline', 'outline', { sourceEditorPanelId: 'editor' }),
      panel('canvas-outline', 'outline', { sourceEditorPanelId: 'editor' }),
    ]))
    const canvas = getOrCreateCanvasStoreForPanel('cv')
    const nodeId = canvas.getState().addNode('editor', 'editor')
    canvas.getState().setNodeDockLayout(nodeId, { type: 'tabs', id: 'editor-tabs', panelIds: ['editor', 'canvas-outline'], activeIndex: 0 })
    useWindowPanelStore.setState({ panels: [
      detached('remote-editor', 'editor'),
      detached('remote-outline', 'outline'),
      detached('remote-canvas', 'canvas'),
      detached('nested-outline', 'outline', { parentCanvasId: 'remote-canvas' }),
    ] })
    await renderTab(ws)
    expect(host.textContent).toContain('remote-editor')
    expect(host.textContent).toContain('editor')
    expect(host.textContent).not.toContain('local-outline')
    expect(host.textContent).not.toContain('canvas-outline')
    expect(host.textContent).not.toContain('remote-outline')
    expect(host.textContent).not.toContain('nested-outline')
    expect(panelsOf()['local-outline']).toBeDefined()
    expect(canvas.getState().nodes[nodeId].dockLayout).toMatchObject({ panelIds: ['editor', 'canvas-outline'] })
  })
  function seedDetachedUnion(): WorkspaceState {
    const ws = seed(makeWorkspace([]))
    useWindowPanelStore.setState({
      panels: [
        detached('dc', 'canvas', { title: 'Canvas' }),
        detached('ct', 'terminal', { parentCanvasId: 'dc' }),
        detached('oc', 'terminal', { parentCanvasId: 'missing-canvas' }),
        detached('dt', 'browser'),
      ],
    })
    return ws
  }

  it('lists detached windows with their canvas name when the parent exists', async () => {
    const ws = seedDetachedUnion()
    useWindowPanelStore.setState(state => ({ panels: [...state.panels, detached('second', 'canvas', { title: 'Second' })] }))
    await renderTab(ws)

    expect(host.querySelector('[data-window-row="dc"]')?.textContent).toBe('Canvas')
    expect(host.querySelector('[data-window-row="ct"] [data-window-canvas]')?.textContent).toBe('Canvas')
    expect(host.querySelector('[data-window-row="oc"]')?.textContent).toBe('oc')
    expect(host.querySelector('[data-window-row="dt"]')?.textContent).toBe('dt')
  })

  it('clicking a detached row focuses it in its owning window', async () => {
    await renderTab(seedDetachedUnion())

    act(() => { byText('dt').closest<HTMLElement>('[role="button"]')!.click() })

    expect(focusWindowPanel).toHaveBeenCalledWith('dt')
  })

  it('right-click opens the detached menu (Show in Window / Close), not the workspace menu', async () => {
    await renderTab(seedDetachedUnion())
    showContextMenu.mockResolvedValue('close')

    await rightClick(byText('ct').closest<HTMLElement>('[role="button"]')!)

    // Exactly one menu — the event must not bubble into the workspace handler.
    expect(showContextMenu).toHaveBeenCalledTimes(1)
    const items = lastMenuItems()
    expect(items).toStrictEqual([
      { id: 'show', label: 'Show in Window' },
      { type: 'separator' },
      { id: 'close', label: 'Close' },
    ])
    expect(closeWindowPanel).toHaveBeenCalledWith('ct')
  })

  it("'show' focuses the panel in its owning window", async () => {
    await renderTab(seedDetachedUnion())
    showContextMenu.mockResolvedValue('show')

    await rightClick(byText('dt').closest<HTMLElement>('[role="button"]')!)

    expect(focusWindowPanel).toHaveBeenCalledWith('dt')
  })
})

// ---------------------------------------------------------------------------
// Collapsed badge — ghost exclusion
// ---------------------------------------------------------------------------

it.each(['editor', 'document', 'kanban', 'map'] as const)('T-I-031 local and detached %s rows dismiss their pending notification without revealing', async type => {
  const { useInterruptStore } = await import('../interrupts/interruptStore')
  const ws = seed(makeWorkspace([panel('local', type)]))
  const dock = createDockStore(); registerWorkspaceDockStore(WS, dock); dock.getState().dockPanel('local', 'center')
  useWindowPanelStore.setState({ panels: [detached('remote', type)] })
  const needsYouDismiss = vi.fn().mockResolvedValue({ seen: [], failed: ['ask'] })
  window.electronAPI.needsYouDismiss = needsYouDismiss
  useInterruptStore.setState({ pending: ['local', 'remote'].map(id => ({ id: `ask-${id}`, state: 'pending', workspaceId: WS, surfaceId: id })) as never })
  await renderTab(ws)
  try {
    for (const id of ['local', 'remote']) {
      const row = byText(id).closest<HTMLElement>('[role="button"],button')!
      expect(row.querySelector('[data-agent-status="needs-input"]')).not.toBeNull()
      act(() => row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
      const dismiss = row.querySelector<HTMLButtonElement>('[data-window-needs-dismiss]')!
      expect(dismiss).not.toBeNull()
      await act(async () => { dismiss.click(); await Promise.resolve() })
      expect(needsYouDismiss).toHaveBeenLastCalledWith(id)
    }
    expect(focusWindowPanel).not.toHaveBeenCalled()
  } finally { useInterruptStore.setState({ pending: [] }) }
})

describe('groups', () => {
  it('lists dock tabs and canvases together in the default Windows view', async () => {
    const dock = createDockStore(); registerWorkspaceDockStore(WS, dock)
    dock.getState().dockPanel('t1', 'center')
    await renderTab(seed(makeWorkspace([panel('t1', 'terminal')])))
    expect([...host.querySelectorAll('[data-window-row]')].map(row => row.getAttribute('data-window-row'))).toStrictEqual(['t1'])

    dock.getState().dockPanel('cv', 'center')
    await renderTab(seed(makeWorkspace([panel('cv', 'canvas'), panel('t1', 'terminal')])))
    expect([...host.querySelectorAll('[data-window-row]')].map(row => row.getAttribute('data-window-row'))).toStrictEqual(['cv', 't1'])
  })
})

describe('keyboard', () => {
  it('Windows rows: one Tab stop, arrows move, Shift-F10 opens the row menu', async () => {
    const dock = createDockStore(); registerWorkspaceDockStore(WS, dock)
    dock.getState().dockPanel('t1', 'center'); dock.getState().dockPanel('t2', 'center')
    await renderTab(seed(makeWorkspace([panel('t1', 'terminal'), panel('t2', 'terminal')])))
    const rows = [...host.querySelectorAll<HTMLElement>('[data-window-row]')]
    expect(rows.map(r => r.tabIndex)).toStrictEqual([0, -1])
    rows[0].focus()
    act(() => { rows[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(document.activeElement).toBe(rows[1])
    expect(rows.map(r => r.tabIndex)).toStrictEqual([-1, 0])
    await act(async () => { rows[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true })); await new Promise(r => setTimeout(r, 0)) })
    expect(lastMenuItems().map(item => item.id).filter(Boolean)).toStrictEqual(['show', 'rename', 'move-window', 'close'])
  })
})
