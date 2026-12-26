// Close Window — routing through live canvas and dock stores
// NO-TRACE: Regression for closing a background selection or the wrong pane.
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest'
import type { PanelState } from '../../shared/types'
import { getOrCreateNodeDockStore, unregisterNodeDockStore } from '../panels/nodeDockRegistry'
import { useAppStore } from '../stores/appStore'
import { createDefaultWorkspace } from '../stores/appStore/helpers'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from '../stores/canvasStore'
import { getActivePanelId, setActivePanel } from './activePanel'
import log from './logger'
import { runAction } from './runAction'
import { getOrCreateWorkspaceDockStore, releaseWorkspaceDockStore } from './workspace/dockRegistry'

import { closePanelWithConfirm } from './closePanelWithConfirm'
import { setupWindowPanelSync } from './workspace/windowPanelSync'
import { revealPanel } from './workspace/panelReveal'
import { newWorkspaceWindow } from './workspace/workspaceViews'
import { buildSessionFile, buildWorkspaceFile, projectFilesToSnapshot } from './workspace/sessionSerialize'

// Saving to disk is outside these tests.
vi.mock(import('./workspace/sessionSave'), async load => ({ ...await load(), saveSession: async () => {} }))

function panel(id: string, type: PanelState['type']): PanelState {
  return { id, type, title: id, isDirty: false, owner: null, creatorActorId: 'human:process' }
}

function workspace(panels: PanelState[], docked: string[]) {
  const ws = createDefaultWorkspace('Close Window')
  ws.panels = Object.fromEntries(panels.map(p => [p.id, p]))
  useAppStore.setState({ selectedWorkspaceId: ws.id, workspaces: [ws] })
  const dock = getOrCreateWorkspaceDockStore(ws.id)
  for (const id of docked) dock.getState().dockPanel(id, 'center')
  return ws.id
}

function panelIds(id: string) {
  return Object.keys(useAppStore.getState().getWorkspace(id)!.panels)
}

beforeEach(() => {
  vi.stubGlobal('electronAPI', {
    ...window.electronAPI,
    actorConfirmPanelClose: vi.fn<typeof window.electronAPI.actorConfirmPanelClose>().mockResolvedValue(true),
  })
})

afterEach(() => {
  const app = useAppStore.getState()
  for (const p of Object.values(app.getWorkspace(app.selectedWorkspaceId)!.panels)) {
    if (p.type === 'canvas') releaseCanvasStoreForPanel(p.id)
  }
  releaseWorkspaceDockStore(app.selectedWorkspaceId)
  setActivePanel(null)
  useAppStore.setState({ workspaces: [], selectedWorkspaceId: '' })
})

describe('Close Window', () => {
  it.each(['editor', 'terminal', 'browser', 'document', 'outline', 'cateAgent', 'extension',
    'kanban', 'map', 'search', 'contextReadout', 'artifact'] as const)(
    'closes the focused %s on the second canvas and leaves the first selection alone', async type => {
      const first = 'first-' + type
      const second = 'second-' + type
      const ws = workspace([panel(first, 'canvas'), panel(second, 'canvas'),
        panel('background', 'editor'), panel('target', type)], [first, second])
      const primary = getOrCreateCanvasStoreForPanel(first).getState()
      const visible = getOrCreateCanvasStoreForPanel(second).getState()
      primary.focusNode(primary.addNode('background', 'editor'))
      visible.focusNode(visible.addNode('target', type))
      setActivePanel('target')

      await runAction('closePanel')

      expect(panelIds(ws)).toStrictEqual([first, second, 'background'])
    },
  )

  it('closes only the focused right pane of a split', async () => {
    const ws = workspace([panel('split', 'canvas'), panel('left', 'browser'), panel('right', 'editor')], ['split'])
    const canvas = getOrCreateCanvasStoreForPanel('split').getState()
    const node = canvas.addNode('left', 'browser')
    canvas.setNodeDockLayout(node, {
      type: 'split', id: 'row', direction: 'horizontal', ratios: [0.5, 0.5],
      children: ['left', 'right'].map(id => ({ type: 'tabs', id, panelIds: [id], activeIndex: 0 })),
    })
    canvas.focusNode(node)
    setActivePanel('right')

    await runAction('closePanel')

    expect(panelIds(ws)).toStrictEqual(['split', 'left'])
  })

  it('keeps the second canvas as the close target after Release to Canvas', async () => {
    const ws = workspace([panel('a', 'canvas'), panel('b', 'canvas'), panel('one', 'editor'),
      panel('two', 'editor')], ['a', 'b'])
    const first = getOrCreateCanvasStoreForPanel('a').getState()
    const second = getOrCreateCanvasStoreForPanel('b').getState()
    first.focusNode(first.addNode('one', 'editor'))
    second.focusNode(second.addNode('two', 'editor'))
    setActivePanel('two')

    await runAction('releaseToCanvas')
    await runAction('closePanel')

    expect(panelIds(ws)).toStrictEqual(['a', 'b', 'one'])
  })

  it('uses the visible tab when its saved layout still names the previous tab', async () => {
    const ws = workspace([panel('tabs', 'canvas'), panel('old', 'editor'), panel('new', 'editor')], ['tabs'])
    const canvas = getOrCreateCanvasStoreForPanel('tabs').getState()
    const node = canvas.addNode('old', 'editor')
    canvas.selectNodes([node])
    setActivePanel('tabs')
    getOrCreateNodeDockStore('tabs', node, { type: 'tabs', id: 'stack', panelIds: ['old', 'new'], activeIndex: 1 })
    try {
      await runAction('closePanel')
      expect(panelIds(ws)).toStrictEqual(['tabs', 'old'])
    } finally {
      unregisterNodeDockStore('tabs', node)
    }
  })

  it('records a failed close confirmation and leaves the document open', async () => {
    const ws = workspace([panel('tab', 'editor')], ['tab'])
    setActivePanel('tab')
    const report = vi.spyOn(log, 'error').mockImplementation(() => {})
    const error = new Error('Confirmation unavailable')
    vi.mocked(window.electronAPI.actorConfirmPanelClose).mockRejectedValueOnce(error)

    await expect(runAction('closePanel')).rejects.toBe(error)

    expect(report).toHaveBeenCalledWith(expect.any(String), 'tab', error)
    expect(panelIds(ws)).toStrictEqual(['tab'])
  })

  it('does not close a remembered pane while several windows are selected', async () => {
    const ws = workspace([panel('multi', 'canvas'), panel('x', 'editor'), panel('y', 'browser')], ['multi'])
    const canvas = getOrCreateCanvasStoreForPanel('multi').getState()
    canvas.selectNodes([canvas.addNode('x', 'editor'), canvas.addNode('y', 'browser')])
    setActivePanel('y')

    await runAction('closePanel')

    expect(panelIds(ws)).toStrictEqual(['multi', 'x', 'y'])
  })

  it('keeps an unsaved document when the user cancels Close Window', async () => {
    const ws = workspace([panel('dirty', 'canvas'), { ...panel('draft', 'editor'), isDirty: true }], ['dirty'])
    const canvas = getOrCreateCanvasStoreForPanel('dirty').getState()
    canvas.focusNode(canvas.addNode('draft', 'editor'))
    setActivePanel('draft')
    const confirm = vi.fn<typeof window.electronAPI.confirmUnsavedChanges>().mockResolvedValue('cancel')
    Object.assign(window.electronAPI, { confirmUnsavedChanges: confirm })

    await runAction('closePanel')

    expect(confirm).toHaveBeenCalledWith({ fileName: 'draft', multiple: false })
    expect(panelIds(ws)).toStrictEqual(['dirty', 'draft'])
  })

  it('returns keyboard focus to the owning canvas when the last document closes', async () => {
    workspace([panel('primary', 'canvas'), panel('secondary', 'canvas'),
      panel('doc', 'editor')], ['primary', 'secondary'])
    const canvas = getOrCreateCanvasStoreForPanel('secondary').getState()
    canvas.focusNode(canvas.addNode('doc', 'editor'))
    setActivePanel('doc')

    await runAction('closePanel')

    expect(getActivePanelId()).toBe('secondary')
  })

  it('does not fall through to the background selection on a second close', async () => {
    const ws = workspace([panel('back', 'canvas'), panel('front', 'canvas'),
      panel('keep', 'editor'), panel('close', 'editor')], ['back', 'front'])
    const back = getOrCreateCanvasStoreForPanel('back')
    const front = getOrCreateCanvasStoreForPanel('front')
    back.getState().focusNode(back.getState().addNode('keep', 'editor'))
    front.getState().focusNode(front.getState().addNode('close', 'editor'))
    setActivePanel('close')

    await runAction('closePanel', back)
    await runAction('closePanel', back)

    expect(panelIds(ws)).toStrictEqual(['back', 'front', 'keep'])
  })
})

test('hides the last canvas without closing its agent and reveals the same agent on demand', async () => {
  const ws = workspace([panel('board', 'canvas'), panel('agent', 'cateAgent')], ['board'])
  const canvas = getOrCreateCanvasStoreForPanel('board')
  const node = canvas.getState().addNode('agent', 'cateAgent')
  const dock = getOrCreateWorkspaceDockStore(ws)
  await closePanelWithConfirm(ws, 'board')
  useAppStore.getState().ensureCenterCanvas(ws)
  expect(dock.getState().zones.center.layout).toBeNull()
  expect(panelIds(ws)).toStrictEqual(['board', 'agent'])
  await expect(revealPanel(ws, 'agent')).resolves.toBe(true)
  expect(dock.getState().zones.center.layout).toMatchObject({ panelIds: ['board'] })
  expect(canvas.getState().nodeForPanel('agent')).toBe(node)
})

test('keeps tab visibility local to the session', () => {
  workspace([panel('board', 'canvas')], ['board'])
  const snapshot = { workspaceName: 'canvas', rootPath: '/project', closedCanvasIds: ['board'], panels: { board: panel('board', 'canvas') } }
  const shared = buildWorkspaceFile(snapshot, '/project')
  const local = buildSessionFile(snapshot)
  expect(shared).not.toHaveProperty('closedCanvasIds')
  expect(projectFilesToSnapshot(shared, local, '/project').closedCanvasIds).toStrictEqual(['board'])
  expect(projectFilesToSnapshot(shared, null, '/project').closedCanvasIds).toBeUndefined()
})

test('closes the canvas tab from the keyboard when no window is selected', async () => {
  const ws = workspace([panel('front', 'canvas')], ['front'])
  getOrCreateCanvasStoreForPanel('front')
  setActivePanel('front')
  await runAction('closePanel')
  expect(getOrCreateWorkspaceDockStore(ws).getState().zones.center.layout).toBeNull()
  expect(panelIds(ws)).toStrictEqual(['front'])
})

test('deleting a closed canvas cannot bring its tab back when another reopens', async () => {
  const ws = workspace([panel('a', 'canvas'), panel('b', 'canvas')], ['a', 'b'])
  await closePanelWithConfirm(ws, 'a')
  await closePanelWithConfirm(ws, 'b')
  Object.assign(window.electronAPI, { confirmCloseCanvas: vi.fn<typeof window.electronAPI.confirmCloseCanvas>().mockResolvedValue('close') })
  await closePanelWithConfirm(ws, 'a', { deleteCanvas: true })
  await revealPanel(ws, 'b')
  expect(getOrCreateWorkspaceDockStore(ws).getState().zones.center.layout).toMatchObject({ panelIds: ['b'] })
})

test('keeps the foreground tab selected when an earlier canvas closes', async () => {
  const ws = workspace(['a', 'b', 'c'].map(id => panel(id, 'canvas')), ['a', 'b', 'c'])
  await revealPanel(ws, 'b')
  await closePanelWithConfirm(ws, 'a')
  expect(getOrCreateWorkspaceDockStore(ws).getState().zones.center.layout).toMatchObject({
    panelIds: ['b', 'c'], activeIndex: 0,
  })
})

test('the window report retains a hidden canvas and its agent under the same parent', async () => {
  const ws = workspace([panel('visible', 'canvas'), panel('board', 'canvas'), panel('agent', 'cateAgent')], ['visible', 'board'])
  getOrCreateCanvasStoreForPanel('board').getState().addNode('agent', 'cateAgent')
  await closePanelWithConfirm(ws, 'board')
  const report = vi.fn<typeof window.electronAPI.reportWindowPanels>().mockResolvedValue(undefined)
  Object.assign(window.electronAPI, { reportWindowPanels: report })
  const stop = setupWindowPanelSync()
  try {
    expect(report.mock.calls[0][0]).toEqual(expect.arrayContaining([
      expect.objectContaining({ panelId: 'board' }),
      expect.objectContaining({ panelId: 'agent', parentCanvasId: 'board' }),
    ]))
  } finally { stop() }
})

// Requirement (draft): When the user opens another window on a workspace, the new window shall keep a closed canvas
// closed, with its windows, so it can be reopened there.
// NO-TRACE: Regression for a new window removing a canvas whose tab was closed.
test('another window on the workspace keeps a closed canvas and the place of its tab', async () => {
  const ws = workspace([panel('front', 'canvas'), panel('closed', 'canvas')], ['front', 'closed'])
  await closePanelWithConfirm(ws, 'closed')
  const workspaceView = vi.fn<typeof window.electronAPI.workspaceView>().mockResolvedValue([])
  Object.assign(window.electronAPI, { workspaceView })
  await newWorkspaceWindow(ws)
  const request = workspaceView.mock.calls.map(([asked]) => asked).find(asked => asked.kind === 'new')
  expect(request).toMatchObject({ snapshot: {
    closedCanvasIds: ['closed'],
    dockState: { zones: { center: { layout: { panelIds: ['front', 'closed'] } } } },
  } })
})
