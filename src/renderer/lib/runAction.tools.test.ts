// Tool actions — opening board and map dialogs from the active workspace
// NO-TRACE: the approved creation-dialog plan describes behavior without an integration case ID.
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { runAction } from './runAction'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { ensureCanvasOpsForPanel } from './workspace/canvasAccess'
import { setActivePanel } from './activePanel'

const createMap = vi.fn()
const createKanban = vi.fn()

beforeEach(() => {
  useAppStore.setState({
    selectedWorkspaceId: 'ws',
    workspaces: [{ id: 'ws', rootPath: '/tmp/project', name: 'Project', panels: {} } as never],
    createMap,
    createKanban,
  } as never)
  createMap.mockClear()
  createKanban.mockClear()
  window.electronAPI.boardState = vi.fn().mockResolvedValue({ templates: [{ id: 'todo', name: 'To-do' }] })
  window.electronAPI.mapOpen = vi.fn().mockResolvedValue({ mapId: 'map-existing' })
  window.electronAPI.boardOpen = vi.fn().mockResolvedValue({ boardId: 'board-existing' })
  ensureCanvasOpsForPanel('second')
  setActivePanel('second')
})

afterEach(() => {
  setActivePanel(null)
  useUIStore.getState().setToolCreation(null)
  useUIStore.getState().setToolCreationError(null)
  useUIStore.getState().setShowShortcutHelp(false)
})

test('captures the active canvas before presenting the map and board forms', async () => {
  await runAction('newMap')
  expect(useUIStore.getState().toolCreation).toMatchObject({ tool: 'map', workspaceId: 'ws', placement: { target: 'canvas', canvasPanelId: 'second' } })
  vi.mocked(window.electronAPI.boardState).mockRejectedValueOnce(new Error('Unavailable'))
  await runAction('newBoard')
  expect(useUIStore.getState().toolCreation).toMatchObject({ tool: 'board', workspaceId: 'ws', placement: { target: 'canvas', canvasPanelId: 'second' } })
  expect(window.electronAPI.boardState).not.toHaveBeenCalled()
})

test('opens existing stores in the active canvas and opens shortcut help', async () => {
  await runAction('openMap')
  await runAction('openBoard')
  expect(createMap).toHaveBeenCalledWith('ws', 'map-existing', undefined, { target: 'canvas', canvasPanelId: 'second' })
  expect(createKanban).toHaveBeenCalledWith('ws', 'board-existing', undefined, { target: 'canvas', canvasPanelId: 'second' })
  await runAction('shortcutHelp')
  expect(useUIStore.getState().showShortcutHelp).toBe(true)
})

test('reports tool open errors and treats picker cancellation as a no-op', async () => {
  vi.mocked(window.electronAPI.mapOpen).mockResolvedValueOnce({ message: 'Cannot read map' } as never)
  await runAction('openMap')
  expect(useUIStore.getState().toolCreationError).toBe('Cannot read map')
  expect(createMap).not.toHaveBeenCalled()
  useUIStore.getState().setToolCreationError(null)
  vi.mocked(window.electronAPI.boardOpen).mockResolvedValueOnce(null)
  await runAction('openBoard')
  expect(createKanban).not.toHaveBeenCalled()
  expect(useUIStore.getState().toolCreationError).toBeNull()
})
