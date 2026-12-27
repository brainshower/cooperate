// Remote workspace storage and format compatibility
// Test Plan: workspace-portability §2
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'fs'
import path from 'path'
import { tmpdir } from 'os'
import { PROJECT_STATE_SAVE, PROJECT_STATE_LOAD } from '../shared/ipc-channels'
import type { ProjectWorkspaceFile, ProjectSessionFile, CanvasNodeState } from '../shared/types'

// Captured IPC handlers, keyed by channel, so the test can drive them directly.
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
vi.mock('./projectStateGitignore', () => ({
  ensureCateGitignore: vi.fn(async () => {}),
  CATE_GITIGNORE_CONTENT: '* \n!workspace.json\n',
}))

// A fake runtime whose file API is backed by a temp dir: the remote POSIX
// path is mapped under `hostRoot`, simulating files living on the runtime.
let hostRoot: string
const fileWrites: string[] = []
// Remote stores scope file access to the open workspace at the root.
vi.mock('./workspaceManager', () => ({ workspaceUsingRoot: (rootPath: string) => ({ id: 'ws-remote', rootPath }) }))
vi.mock('./runtime/runtimeManager', () => ({
  runtimes: {
    resolve: () => ({
      file: {
        async readFile(p: string): Promise<string> {
          return fs.readFile(path.join(hostRoot, p), 'utf-8')
        },
        async writeFile(p: string, content: string): Promise<void> {
          fileWrites.push(p)
          const full = path.join(hostRoot, p)
          await fs.mkdir(path.dirname(full), { recursive: true })
          await fs.writeFile(full, content, 'utf-8')
        },
        async stat(p: string): Promise<{ isDirectory: boolean; isFile: boolean }> {
          const st = await fs.stat(path.join(hostRoot, p))
          return { isDirectory: st.isDirectory(), isFile: st.isFile() }
        },
      },
    }),
  },
}))

import { registerProjectStateHandlers } from './projectWorkspaceStore'
import { BRAND } from '../shared/brand'
import { makeTestTemp } from '../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName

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
    name: 'Remote WS',
    color: '',
    canvases: { cv: { id: 'cv', canvasNodes, zoomLevel: 1, viewportOffset: { x: 0, y: 0 } } },
  }
}

function makeSession(): ProjectSessionFile {
  return { version: 1, panels: {} }
}

function nodeCount(ws: ProjectWorkspaceFile): number {
  return Object.values(ws.canvases ?? {}).reduce((n, c) => n + Object.keys(c.canvasNodes).length, 0)
}

// cooperate-runtime://<id>/<posix path> — routed to the runtime, not local fs.
const LOCATOR = 'cooperate-runtime://srv1/remote/proj'

const save = (root: string, ws: ProjectWorkspaceFile, sess: ProjectSessionFile) =>
  handlers.get(PROJECT_STATE_SAVE)!(null, root, ws, sess) as Promise<void>
const load = (root: string) =>
  handlers.get(PROJECT_STATE_LOAD)!(null, root) as Promise<{
    workspace: ProjectWorkspaceFile
    session: ProjectSessionFile | null
  } | null>

beforeEach(async () => {
  handlers.clear()
  fileWrites.length = 0
  hostRoot = makeTestTemp('pws-remote-')
  registerProjectStateHandlers()
})

afterEach(async () => {
  await fs.rm(hostRoot, { recursive: true, force: true })
})

describe('project state — remote (cooperate-runtime://) routing', () => {
  it('writes .cooperate/ next to the remote repo via the runtime, and round-trips', async () => {
    await save(LOCATOR, makeWorkspace([makeNode('a'), makeNode('b')]), makeSession())

    // Files landed at the remote repo's .cooperate/, addressed by POSIX path.
    expect(fileWrites).toContain(`/remote/proj/${TEST_PROJECT_DIR}/workspace.json`)
    expect(fileWrites).toContain(`/remote/proj/${TEST_PROJECT_DIR}/session.json`)

    const loaded = await load(LOCATOR)
    expect(loaded).not.toBeNull()
    expect(loaded!.workspace.name).toBe('Remote WS')
    expect(nodeCount(loaded!.workspace)).toBe(2)
  })

  it('refuses to overwrite a non-empty remote canvas with an empty one (#220 guard)', async () => {
    await save(LOCATOR, makeWorkspace([makeNode('a'), makeNode('b')]), makeSession())
    await save(LOCATOR, makeWorkspace([]), makeSession())
    const loaded = await load(LOCATOR)
    expect(nodeCount(loaded!.workspace)).toBe(2)
  })

  it('saves the empty remote canvas of a user who emptied it', async () => {
    await save(LOCATOR, makeWorkspace([makeNode('a')]), makeSession())
    await save(LOCATOR, { ...makeWorkspace([]), canvasesEmptied: true }, makeSession())
    expect(nodeCount((await load(LOCATOR))!.workspace)).toBe(0)
  })

  it('returns null when the remote repo has no .cooperate/ yet', async () => {
    await expect(load(LOCATOR)).resolves.toBeNull()
  })
})

// Requirement: REQ-009: When the server format is newer, restore shall refuse the layout before writing.
it('T-I-950 checks compatibility on the remote runtime before restore', async () => {
  const dir = path.join(hostRoot, 'remote/proj', TEST_PROJECT_DIR)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'format.json'), '{"formatVersion":99}')
  await fs.writeFile(path.join(dir, 'workspace.json'), JSON.stringify(makeWorkspace([])))
  await expect(load(LOCATOR)).rejects.toThrow(/99/)
  expect(fileWrites).toStrictEqual([])
})

// Requirement: REQ-009: When a remote folder changes to a newer format, the app shall refuse autosave.
it('T-I-959 refuses a queued save after the host changes format', async () => {
  const dir = path.join(hostRoot, 'remote/proj', TEST_PROJECT_DIR)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'format.json'), '{"formatVersion":99}')
  await expect(save(LOCATOR, makeWorkspace([makeNode('a')]), makeSession())).rejects.toThrow(/99/)
  expect(fileWrites).toStrictEqual([])
})
