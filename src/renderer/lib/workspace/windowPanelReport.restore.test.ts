// @vitest-environment jsdom
// =============================================================================
// The window's panel report while a reload loads its workspaces. Main reads a
// panel missing from the report as closed (and writes "window closed" in the
// chat of any worker it hosted), so a workspace whose panels aren't loaded yet
// must be named as not loaded, never reported empty: one opened before the
// reload but not selected, a selected joined one waiting on its server, one
// being filled on first select, and one rebuilt from its saved file. These
// drive the real restore paths and the real report.
// =============================================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('../logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))
vi.mock('../terminal/terminalRegistry', () => ({
  // Every registry call is a no-op here: no panel is a terminal.
  terminalRegistry: new Proxy({} as Record<string, unknown>, {
    get: (target, key: string) => (target[key] ??= key === 'getFailure' ? vi.fn(() => null) : key.startsWith('subscribe') ? vi.fn(() => () => {}) : vi.fn()),
  }),
}))
// The await between a restore taking a workspace's snapshot and putting its panels back.
let splitGate: Promise<void> | null = null
vi.mock('./splitSavedPanelTabs', async (original) => {
  const actual = await original<typeof import('./splitSavedPanelTabs')>()
  return {
    ...actual,
    splitWorkspaceTabs: async (snapshot: unknown) => {
      if (splitGate) await splitGate
      return actual.splitWorkspaceTabs(snapshot as never)
    },
  }
})

const projectStateLoad = vi.fn()
const reports: Array<{ panels: WindowPanelReport[]; unloaded: string[] }> = []

beforeEach(() => {
  const g = globalThis as unknown as { window?: { electronAPI?: unknown } }
  g.window = g.window ?? {}
  g.window.electronAPI = {
    workspaceCreate: vi.fn(async (input: { id?: string; name?: string; rootPath?: string }) => ({
      ok: true,
      workspace: { id: input.id ?? 'gen', name: input.name ?? 'Workspace', color: '', rootPath: input.rootPath ?? '' },
    })),
    workspaceUpdate: vi.fn(async () => ({ ok: true, workspace: {} })),
    workspaceRemove: vi.fn(async () => ({ ok: true })),
    windowsCloseForWorkspace: vi.fn(async () => undefined),
    dockWindowsList: vi.fn(async () => []),
    projectStateLoad,
    reportWindowPanels: vi.fn(async (panels: WindowPanelReport[], unloaded?: string[]) => { reports.push({ panels, unloaded: unloaded ?? [] }) }),
  }
  projectStateLoad.mockReset()
  reports.length = 0
  splitGate = null
  useWorkspaceTrustStore.setState({ trusted: [ROOT_A, ROOT_B], hydrated: true, queue: [] })
})

import { useAppStore } from '../../stores/appStore'
import { restoreMultiWorkspaceSession } from './sessionStartup'
import { reloadWorkspaceFromDisk } from './sessionRestore'
import { projectFilesToSnapshot } from './sessionSerialize'
import { deferredSnapshots } from './deferredRestore'
import { flushWindowPanelReport, setupWindowPanelSync } from './windowPanelSync'
import { useWorkspaceTrustStore } from '../../stores/workspaceTrustStore'
import { createDefaultDockState } from '../../stores/dockStore'
import type { ProjectWorkspaceFile, ProjectSessionFile, SessionSnapshot, WindowPanelReport } from '../../../shared/types'

const ROOT_A = '/report-a'
const ROOT_B = '/report-b'

/** A saved layout with each panel a worker window, tabbed in the center dock. */
function workspaceFile(panelIds: string[]): ProjectWorkspaceFile {
  const zones = createDefaultDockState()
  zones.center = { ...zones.center, layout: { type: 'tabs', id: `stack-${panelIds[0]}`, panelIds, activeIndex: 0 } }
  return {
    version: 1,
    name: 'Saved',
    color: '',
    dockState: { zones },
    panels: Object.fromEntries(panelIds.map(id => [id, { type: 'cateAgent', title: id }])),
  } as unknown as ProjectWorkspaceFile
}

function snapshot(id: string, root: string, panelIds: string[], extra: Partial<SessionSnapshot> = {}): SessionSnapshot {
  const session: ProjectSessionFile = { version: 1, panels: {} } as ProjectSessionFile
  return { ...projectFilesToSnapshot(workspaceFile(panelIds), session, root), workspaceId: id, workspaceName: id, ...extra }
}

/** Panels of `expected` that a report left out without naming their workspace as not loaded:
 *  what main would record as closed. */
function reportedClosed(expected: Record<string, string>): string[] {
  const lost = new Set<string>()
  for (const { panels, unloaded } of reports) {
    const listed = new Set(panels.map(row => row.panelId))
    for (const [panelId, workspaceId] of Object.entries(expected)) {
      if (!listed.has(panelId) && !unloaded.includes(workspaceId)) lost.add(panelId)
    }
  }
  return [...lost]
}

function gate(): () => void {
  let open!: () => void
  splitGate = new Promise<void>(resolve => { open = resolve })
  return () => { splitGate = null; open() }
}

let stopSync: (() => void) | null = null
afterEach(() => {
  stopSync?.()
  stopSync = null
  for (const ws of [...useAppStore.getState().workspaces]) {
    deferredSnapshots.delete(ws.id)
    useAppStore.getState().removeWorkspace(ws.id)
  }
  // A reloaded window starts with no workspaces (removing the last one adds a blank one).
  useAppStore.setState({ workspaces: [] })
})

describe('the panel report while a reload loads the window\'s workspaces', () => {
  it('names a workspace opened before the reload but not selected as not loaded, until it is filled on select', async () => {
    stopSync = setupWindowPanelSync()
    await restoreMultiWorkspaceSession({
      version: 2,
      selectedWorkspaceIndex: 0,
      workspaces: [snapshot('ws-a', ROOT_A, ['a-editor']), snapshot('ws-b', ROOT_B, ['b-worker'])],
    } as never)
    await flushWindowPanelReport()
    expect(reports.at(-1)!.panels.map(row => row.panelId)).toContain('a-editor')
    expect(reportedClosed({ 'a-editor': 'ws-a', 'b-worker': 'ws-b' })).toStrictEqual([])

    // Selected: its snapshot is taken, and its panels come back after an await.
    const release = gate()
    const selecting = useAppStore.getState().selectWorkspace('ws-b')
    await vi.waitFor(() => expect(deferredSnapshots.has('ws-b')).toBe(false))
    await flushWindowPanelReport()
    release()
    await selecting
    await vi.waitFor(() => expect(useAppStore.getState().getWorkspace('ws-b')?.panels['b-worker']).toBeTruthy())
    await flushWindowPanelReport()
    expect(reports.at(-1)!.panels.map(row => row.panelId)).toStrictEqual(expect.arrayContaining(['a-editor', 'b-worker']))
    expect(reports.at(-1)!.unloaded).toStrictEqual([])
    expect(reportedClosed({ 'a-editor': 'ws-a', 'b-worker': 'ws-b' })).toStrictEqual([])
  })

  it('names a selected joined workspace as not loaded while it waits on its server', async () => {
    stopSync = setupWindowPanelSync()
    // Its server isn't reached during the test.
    ;(window.electronAPI as unknown as { runtimeEnsure: unknown }).runtimeEnsure = vi.fn(() => new Promise(() => {}))
    const connection = { kind: 'server', serverId: 'srv-1', runtimeId: 'rt-1', remotePath: ROOT_A } as never
    await restoreMultiWorkspaceSession({
      version: 2,
      selectedWorkspaceIndex: 0,
      workspaces: [snapshot('ws-joined', ROOT_A, ['j-worker'], { connection })],
    } as never)
    await flushWindowPanelReport()
    expect(deferredSnapshots.has('ws-joined')).toBe(true)
    expect(reportedClosed({ 'j-worker': 'ws-joined' })).toStrictEqual([])
  })

  it('names a workspace rebuilt from its saved file as not loaded until the rebuild ends; a panel the file drops is then reported closed', async () => {
    stopSync = setupWindowPanelSync()
    await restoreMultiWorkspaceSession({
      version: 2, selectedWorkspaceIndex: 0, workspaces: [snapshot('ws-a', ROOT_A, ['a-worker', 'a-dropped'])],
    } as never)
    await flushWindowPanelReport()
    expect(reports.at(-1)!.panels.map(row => row.panelId)).toStrictEqual(expect.arrayContaining(['a-worker', 'a-dropped']))

    projectStateLoad.mockResolvedValue({ workspace: workspaceFile(['a-worker']), session: { version: 1, panels: {} } })
    const release = gate()
    const rebuilding = reloadWorkspaceFromDisk('ws-a')
    await vi.waitFor(() => expect(useAppStore.getState().getWorkspace('ws-a')?.panels['a-worker']).toBeUndefined())
    await flushWindowPanelReport()
    expect(reportedClosed({ 'a-worker': 'ws-a', 'a-dropped': 'ws-a' })).toStrictEqual([])
    release()
    await rebuilding
    await flushWindowPanelReport()
    const last = reports.at(-1)!
    expect(last.unloaded).toStrictEqual([])
    expect(last.panels.map(row => row.panelId)).toContain('a-worker')
    expect(last.panels.map(row => row.panelId)).not.toContain('a-dropped')
    expect(reportedClosed({ 'a-worker': 'ws-a' })).toStrictEqual([])
  })

  it('reports a panel closed in a loaded workspace that is not selected', async () => {
    stopSync = setupWindowPanelSync()
    await restoreMultiWorkspaceSession({
      version: 2, selectedWorkspaceIndex: 0,
      workspaces: [snapshot('ws-a', ROOT_A, ['a-editor']), snapshot('ws-b', ROOT_B, ['b-worker', 'b-other'])],
    } as never)
    await useAppStore.getState().selectWorkspace('ws-b')
    await vi.waitFor(() => expect(useAppStore.getState().getWorkspace('ws-b')?.panels['b-worker']).toBeTruthy())
    await useAppStore.getState().selectWorkspace('ws-a')
    useAppStore.getState().closePanel('ws-b', 'b-worker')
    await flushWindowPanelReport()
    const last = reports.at(-1)!
    expect(last.unloaded).toStrictEqual([])
    expect(last.panels.map(row => row.panelId)).toStrictEqual(expect.arrayContaining(['a-editor', 'b-other']))
    expect(last.panels.map(row => row.panelId)).not.toContain('b-worker')
  })
})
