// Workspace upgrade — runtime ownership and trust
// Test Plan: workspace-portability §2
import { test, expect, vi, afterEach, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { makeTestTemp } from '../test/testTempFolder'
import { chatFiles } from '../test/chatFiles'
import { formatLocator } from '../shared/runtimeLocator'
import { PROJECT_DIR } from '../shared/brandFolders'
import { upgradeOnOpen } from './workspaceUpgrade'
import { portableIgnore } from './workspaceFormat'

let root: string
let trusted: boolean
let joined: boolean
vi.mock(import('electron'), () => ({ dialog: {}, app: { getPath: () => '/tmp' } }) as never)
vi.mock(import('./workspaceStateStore'), () => ({ isProjectTrusted: () => trusted }) as never)
vi.mock(import('./windowRegistry'), () => ({ sendToWindow: vi.fn<() => void>() }) as never)
vi.mock(import('./runtime/runtimeManager'), () => ({
  runtimes: {
    has: () => true,
    journalConnection: () => ({ joinedServer: joined ? 'server' : undefined }),
    resolve: () => ({ validatePathStrict: (file: string) => fs.realpath(file).catch(() => file), file: {
      ...chatFiles,
      mkdir: (dir: string) => fs.mkdir(dir, { recursive: true }),
      remove: (file: string) => fs.unlink(file),
    } }),
  },
}) as never)

const read = (name: string) => fs.readFile(path.join(root, PROJECT_DIR, name), 'utf8')
const legacy = () => chatFiles.writeFile(path.join(root, PROJECT_DIR, 'workspace.json'), '{"version":1,"name":"legacy","color":""}')
beforeEach(() => {
  root = makeTestTemp('host-')
  trusted = false
  joined = false
})
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })

// Requirement: REQ-008: While the workspace lacks trust, the host shall defer upgrade.
test('T-I-926 waits for trust and upgrades on approval', async () => {
  await legacy()
  await expect(upgradeOnOpen(root, 'test')).resolves.toBe('deferred')
  await expect(read('format.json')).rejects.toMatchObject({ code: 'ENOENT' })
  trusted = true
  await upgradeOnOpen(root, 'test')
  expect(JSON.parse(await read('format.json')).formatVersion).toBe(2)
})

// Requirement: REQ-009: When a blank runtime folder opens, the host shall record creation and apply portable defaults.
test('T-I-927 initializes a trusted empty host folder', async () => {
  trusted = true
  await upgradeOnOpen(root, 'test')
  expect(JSON.parse(await read('format.json'))).toMatchObject({ formatVersion: 2, migrations: [] })
  await expect(read('.gitignore')).resolves.toBe(portableIgnore)
})

// Requirement: REQ-008: When a screen joins a workspace, the owner alone shall upgrade it.
test('T-I-928 keeps a joined screen from changing server data', async () => {
  await legacy()
  joined = trusted = true
  await upgradeOnOpen(formatLocator({ runtimeId: 'screen', path: root.replace(/\\/g, '/') }), 'test')
  await expect(fs.readdir(path.join(root, PROJECT_DIR))).resolves.toStrictEqual(['workspace.json'])
})

// Requirement: REQ-003: The owner shall identify inaccessible, conflicting and nonportable targets after a move.
test('T-I-938 warns about individual references even on a current workspace', async () => {
  const { sendToWindow } = await import('./windowRegistry')
  trusted = true
  await upgradeOnOpen(root, 'test')
  const panels = Object.fromEntries(['missing', 'CON.txt', 'café', 'CAFE\u0301', 'escape', 'good'].map(filePath => [filePath, { type: 'editor', filePath }]))
  await fs.writeFile(path.join(root, 'good'), 'ok')
  await fs.symlink(path.dirname(root), path.join(root, 'escape'), 'junction')
  const layout = JSON.stringify({ version: 1, name: 'X', color: '', panels })
  await chatFiles.writeFile(path.join(root, PROJECT_DIR, 'workspace.json'), layout)
  await upgradeOnOpen(root, 'test', 42)
  expect(sendToWindow).toHaveBeenCalledWith(42, expect.any(String), expect.objectContaining({
    issues: expect.arrayContaining([expect.stringContaining('missing'), expect.stringContaining('CON.txt'), expect.stringContaining('café'), expect.stringContaining('CAFE\u0301'), expect.stringContaining('escape')]),
  }))
  await expect(read('workspace.json')).resolves.toBe(layout)
})

// Requirement: REQ-001: When a host allows creation at a missing path, the app shall still check for existing targets.
test('T-I-953 reports missing resources on hosts that accept new paths', async () => {
  const { sendToWindow } = await import('./windowRegistry')
  trusted = true
  await legacy()
  await chatFiles.writeFile(path.join(root, PROJECT_DIR, 'workspace.json'), JSON.stringify({
    version: 1, name: 'X', color: '', panels: { t: { type: 'terminal', workingDirectory: 'unavailable' } },
  }))
  await upgradeOnOpen(root, 'test', 43)
  expect(sendToWindow).toHaveBeenCalledWith(43, expect.any(String), expect.objectContaining({ issues: ['unavailable'] }))
})
