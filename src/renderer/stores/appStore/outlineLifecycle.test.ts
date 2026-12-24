// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PanelState } from '../../../shared/types'
import { createTransferSnapshot } from '../../lib/panelTransfer'
import { canDetachPanel } from '../../lib/panels/canDetachPanel'
import { teardownPanelFamily } from '../../lib/panels/panelLifecycle'
import { getOrCreateWorkspaceDockStore } from '../../lib/workspace/dockRegistry'
import { getOrCreateCanvasStoreForPanel, peekCanvasStoreForPanel } from '../canvasStore'
import { toggleEditorOutline } from '../../lib/editor/toggleEditorOutline'
import { terminalRegistry } from '../../lib/terminal/terminalRegistry'
import { useAppStore } from './index'

function record(id: string, type: PanelState['type'], extra: Partial<PanelState> = {}): PanelState {
  return { id, type, title: type === 'editor' ? 'Doc' : 'Outline', isDirty: false, owner: null, creatorActorId: 'human:test', ...extra }
}

function seed(workspaceId = `outline-ws-${Math.random()}`) {
  const editor = record('editor-1', 'editor', { filePath: '/tmp/doc.md' })
  useAppStore.setState({
    selectedWorkspaceId: workspaceId,
    workspaces: [{ id: workspaceId, name: 'Workspace', color: '', rootPath: '/tmp', worktrees: [], panels: { [editor.id]: editor } }],
  } as never)
  const dock = getOrCreateWorkspaceDockStore(workspaceId)
  dock.getState().dockPanel(editor.id, 'right')
  return { workspaceId, editor, dock }
}

describe('outline creation and lifecycle', () => {
  beforeEach(() => { vi.restoreAllMocks() })

  it('toggles only the target editor and preserves its preferred width and attached chat', () => {
    const { workspaceId, editor, dock } = seed()
    const app = useAppStore.getState()
    const original = dock.getState().zones
    app.addPanel(workspaceId, record('second', 'editor'))
    app.setPanelAttachedChat(workspaceId, editor.id)
    app.setEditorOutline(workspaceId, editor.id, { outlineWidth: 310 })
    const panels = () => useAppStore.getState().getWorkspace(workspaceId)!.panels
    toggleEditorOutline(workspaceId, editor.id)
    expect(panels()[editor.id]).toMatchObject({ outlineOpen: true, outlineWidth: 310, attachedChat: true })
    expect(panels().second.outlineOpen).toBeUndefined()
    expect(Object.keys(panels())).toStrictEqual([editor.id, 'second'])
    expect(dock.getState().zones).toBe(original)
    toggleEditorOutline(workspaceId, editor.id)
    expect(panels()[editor.id]).toMatchObject({ outlineOpen: false, outlineWidth: 310, attachedChat: true })
  })

  it('ignores missing and non-editor sources', () => {
    const { workspaceId } = seed()
    useAppStore.getState().addPanel(workspaceId, record('browser', 'browser'))
    const before = useAppStore.getState().workspaces
    toggleEditorOutline(workspaceId, 'missing')
    toggleEditorOutline(workspaceId, 'browser')
    expect(useAppStore.getState().workspaces).toBe(before)
  })

  it('transfers the outline inside the editor record', () => {
    const editor = record('editor', 'editor', { outlineOpen: true, outlineWidth: 268 })
    const snapshot = createTransferSnapshot(editor, { type: 'dock', zone: 'right', stackId: 'stack' }, {
      origin: { x: 0, y: 0 }, size: { width: 800, height: 500 },
    })
    expect(snapshot.panel).toStrictEqual(editor)
    expect(snapshot).not.toHaveProperty('boundPanels')
  })

  it('T-I-063 returns bound Outlines as editor descendants', () => {
    const editor = record('editor', 'editor')
    const outline = record('outline', 'outline', { sourceEditorPanelId: editor.id })
    expect(teardownPanelFamily(editor.id, editor.type, 'transfer', { editor, outline })).toStrictEqual(new Set(['outline']))
  })

  it('T-I-064 preserves canvas descendant cascade behaviour', () => {
    const canvas = record('canvas', 'canvas')
    const browser = record('browser-child', 'browser')
    const terminal = record('terminal-child', 'terminal')
    const store = getOrCreateCanvasStoreForPanel(canvas.id)
    store.getState().addNode(browser.id, browser.type, { x: 0, y: 0 }, { width: 400, height: 300 })
    store.getState().addNode(terminal.id, terminal.type, { x: 420, y: 0 }, { width: 400, height: 300 })
    const release = vi.spyOn(terminalRegistry, 'release')
    expect(teardownPanelFamily(canvas.id, canvas.type, 'transfer', { canvas, browser, terminal }))
      .toStrictEqual(new Set([browser.id, terminal.id]))
    expect(release).toHaveBeenCalledWith(browser.id)
    expect(release).toHaveBeenCalledWith(terminal.id)
    expect(peekCanvasStoreForPanel(canvas.id)).toBeUndefined()
  })

  it('T-I-070 gates only standalone Outline detachment', () => {
    expect(canDetachPanel('outline')).toBe(false)
    expect(canDetachPanel('editor')).toBe(true)
  })
})
