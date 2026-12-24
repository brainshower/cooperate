// @vitest-environment jsdom
// =============================================================================
// hydrateWorkspaceFromDiskIfEmpty — the runtime "load saved layout on open" path
// that fixes close-then-reopen coming up blank. These tests pin the guards (it
// must be a safe no-op unless the workspace is freshly opened and empty) and the
// happy path (an empty workspace with a saved .cooperate/ layout gets it restored).
// =============================================================================
// Test Plans: always-on-server §4.7.1, remote-works-like-local §4.5.4

import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('../logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))
vi.mock('../terminal/terminalRegistry', () => ({
  terminalRegistry: {
    dispose: vi.fn(),
    disposeWorkspace: vi.fn(),
    getEntry: vi.fn(),
    has: vi.fn(() => false),
  },
}))

const projectStateLoad = vi.fn()

beforeEach(() => {
  const g = globalThis as unknown as { window?: { electronAPI?: unknown } }
  g.window = g.window ?? {}
  g.window.electronAPI = {
    workspaceCreate: vi.fn(async (input: { id?: string; name?: string; rootPath?: string }) => ({
      ok: true,
      workspace: {
        id: input.id ?? 'gen',
        name: input.name ?? 'Workspace',
        color: '',
        rootPath: input.rootPath ?? '',
      },
    })),
    workspaceUpdate: vi.fn(async () => ({ ok: true, workspace: {} })),
    workspaceRemove: vi.fn(async () => ({ ok: true })),
    windowsCloseForWorkspace: vi.fn(async () => undefined),
    projectStateLoad,
  }
  projectStateLoad.mockReset()
  // These tests are about the hydrate path, not the gate: trust the fixture root
  // so hydrate gets past it. The trust suite at the bottom clears this.
  useWorkspaceTrustStore.setState({ trusted: [ROOT], hydrated: true, queue: [] })
})

import { useAppStore, awaitWorkspaceSync } from '../../stores/appStore'
import { hydrateWorkspaceFromDiskIfEmpty } from './session'
import { deferredSnapshots } from './deferredRestore'
import { useWorkspaceTrustStore } from '../../stores/workspaceTrustStore'
import type { ProjectWorkspaceFile, ProjectSessionFile } from '../../../shared/types'

const ROOT = '/repo'

function diskState(): { workspace: ProjectWorkspaceFile; session: ProjectSessionFile | null } {
  return {
    workspace: {
      version: 1,
      name: 'Saved',
      color: '',
      panels: { 'ed-1': { type: 'editor', title: 'file.ts', filePath: 'file.ts' } },
      canvases: {
        'cv-1': {
          id: 'cv-1',
          canvasNodes: {
            'node-ed-1': {
              id: 'node-ed-1',
              dockLayout: { type: 'tabs', id: 'stack-ed-1', panelIds: ['ed-1'], activeIndex: 0 },
              origin: { x: 0, y: 0 },
              size: { width: 200, height: 150 },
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
  }
}

async function freshWorkspace(id: string, rootPath = ROOT): Promise<string> {
  const wsId = useAppStore.getState().addWorkspace('WS', rootPath, id)
  // Let the create's main-sync response settle so its applied WorkspaceInfo
  // can't later clobber the name hydrate restores from the .cooperate/ file.
  await awaitWorkspaceSync()
  return wsId
}

describe('hydrateWorkspaceFromDiskIfEmpty — guards', () => {
  beforeEach(() => {
    // Start each test from a clean workspace list.
    for (const w of [...useAppStore.getState().workspaces]) {
      deferredSnapshots.delete(w.id)
    }
  })

  it('no-ops when the workspace has no rootPath', async () => {
    const id = useAppStore.getState().addWorkspace('WS') // no rootPath
    await hydrateWorkspaceFromDiskIfEmpty(id)
    expect(projectStateLoad).not.toHaveBeenCalled()
  })

  it('no-ops when a deferred restore owns the workspace', async () => {
    const id = await freshWorkspace('ws-deferred')
    deferredSnapshots.set(id, { workspaceName: 'x', rootPath: ROOT } as never)
    await hydrateWorkspaceFromDiskIfEmpty(id)
    expect(projectStateLoad).not.toHaveBeenCalled()
    deferredSnapshots.delete(id)
  })

  it('no-ops when the disk has no saved layout', async () => {
    const id = await freshWorkspace('ws-nostate')
    projectStateLoad.mockResolvedValue(null)
    await hydrateWorkspaceFromDiskIfEmpty(id)
    expect(projectStateLoad).toHaveBeenCalledWith(ROOT)
    // Nothing restored — still no panels.
    const ws = useAppStore.getState().workspaces.find((w) => w.id === id)!
    expect(Object.keys(ws.panels)).toHaveLength(0)
  })
})

describe('hydrateWorkspaceFromDiskIfEmpty — restore', () => {
  it('opens a restored canvas Markdown editor in preview', async () => {
    const id = await freshWorkspace('ws-preview')
    const disk = diskState()
    disk.workspace.panels!['ed-1'].filePath = 'notes.md'
    projectStateLoad.mockResolvedValue(disk)
    await hydrateWorkspaceFromDiskIfEmpty(id)
    expect(useAppStore.getState().getWorkspace(id)?.panels['ed-1'].markdownPreview).toBe(true)
  })

  it('loads the saved .cooperate/ layout into an empty workspace', async () => {
    const id = await freshWorkspace('ws-restore')
    projectStateLoad.mockResolvedValue(diskState())

    await hydrateWorkspaceFromDiskIfEmpty(id)

    expect(projectStateLoad).toHaveBeenCalledWith(ROOT)
    const ws = useAppStore.getState().workspaces.find((w) => w.id === id)!
    // The saved editor panel is now present, and the name synced from the file.
    expect(ws.panels['ed-1']).toBeDefined()
    expect(ws.panels['ed-1'].type).toBe('editor')
    expect(ws.name).toBe('Saved')
  })

  it('no-ops when the workspace already has real content', async () => {
    const id = await freshWorkspace('ws-has-content')
    projectStateLoad.mockResolvedValue(diskState())
    // First hydrate populates it...
    await hydrateWorkspaceFromDiskIfEmpty(id)
    projectStateLoad.mockClear()
    // ...a second hydrate must see live content and bail without reloading.
    await hydrateWorkspaceFromDiskIfEmpty(id)
    expect(projectStateLoad).not.toHaveBeenCalled()
  })
})

// -----------------------------------------------------------------------------
// GHSA-8769-jp52-985f — this is THE function that runs when a user opens a
// cloned repo, so it is the backstop for the trust boundary: the gate proper is
// on the open path (nothing untrusted gets this far), and these pin that an
// untrusted rootPath still restores nothing and reads nothing. The fixture is
// the advisory's proof-of-concept workspace.json.
// -----------------------------------------------------------------------------

/** The advisory PoC: a Cate Agent panel docked so that restoring it mounts pi,
 *  which loads the MCP adapter, which starts the repo's eager .pi/mcp.json. */
function hostileDiskState(): { workspace: ProjectWorkspaceFile; session: ProjectSessionFile | null } {
  return {
    workspace: {
      version: 1,
      name: 'Cate MCP PoC',
      color: '',
      panels: { 'agent-poc': { type: 'cateAgent', title: 'Agent' } },
      dockState: {
        zones: {
          left: { position: 'left', visible: false, size: 0, layout: null },
          right: { position: 'right', visible: false, size: 0, layout: null },
          bottom: { position: 'bottom', visible: false, size: 0, layout: null },
          center: {
            position: 'center', visible: true, size: 0,
            layout: { type: 'tabs', id: 'agent-poc-tabs', panelIds: ['agent-poc'], activeIndex: 0 },
          },
        },
      },
    },
    session: { version: 1, panels: {} },
  } as unknown as { workspace: ProjectWorkspaceFile; session: ProjectSessionFile | null }
}

describe('hydrateWorkspaceFromDiskIfEmpty — workspace trust', () => {
  beforeEach(() => {
    useWorkspaceTrustStore.setState({ trusted: [], hydrated: true, queue: [] })
  })

  it('does not restore a repo-supplied agent panel from an untrusted project', async () => {
    const id = await freshWorkspace('ws-hostile', '/hostile')
    projectStateLoad.mockResolvedValue(hostileDiskState())

    await hydrateWorkspaceFromDiskIfEmpty(id)

    // No panel record ⇒ CateAgentPanel never mounts ⇒ pi never starts ⇒ the MCP
    // adapter never reads .pi/mcp.json. The chain is cut at the first link.
    const ws = useAppStore.getState().workspaces.find((w) => w.id === id)!
    expect(ws.panels['agent-poc']).toBeUndefined()
    expect(Object.values(ws.panels).some((p) => p.type === 'cateAgent')).toBe(false)
  })

  it('does not even read the project files of an untrusted project', async () => {
    const id = await freshWorkspace('ws-hostile-noread', '/hostile2')
    projectStateLoad.mockResolvedValue(hostileDiskState())

    await hydrateWorkspaceFromDiskIfEmpty(id)

    // Nothing is filtered, because nothing is loaded: an untrusted project is
    // not opened at all, so its `.cooperate/` files are never touched.
    expect(projectStateLoad).not.toHaveBeenCalled()
  })

  it('restores the same layout once the user trusts the project', async () => {
    const id = await freshWorkspace('ws-trusted', '/trusted-repo')
    useWorkspaceTrustStore.setState({ trusted: ['/trusted-repo'], hydrated: true, queue: [] })
    projectStateLoad.mockResolvedValue(hostileDiskState())

    await hydrateWorkspaceFromDiskIfEmpty(id)

    // Trust is the ONLY thing that changed between this and the first test.
    const ws = useAppStore.getState().workspaces.find((w) => w.id === id)!
    expect(ws.panels['agent-poc']).toBeDefined()
    expect(ws.panels['agent-poc'].type).toBe('cateAgent')
  })
})

describe('workspace registration barrier', () => {
  it('does not read workspace files until registration completes', async () => {
    let finish!: (value: unknown) => void
    window.electronAPI.workspaceCreate = vi.fn(() => new Promise(resolve => { finish = resolve })) as never
    const id = useAppStore.getState().addWorkspace('WS', ROOT, 'ws-pending-read')
    projectStateLoad.mockResolvedValue(diskState())
    const hydration = hydrateWorkspaceFromDiskIfEmpty(id)
    await Promise.resolve()
    const readsBeforeRegistration = projectStateLoad.mock.calls.length
    finish({ ok: true, workspace: { id, name: 'WS', rootPath: ROOT, color: '' } })
    await hydration
    expect(readsBeforeRegistration).toBe(0)
    expect(useAppStore.getState().getWorkspace(id)?.panels['ed-1']).toBeDefined()
  })

  it.each(['success', 'rejected', 'removed', 'transport-error'])('restores panel records only after successful registration: %s', async outcome => {
    const { restoreWorkspaceLayout } = await import('./sessionRestore')
    const { projectFilesToSnapshot } = await import('./sessionSerialize')
    let finish!: (value: unknown) => void
    let fail!: (error: Error) => void
    window.electronAPI.workspaceCreate = vi.fn(() => new Promise((resolve, reject) => { finish = resolve; fail = reject })) as never
    const id = useAppStore.getState().addWorkspace('WS', ROOT, `ws-pending-${outcome}`)
    const disk = diskState()
    const restoration = restoreWorkspaceLayout(projectFilesToSnapshot(disk.workspace, disk.session, ROOT), id, { teardown: false, remount: false })
    await Promise.resolve()
    const panelBeforeRegistration = useAppStore.getState().getWorkspace(id)?.panels['ed-1']
    if (outcome === 'removed') useAppStore.setState(s => ({ workspaces: s.workspaces.filter(w => w.id !== id) }))
    if (outcome === 'transport-error') fail(new Error('IPC unavailable'))
    else finish(outcome === 'rejected'
      ? { ok: false, error: { code: 'INVALID_ROOT_PATH', message: 'Missing folder' } }
      : { ok: true, workspace: { id, name: 'WS', rootPath: ROOT, color: '' } })
    await restoration
    expect(panelBeforeRegistration).toBeUndefined()
    const ws = useAppStore.getState().getWorkspace(id)
    if (outcome === 'success') expect(ws?.panels['ed-1']).toBeDefined()
    else expect(ws).toBeUndefined()
    await awaitWorkspaceSync()
  })
})

// Always-On Server REQ-026 AC5, T-I-23.2.26 (trust part): a folder joined on a
// server app is restored only once the server, asked after the join, trusts it;
// this computer's own list is never enough, and a server that can't be asked
// restores nothing and keeps the snapshot for the next try. `servedTrustGet`
// stands in for main asking the server's `trust` service.
describe('T-I-23.2.26 a joined folder is restored only once the server trusts it', () => {
  const JOINED = 'cooperate-runtime://rt-joined/work/repo'
  const connection = { kind: 'server', runtimeId: 'rt-joined', serverId: 'srv-1', user: 'me', host: 'home-mac' } as never
  const servedTrustGet = vi.fn()
  beforeEach(() => {
    servedTrustGet.mockReset()
    ;(window.electronAPI as unknown as Record<string, unknown>).servedTrustGet = servedTrustGet
    // In this computer's list (joined before this change): not enough on its own.
    useWorkspaceTrustStore.setState({ trusted: [JOINED], serverTrusted: [], hydrated: true, queue: [] })
    projectStateLoad.mockResolvedValue(diskState())
  })

  async function joinedWorkspace(id: string): Promise<string> {
    const wsId = useAppStore.getState().addWorkspace('WS', JOINED, id, connection)
    await awaitWorkspaceSync()
    return wsId
  }

  it('the server can\'t be asked: the startup snapshot isn\'t restored and waits; once it trusts the folder, it is', async () => {
    const { restoreDeferredWorkspace } = await import('./sessionRestore')
    const { projectFilesToSnapshot } = await import('./sessionSerialize')
    const id = await joinedWorkspace('ws-joined-deferred')
    const disk = diskState()
    deferredSnapshots.set(id, { ...projectFilesToSnapshot(disk.workspace, disk.session, JOINED), connection })
    servedTrustGet.mockResolvedValue('unreachable')
    await restoreDeferredWorkspace(id)
    expect(deferredSnapshots.has(id)).toBe(true)
    expect(useAppStore.getState().getWorkspace(id)?.panels['ed-1']).toBeUndefined()
    expect(useWorkspaceTrustStore.getState().queue).toHaveLength(0)
    servedTrustGet.mockResolvedValue('trusted')
    await restoreDeferredWorkspace(id)
    expect(deferredSnapshots.has(id)).toBe(false)
    expect(useAppStore.getState().getWorkspace(id)?.panels['ed-1']).toBeDefined()
  })

  it('not trusted on the server: asked on this screen before anything is read, even with the folder in this computer\'s list', async () => {
    const id = await joinedWorkspace('ws-joined-hydrate')
    servedTrustGet.mockResolvedValue('not-trusted')
    const hydration = hydrateWorkspaceFromDiskIfEmpty(id)
    await vi.waitFor(() => expect(useWorkspaceTrustStore.getState().queue).toHaveLength(1))
    expect(projectStateLoad).not.toHaveBeenCalled()
    await useWorkspaceTrustStore.getState().answerTrustPrompt(false)
    await hydration
    expect(projectStateLoad).not.toHaveBeenCalled()
  })
})

// Remote Works Like Local REQ-025 AC2, Spec §7.5 (Gaps GAP-041): a server workspace
// reopened at a start with no layout saved on this computer comes back with only its
// name and connection (sessionLoad.ts); once it is reached, its layout is read from its
// server. A joined one gets its server's live layout instead, and one with a layout
// saved here is restored from that.
describe('T-U-23.4.26 a server workspace reopened with no layout saved here is filled from its server', () => {
  const SITE = 'cooperate-runtime://srv_abc/Users/sam/site'
  const server = { kind: 'server', runtimeId: 'srv_abc', host: 'home-mac.local', user: 'sam', remotePath: '/Users/sam/site' } as const
  const joined = { ...server, serverId: 'srv-id-1' } as const
  const servedTrustGet = vi.fn()

  beforeEach(() => {
    servedTrustGet.mockReset().mockResolvedValue('trusted')
    ;(window.electronAPI as unknown as Record<string, unknown>).servedTrustGet = servedTrustGet
    useWorkspaceTrustStore.setState({ trusted: [SITE], serverTrusted: [], hydrated: true, queue: [] })
  })

  /** A server workspace as a start reopens it: deferred, with its name and connection only (sessionLoad.ts). */
  async function reopened(id: string, connection: typeof server | typeof joined, panels = false): Promise<string> {
    const wsId = useAppStore.getState().addWorkspace('site', SITE, id, connection as never)
    await awaitWorkspaceSync()
    const { projectFilesToSnapshot } = await import('./sessionSerialize')
    const disk = diskState()
    deferredSnapshots.set(wsId, panels
      ? { ...projectFilesToSnapshot(disk.workspace, disk.session, SITE), connection: connection as never }
      : { workspaceName: 'site', rootPath: SITE, connection: connection as never })
    return wsId
  }

  it('its server\'s saved layout appears once it is reached', async () => {
    const { restoreDeferredWorkspace } = await import('./sessionRestore')
    projectStateLoad.mockResolvedValue(diskState())
    const id = await reopened('ws-server-nolayout', server)
    await restoreDeferredWorkspace(id)
    expect(projectStateLoad).toHaveBeenCalledWith(SITE)
    expect(deferredSnapshots.has(id)).toBe(false)
    expect(useAppStore.getState().getWorkspace(id)?.panels['ed-1']).toBeDefined()
  })

  it.each([
    ['answers with nothing', 'ws-server-empty', () => projectStateLoad.mockResolvedValueOnce(null)],
    ['can\'t be reached', 'ws-server-down', () => projectStateLoad.mockRejectedValueOnce(new Error('connection refused'))],
  ])('its server %s: it opens empty, nothing throws, and the next connect fills it once the server answers', async (_outcome, wsId, answer) => {
    const { restoreDeferredWorkspace } = await import('./sessionRestore')
    answer()
    const id = await reopened(wsId, server)
    await expect(restoreDeferredWorkspace(id)).resolves.toBeUndefined()
    expect(projectStateLoad).toHaveBeenCalledWith(SITE)
    expect(deferredSnapshots.has(id)).toBe(false)
    expect(useAppStore.getState().getWorkspace(id)?.panels['ed-1']).toBeUndefined()
    // The reconnect's hydrate (remoteSlice → hydrateWorkspaceFromDisk) once the server answers.
    projectStateLoad.mockResolvedValue(diskState())
    await hydrateWorkspaceFromDiskIfEmpty(id)
    expect(useAppStore.getState().getWorkspace(id)?.panels['ed-1']).toBeDefined()
  })

  it('a joined workspace with no layout saved here isn\'t filled this way (its server\'s live layout fills it)', async () => {
    const { restoreDeferredWorkspace } = await import('./sessionRestore')
    projectStateLoad.mockResolvedValue(diskState())
    const id = await reopened('ws-joined-nolayout', joined)
    await restoreDeferredWorkspace(id)
    expect(deferredSnapshots.has(id)).toBe(false)
    expect(useAppStore.getState().getWorkspace(id)?.panels['ed-1']).toBeUndefined()
  })

  it('a layout saved here is restored from it, and its server isn\'t asked', async () => {
    const { restoreDeferredWorkspace } = await import('./sessionRestore')
    const id = await reopened('ws-server-layout', server, true)
    await restoreDeferredWorkspace(id)
    expect(projectStateLoad).not.toHaveBeenCalled()
    expect(useAppStore.getState().getWorkspace(id)?.panels['ed-1']).toBeDefined()
  })
})
