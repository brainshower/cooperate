// Main-process callers that reach a workspace's files from outside an IPC file
// handler must carry the workspace's file-access scope. Over the real client +
// daemon (loopback), with the project root OUTSIDE os.tmpdir(): validation always
// allows tmp, so a tmp root would hide a missing scope.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => any>())
const ws = vi.hoisted(() => ({ root: '', remoteRoot: '' }))
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: any[]) => any) => handlers.set(channel, fn), on: vi.fn() },
  app: { getAppPath: () => process.cwd(), getPath: () => os.tmpdir(), on: vi.fn() },
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../workspaceManager', () => ({
  getWorkspaceInfo: () => ({ id: WORKSPACE, rootPath: ws.root }),
  workspaceUsingRoot: (rootPath: string) => [ws.root, ws.remoteRoot].includes(rootPath) ? { id: WORKSPACE, rootPath } : undefined,
}))
vi.mock('../settingsFile', () => ({ getSetting: () => true }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: vi.fn() }))

import { buildDaemonRuntime } from '../../runtime/capabilities'
import { loopbackRuntime, registerTestDaemonRuntime } from './testHarness'
import { runtimes } from './runtimeManager'
import { isAccessDenied } from './runtimeErrors'
import { withFileAccess } from './withFileAccess'
import { formatLocator } from '../../shared/runtimeLocator'
import { loadChats, saveChats } from '../projectChatsStore'
import { registerProjectStateHandlers } from '../projectWorkspaceStore'
import { PROJECT_STATE_LOAD, PROJECT_STATE_SAVE } from '../../shared/ipc-channels'
import { getExtensionStorage } from '../extensions/storage'
import { reinstallCateCliSkill } from '../../skills/main/seedWorkspaceCliSkill'
import type { Runtime } from './types'

const WORKSPACE = 'ws-unscoped'
const REMOTE = 'srv_unscoped'
const NO_SCOPE = /without a workspace file-access scope/
let root: string
let remoteRoot: string
let local: Runtime

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), '.unscoped-test-')))
  ws.root = root
  // As workspaceManager does: each runtime allows the root under the workspace id.
  local = registerTestDaemonRuntime()
  await local.addAllowedRoot(root, WORKSPACE)
  const remote = loopbackRuntime(buildDaemonRuntime({ id: REMOTE }).runtime, REMOTE)
  runtimes.register(remote)
  await remote.addAllowedRoot(root, WORKSPACE)
  remoteRoot = formatLocator({ runtimeId: REMOTE, path: root })
  ws.remoteRoot = remoteRoot
  registerProjectStateHandlers()
})
afterAll(() => {
  runtimes.unregister(REMOTE)
  fs.rmSync(root, { recursive: true, force: true })
})

function seed(rel: string, content: string): string {
  const file = path.join(root, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}

describe('access-denied message', () => {
  it('names the missing workspace scope when a call carries no access context', async () => {
    const file = seed('probe/read.txt', 'ok')
    const error = await local.file.readFile(file).catch(e => e)
    expect(isAccessDenied(error)).toBe(true)
    expect(error.message).toBe(`Access denied: "${file}" was requested without a workspace file-access scope`)
    await expect(local.file.writeFile(path.join(root, 'probe', 'new.txt'), 'x')).rejects.toThrow(NO_SCOPE)
  })

  it('keeps the path message for a scope that simply does not cover the path', async () => {
    const file = seed('probe/foreign.txt', 'ok')
    await expect(local.file.readFile(file, { scopeId: 'some-other-workspace' })).rejects.toThrow(/is outside allowed directories/)
  })

  it('admits the same call under the workspace scope', async () => {
    const file = seed('probe/scoped.txt', 'ok')
    await expect(withFileAccess(local, { scopeId: WORKSPACE }).file.readFile(file)).resolves.toBe('ok')
  })
})

describe('workspace stores reach their files under the workspace scope', () => {
  it('extension storage reads an existing storage.json and persists a set', async () => {
    seed('.cooperate/extensions/cate.scoped/storage.json', JSON.stringify({ greeting: 'hello' }))
    const store = await getExtensionStorage('cate.scoped', WORKSPACE)
    expect(store?.get('greeting')).toBe('hello')
  })

  it('remote project chats save and load back', async () => {
    const chats = [{ id: 'c1', title: 'Chat', createdAt: 1, updatedAt: 1 }]
    // A remote list is saved only after it has been read once (REQ-001 AC6).
    await expect(loadChats(remoteRoot)).resolves.toStrictEqual([])
    await saveChats(remoteRoot, chats)
    expect(JSON.parse(fs.readFileSync(path.join(root, '.cooperate', 'chats.json'), 'utf8')).chats).toStrictEqual(chats)
    await expect(loadChats(remoteRoot)).resolves.toStrictEqual(chats)
  })

  it('remote project canvas state saves and loads back', async () => {
    const workspace = { version: 1, name: 'Remote', color: '#fff', canvases: { main: { canvasNodes: { n1: {} } } } }
    await handlers.get(PROJECT_STATE_SAVE)!({}, remoteRoot, workspace, { version: 1 })
    expect(JSON.parse(fs.readFileSync(path.join(root, '.cooperate', 'workspace.json'), 'utf8'))).toStrictEqual(workspace)
    expect((await handlers.get(PROJECT_STATE_LOAD)!({}, remoteRoot))?.workspace).toStrictEqual(workspace)
  })

  it('a remote root with no open workspace is refused rather than read unscoped', async () => {
    const other = formatLocator({ runtimeId: REMOTE, path: path.join(root, 'not-open') })
    await expect(saveChats(other, [])).rejects.toThrow(/No open workspace/)
  })

  it('reinstalling the cooperate-cli skill writes through the workspace scope', async () => {
    await expect(reinstallCateCliSkill(root, { scopeId: WORKSPACE })).resolves.toBeGreaterThan(0)
    expect(fs.existsSync(path.join(root, '.cooperate', 'agent', 'skills', 'cooperate-cli', 'SKILL.md'))).toBe(true)
  })

  it('reinstalling without a workspace is refused', async () => {
    await expect(reinstallCateCliSkill(root, undefined)).rejects.toMatchObject({ code: 'no-workspace' })
  })
})
