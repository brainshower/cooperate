// @vitest-environment jsdom
// =============================================================================
// Restoring a joined workspace again must never stop the terminal its panel
// already shows (Always-On Server REQ-006 AC1/AC2, REQ-008 AC2). A joining copy
// that rejoins can restore the same workspace up to three times in a few tens
// of milliseconds (the startup restore, then a hydrate from the connect and one
// from the select). If a later load tore the layout down after an earlier one's
// terminal panel had attached to the server's running terminal, closing the
// panel stopped the server's shell. These drive the real restore, hydrate and
// terminal registry; the terminal panel's attach is stood in for by a registry
// entry holding the server's terminal id.
// =============================================================================

import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('../logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))

const projectStateLoad = vi.fn()
const terminalKill = vi.fn(async () => undefined)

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
    projectStateLoad,
    terminalKill,
  }
  projectStateLoad.mockReset()
  terminalKill.mockClear()
  useWorkspaceTrustStore.setState({ trusted: [ROOT], hydrated: true, queue: [] })
})

import { useAppStore, awaitWorkspaceSync } from '../../stores/appStore'
import { hydrateWorkspaceFromDiskIfEmpty, restoreWorkspaceLayout, restoreDeferredWorkspace } from './sessionRestore'
import { projectFilesToSnapshot } from './sessionSerialize'
import { deferredSnapshots } from './deferredRestore'
import { useWorkspaceTrustStore } from '../../stores/workspaceTrustStore'
import { registry, releasedForRestore, type RegistryEntry } from '../terminal/registryState'
import type { ProjectWorkspaceFile, ProjectSessionFile } from '../../../shared/types'

const ROOT = '/joined'
const TERMINAL = 'term-1'
const SERVER_PTY = 'srv-pty-1'

function diskState(): { workspace: ProjectWorkspaceFile; session: ProjectSessionFile | null } {
  return {
    workspace: {
      version: 1,
      name: 'Joined',
      color: '',
      panels: { [TERMINAL]: { type: 'terminal', title: 'Terminal' } },
      canvases: {
        'cv-1': {
          id: 'cv-1',
          canvasNodes: {
            'node-term-1': {
              id: 'node-term-1',
              dockLayout: { type: 'tabs', id: 'stack-term-1', panelIds: [TERMINAL], activeIndex: 0 },
              origin: { x: 0, y: 0 },
              size: { width: 400, height: 300 },
              zOrder: 0,
              creationIndex: 0,
            },
          },
          zoomLevel: 1,
          viewportOffset: { x: 0, y: 0 },
        },
      },
    },
    session: { version: 1, panels: {} },
  } as unknown as { workspace: ProjectWorkspaceFile; session: ProjectSessionFile | null }
}

/** What the terminal panel's attach leaves behind: an entry showing the
 *  server's running terminal. */
function showServerTerminal(workspaceId: string): void {
  const disposable = { dispose: vi.fn() }
  registry.set(TERMINAL, {
    terminal: disposable,
    fitAddon: disposable,
    webglAddon: null,
    searchAddon: disposable,
    serializeAddon: disposable,
    ptyId: SERVER_PTY,
    cleanupListeners: [],
    lastScrollTop: 0,
    hasScrollListener: false,
    hasVisibilityListener: false,
    workspaceId,
    alive: true,
  } as unknown as RegistryEntry)
}

async function joinedWorkspace(id: string): Promise<string> {
  const wsId = useAppStore.getState().addWorkspace('Joined', ROOT, id)
  await awaitWorkspaceSync()
  return wsId
}

function snapshot() {
  const disk = diskState()
  return projectFilesToSnapshot(disk.workspace, disk.session, ROOT)
}

function cleanUp(): void {
  registry.delete(TERMINAL)
  releasedForRestore.clear()
}

describe('restoring a joined workspace again keeps the terminal it shows running', () => {
  beforeEach(cleanUp)

  it('a second restore of the same layout over a panel showing the server\'s terminal sends no stop for it', async () => {
    const id = await joinedWorkspace('ws-restore-twice')
    await restoreWorkspaceLayout(snapshot(), id, { teardown: false, remount: false })
    showServerTerminal(id)
    await restoreWorkspaceLayout(snapshot(), id, { teardown: true, remount: true })
    expect(terminalKill).not.toHaveBeenCalled()
    // Kept for the panel to show again when it mounts.
    expect(releasedForRestore.get(TERMINAL)?.ptyId).toBe(SERVER_PTY)
    expect(useAppStore.getState().getWorkspace(id)?.panels[TERMINAL]).toBeDefined()
    cleanUp()
  })

  it('a hydrate that starts while the startup restore runs leaves the workspace alone: no second load, no stop', async () => {
    const id = await joinedWorkspace('ws-startup-then-hydrate')
    deferredSnapshots.set(id, snapshot())
    projectStateLoad.mockResolvedValue(diskState())
    const startup = restoreDeferredWorkspace(id)
    const hydrate = hydrateWorkspaceFromDiskIfEmpty(id)
    // The startup restore's terminal panel attaches while the hydrate reads the file.
    await startup
    showServerTerminal(id)
    await hydrate
    // A second hydrate (the other open path) afterwards sees the restored content.
    await hydrateWorkspaceFromDiskIfEmpty(id)
    expect(terminalKill).not.toHaveBeenCalled()
    expect(registry.get(TERMINAL)?.ptyId).toBe(SERVER_PTY)
    expect(useAppStore.getState().getWorkspace(id)?.panels[TERMINAL]).toBeDefined()
    cleanUp()
  })

  it('a workspace filled while its saved file loads is not torn down by the hydrate', async () => {
    const id = await joinedWorkspace('ws-filled-during-load')
    let loaded!: (value: unknown) => void
    projectStateLoad.mockReturnValue(new Promise(resolve => { loaded = resolve }))
    const hydrate = hydrateWorkspaceFromDiskIfEmpty(id)
    await vi.waitFor(() => expect(projectStateLoad).toHaveBeenCalledTimes(1))
    // Another restore fills it and its terminal attaches before the file arrives.
    await restoreWorkspaceLayout(snapshot(), id, { teardown: false, remount: false })
    showServerTerminal(id)
    loaded(diskState())
    await hydrate
    expect(terminalKill).not.toHaveBeenCalled()
    expect(registry.get(TERMINAL)?.ptyId).toBe(SERVER_PTY)
    cleanUp()
  })

  it('two hydrates at once load the saved file once', async () => {
    const id = await joinedWorkspace('ws-two-hydrates')
    projectStateLoad.mockResolvedValue(diskState())
    await Promise.all([hydrateWorkspaceFromDiskIfEmpty(id), hydrateWorkspaceFromDiskIfEmpty(id)])
    expect(projectStateLoad).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().getWorkspace(id)?.panels[TERMINAL]).toBeDefined()
    cleanUp()
  })

  it('closing the workspace\'s panels still stops the terminal: only a rebuild keeps it', async () => {
    const id = await joinedWorkspace('ws-close-all')
    await restoreWorkspaceLayout(snapshot(), id, { teardown: false, remount: false })
    showServerTerminal(id)
    useAppStore.getState().closeAllPanels(id)
    expect(terminalKill).toHaveBeenCalledWith(SERVER_PTY)
    cleanUp()
  })
})
