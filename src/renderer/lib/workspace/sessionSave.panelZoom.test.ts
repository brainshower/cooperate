// @vitest-environment jsdom
// =============================================================================
// Panel zoom and the save path: a workspace with a folder sends its tab zooms to
// session.json only; a workspace without a folder writes no project files and
// keeps its zoom in memory.
// =============================================================================

import { beforeEach, expect, it, vi, test } from 'vitest'

vi.mock('../logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))

import { useAppStore } from '../../stores/appStore'
import { useWorkspaceTrustStore } from '../../stores/workspaceTrustStore'
import { saveSession } from './sessionSave'
import { getOrCreateWorkspaceDockStore } from './dockRegistry'
import { createCleanDockSnapshot } from '../../stores/appStore/helpers'
import type { PanelState, ProjectSessionFile, ProjectWorkspaceFile } from '../../../shared/types'

let projectStateSave: ReturnType<typeof vi.fn>
let seq = 0

/** Puts the panel in a tab of the workspace's center zone, as a tabs-only workspace has it. */
function dockAsTab(workspaceId: string, panelId: string) {
  getOrCreateWorkspaceDockStore(workspaceId).getState().restoreSnapshot(createCleanDockSnapshot())
  getOrCreateWorkspaceDockStore(workspaceId).getState().dockPanel(panelId, 'center')
}

function documentPanel(id: string, zoom?: number): PanelState {
  return {
    id, type: 'document', title: id, isDirty: false, owner: null, creatorActorId: 'human:process', zoom,
  }
}

beforeEach(() => {
  seq += 1
  projectStateSave = vi.fn(async () => {})
  const g = globalThis as unknown as { window?: { electronAPI?: unknown } }
  g.window = g.window ?? {}
  g.window.electronAPI = {
    projectStateSave,
    dockWindowsList: vi.fn(async () => []),
    workspaceSnapshotsSave: vi.fn(async () => {}),
    sidebarSessionSet: vi.fn(async () => {}),
    terminalGetCwd: vi.fn(async () => null),
  }
})

test('phase17 T-I-163 a workspace with a folder sends the zoom in session.json only', async () => {
  const root = `/tmp/zoom-root-${seq}`
  useWorkspaceTrustStore.setState({ trusted: [root], hydrated: true, queue: [] })
  useAppStore.setState({
    workspaces: [
      { id: `ws-${seq}`, name: 'WS', color: '', rootPath: root, panels: { doc: documentPanel('doc', 1.3) } },
    ],
    selectedWorkspaceId: `ws-${seq}`,
  } as never)
  dockAsTab(`ws-${seq}`, 'doc')
  await saveSession()
  const call = projectStateSave.mock.calls.find(([path]) => path === root)
  expect(call).toBeDefined()
  const [, workspaceFile, sessionFile] = call as [string, ProjectWorkspaceFile, ProjectSessionFile]
  expect(sessionFile.panels.doc.zoom).toBe(1.3)
  expect(JSON.stringify(workspaceFile)).not.toMatch(/"zoom"/)
})

test('phase17 T-I-163 a workspace without a folder writes nothing and keeps the zoom in memory', async () => {
  const id = `ws-nofolder-${seq}`
  useAppStore.setState({
    workspaces: [
      { id, name: 'Scratch', color: '', rootPath: '', panels: { doc: documentPanel('doc', 1.3) } },
    ],
    selectedWorkspaceId: id,
  } as never)
  dockAsTab(id, 'doc')
  await saveSession()
  expect(projectStateSave).not.toHaveBeenCalled()
  expect(useAppStore.getState().workspaces[0].panels.doc.zoom).toBe(1.3)
})
