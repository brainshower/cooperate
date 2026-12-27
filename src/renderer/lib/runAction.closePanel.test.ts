// @vitest-environment jsdom
// ⌘W / Close Panel (Navigation Consolidation, phase 5): on a tab it
// closes that tab; on a canvas it closes the focused canvas window, as before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), dispose: vi.fn(), setPendingTransfer: vi.fn(), entries: () => [], panelIdForPty: () => null, has: () => false, getEntry: vi.fn(), disposeWorkspace: vi.fn() },
}))
vi.mock('./logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))

import type { PanelState, WorkspaceState } from '../../shared/types'
import { runAction } from './runAction'
import { useAppStore } from '../stores/appStore'
import { getOrCreateWorkspaceDockStore } from './workspace/dockRegistry'
import { createCleanDockSnapshot } from '../stores/appStore/helpers'
import { getOrCreateCanvasStoreForPanel } from '../stores/canvasStore'
import { setActivePanel } from './activePanel'

const panel = (id: string, type: PanelState['type']): PanelState => ({ id, type, title: id, isDirty: false }) as PanelState
let n = 0
function workspace(panels: PanelState[], docked: string[]) {
  const id = `ws-close-${++n}`
  useAppStore.setState({
    selectedWorkspaceId: id,
    workspaces: [{ id, name: id, color: '', rootPath: `/tmp/${id}`, panels: Object.fromEntries(panels.map(p => [p.id, p])) } as unknown as WorkspaceState],
  })
  const dock = getOrCreateWorkspaceDockStore(id)
  dock.getState().restoreSnapshot(createCleanDockSnapshot())
  for (const p of docked) dock.getState().dockPanel(p, 'center')
  return id
}
const panelIds = (id: string) => Object.keys(useAppStore.getState().workspaces.find(ws => ws.id === id)!.panels)

// A delayed sidebar save must not outlive the test.
afterEach(async () => { (await import('../nav/navStore')).flushNavSave() })

beforeEach(() => {
  setActivePanel(null)
  ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
    ...(window as unknown as { electronAPI?: Record<string, unknown> }).electronAPI,
    actorConfirmPanelClose: vi.fn(async () => true),
    confirmClosePanels: vi.fn(async () => true),
  }
})

describe('closePanel', () => {
  it('with no canvas, closes the active tab', async () => {
    const ws = workspace([panel('e1', 'editor'), panel('e2', 'editor')], ['e1', 'e2'])
    setActivePanel('e2')
    await runAction('closePanel')
    expect(panelIds(ws)).toEqual(['e1'])
  })

  it('with nothing active, does nothing and does not throw', async () => {
    const ws = workspace([panel('e1', 'editor')], ['e1'])
    await expect(runAction('closePanel')).resolves.not.toThrow()
    expect(panelIds(ws)).toEqual(['e1'])
  })

  it('on a canvas tab with no focused window, does not close the canvas', async () => {
    const ws = workspace([panel('cv', 'canvas'), panel('e1', 'editor')], ['cv'])
    getOrCreateCanvasStoreForPanel('cv')
    setActivePanel('cv')
    await runAction('closePanel')
    expect(panelIds(ws)).toContain('cv')
  })

  it('on a canvas with a focused window, closes that window (as before)', async () => {
    const ws = workspace([panel('cv3', 'canvas'), panel('node', 'editor')], ['cv3'])
    const canvas = getOrCreateCanvasStoreForPanel('cv3')
    canvas.getState().focusNode(canvas.getState().addNode('node', 'editor', { x: 0, y: 0 }, { width: 100, height: 100 }))
    setActivePanel('cv3')
    await runAction('closePanel')
    expect(panelIds(ws)).not.toContain('node')
    expect(panelIds(ws)).toContain('cv3')
  })

  it('a tab beside a canvas: closes the tab, not the canvas\'s focused window', async () => {
    const ws = workspace([panel('cv2', 'canvas'), panel('onCanvas', 'editor'), panel('tab', 'editor')], ['cv2', 'tab'])
    const canvas = getOrCreateCanvasStoreForPanel('cv2')
    const nodeId = canvas.getState().addNode('onCanvas', 'editor', { x: 0, y: 0 }, { width: 100, height: 100 })
    canvas.getState().focusNode(nodeId)
    setActivePanel('tab')
    await runAction('closePanel')
    expect(panelIds(ws)).toContain('onCanvas')
    expect(panelIds(ws)).not.toContain('tab')
  })
})

describe('View → Sidebar Sections actions', () => {
  it('show and hide a section, and Reset layout shows them all again but Artifacts, hidden by default', async () => {
    const { useNavStore } = await import('../nav/navStore')
    useNavStore.setState(s => ({ nav: { ...s.nav, hidden: [] } }))
    await runAction('navSectionChanges')
    expect(useNavStore.getState().nav.hidden).toEqual(['changes'])
    await runAction('navSectionChanges')
    expect(useNavStore.getState().nav.hidden).toEqual([])
    await runAction('navSectionFiles')
    await runAction('navSectionWindows')
    expect(useNavStore.getState().nav.hidden).toEqual(['files', 'windows'])
    await runAction('resetSidebarLayout')
    expect(useNavStore.getState().nav.hidden).toEqual(['artifacts'])
  })

  it('T-U-052 the View menu\'s Artifacts item hides and shows the Artifacts section', async () => {
    const { useNavStore } = await import('../nav/navStore')
    useNavStore.setState(s => ({ nav: { ...s.nav, hidden: [] } }))
    await runAction('navSectionArtifacts')
    expect(useNavStore.getState().nav.hidden).toEqual(['artifacts'])
    await runAction('navSectionArtifacts')
    expect(useNavStore.getState().nav.hidden).toEqual([])
  })
})
