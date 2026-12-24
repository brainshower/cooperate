// A joined screen's folder is opened in the server app without a window
// (Always-On Server REQ-001 AC2; Test Plan T-I-23.2.02, whose join-pair half is
// src/main/serve/joinChannel.test.ts): the workspace is made in main, its root
// is allowed in the back end under the workspace's id, open windows hear of it,
// and nothing makes a window.
// These folders are made up: making the workspace's .cooperate folder there (REQ-010) is stood in for.
vi.mock('./serve/serverFolders', () => ({ makeWorkspaceFolder: vi.fn(async () => ({ ok: true, made: true })) }))
vi.mock('./workspaceConfigStore', () => ({ releaseWorkspaceConfig: vi.fn(), loadWorkspaceConfig: vi.fn(async () => ({})), attachWorkspaceConfig: vi.fn(async () => ({})) }))
import { beforeEach, describe, expect, it, vi } from 'vitest'

const backEnd = {
  addAllowedRoot: vi.fn(async () => {}),
  removeAllowedRoot: vi.fn(async () => {}),
}
const windows = {
  mainWorkspaceHolder: vi.fn(),
  broadcastToAll: vi.fn(),
  windowFromEvent: vi.fn(),
  closeWindowsForWorkspace: vi.fn(),
}

const dialog = vi.hoisted(() => ({ showMessageBox: vi.fn() }))
vi.mock('electron', () => ({
  dialog,
  ipcMain: { handle: vi.fn() },
  BrowserWindow: vi.fn(() => { throw new Error('no window may open for a joined folder') }),
}))
vi.mock('./windowRegistry', () => windows)
vi.mock('./ipc/pathValidation', () => ({ addAllowedRoot: vi.fn(), removeAllowedRoot: vi.fn() }))
vi.mock('./workspaceRoots', () => ({
  resolveTrustedWorkspaceRoot: vi.fn(async (folder: string) => (folder.startsWith('/srv/') ? folder.replace(/\/$/, '') : null)),
}))
const locks = vi.hoisted(() => ({ heldElsewhere: new Set<string>() }))
vi.mock('./projectLock', () => ({
  acquireProjectLock: vi.fn(() => true),
  releaseProjectLock: vi.fn(),
  projectLockHeldElsewhere: vi.fn((root: string) => locks.heldElsewhere.has(root)),
}))
vi.mock('./runtime/runtimeManager', () => ({
  runtimes: {
    has: vi.fn(() => true),
    isConnected: vi.fn(() => true),
    resolve: vi.fn(() => backEnd),
    onConnected: vi.fn(() => () => {}),
  },
}))
// A folder's session file, by path: what a served folder's saved workspace id is read from.
const sessionFiles = vi.hoisted(() => new Map<string, string>())
vi.mock('fs/promises', () => ({
  default: {
    readFile: vi.fn(async (file: string) => {
      const text = sessionFiles.get(file)
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return text
    }),
  },
}))
vi.mock('../skills/main/seedWorkspaceCliSkill', () => ({ seedCateCliSkill: vi.fn(async () => {}) }))

const { ensureWorkspaceForFolder, listWorkspaces, FOLDER_LOCKED } = await import('./workspaceManager')

describe('opening a joined screen\'s folder in the server app', () => {
  beforeEach(() => {
    backEnd.addAllowedRoot.mockClear()
    windows.broadcastToAll.mockClear()
  })

  it('T-I-23.2.02 opens the workspace in main with no window, its root allowed under the workspace id', async () => {
    const workspace = await ensureWorkspaceForFolder('/srv/project-b/')
    expect(workspace.rootPath).toBe('/srv/project-b')
    expect(workspace.name).toBe('project-b')
    expect(listWorkspaces().map(w => w.rootPath)).toContain('/srv/project-b')
    expect(backEnd.addAllowedRoot).toHaveBeenCalledWith('/srv/project-b', workspace.id)
    expect(windows.broadcastToAll).toHaveBeenCalledTimes(1)
    expect(windows.closeWindowsForWorkspace).not.toHaveBeenCalled()
  })

  it('T-I-23.2.02 a folder already open is the same workspace: not opened twice', async () => {
    const first = await ensureWorkspaceForFolder('/srv/project-c')
    const again = await ensureWorkspaceForFolder('/srv/project-c')
    expect(again.id).toBe(first.id)
    expect(listWorkspaces().filter(w => w.rootPath === '/srv/project-c')).toHaveLength(1)
    expect(backEnd.addAllowedRoot).toHaveBeenCalledTimes(1)
  })

  it('a folder that can\'t be opened here is refused and nothing is added', async () => {
    const before = listWorkspaces().length
    await expect(ensureWorkspaceForFolder('/elsewhere/missing')).rejects.toThrow()
    expect(listWorkspaces()).toHaveLength(before)
    expect(windows.broadcastToAll).not.toHaveBeenCalled()
  })

  it('T-I-23.2.30 a folder another copy holds: refused as folder-locked, no lock dialog here, nothing opened or allowed (REQ-001 AC2)', async () => {
    locks.heldElsewhere.add('/srv/project-held')
    const before = listWorkspaces().length
    const error = await ensureWorkspaceForFolder('/srv/project-held').catch(e => e)
    expect((error as { code?: string }).code).toBe(FOLDER_LOCKED)
    expect(dialog.showMessageBox).not.toHaveBeenCalled()
    expect(listWorkspaces()).toHaveLength(before)
    expect(backEnd.addAllowedRoot).not.toHaveBeenCalled()
    expect(windows.broadcastToAll).not.toHaveBeenCalled()
  })

  it('T-I-23.2.30 a folder this app already has open is joined, even if a lock file names another copy', async () => {
    const open = await ensureWorkspaceForFolder('/srv/project-mine')
    locks.heldElsewhere.add('/srv/project-mine')
    expect((await ensureWorkspaceForFolder('/srv/project-mine')).id).toBe(open.id)
  })

  it('T-U-23.3.37 a folder whose session file keeps a workspace id opens under that id, so its requests are still its own after a restart', async () => {
    const saved = '3f2b1c9e-8d4a-4f6b-9c1e-2a7d5e8f0b13'
    sessionFiles.set('/srv/project-kept/.cooperate/session.json', JSON.stringify({ version: 1, workspaceId: saved, panels: {} }))
    const workspace = await ensureWorkspaceForFolder('/srv/project-kept')
    expect(workspace.id).toBe(saved)
    expect(backEnd.addAllowedRoot).toHaveBeenCalledWith('/srv/project-kept', saved)
  })

  it('T-U-23.3.37 the backup session file is read when the session file is unreadable', async () => {
    const saved = '7a9c2e4b-1d3f-4e5a-8b6c-0d2e4f6a8b1c'
    sessionFiles.set('/srv/project-bak/.cooperate/session.json', '{ not json')
    sessionFiles.set('/srv/project-bak/.cooperate/session.json.bak', JSON.stringify({ version: 1, workspaceId: saved, panels: {} }))
    expect((await ensureWorkspaceForFolder('/srv/project-bak')).id).toBe(saved)
  })

  it('T-U-23.3.37 a saved id another open workspace already has, or one that is not an id, gets a fresh one', async () => {
    const first = await ensureWorkspaceForFolder('/srv/project-first')
    sessionFiles.set('/srv/project-copy/.cooperate/session.json', JSON.stringify({ version: 1, workspaceId: first.id, panels: {} }))
    sessionFiles.set('/srv/project-odd/.cooperate/session.json', JSON.stringify({ version: 1, workspaceId: '../../etc', panels: {} }))
    const copy = await ensureWorkspaceForFolder('/srv/project-copy')
    const odd = await ensureWorkspaceForFolder('/srv/project-odd')
    expect(copy.id).not.toBe(first.id)
    expect(odd.id).not.toBe('../../etc')
    expect(listWorkspaces().filter(w => w.id === first.id)).toHaveLength(1)
  })
})
