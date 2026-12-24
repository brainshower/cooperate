// The panel journal from the renderer's side (REQ-016 AC1, AC5): every panel type's own
// report, as setupWindowPanelSync builds it from the real stores, goes through main's
// setWindowPanels into the PanelJournal, so the title, zone, focus and report time the
// journal records are the ones the app actually sends.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../main/windowRegistry', () => ({
  broadcastToAll: vi.fn(), focusWindow: vi.fn(), getWindow: () => ({ id: 1 }), sendToWindow: vi.fn(),
  getWindowType: () => 'main', onWindowClosed: vi.fn(),
}))

import { useAppStore } from '../stores/appStore'
import { useChatsStore } from '../stores/chatsStore'
import { createDockStore } from '../stores/dockStore'
import { registerWorkspaceDockStore, releaseWorkspaceDockStore } from '../lib/workspace/dockRegistry'
import { setupWindowPanelSync } from '../lib/workspace/windowPanelSync'
import { setActivePanel } from '../lib/activePanel'
import { getWindowPanels, setWindowPanels } from '../../main/windowPanels'
import { PanelJournal } from '../../main/journal/panelEvents'
import type { JournalInput } from '../../main/journal/envelope'
import type { PanelState, PanelType, WindowPanelReport } from '../../shared/types'
import { PANEL_DEFINITIONS } from '../../shared/panels'

const WS = 'journal-ws'
const TYPES = Object.keys(PANEL_DEFINITIONS) as PanelType[]
const PRIVATE = ['/synthetic/project/private-notes.md', '/private/path', 'q=secret', 'Synthetic page body']

/** One panel of each type, the way the app keeps it: a browser on a page with a path and
 *  query, an editor named only by its file. */
function panelOf(type: PanelType): PanelState {
  const id = `${type}-panel`
  if (type === 'browser') return { id, type, title: '', activeTabId: 'tab-1', tabs: [{ id: 'tab-1', url: 'https://example.test/private/path?q=secret', title: 'Synthetic page body' }] } as unknown as PanelState
  if (type === 'editor') return { id, type, title: '', filePath: PRIVATE[0] } as PanelState
  return { id, type, title: `Synthetic ${type}` } as PanelState
}

const expectedTitle = (type: PanelType) => type === 'browser' ? 'example.test' : type === 'editor' ? 'private-notes.md' : `Synthetic ${type}`

let events: JournalInput[]
let reports: WindowPanelReport[][]
let stop: () => void
let dock: ReturnType<typeof createDockStore>

beforeEach(async () => {
  vi.useFakeTimers()
  events = []
  reports = []
  const journal = new PanelJournal()
  window.electronAPI.reportWindowPanels = vi.fn(async (report: WindowPanelReport[]) => {
    reports.push(report)
    setWindowPanels(1, report)
    journal.update(getWindowPanels(), input => events.push(input))
  })
  dock = createDockStore()
  for (const type of TYPES) dock.getState().dockPanel(`${type}-panel`, 'center')
  registerWorkspaceDockStore(WS, dock)
  useAppStore.setState({
    workspaces: [{ id: WS, name: 'Synthetic', color: '', rootPath: '/synthetic/project', rootPathError: null, isRootPathPending: false, worktrees: [],
      panels: Object.fromEntries(TYPES.map(type => [`${type}-panel`, panelOf(type)])) } as never],
    selectedWorkspaceId: WS,
  } as never)
  stop = setupWindowPanelSync()
  await vi.advanceTimersByTimeAsync(0)
})

afterEach(() => {
  stop()
  setActivePanel(null)
  setWindowPanels(1, [])
  releaseWorkspaceDockStore(WS)
  useAppStore.setState({ workspaces: [] } as never)
  useChatsStore.setState({ chatsByRoot: {} })
  vi.useRealTimers()
})

const of = (kind: string) => events.filter(event => event.kind === kind)

it('T-I-24.1.12 has 13 panel types to report', () => {
  expect(TYPES).toHaveLength(13)
})

it('T-I-24.1.12 opens each panel type with its id, type, workspace, title and report time, never its content', () => {
  const reportedAt = reports.at(-1)![0].reportedAt
  expect(reportedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  expect(of('panel.open').map(event => [event.panel, event.ws, event.srcTs, event.data])).toStrictEqual(expect.arrayContaining(
    TYPES.map(type => [`${type}-panel`, WS, reportedAt, { type, title: expectedTitle(type) }])))
  expect(of('panel.open')).toHaveLength(TYPES.length)
  const written = JSON.stringify(events)
  for (const text of PRIVATE) expect(written).not.toContain(text)
})

it('T-I-24.1.12 reports a focus held for 500 ms for each type, and none for a focus shorter than that', async () => {
  for (const type of TYPES) {
    setActivePanel(`${type}-panel`)
    await vi.advanceTimersByTimeAsync(1_200)
  }
  expect(of('panel.focus').map(event => [event.panel, (event.data as { type: string }).type])).toStrictEqual(
    TYPES.map(type => [`${type}-panel`, type]))
  expect(of('panel.focus').every(event => !event.data || !('title' in (event.data as object)))).toBe(true)
  const focus = of('panel.focus')[0]
  expect(focus.srcTs).toBe(reports.find(report => report.find(panel => panel.panelId === focus.panel)?.focused)!.find(panel => panel.panelId === focus.panel)!.reportedAt)

  events.length = 0
  setActivePanel('terminal-panel')
  await vi.advanceTimersByTimeAsync(300)
  setActivePanel('editor-panel')
  await vi.advanceTimersByTimeAsync(300)
  setActivePanel('terminal-panel')
  await vi.advanceTimersByTimeAsync(1_200)
  expect(of('panel.focus').map(event => event.panel)).toStrictEqual(['terminal-panel'])
})

it('T-I-24.1.12 reports each panel type moved to another dock zone, and closed', async () => {
  for (const type of TYPES) {
    dock.getState().undockPanel(`${type}-panel`)
    dock.getState().dockPanel(`${type}-panel`, 'right')
  }
  // Only the dock store changed: the move alone sends the report.
  await vi.advanceTimersByTimeAsync(1_200)
  expect(of('panel.move').map(event => [event.panel, event.data])).toStrictEqual(expect.arrayContaining(TYPES.map(type => [`${type}-panel`, { type, to: 'right' }])))
  expect(of('panel.move')).toHaveLength(TYPES.length)

  for (const type of TYPES) dock.getState().undockPanel(`${type}-panel`)
  useAppStore.setState({ workspaces: [{ ...useAppStore.getState().workspaces[0], panels: {} }] } as never)
  await vi.advanceTimersByTimeAsync(1_200)
  expect(of('panel.close').map(event => [event.panel, event.ws, event.data])).toStrictEqual(expect.arrayContaining(TYPES.map(type => [`${type}-panel`, WS, { type, closedBy: 'unknown' }])))
  expect(of('panel.close')).toHaveLength(TYPES.length)
})

it('T-I-24.1.12 an agent window whose chat gains a goal is renamed to it, with the goal and the one before', async () => {
  const chat = (goal: string) => ({ id: 'journal-chat', title: 'Synthetic chat', hostPanelId: 'cateAgent-panel', goal, createdAt: 1, updatedAt: 1 })
  useChatsStore.setState({ chatsByRoot: { '/synthetic/project': [chat('Summarise the synthetic notes')] } } as never)
  await vi.advanceTimersByTimeAsync(1_200)
  useChatsStore.setState({ chatsByRoot: { '/synthetic/project': [chat('Draft the synthetic reply')] } } as never)
  await vi.advanceTimersByTimeAsync(1_200)
  expect(of('panel.rename').map(event => [event.panel, event.data])).toStrictEqual([
    ['cateAgent-panel', { type: 'cateAgent', from: 'Synthetic cateAgent', title: 'Summarise the synthetic notes', goal: 'Summarise the synthetic notes', goalFrom: '' }],
    ['cateAgent-panel', { type: 'cateAgent', from: 'Summarise the synthetic notes', title: 'Draft the synthetic reply', goal: 'Draft the synthetic reply', goalFrom: 'Summarise the synthetic notes' }],
  ])
})
