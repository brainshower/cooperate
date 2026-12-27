// T-U-23.4.13: a workspace is made with its folder's `.cooperate/workspace.json` written at once
// (Remote Works Like Local REQ-010 AC2, AC3, AC4, AC6; INV-09), and every local open is told to
// the server's list of its workspaces (REQ-008 AC1). Test Plan:
// remote-works-like-local §4.2.3. Real temporary folders of the test's own; windows, locks and the back end
// are stood in for.
vi.mock('./workspaceConfigStore', () => ({ releaseWorkspaceConfig: vi.fn(), loadWorkspaceConfig: vi.fn(async () => ({})), attachWorkspaceConfig: vi.fn(async () => ({})) }))
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, IpcHandler>()
/** Whether the folder's saved workspace was on disk when windows were first told of the workspace. */
const shownWith = vi.hoisted(() => ({ file: '', onDisk: [] as boolean[] }))

vi.mock('electron', () => ({
  dialog: { showMessageBox: vi.fn() },
  ipcMain: { handle: vi.fn((channel: string, handler: (...args: never[]) => unknown) => { handlers.set(channel, handler as IpcHandler) }) },
}))
vi.mock('./windowRegistry', async () => {
  const fs = await import('node:fs')
  return {
    broadcastToAll: vi.fn(() => { if (shownWith.file) shownWith.onDisk.push(fs.existsSync(shownWith.file)) }),
    mainWorkspaceHolder: vi.fn(), windowFromEvent: vi.fn(), closeWindowsForWorkspace: vi.fn(),
  }
})
vi.mock('./ipc/pathValidation', () => ({ addAllowedRoot: vi.fn(), removeAllowedRoot: vi.fn() }))
vi.mock('./projectLock', () => ({ acquireProjectLock: vi.fn(() => true), releaseProjectLock: vi.fn(), projectLockHeldElsewhere: vi.fn(() => false) }))
vi.mock('./runtime/runtimeManager', () => ({
  runtimes: { has: vi.fn(() => true), isConnected: vi.fn(() => true), closeRemote: vi.fn(async () => {}), resolve: vi.fn(() => ({ addAllowedRoot: vi.fn(async () => {}), removeAllowedRoot: vi.fn(async () => {}) })), onConnected: vi.fn(() => () => {}) },
}))
vi.mock('../skills/main/seedWorkspaceCliSkill', () => ({ seedCateCliSkill: vi.fn(async () => {}) }))

const { WORKSPACE_CREATE, WORKSPACE_UPDATE, WORKSPACE_REMOVE } = await import('../shared/ipc-channels')
const { registerWorkspaceHandlers, listWorkspaces, onLocalWorkspaceOpened, onWorkspaceFolderGiven, onWorkspaceRootSet, ensureWorkspaceForFolder } = await import('./workspaceManager')
const { formatLocator } = await import('../shared/runtimeLocator')
const { PROJECT_DIR } = await import('../shared/brandFolders')

const runsAsRoot = process.getuid?.() === 0
const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args) as Promise<{ ok: boolean; workspace?: { id: string; rootPath: string }; error?: { code: string } }>
const savedIn = (folder: string) => path.join(folder, PROJECT_DIR, 'workspace.json')

let base = ''
const opened: string[] = []
let stopListening: () => void = () => {}

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'new-workspace-')))
  registerWorkspaceHandlers()
  opened.length = 0
  shownWith.file = ''
  shownWith.onDisk.length = 0
  stopListening = onLocalWorkspaceOpened(workspace => opened.push(workspace.rootPath))
})
afterEach(async () => {
  stopListening()
  for (const workspace of listWorkspaces()) await invoke(WORKSPACE_REMOVE, workspace.id)
  await chmod(base, 0o700).catch(() => {})
  await rm(base, { recursive: true, force: true })
})

describe('T-U-23.4.13 a workspace is made with its .cooperate folder at once (REQ-010)', () => {
  it('writes .cooperate/workspace.json before any window is told of the workspace (AC2)', async () => {
    const folder = path.join(base, 'website-redesign')
    await mkdir(folder)
    shownWith.file = savedIn(folder)
    const made = await invoke(WORKSPACE_CREATE, { name: 'Website redesign', rootPath: folder })
    expect(made.ok).toBe(true)
    expect(JSON.parse(await readFile(savedIn(folder), 'utf8'))).toStrictEqual({ version: 1, name: 'Website redesign', color: '' })
    expect(shownWith.onDisk).toStrictEqual([true])
    expect(opened).toStrictEqual([folder])
  })

  it('made and closed at once: its .cooperate folder stays (AC4)', async () => {
    const folder = path.join(base, 'quick')
    await mkdir(folder)
    const made = await invoke(WORKSPACE_CREATE, { rootPath: folder })
    await invoke(WORKSPACE_REMOVE, made.workspace!.id)
    expect(listWorkspaces().map(workspace => workspace.rootPath)).not.toContain(folder)
    expect(existsSync(savedIn(folder))).toBe(true)
  })

  it('a folder that holds a workspace opens as saved: its file isn\'t touched (AC3)', async () => {
    const folder = path.join(base, 'saved')
    await mkdir(path.join(folder, PROJECT_DIR), { recursive: true })
    const saved = '{"version":1,"name":"Saved","color":"blue","panels":{"c1":{"type":"canvas","title":"Plan"}}}'
    await writeFile(savedIn(folder), saved)
    expect((await invoke(WORKSPACE_CREATE, { name: 'Saved', rootPath: folder })).ok).toBe(true)
    await expect(readFile(savedIn(folder), 'utf8')).resolves.toBe(saved)
  })

  it.skipIf(runsAsRoot)('a folder that can\'t be written fails with "can\'t write" and no workspace is made (AC6)', async () => {
    const folder = path.join(base, 'read-only')
    await mkdir(folder)
    await chmod(folder, 0o500)
    try {
      const refused = await invoke(WORKSPACE_CREATE, { name: 'Read only', rootPath: folder })
      expect(refused).toMatchObject({ ok: false, error: { code: 'FOLDER_NOT_WRITABLE' } })
      expect(listWorkspaces().map(workspace => workspace.rootPath)).not.toContain(folder)
      expect(existsSync(path.join(folder, PROJECT_DIR))).toBe(false)
      expect(opened).toStrictEqual([])
    } finally {
      await chmod(folder, 0o700)
    }
  })

  it.skipIf(runsAsRoot)('an existing workspace in a folder that can\'t be written opens: with its file, or with only its .cooperate folder (GAP-024 interim ruling)', async () => {
    const saved = path.join(base, 'mounted-volume')
    await mkdir(path.join(saved, PROJECT_DIR), { recursive: true })
    const file = '{"version":1,"name":"Mounted","color":""}'
    await writeFile(savedIn(saved), file)
    const partial = path.join(base, 'shared-checkout')
    await mkdir(path.join(partial, PROJECT_DIR), { recursive: true })
    await writeFile(path.join(partial, PROJECT_DIR, 'session.json'), '{}')
    for (const folder of [saved, partial]) { await chmod(path.join(folder, PROJECT_DIR), 0o500); await chmod(folder, 0o500) }
    try {
      expect((await invoke(WORKSPACE_CREATE, { name: 'Mounted', rootPath: saved })).ok).toBe(true)
      expect((await invoke(WORKSPACE_CREATE, { name: 'Shared checkout', rootPath: partial })).ok).toBe(true)
      expect(listWorkspaces().map(workspace => workspace.rootPath)).toStrictEqual(expect.arrayContaining([saved, partial]))
      await expect(readFile(savedIn(saved), 'utf8')).resolves.toBe(file)
      expect(existsSync(savedIn(partial))).toBe(false)
      // Given to a workspace later, the same.
      const partialId = listWorkspaces().find(workspace => workspace.rootPath === partial)!.id
      await invoke(WORKSPACE_REMOVE, partialId)
      const later = await invoke(WORKSPACE_CREATE, { name: 'Later' })
      expect((await invoke(WORKSPACE_UPDATE, later.workspace!.id, { rootPath: partial })).ok).toBe(true)
    } finally {
      for (const folder of [saved, partial]) { await chmod(folder, 0o700); await chmod(path.join(folder, PROJECT_DIR), 0o700) }
    }
  })

  it('a folder given to a workspace later is made there too; an unwritable one is refused and the old folder kept', async () => {
    const created = await invoke(WORKSPACE_CREATE, { name: 'Later' })
    const id = created.workspace!.id
    const folder = path.join(base, 'later')
    await mkdir(folder)
    expect((await invoke(WORKSPACE_UPDATE, id, { rootPath: folder })).ok).toBe(true)
    expect(existsSync(savedIn(folder))).toBe(true)
    expect(opened).toStrictEqual([folder])
    if (runsAsRoot) return
    const locked = path.join(base, 'locked')
    await mkdir(locked)
    await chmod(locked, 0o500)
    try {
      await expect(invoke(WORKSPACE_UPDATE, id, { rootPath: locked })).resolves.toMatchObject({ ok: false, error: { code: 'FOLDER_NOT_WRITABLE' } })
      expect(listWorkspaces().find(workspace => workspace.id === id)?.rootPath).toBe(folder)
    } finally {
      await chmod(locked, 0o700)
    }
  })

  it('a folder given later, on this computer or on a server, is told once main has it; a refused one is not (the history, REQ-024 AC1)', async () => {
    const given: Array<{ id: string; rootPath: string; mainHas: string | undefined }> = []
    const stop = onWorkspaceFolderGiven(workspace => given.push({ id: workspace.id, rootPath: workspace.rootPath, mainHas: listWorkspaces().find(item => item.id === workspace.id)?.rootPath }))
    try {
      const local = (await invoke(WORKSPACE_CREATE, { name: 'Later' })).workspace!.id
      const joined = (await invoke(WORKSPACE_CREATE, { name: 'Joining' })).workspace!.id
      expect(given).toStrictEqual([])
      const folder = path.join(base, 'given')
      await mkdir(folder)
      const site = formatLocator({ runtimeId: 'srv_abc', path: '/Users/sam/site' })
      expect((await invoke(WORKSPACE_UPDATE, local, { rootPath: folder })).ok).toBe(true)
      expect((await invoke(WORKSPACE_UPDATE, joined, { rootPath: site, connection: { kind: 'server', runtimeId: 'srv_abc', host: 'home-mac.local', remotePath: '/Users/sam/site' } })).ok).toBe(true)
      // A rename, the same folder again, and a folder taken off tell nothing.
      await invoke(WORKSPACE_UPDATE, local, { name: 'Renamed' })
      await invoke(WORKSPACE_UPDATE, local, { rootPath: folder })
      await invoke(WORKSPACE_UPDATE, local, { rootPath: '' })
      expect(given).toStrictEqual([{ id: local, rootPath: folder, mainHas: folder }, { id: joined, rootPath: site, mainHas: site }])
      if (runsAsRoot) return
      const locked = path.join(base, 'locked-given')
      await mkdir(locked)
      await chmod(locked, 0o500)
      try {
        expect((await invoke(WORKSPACE_UPDATE, local, { rootPath: locked })).ok).toBe(false)
        expect(given).toHaveLength(2)
      } finally {
        await chmod(locked, 0o700)
      }
    } finally {
      stop()
    }
  })

  it('every part told of a folder given is told, not only the last to ask (a joined screen asks for its layout, Always-On Server REQ-019 AC2)', async () => {
    const first: string[] = []
    const second: string[] = []
    const stopFirst = onWorkspaceRootSet(id => first.push(id))
    const stopSecond = onWorkspaceRootSet(id => second.push(id))
    try {
      const id = (await invoke(WORKSPACE_CREATE, { name: 'Told' })).workspace!.id
      const folder = path.join(base, 'told-both')
      await mkdir(folder)
      expect((await invoke(WORKSPACE_UPDATE, id, { rootPath: folder })).ok).toBe(true)
      expect(first).toStrictEqual([id])
      expect(second).toStrictEqual([id])
    } finally {
      stopFirst()
      stopSecond()
    }
  })

  it('a folder a joined screen opens on this server is made a workspace the same way, and told to the list (REQ-008 AC1)', async () => {
    const folder = path.join(base, 'joined-here')
    await mkdir(folder)
    const workspace = await ensureWorkspaceForFolder(folder)
    expect(workspace.rootPath).toBe(folder)
    expect(JSON.parse(await readFile(savedIn(folder), 'utf8')).name).toBe('joined-here')
    expect(opened).toStrictEqual([folder])
  })
})

// Requirement: REQ-010: A live owner shall prevent startup writes from another instance.
it('T-I-958 does not seed skills into a locked folder', async () => {
  const { acquireProjectLock } = await import('./projectLock')
  const { seedCateCliSkill } = await import('../skills/main/seedWorkspaceCliSkill')
  const folder = path.join(base, 'owned')
  await mkdir(path.join(folder, PROJECT_DIR), { recursive: true })
  await writeFile(savedIn(folder), '{"version":1,"name":"Saved","color":"blue"}')
  vi.mocked(acquireProjectLock).mockReturnValueOnce(false)
  vi.mocked(seedCateCliSkill).mockClear()
  await invoke(WORKSPACE_CREATE, { rootPath: folder })
  expect(seedCateCliSkill).not.toHaveBeenCalled()
})
