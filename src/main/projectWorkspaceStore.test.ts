// Test Plans: remote-works-like-local §4.2.3, cooperate-rename §4.1.2, always-on-server §4.5.1
import { BRAND } from '../shared/brand'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs, existsSync } from 'fs'
import path from 'path'
import { tmpdir } from 'os'

const fsExists = (p: string): boolean => existsSync(p)

// projectWorkspaceStore imports electron + a few main-only modules at load time.
// Mock them so the module can be imported under vitest's node environment.
// ipcMain.handle captures the registered handlers so the live IPC save path can
// be driven directly (it's the real production callsite, not saveProjectStateLocal).
const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
  },
}))
vi.mock('./logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('./windowRegistry', () => ({ broadcastToAll: vi.fn() }))
vi.mock('./projectStateGitignore', () => ({ ensureCateGitignore: vi.fn(async () => {}) }))
// The live handler skips saving when another instance owns the project lock;
// always grant it so the save path runs.
vi.mock('./projectLock', () => ({
  holdsProjectLock: () => true,
  acquireProjectLock: () => true,
}))

// saveProjectStateLocal is the core the live PROJECT_STATE_SAVE handler runs
// (queueing + external-edit + issue #220 empty-overwrite guards). Exercising it
// directly keeps these tests on the production write path, not a dead wrapper.
import {
  saveProjectStateLocal,
  updateSessionFromModel,
  updateWorkspaceFromModel,
  onWorkspaceFileSaved,
  loadProjectState,
  saveProjectStateSync,
  registerProjectStateHandlers,
} from './projectWorkspaceStore'
import { PROJECT_STATE_SAVE, WORKSPACE_EXTERNAL_EDIT, WORKSPACE_EXTERNAL_EDIT_DISMISS } from '../shared/ipc-channels'
import { broadcastToAll } from './windowRegistry'
import type { ProjectWorkspaceFile, ProjectSessionFile, CanvasNodeState } from '../shared/types'
import { swappedBrandModule, SWAPPED_PINNED } from '../test/brandSwap'
import { makeTestTemp } from '../test/testTempFolder'

function makeNode(panelId: string): CanvasNodeState {
  return {
    id: `node-${panelId}`,
    dockLayout: { type: 'tabs', id: `stack-${panelId}`, panelIds: [panelId], activeIndex: 0 },
    origin: { x: 0, y: 0 },
    size: { width: 100, height: 100 },
    zOrder: 0,
    creationIndex: 0,
  }
}

function makeWorkspace(nodes: CanvasNodeState[]): ProjectWorkspaceFile {
  const canvasNodes: Record<string, CanvasNodeState> = {}
  for (const n of nodes) canvasNodes[n.id] = n
  return {
    version: 1,
    name: 'WS',
    color: '',
    canvases: { cv: { id: 'cv', canvasNodes, zoomLevel: 1, viewportOffset: { x: 0, y: 0 } } },
  }
}

function makeSession(): ProjectSessionFile {
  return { version: 1, panels: {} }
}

/** Total canvas nodes across every canvas — what the #220 guard compares. */
function nodeCount(ws: ProjectWorkspaceFile): number {
  return Object.values(ws.canvases ?? {}).reduce((n, c) => n + Object.keys(c.canvasNodes).length, 0)
}

let root: string

beforeEach(async () => {
  root = makeTestTemp('pws-')
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

async function readWorkspaceJson(rootPath: string): Promise<ProjectWorkspaceFile> {
  const raw = await fs.readFile(path.join(rootPath, BRAND.pinned.projectDirName, 'workspace.json'), 'utf-8')
  return JSON.parse(raw) as ProjectWorkspaceFile
}

describe('saveProjectState — issue #220 empty-overwrite guard', () => {
  it('persists a non-empty canvas normally', async () => {
    await saveProjectStateLocal(root, makeWorkspace([makeNode('a'), makeNode('b')]), makeSession())
    expect(nodeCount(await readWorkspaceJson(root))).toBe(2)
  })

  it('refuses to overwrite a non-empty canvas with an empty one', async () => {
    await saveProjectStateLocal(root, makeWorkspace([makeNode('a'), makeNode('b')]), makeSession())
    // A racey activation save serializes an empty canvas — must be rejected.
    await saveProjectStateLocal(root, makeWorkspace([]), makeSession())
    expect(nodeCount(await readWorkspaceJson(root))).toBe(2)
  })

  it('allows an empty canvas when nothing (or only empty) is on disk', async () => {
    await saveProjectStateLocal(root, makeWorkspace([]), makeSession())
    expect(nodeCount(await readWorkspaceJson(root))).toBe(0)
  })

  it('still allows shrinking a non-empty canvas to a smaller non-empty one', async () => {
    await saveProjectStateLocal(root, makeWorkspace([makeNode('a'), makeNode('b')]), makeSession())
    await saveProjectStateLocal(root, makeWorkspace([makeNode('a')]), makeSession())
    expect(nodeCount(await readWorkspaceJson(root))).toBe(1)
  })

  it('saves the empty canvas of a user who emptied it, and loads it, not the fuller backup', async () => {
    await saveProjectStateLocal(root, makeWorkspace([makeNode('a'), makeNode('b')]), makeSession())
    await saveProjectStateLocal(root, { ...makeWorkspace([]), canvasesEmptied: true }, makeSession())
    expect(nodeCount(await readWorkspaceJson(root))).toBe(0)
    expect(nodeCount((await loadProjectState(root))!.workspace)).toBe(0)
    // The next launch's saves, which no longer say so, change nothing.
    await saveProjectStateLocal(root, { ...makeWorkspace([]), name: 'later' }, makeSession())
    expect((await loadProjectState(root))!.workspace).toMatchObject({ name: 'later' })
    await saveProjectStateLocal(root, { ...makeWorkspace([]), name: 'latest' }, makeSession())
    expect((await loadProjectState(root))!.workspace).toMatchObject({ name: 'latest' })
  })

  it('keeps the previous generation in workspace.json.bak after a save', async () => {
    // The .bak recovery tier must survive the move onto the shared atomic-write
    // primitive: each save copies the current file aside before renaming over it.
    await saveProjectStateLocal(root, makeWorkspace([makeNode('a')]), makeSession())
    await saveProjectStateLocal(root, makeWorkspace([makeNode('a'), makeNode('b')]), makeSession())
    const bak = JSON.parse(await fs.readFile(path.join(root, BRAND.pinned.projectDirName, 'workspace.json.bak'), 'utf-8'))
    expect(nodeCount(bak)).toBe(1)
    expect(nodeCount(await readWorkspaceJson(root))).toBe(2)
  })
})

// T-U-23.4.13 (Remote Works Like Local REQ-010 AC2, AC3): the workspace file a new workspace is
// made with (serverFolders.ts newWorkspaceFile) loads as saved, and the first save of a window's
// layout goes over it: it is neither "edited outside" nor a fuller layout the #220 guard keeps.
describe('T-U-23.4.13 a new workspace\'s first file', () => {
  it('loads as saved, then the window\'s first layout is written over it', async () => {
    const { newWorkspaceFile } = await import('./serve/serverFolders')
    await fs.mkdir(path.join(root, BRAND.pinned.projectDirName), { recursive: true })
    await fs.writeFile(path.join(root, BRAND.pinned.projectDirName, 'workspace.json'), newWorkspaceFile('website-redesign'))
    const loaded = await loadProjectState(root)
    expect(loaded!.workspace).toStrictEqual({ version: 1, name: 'website-redesign', color: '' })
    await saveProjectStateLocal(root, { ...makeWorkspace([makeNode('a')]), name: 'website-redesign' }, makeSession())
    expect(nodeCount(await readWorkspaceJson(root))).toBe(1)
    expect(broadcastToAll).not.toHaveBeenCalledWith(WORKSPACE_EXTERNAL_EDIT, expect.anything())
  })
})

describe('loadProjectState — issue #220 prefer-richer fallback', () => {
  it('recovers a richer .bak when the primary file was wiped to empty', async () => {
    const cateDir = path.join(root, BRAND.pinned.projectDirName)
    await fs.mkdir(cateDir, { recursive: true })
    const wsPath = path.join(cateDir, 'workspace.json')
    // Primary file is structurally valid but empty (the data-loss footgun);
    // .bak still holds the good canvas.
    await fs.writeFile(wsPath, JSON.stringify(makeWorkspace([])), 'utf-8')
    await fs.writeFile(wsPath + '.bak', JSON.stringify(makeWorkspace([makeNode('a'), makeNode('b')])), 'utf-8')
    await fs.writeFile(path.join(cateDir, 'session.json'), JSON.stringify(makeSession()), 'utf-8')

    const loaded = await loadProjectState(root)
    expect(loaded).not.toBeNull()
    expect(nodeCount(loaded!.workspace)).toBe(2)
  })

  it('uses the primary file when it is the richest', async () => {
    const cateDir = path.join(root, BRAND.pinned.projectDirName)
    await fs.mkdir(cateDir, { recursive: true })
    const wsPath = path.join(cateDir, 'workspace.json')
    await fs.writeFile(wsPath, JSON.stringify(makeWorkspace([makeNode('a'), makeNode('b'), makeNode('c')])), 'utf-8')
    await fs.writeFile(wsPath + '.bak', JSON.stringify(makeWorkspace([makeNode('a')])), 'utf-8')
    await fs.writeFile(path.join(cateDir, 'session.json'), JSON.stringify(makeSession()), 'utf-8')

    const loaded = await loadProjectState(root)
    expect(nodeCount(loaded!.workspace)).toBe(3)
  })

  it('does not resurrect legitimately deleted nodes from a richer .bak', async () => {
    const cateDir = path.join(root, BRAND.pinned.projectDirName)
    await fs.mkdir(cateDir, { recursive: true })
    const wsPath = path.join(cateDir, 'workspace.json')
    // The primary is a valid later generation where node b was intentionally
    // deleted. Richness alone must not make the older backup authoritative.
    await fs.writeFile(wsPath, JSON.stringify(makeWorkspace([makeNode('a')])), 'utf-8')
    await fs.writeFile(wsPath + '.bak', JSON.stringify(makeWorkspace([makeNode('a'), makeNode('b')])), 'utf-8')
    await fs.writeFile(path.join(cateDir, 'session.json'), JSON.stringify(makeSession()), 'utf-8')

    const loaded = await loadProjectState(root)
    expect(nodeCount(loaded!.workspace)).toBe(1)
  })

  it('sweeps orphaned <file>.<pid>.<seq>.tmp files left by a crashed write', async () => {
    const cateDir = path.join(root, BRAND.pinned.projectDirName)
    await fs.mkdir(cateDir, { recursive: true })
    const wsPath = path.join(cateDir, 'workspace.json')
    await fs.writeFile(wsPath, JSON.stringify(makeWorkspace([makeNode('a')])), 'utf-8')
    await fs.writeFile(path.join(cateDir, 'session.json'), JSON.stringify(makeSession()), 'utf-8')
    // Orphans the uniquified writers leave behind on a crash between write+rename.
    const orphan = wsPath + '.12345.7.tmp'
    await fs.writeFile(orphan, 'garbage', 'utf-8')
    await fs.writeFile(path.join(cateDir, 'session.json.999.1.tmp'), 'garbage', 'utf-8')
    // A real persisted file with a similar-but-wrong shape must be left alone.
    await fs.writeFile(wsPath + '.bak', JSON.stringify(makeWorkspace([makeNode('a')])), 'utf-8')

    await loadProjectState(root)

    expect(fsExists(orphan)).toBe(false)
    expect(fsExists(path.join(cateDir, 'session.json.999.1.tmp'))).toBe(false)
    expect(fsExists(wsPath + '.bak')).toBe(true)
  })
})

const save = (rootPath: string, ws: ProjectWorkspaceFile, sess: ProjectSessionFile) =>
  handlers.get(PROJECT_STATE_SAVE)!(null, rootPath, ws, sess) as Promise<void>

describe('PROJECT_STATE_SAVE handler — live production save path (issue #220)', () => {
  beforeEach(() => {
    handlers.clear()
    registerProjectStateHandlers()
  })

  it('persists a non-empty canvas through the IPC handler', async () => {
    await save(root, makeWorkspace([makeNode('a'), makeNode('b')]), makeSession())
    expect(nodeCount(await readWorkspaceJson(root))).toBe(2)
  })

  it('the live handler refuses an empty overwrite of a non-empty canvas', async () => {
    await save(root, makeWorkspace([makeNode('a'), makeNode('b')]), makeSession())
    // Before the fix the inline handler had no node-count check and clobbered this.
    await save(root, makeWorkspace([]), makeSession())
    expect(nodeCount(await readWorkspaceJson(root))).toBe(2)
  })
})

describe('saveProjectStateSync — quit-time guard ordering (issue #220)', () => {
  beforeEach(() => {
    handlers.clear()
    registerProjectStateHandlers()
  })

  it('does not copy an already-emptied primary over a rich .bak when flushing empty', async () => {
    // Live save records lastSavedProjectStates and writes the good canvas.
    await save(root, makeWorkspace([makeNode('a'), makeNode('b')]), makeSession())
    const wsPath = path.join(root, BRAND.pinned.projectDirName, 'workspace.json')
    // Queue an empty canvas as the last live save (the guard skips its on-disk
    // write, but lastSavedProjectStates now holds the empty snapshot).
    await save(root, makeWorkspace([]), makeSession())
    // Simulate the primary already wiped to empty in a degraded build while .bak
    // still holds the rich canvas.
    await fs.writeFile(wsPath + '.bak', JSON.stringify(makeWorkspace([makeNode('a'), makeNode('b')])), 'utf-8')
    await fs.writeFile(wsPath, JSON.stringify(makeWorkspace([])), 'utf-8')
    // Drop the remembered hash so the external-edit guard stands down and the
    // quit flush genuinely exercises wouldEmptyOverwriteWorkspaceSync's .bak tier.
    await handlers.get(WORKSPACE_EXTERNAL_EDIT_DISMISS)!(null, root)

    saveProjectStateSync()

    // The quit flush must consult .bak's richness and refuse the empty overwrite,
    // so the .bak-copying writer never copies the empty primary over the rich .bak.
    expect(nodeCount(JSON.parse(await fs.readFile(wsPath + '.bak', 'utf-8')))).toBe(2)
    expect(nodeCount(await readWorkspaceJson(root))).toBe(0)
  })

  it('flushes a canvas the user emptied', async () => {
    await save(root, makeWorkspace([makeNode('a')]), makeSession())
    await save(root, { ...makeWorkspace([]), canvasesEmptied: true }, makeSession())
    await save(root, { ...makeWorkspace([]), name: 'later' }, makeSession())
    saveProjectStateSync()
    await expect(readWorkspaceJson(root)).resolves.toMatchObject({ name: 'later' })
    expect(nodeCount((await loadProjectState(root))!.workspace)).toBe(0)
  })

  it('flushes a non-empty canvas synchronously on quit', async () => {
    await save(root, makeWorkspace([makeNode('a')]), makeSession())
    // Mutate the live snapshot to two nodes and quit-flush it.
    await save(root, makeWorkspace([makeNode('a'), makeNode('b')]), makeSession())
    saveProjectStateSync()
    expect(nodeCount(await readWorkspaceJson(root))).toBe(2)
  })
})

describe('panel zoom persistence', () => {
  it('phase17 T-I-163 a tab zoom is saved in session.json panels, never in workspace.json, and restores', async () => {
    const { buildWorkspaceFile, buildSessionFile, projectFilesToSnapshot } = await import(
      '../renderer/lib/workspace/sessionSerialize'
    )
    const ownedBy = { owner: null, creatorActorId: 'human:process' }
    const snapshot = {
      workspaceId: 'ws-zoom',
      workspaceName: 'WS',
      rootPath: root,
      panels: {
        doc: { ...ownedBy, id: 'doc', type: 'document' as const, title: 'Notes', isDirty: false, zoom: 1.2 },
        plain: { ...ownedBy, id: 'plain', type: 'editor' as const, title: 'Plain', isDirty: false },
      },
      canvases: makeWorkspace([makeNode('doc')]).canvases,
    }
    registerProjectStateHandlers()
    await handlers.get(PROJECT_STATE_SAVE)!(
      null, root, buildWorkspaceFile(snapshot, root), buildSessionFile(snapshot),
    )

    const workspaceRaw = await fs.readFile(path.join(root, BRAND.pinned.projectDirName, 'workspace.json'), 'utf-8')
    const session = JSON.parse(await fs.readFile(path.join(root, BRAND.pinned.projectDirName, 'session.json'), 'utf-8'))
    expect(workspaceRaw).not.toMatch(/"zoom"/)
    expect(session.panels.doc.zoom).toBe(1.2)
    expect(session.panels.plain).toBeUndefined()

    const loaded = await loadProjectState(root)
    const restored = projectFilesToSnapshot(loaded!.workspace, loaded!.session, root)
    expect(restored.panels?.doc.zoom).toBe(1.2)
    expect(restored.panels?.plain.zoom).toBeUndefined()
  })

  it('phase17 T-I-163 a stored zoom outside 50-200% is clamped on load', async () => {
    const { projectFilesToSnapshot } = await import('../renderer/lib/workspace/sessionSerialize')
    const workspace = { ...makeWorkspace([]), panels: { doc: { type: 'document', title: 'Notes' } } }
    const restored = projectFilesToSnapshot(
      workspace, { version: 1, panels: { doc: { panelId: 'doc', zoom: 9 } } }, root,
    )
    expect(restored.panels?.doc.zoom).toBe(2)
  })
})

describe('saveProjectState — a moved or removed workspace folder', () => {
  it('phase17 autosave never recreates the folder of a workspace that was moved away', async () => {
    await saveProjectStateLocal(root, makeWorkspace([makeNode('a')]), makeSession())
    const moved = `${root}-moved`
    await fs.rename(root, moved)
    try {
      await saveProjectStateLocal(root, makeWorkspace([makeNode('a'), makeNode('b')]), makeSession())
      saveProjectStateSync()
      // Recreating it would hide the "can't find this folder" state (REQ-022).
      expect(fsExists(root)).toBe(false)
      expect(nodeCount(await readWorkspaceJson(moved))).toBe(1)
    } finally {
      await fs.rm(moved, { recursive: true, force: true })
    }
  })
})

describe('T-U-20.1.03 project folder from the brand registry', () => {
  afterEach(() => { vi.doUnmock('../shared/brand'); vi.resetModules() })
  it('T-U-20.1.03 workspace and session files are written under the configured project folder, never .cooperate', async () => {
    vi.resetModules()
    vi.doMock('../shared/brand', () => swappedBrandModule())
    const store = await import('./projectWorkspaceStore')
    await store.saveProjectStateLocal(root, makeWorkspace([makeNode('a')]), makeSession())
    const folder = path.join(root, SWAPPED_PINNED.projectDirName)
    expect(nodeCount(JSON.parse(await fs.readFile(path.join(folder, 'workspace.json'), 'utf-8')))).toBe(1)
    expect(JSON.parse(await fs.readFile(path.join(folder, 'session.json'), 'utf-8'))).toStrictEqual(makeSession())
    expect(fsExists(path.join(root, '.cooperate'))).toBe(false)
    const loaded = await store.loadProjectState(root)
    expect(nodeCount(loaded!.workspace)).toBe(1)
  })
  it('T-U-20.1.03 a workspace.json left in an old .cooperate folder is not loaded', async () => {
    vi.resetModules()
    vi.doMock('../shared/brand', () => swappedBrandModule())
    const store = await import('./projectWorkspaceStore')
    await fs.mkdir(path.join(root, '.cooperate'), { recursive: true })
    await fs.writeFile(path.join(root, '.cooperate', 'workspace.json'), JSON.stringify(makeWorkspace([makeNode('a')])), 'utf-8')
    await expect(store.loadProjectState(root)).resolves.toBeNull()
  })
})

describe('a workspace file saved is told (Remote Works Like Local REQ-008 AC1; GAP-014)', () => {
  it('a window\'s save and the model\'s change each tell the listeners what was written; a held layout tells nothing', async () => {
    const told: Array<{ rootPath: string; color: string | undefined; nodes: number }> = []
    const stop = onWorkspaceFileSaved((rootPath, workspace) => { told.push({ rootPath, color: workspace.color, nodes: nodeCount(workspace) }) })
    try {
      await saveProjectStateLocal(root, makeWorkspace([makeNode('a')]), makeSession())
      await updateWorkspaceFromModel(root, current => current ? { ...current, color: '#123456' } : null)
      await saveProjectStateLocal(root, makeWorkspace([makeNode('a'), makeNode('b')]), makeSession(), { layoutHeld: true })
      await updateWorkspaceFromModel(root, () => null)
      expect(told).toStrictEqual([{ rootPath: root, color: '', nodes: 1 }, { rootPath: root, color: '#123456', nodes: 1 }])
    } finally {
      stop()
    }
  })
})

describe('a layout the model holds is written by the model only (Always-On Server REQ-019, REQ-022)', () => {
  const layoutFile = () => path.join(root, BRAND.pinned.projectDirName, 'workspace.json')
  const sessionFile = () => path.join(root, BRAND.pinned.projectDirName, 'session.json')
  beforeEach(() => vi.mocked(broadcastToAll).mockClear())
  const externalEditPrompts = () => vi.mocked(broadcastToAll).mock.calls.filter(([channel]) => channel === WORKSPACE_EXTERNAL_EDIT)

  it('T-I-23.2.22 the window\'s whole-layout save writes its session only; the model\'s change stays, with no "edited elsewhere" prompt', async () => {
    await saveProjectStateLocal(root, makeWorkspace([makeNode('a')]), makeSession())
    await updateWorkspaceFromModel(root, current => current ? { ...current, color: '#123456' } : null)
    // The window still shows its older layout: held, its session written.
    await saveProjectStateLocal(root, makeWorkspace([makeNode('a'), makeNode('b')]), { ...makeSession(), panels: { a: { panelId: 'a', unsavedContent: 'draft' } } }, { layoutHeld: true })
    const saved = await readWorkspaceJson(root)
    expect(saved.color).toBe('#123456')
    expect(nodeCount(saved)).toBe(1)
    expect((JSON.parse(await fs.readFile(sessionFile(), 'utf-8')) as ProjectSessionFile).panels?.a?.unsavedContent).toBe('draft')
    expect(externalEditPrompts()).toStrictEqual([])
    expect(fsExists(layoutFile())).toBe(true)
  })
})
