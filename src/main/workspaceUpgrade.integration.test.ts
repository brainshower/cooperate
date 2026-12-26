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
    resolve: () => ({ file: {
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
