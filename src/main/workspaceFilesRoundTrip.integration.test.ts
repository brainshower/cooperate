// Phase 23 Remote Connection, REQ-020 AC5 / INV-12 / §7.2 item 6 (Test Plan T-I-23.1.23).
// Files a newer release in the contract range wrote, with fields this release
// doesn't know at every level, go through this release's real load and save
// paths and come out with those fields unchanged: the window save (local, and
// remote through the runtime file API), the layout model's windowless writes,
// and the chat list (local and remote). Temp directories only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'fs'
import path from 'path'
import { tmpdir } from 'os'
import { BRAND } from '../shared/brand'
import { PROJECT_STATE_SAVE, PROJECT_STATE_LOAD } from '../shared/ipc-channels'
import type { Chat, ProjectSessionFile, ProjectWorkspaceFile } from '../shared/types'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) },
}))
vi.mock('./logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('./windowRegistry', () => ({ broadcastToAll: vi.fn() }))
vi.mock('./projectStateGitignore', () => ({ ensureCateGitignore: vi.fn(async () => {}), CATE_GITIGNORE_CONTENT: '*\n' }))
vi.mock('./projectLock', () => ({ holdsProjectLock: () => true, acquireProjectLock: () => true }))

// The remote branch's runtime file API, backed by a temp dir standing in for the server.
let hostRoot: string
vi.mock('./workspaceManager', () => ({ workspaceUsingRoot: (rootPath: string) => ({ id: 'ws-remote', rootPath }) }))
import { chatFiles } from '../test/chatFiles'
vi.mock('./runtime/runtimeManager', () => ({
  runtimes: {
    resolve: (id:string) => ({
      file: id === 'local' ? chatFiles : {
        readFile: (p: string) => fs.readFile(path.join(hostRoot, p), 'utf-8'),
        async writeFile(p: string, content: string) {
          await fs.mkdir(path.dirname(path.join(hostRoot, p)), { recursive: true })
          await fs.writeFile(path.join(hostRoot, p), content, 'utf-8')
        },
        async stat(p: string) {
          const st = await fs.stat(path.join(hostRoot, p))
          return { isDirectory: st.isDirectory(), isFile: st.isFile() }
        },
      },
    }),
  },
}))

import { registerProjectStateHandlers, updateSessionFromModel, updateWorkspaceFromModel } from './projectWorkspaceStore'
import { loadChats, saveChats } from './projectChatsStore'
import { chatsFile, sessionFile, workspaceFile } from './newerReleaseFiles.test-support'
import { makeTestTemp, testTempFolder } from '../test/testTempFolder'

type Json = Record<string, any>  

const DIR = BRAND.pinned.projectDirName
const REMOTE = 'cooperate-runtime://srv1/remote/proj'

let localRoot: string
beforeEach(async () => {
  handlers.clear()
  localRoot = makeTestTemp('roundtrip-')
  hostRoot = await fs.mkdtemp(path.join(testTempFolder(), 'roundtrip-host-'))
  registerProjectStateHandlers()
})
afterEach(async () => {
  await fs.rm(localRoot, { recursive: true, force: true })
  await fs.rm(hostRoot, { recursive: true, force: true })
})

const readJson = async (file: string): Promise<Json> => JSON.parse(await fs.readFile(file, 'utf-8'))
const writeJson = async (file: string, value: Json) => {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(value, null, 2))
}

const places = [
  { kind: 'local', root: () => localRoot, dir: () => path.join(localRoot, DIR) },
  { kind: 'remote', root: () => REMOTE, dir: () => path.join(hostRoot, 'remote/proj', DIR) },
] as const

describe('T-I-23.1.23 files from a newer release round-trip through the real save paths with their unknown fields unchanged', () => {
  for (const { kind, root, dir } of places) {
    it(`T-I-23.1.23 ${kind} window save: workspace.json and session.json, loaded then saved as this release rebuilds them`, async () => {
      await writeJson(path.join(dir(), 'workspace.json'), workspaceFile(true))
      await writeJson(path.join(dir(), 'session.json'), sessionFile(true))
      const loaded = await handlers.get(PROJECT_STATE_LOAD)!(null, root()) as { workspace: Json } | null
      expect(loaded!.workspace).toStrictEqual(workspaceFile(true))
      // The renderer rebuilds both files from its own state: no unknown fields.
      await handlers.get(PROJECT_STATE_SAVE)!(null, root(), workspaceFile(false), sessionFile(false))
      await expect(readJson(path.join(dir(), 'workspace.json'))).resolves.toStrictEqual(workspaceFile(true))
      await expect(readJson(path.join(dir(), 'session.json'))).resolves.toStrictEqual(sessionFile(true))
    })

    it(`T-I-23.1.23 ${kind} chat list: loaded, then saved from a list with no unknown fields`, async () => {
      const file = path.join(dir(), 'chats.json')
      await writeJson(file, chatsFile(true))
      await loadChats(root())
      await saveChats(root(), chatsFile(false).chats as Chat[])
      await expect(readJson(file)).resolves.toStrictEqual(chatsFile(true))
    })
  }

  it('T-I-23.1.23 the layout model\'s windowless writes (the server\'s path for a served workspace) keep them too', async () => {
    const dir = path.join(localRoot, DIR)
    await writeJson(path.join(dir, 'workspace.json'), workspaceFile(true))
    await writeJson(path.join(dir, 'session.json'), sessionFile(true))
    await updateWorkspaceFromModel(localRoot, () => workspaceFile(false) as ProjectWorkspaceFile)
    await updateSessionFromModel(localRoot, () => sessionFile(false) as ProjectSessionFile)
    await expect(readJson(path.join(dir, 'workspace.json'))).resolves.toStrictEqual(workspaceFile(true))
    await expect(readJson(path.join(dir, 'session.json'))).resolves.toStrictEqual(sessionFile(true))
  })

  it('T-I-23.1.23 a second save by this release keeps them again (nothing is lost on the way back)', async () => {
    const dir = path.join(localRoot, DIR)
    await writeJson(path.join(dir, 'workspace.json'), workspaceFile(true))
    await writeJson(path.join(dir, 'session.json'), sessionFile(true))
    await handlers.get(PROJECT_STATE_LOAD)!(null, localRoot)
    for (let save = 0; save < 2; save++) {
      await handlers.get(PROJECT_STATE_SAVE)!(null, localRoot, workspaceFile(false), sessionFile(false))
    }
    await expect(readJson(path.join(dir, 'workspace.json'))).resolves.toStrictEqual(workspaceFile(true))
    await expect(readJson(path.join(dir, 'session.json'))).resolves.toStrictEqual(sessionFile(true))
  })
})
