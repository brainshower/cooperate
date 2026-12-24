// @vitest-environment jsdom
// Session autosave — the first quit saves canvas tabs created before autosave subscribed.
// NO-TRACE: startup timing regression below the chooser journey in T-E-23.4.11.
import fs from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import { makeTestTemp } from '../../../test/testTempFolder'
import { useAppStore } from '../../stores/appStore'
import { useWorkspaceTrustStore } from '../../stores/workspaceTrustStore'
import { getOrCreateWorkspaceDockStore, releaseWorkspaceDockStore } from './dockRegistry'
import { setupAutoSave } from './sessionAutosave'

const workspaceId = 'startup-canvas-edit'
let root: string
let stopAutosave: (() => void) | undefined

afterEach(() => {
  stopAutosave?.()
  releaseWorkspaceDockStore(workspaceId)
  useAppStore.setState({ workspaces: [], selectedWorkspaceId: '' })
  useWorkspaceTrustStore.setState({ trusted: [] })
  fs.rmSync(root, { recursive: true, force: true })
})

test('writes the selected canvas and both canvas names before acknowledging the first quit', async () => {
  root = makeTestTemp('startup-canvas-edit-')
  let flushSession!: (requestId: number) => void
  const projectStateSave = vi.fn<Window['electronAPI']['projectStateSave']>().mockResolvedValue(undefined)
  const acknowledged = vi.fn<(requestId: number) => void>()
  vi.stubGlobal('electronAPI', {
    onSessionFlushSave: (callback: typeof flushSession) => {
      flushSession = callback
      return () => {}
    },
    sessionFlushSaveDone: acknowledged,
    workspaceSnapshotsSave: async () => {},
    dockWindowsList: async () => [],
    projectStateSave,
    sidebarSessionSet: async () => {},
  })
  useWorkspaceTrustStore.setState({ trusted: [root] })
  useAppStore.setState({
    workspaces: [{
      id: workspaceId, name: 'Research', color: '', rootPath: root,
      panels: {
        main: { id: 'main', type: 'canvas', title: 'Main', isDirty: false, owner: null, creatorActorId: 'human:process' },
        sketches: { id: 'sketches', type: 'canvas', title: 'Sketches', isDirty: false, owner: null, creatorActorId: 'human:process' },
      },
    }],
    selectedWorkspaceId: workspaceId,
  })
  const dock = getOrCreateWorkspaceDockStore(workspaceId).getState()
  dock.dockPanel('main', 'center')
  dock.dockPanel('sketches', 'center')
  stopAutosave = setupAutoSave()

  flushSession(1)

  await vi.waitFor(() => expect(acknowledged).toHaveBeenCalledExactlyOnceWith(1))
  expect(projectStateSave).toHaveBeenCalledExactlyOnceWith(root, expect.objectContaining({
    panels: expect.objectContaining({
      main: expect.objectContaining({ title: 'Main' }),
      sketches: expect.objectContaining({ title: 'Sketches' }),
    }),
    dockState: expect.objectContaining({
      zones: expect.objectContaining({
        center: expect.objectContaining({
          layout: expect.objectContaining({ panelIds: ['main', 'sketches'], activeIndex: 1 }),
        }),
      }),
    }),
  }), expect.any(Object))
  expect(projectStateSave).toHaveBeenCalledBefore(acknowledged)
})
