// =============================================================================
// Regression: the cross-window panel report (setupWindowPanelSync) attributes a
// canvas's children to it via canvasChildMap, which the detached-window overview
// reads to nest each child under its canvas.
//
// 1. parentCanvasId must come from the per-node mini-dock's LIVE authority
//    (getLiveNodeDockLayout), not the canvas store's stale raw node.dockLayout
//    projection — otherwise a node whose seed panelId was cleared reports flat.
//
// 2. The report must RE-FIRE when canvas/dock layout changes, not only on
//    appStore changes. Dragging a dock tab ONTO a canvas (addNode + undockPanel)
//    mutates the canvas + dock stores while ws.panels is unchanged, so an
//    appStore-only subscription left the report stale and the moved terminal
//    rendered at base level instead of nested ("only the first terminal on a
//    canvas gets the indentation; the second is at root level").
//
// 3. The report contains only PLACED panels (same partition rules as the local
//    tree) and stamps the DERIVED row label — ghost records used to surface in
//    other windows as phantom rows, and titleless browser/editor panels
//    reported an empty title that rendered as the bare panel type.
// =============================================================================
// Test Plan: always-on-server §4.4.1

import { describe, it, expect, beforeEach, vi, test } from 'vitest'

beforeEach(() => {
  const g = globalThis as unknown as { window?: { electronAPI?: unknown } }
  g.window = g.window ?? {}
})

import { useAppStore } from '../../stores/appStore'
import { useStatusStore } from '../../stores/statusStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../../stores/canvasStore'
import { createDockStore } from '../../stores/dockStore'
import { registerWorkspaceDockStore, releaseWorkspaceDockStore } from './dockRegistry'
import { registerNodeDockStore, unregisterNodeDockStore } from '../../panels/nodeDockRegistry'
import { flushWindowPanelReport, setupWindowPanelSync } from './windowPanelSync'
import { holdWindowPanelReport } from './windowPanelReport'
import { setActivePanel } from '../activePanel'
import type { WindowPanelReport, PanelState } from '../../../shared/types'
import { useChatsStore } from '../../stores/chatsStore'
import { useTeamStore } from '../../stores/teamStore'

function panel(id: string, type: PanelState['type'], worktreeId?: string): PanelState {
  return { id, type, title: id, worktreeId } as PanelState
}

const tick = () => new Promise((r) => setTimeout(r, 50))

test('flushes the current panel report before the debounce and awaits the main process', async () => {
  vi.useFakeTimers()
  let acknowledge!: () => void
  const applied = new Promise<void>(resolve => { acknowledge = resolve })
  const report = vi.fn<(report: WindowPanelReport[]) => Promise<void>>().mockResolvedValueOnce(undefined).mockReturnValueOnce(applied)
  window.electronAPI.reportWindowPanels = report
  const workspace = { id: 'flush-ws', rootPath: '/flush', panels: {} }
  useAppStore.setState({ workspaces: [workspace as never] })
  const stop = setupWindowPanelSync()
  try {
    useAppStore.setState({ workspaces: [{ ...workspace, panels: { editor: panel('editor', 'editor') } } as never] })
    expect(report).toHaveBeenCalledTimes(1)
    let finished = false
    const flush = flushWindowPanelReport().then(() => { finished = true })
    expect(report).toHaveBeenLastCalledWith([expect.objectContaining({ panelId: 'editor', workspaceId: 'flush-ws' })])
    await Promise.resolve()
    expect(finished).toBe(false)
    acknowledge()
    await flush
    expect(finished).toBe(true)
  } finally { stop(); vi.useRealTimers() }
})

// A reload's session restore adds each workspace empty, waits on main, then puts
// its panels back. A report in between told main every open panel had closed, and
// an open worker window got a "window closed" line in its parent's chat.
test('holds the report while a session restore refills the window, so its open panels are never reported closed', async () => {
  vi.useFakeTimers()
  const reports: WindowPanelReport[][] = []
  vi.spyOn(window.electronAPI, 'reportWindowPanels').mockImplementation(async report => { reports.push(report) })
  useAppStore.setState({ workspaces: [] })
  const stop = setupWindowPanelSync()
  try {
    let finish!: () => void
    const restore = holdWindowPanelReport(async () => {
      useAppStore.setState({ workspaces: [{ id: 'restore-ws', rootPath: '/restore', panels: {} } as never] })
      await new Promise<void>(resolve => { finish = resolve })
      useAppStore.setState({ workspaces: [{ id: 'restore-ws', rootPath: '/restore', panels: { editor: panel('editor', 'editor') } } as never] })
    })
    await vi.advanceTimersByTimeAsync(2000)
    // A flush (a new terminal's shell about to open a board) waits for the restored report.
    let flushed = false
    const flush = flushWindowPanelReport().then(() => { flushed = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(flushed).toBe(false)
    finish()
    await restore
    await flush
    await vi.advanceTimersByTimeAsync(250)
    expect(reports.length).toBeGreaterThan(0)
    expect(reports.filter(report => !report.some(row => row.panelId === 'editor'))).toStrictEqual([])
  } finally { stop(); vi.useRealTimers() }
})

test('reports persisted Pi and terminal worker identity after completion and refreshes on actor rename', async () => {
  vi.useFakeTimers()
  const reports: WindowPanelReport[][] = []
  vi.spyOn(window.electronAPI, 'reportWindowPanels').mockImplementation(async report => { reports.push(report) })
  const identity = { actorId: 'ended-terminal', displayName: 'Terminal worker', parentActorId: 'parent' }
  useAppStore.setState({ workspaces: [{ id: 'identity-ws', rootPath: '/identity', panels: {
    pi: panel('pi', 'cateAgent'), terminal: { ...panel('terminal', 'terminal'), spawnedAgent: true, workerIdentity: identity },
  } } as any] })
  useChatsStore.setState({ chatsByRoot: { '/identity': [{ id: 'saved', title: 'Custom title', hostPanelId: 'pi', workerManaged: true,
    workerIdentity: { actorId: 'ended-pi', displayName: 'fact-finder-4' }, createdAt: 1, updatedAt: 1 }] } })
  useTeamStore.setState({ workspaces: {} })
  const stop = setupWindowPanelSync()
  try {
    expect(reports.at(-1)?.find(row => row.panelId === 'pi')?.workerIdentity?.displayName).toBe('fact-finder-4')
    expect(reports.at(-1)?.find(row => row.panelId === 'terminal')?.workerIdentity).toStrictEqual(identity)
    useTeamStore.setState({ workspaces: { 'identity-ws': { roots: [{ actor: { id: identity.actorId, displayName: 'Renamed terminal', parentActorId: 'parent', endedAt: 'yesterday' } as any, children: [] }] } } })
    await vi.advanceTimersByTimeAsync(250)
    expect(reports.at(-1)?.find(row => row.panelId === 'terminal')?.workerIdentity?.displayName).toBe('Renamed terminal')
  } finally { stop(); vi.useRealTimers() }
})

describe('windowPanelSync — coding-agent status', () => {
  it('does not mark a coding-agent run failed when the terminal has no failure', async () => {
    const reports: WindowPanelReport[][] = []
    ;(window as any).electronAPI = {
      reportWindowPanels: vi.fn(async (r: WindowPanelReport[]) => { reports.push(r) }),
    }

    const ws = 'ws-coding-agent'
    const worker = {
      ...panel('worker', 'terminal'),
      codingAgentRun: {
        id: 'run-1',
        agentId: 'codex',
        panelId: 'worker',
        ownerPanelId: 'supervisor-1',
        prompt: 'Implement it',
        createdAt: 1,
      },
    } as PanelState
    useAppStore.setState({
      workspaces: [{
        id: ws, name: 'W', color: '', rootPath: '/x', rootPathError: null,
        isRootPathPending: false, worktrees: [],
        panels: { worker },
      } as any],
      selectedWorkspaceId: ws,
    } as any)

    const stop = setupWindowPanelSync()
    await tick()

    const report = reports[reports.length - 1].find((row) => row.panelId === 'worker')
    expect(report?.codingAgentStatus).toBe('starting')

    stop()
  })
})

describe('windowPanelSync — canvas child parentCanvasId', () => {
  it('attributes a node whose panel lives only in the LIVE per-node dock (stale raw projection)', async () => {
    const reports: WindowPanelReport[][] = []
    ;(window as any).electronAPI = {
      reportWindowPanels: vi.fn(async (r: WindowPanelReport[]) => { reports.push(r) }),
    }

    const ws = 'ws-livedock'
    useAppStore.setState({
      workspaces: [{
        id: ws, name: 'W', color: '', rootPath: '/x', rootPathError: null,
        isRootPathPending: false, worktrees: [],
        panels: { cv: panel('cv', 'canvas'), t1: panel('t1', 'terminal'), t2: panel('t2', 'terminal') },
      } as any],
      selectedWorkspaceId: ws,
    } as any)

    const store = getOrCreateCanvasStoreForPanel('cv')
    store.getState().addNode('t1', 'terminal', { x: 0, y: 0 })
    // Node whose seed panelId was cleared; its real panel lives in the live mini-dock.
    store.setState((s: any) => ({
      nodes: { ...s.nodes, n2: { id: 'n2', panelId: '', origin: { x: 200, y: 0 }, size: { width: 100, height: 100 }, zOrder: 5, creationIndex: 5, dockLayout: null } },
    }))
    const nodeDock = createDockStore()
    nodeDock.getState().dockPanel('t2', 'center')
    registerNodeDockStore('cv', 'n2', nodeDock)

    const stop = setupWindowPanelSync()
    await tick()

    const byId = Object.fromEntries(reports[reports.length - 1].filter((r) => r.workspaceId === ws).map((r) => [r.panelId, r]))
    expect(byId.t1?.parentCanvasId).toBe('cv')
    expect(byId.t2?.parentCanvasId).toBe('cv')

    stop()
    unregisterNodeDockStore('cv', 'n2')
    releaseCanvasStoreForPanel('cv')
  })

  it('carries each panel\'s worktreeId so the overview can tint detached rows', async () => {
    const reports: WindowPanelReport[][] = []
    ;(window as any).electronAPI = {
      reportWindowPanels: vi.fn(async (r: WindowPanelReport[]) => { reports.push(r) }),
    }

    const ws = 'ws-wt'
    useAppStore.setState({
      workspaces: [{
        id: ws, name: 'W', color: '', rootPath: '/x', rootPathError: null,
        isRootPathPending: false, worktrees: [],
        panels: { t1: panel('t1', 'terminal', 'wt-feature'), t2: panel('t2', 'terminal') },
      } as any],
      selectedWorkspaceId: ws,
    } as any)

    const stop = setupWindowPanelSync()
    await tick()

    const byId = Object.fromEntries(reports[reports.length - 1].filter((r) => r.workspaceId === ws).map((r) => [r.panelId, r]))
    expect(byId.t1?.worktreeId).toBe('wt-feature')
    expect(byId.t2?.worktreeId).toBeUndefined()

    stop()
  })

  it('T-U-046 reports an extension panel\'s item, and the record it was opened at when it has one', async () => {
    const reports: WindowPanelReport[][] = []
    ;(window as any).electronAPI = {
      reportWindowPanels: vi.fn(async (r: WindowPanelReport[]) => { reports.push(r) }),
    }
    const ws = 'ws-ext'
    useAppStore.setState({
      workspaces: [{
        id: ws, name: 'W', color: '', rootPath: '/x', rootPathError: null, isRootPathPending: false, worktrees: [],
        panels: {
          e1: { ...panel('e1', 'extension'), extensionId: 'notes-fixture', extensionItemId: 'itm_1a2b3c', extensionRecordId: 'note_8b10e4' },
          e2: { ...panel('e2', 'extension'), extensionId: 'notes-fixture', extensionItemId: 'itm_4d5e6f' },
        },
      } as any],
      selectedWorkspaceId: ws,
    } as any)

    const stop = setupWindowPanelSync()
    await tick()

    const byId = Object.fromEntries(reports[reports.length - 1].filter((r) => r.workspaceId === ws).map((r) => [r.panelId, r]))
    expect(byId.e1).toMatchObject({ extensionId: 'notes-fixture', extensionItemId: 'itm_1a2b3c', extensionRecordId: 'note_8b10e4' })
    expect(byId.e2).toMatchObject({ extensionItemId: 'itm_4d5e6f' })
    expect(byId.e2).not.toHaveProperty('extensionRecordId')

    // Opened again with no record: the record is gone from the report, so it is not saved or restored.
    useAppStore.getState().setPanelExtensionRecord(ws, 'e1', null)
    await new Promise((r) => setTimeout(r, 300))
    const after = reports[reports.length - 1].find((r) => r.panelId === 'e1')!
    expect(after).toMatchObject({ extensionItemId: 'itm_1a2b3c' })
    expect(after).not.toHaveProperty('extensionRecordId')
    expect(useAppStore.getState().workspaces[0]!.panels.e1).not.toMatchObject({ extensionRecordId: expect.anything() })
    // A panel that is not there is left alone.
    expect(() => useAppStore.getState().setPanelExtensionRecord(ws, 'gone', null)).not.toThrow()

    stop()
  })

  it('carries live agent state + name, and re-reports when it changes (no appStore change)', async () => {
    const reports: WindowPanelReport[][] = []
    ;(window as any).electronAPI = {
      reportWindowPanels: vi.fn(async (r: WindowPanelReport[]) => { reports.push(r) }),
    }

    const ws = 'ws-agent'
    useAppStore.setState({
      workspaces: [{
        id: ws, name: 'W', color: '', rootPath: '/x', rootPathError: null,
        isRootPathPending: false, worktrees: [],
        panels: { a1: panel('a1', 'cateAgent'), t2: panel('t2', 'terminal') },
      } as any],
      selectedWorkspaceId: ws,
    } as any)
    const status = useStatusStore.getState()
    status.setAgentState(ws, 'a1', 'running', 'Claude Code')
    status.setAgentPresent(ws, 'a1', true)

    const stop = setupWindowPanelSync()
    await tick()

    let byId = Object.fromEntries(reports[reports.length - 1].filter((r) => r.workspaceId === ws).map((r) => [r.panelId, r]))
    expect(byId.a1?.agentState).toBe('running')
    expect(byId.a1?.agentName).toBe('Claude Code')
    expect(byId.t2?.agentState).toBeUndefined()

    // A status-only change (agent goes from running → awaiting) must re-fire the
    // report even though ws.panels is untouched.
    reports.length = 0
    useStatusStore.getState().setAgentState(ws, 'a1', 'waitingForInput', 'Claude Code')
    await new Promise((r) => setTimeout(r, 300)) // past the 200ms report debounce
    expect(reports.length).toBeGreaterThan(0)
    byId = Object.fromEntries(reports[reports.length - 1].filter((r) => r.workspaceId === ws).map((r) => [r.panelId, r]))
    expect(byId.a1?.agentState).toBe('waitingForInput')

    stop()
  })

  it('re-reports when a panel is moved ONTO the canvas (canvas/dock change, no appStore change)', async () => {
    const reports: WindowPanelReport[][] = []
    ;(window as any).electronAPI = {
      reportWindowPanels: vi.fn(async (r: WindowPanelReport[]) => { reports.push(r) }),
    }

    const ws = 'ws-move'
    useAppStore.setState({
      workspaces: [{
        id: ws, name: 'W', color: '', rootPath: '/x', rootPathError: null,
        isRootPathPending: false, worktrees: [],
        panels: { cv: panel('cv', 'canvas'), t1: panel('t1', 'terminal'), t2: panel('t2', 'terminal') },
      } as any],
      selectedWorkspaceId: ws,
    } as any)

    // Canvas starts with t1 on it; t2 lives as a top-level dock tab (sibling to the canvas).
    const store = getOrCreateCanvasStoreForPanel('cv')
    store.getState().addNode('t1', 'terminal', { x: 0, y: 0 })
    const dock = createDockStore()
    dock.getState().dockPanel('cv', 'center')
    dock.getState().dockPanel('t2', 'center')
    registerWorkspaceDockStore(ws, dock)

    const stop = setupWindowPanelSync()
    await tick()

    // Initial: t1 nested, t2 top-level.
    let byId = Object.fromEntries(reports[reports.length - 1].filter((r) => r.workspaceId === ws).map((r) => [r.panelId, r]))
    expect(byId.t1?.parentCanvasId).toBe('cv')
    expect(byId.t2?.parentCanvasId).toBeUndefined()

    const before = reports.length

    // User drags the t2 dock tab onto the canvas: addNode + undockPanel. NEITHER
    // touches the appStore (ws.panels is unchanged), so an appStore-only
    // subscription would never re-report.
    store.getState().addNode('t2', 'terminal', { x: 300, y: 0 })
    dock.getState().undockPanel('t2')
    await new Promise((r) => setTimeout(r, 300)) // past the 200ms report debounce

    expect(reports.length).toBeGreaterThan(before) // a re-report actually fired
    byId = Object.fromEntries(reports[reports.length - 1].filter((r) => r.workspaceId === ws).map((r) => [r.panelId, r]))
    expect(byId.t2?.parentCanvasId).toBe('cv') // now nested under the canvas

    stop()
    releaseWorkspaceDockStore(ws)
    releaseCanvasStoreForPanel('cv')
  })
})

describe('windowPanelSync — placed-only report + derived titles', () => {
  it('omits ghost records (in ws.panels but placed in no dock/canvas) and keeps placed ones', async () => {
    const reports: WindowPanelReport[][] = []
    ;(window as any).electronAPI = {
      reportWindowPanels: vi.fn(async (r: WindowPanelReport[]) => { reports.push(r) }),
    }

    const ws = 'ws-ghost'
    useAppStore.setState({
      workspaces: [{
        id: ws, name: 'W', color: '', rootPath: '/x', rootPathError: null,
        isRootPathPending: false, worktrees: [],
        panels: { cv: panel('cv', 'canvas'), t1: panel('t1', 'terminal'), ghost: panel('ghost', 'terminal') },
      } as any],
      selectedWorkspaceId: ws,
    } as any)

    // The workspace's dock store places cv + t1; `ghost` is referenced nowhere.
    const dock = createDockStore()
    dock.getState().dockPanel('cv', 'center')
    dock.getState().dockPanel('t1', 'center')
    registerWorkspaceDockStore(ws, dock)

    const stop = setupWindowPanelSync()
    await tick()

    const ids = reports[reports.length - 1].filter((r) => r.workspaceId === ws).map((r) => r.panelId)
    expect(ids).toContain('cv')
    expect(ids).toContain('t1')
    expect(ids).not.toContain('ghost')

    stop()
    releaseWorkspaceDockStore(ws)
  })

  it('reports derived labels, routing metadata, and focus changes', async () => {
    const reports: WindowPanelReport[][] = []
    ;(window as any).electronAPI = {
      reportWindowPanels: vi.fn(async (r: WindowPanelReport[]) => { reports.push(r) }),
    }

    const ws = 'ws-titles'
    useAppStore.setState({
      workspaces: [{
        id: ws, name: 'W', color: '', rootPath: '/x', rootPathError: null,
        isRootPathPending: false, worktrees: [],
        panels: {
          b1: {
            id: 'b1', type: 'browser', title: '', isDirty: false,
            tabs: [{ id: 'tab1', url: 'https://example.com/docs', title: '' }],
            activeTabId: 'tab1',
          } as PanelState,
          e1: { id: 'e1', type: 'editor', title: '', isDirty: false, filePath: '/x/src/main.ts' } as PanelState,
        },
      } as any],
      selectedWorkspaceId: ws,
    } as any)
    setActivePanel('b1')

    const stop = setupWindowPanelSync()
    await tick()

    let byId = Object.fromEntries(reports[reports.length - 1].filter((r) => r.workspaceId === ws).map((r) => [r.panelId, r]))
    expect(byId.b1?.title).toBe('https://example.com/docs')
    expect(byId.b1?.url).toBe('https://example.com/docs')
    expect(byId.b1?.focused).toBe(true)
    expect(byId.e1?.title).toBe('main.ts')
    expect(byId.e1?.filePath).toBe('/x/src/main.ts')
    expect(byId.e1?.focused).toBe(false)

    reports.length = 0
    setActivePanel('e1')
    await new Promise((r) => setTimeout(r, 300))
    byId = Object.fromEntries(reports[reports.length - 1].filter((r) => r.workspaceId === ws).map((r) => [r.panelId, r]))
    expect(byId.b1?.focused).toBe(false)
    expect(byId.e1?.focused).toBe(true)

    stop()
    setActivePanel(null)
  })
})

test('does not report the empty pre-hydration renderer as panel closures, but reports a later empty window', async () => {
  vi.useFakeTimers()
  const report = vi.fn(async () => {})
  window.electronAPI.reportWindowPanels = report
  useAppStore.setState({ workspaces: [] })
  const stop = setupWindowPanelSync()
  try {
    expect(report).not.toHaveBeenCalled()
    useAppStore.setState({ workspaces: [{ id: 'hydrated', rootPath: '/hydrated', panels: { a: panel('a', 'terminal') } } as any] })
    await vi.advanceTimersByTimeAsync(250)
    expect(report).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ panelId: 'a' })]))
    useAppStore.setState({ workspaces: [] })
    await vi.advanceTimersByTimeAsync(250)
    expect(report).toHaveBeenLastCalledWith([])
  } finally { stop(); vi.useRealTimers() }
})
test('T-E-012 detector suppression re-reports a quiet state to other windows without a raw state change', async () => {
  const reports: WindowPanelReport[][] = []
  vi.spyOn(window.electronAPI, 'reportWindowPanels').mockImplementation(async report => { reports.push(report) })
  const ws = 'dismiss-report'
  useAppStore.setState({ workspaces: [{ id: ws, name: 'W', rootPath: '/x', panels: { worker: panel('worker', 'cateAgent') } } as never] })
  useStatusStore.getState().setAgentState(ws, 'worker', 'waitingForInput', 'Ada')
  const stop = setupWindowPanelSync()
  try {
    await tick()
    expect(reports.at(-1)?.find(row => row.panelId === 'worker')?.agentState).toBe('waitingForInput')
    reports.length = 0
    useStatusStore.getState().suppressNeedsInput('worker')
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(reports.length).toBeGreaterThan(0)
    expect(reports.at(-1)?.find(row => row.panelId === 'worker')?.agentState).toBe('notRunning')
    expect(useStatusStore.getState().workspaces[ws].terminals.worker.agentState).toBe('waitingForInput')
  } finally { stop() }
})

// Phase 23 REQ-015 AC4: main lets a closed panel's page go when the panel leaves
// this window's report, so a store that keeps changing (a page loading, a title
// updating) must not hold the report back.
// Covers: T-U-23.2.15
// Requirement (draft): REQ-015: While a window's panel store keeps changing, the renderer shall still send main the window's panel report within a second of the first change, so main can close a closed panel's page itself.
test('a store that keeps changing still gets a report out within a second of the first change', async () => {
  vi.useFakeTimers()
  const reports: WindowPanelReport[][] = []
  vi.spyOn(window.electronAPI, 'reportWindowPanels').mockImplementation(async report => { reports.push(report) })
  const workspace = { id: 'busy-ws', rootPath: '/busy', panels: {} }
  useAppStore.setState({ workspaces: [workspace as never] })
  const stop = setupWindowPanelSync()
  try {
    await vi.advanceTimersByTimeAsync(0)
    const before = reports.length
    useAppStore.setState({ workspaces: [{ ...workspace, panels: { browser: panel('browser', 'browser') } } as never] })
    // A change every 50 ms, without pause, for 1 s.
    for (let i = 0; i < 20; i += 1) {
      useAppStore.setState({ workspaces: [{ ...workspace, panels: { browser: { ...panel('browser', 'browser'), title: `loading ${i}` } } } as never] })
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(reports.length - before).toBeGreaterThanOrEqual(1)
    expect(reports.at(-1)).toStrictEqual([expect.objectContaining({ panelId: 'browser' })])
  } finally { stop(); vi.useRealTimers() }
})
