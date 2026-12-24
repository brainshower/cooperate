// Test Plan: external-tools §4.3.7
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { WORKSPACE_CONFIG_GET, WORKSPACE_CONFIG_CHANGE } from '../shared/ipc-channels'
import { BRAND } from '../shared/brand'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const state = vi.hoisted(() => ({ dir: '', root: 'cooperate-runtime://srv_fixture/projects/demo', connected: true, failRename: false, handlers: new Map<string, (...args: any[]) => Promise<any>>(), broadcast: vi.fn(), exclusions: vi.fn().mockResolvedValue(undefined), watch: vi.fn() }))
const root = 'cooperate-runtime://srv_fixture/projects/demo'
const remoteFile = `/projects/demo/${TEST_PROJECT_DIR}/workspace-config.json`
const localPath = (file: string) => path.join(state.dir, file)
const runtime = { setExclusions: state.exclusions, file: {
  readFile: (file: string) => fs.readFile(localPath(file), 'utf8'),
  mkdir: (dir: string) => fs.mkdir(localPath(dir), { recursive: true }),
  writeFile: (file: string, text: string) => fs.writeFile(localPath(file), text),
  rename: async (from: string, to: string) => { if (state.failRename) throw new Error('Remote write refused'); await fs.rename(localPath(from), localPath(to)) },
  remove: (file: string) => fs.rm(localPath(file), { force: true }),
} }
vi.mock('chokidar', () => ({ watch: state.watch }))
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: (...args: any[]) => Promise<any>) => state.handlers.set(channel, handler) } }))
vi.mock('./workspaceManager', () => ({ getWorkspaceInfo: () => ({ id: 'remote', rootPath: state.root }), workspaceUsingRoot: () => ({ id: 'remote', rootPath: root }) }))
vi.mock('./windowRegistry', () => ({ broadcastToAll: state.broadcast }))
vi.mock('./runtime/runtimeManager', () => ({ runtimes: { isConnected: () => state.connected, resolve: () => runtime } }))
vi.mock('./workspaceFileRuntime', () => ({ workspaceFileRuntime: () => { if (!state.connected) throw new Error('Disconnected'); return { runtime, path: '/projects/demo' } } }))
import { attachWorkspaceConfig, registerWorkspaceConfigHandlers, releaseWorkspaceConfig } from './workspaceConfigStore'
import { makeTestTemp } from '../test/testTempFolder'
registerWorkspaceConfigHandlers()
const get = () => state.handlers.get(WORKSPACE_CONFIG_GET)!({}, { workspaceId: 'remote' })
const change = (section: string, value: unknown) => state.handlers.get(WORKSPACE_CONFIG_CHANGE)!({}, { workspaceId: 'remote', change: { section, value } })
beforeEach(async () => { state.dir = makeTestTemp('config-remote-'); state.connected = true; state.root = root; state.failRename = false; state.broadcast.mockClear(); state.exclusions.mockReset().mockResolvedValue(undefined); await fs.mkdir(path.dirname(localPath(remoteFile)), { recursive: true }) })
afterEach(async () => { releaseWorkspaceConfig('remote', root); await fs.rm(state.dir, { recursive: true, force: true }) })
test('phase17 T-I-061 reads through runtime.file on each open and forwards exclusions to that runtime root', async () => {
  await fs.writeFile(localPath(remoteFile), JSON.stringify({ version: 1, files: { excluded: ['build'] }, cliEnabled: true }))
  await expect(get()).resolves.toMatchObject({ editable: true, config: { files: { excluded: ['build'] } } })
  expect(state.exclusions).toHaveBeenCalledWith('/projects/demo', ['build'])
  await fs.writeFile(localPath(remoteFile), JSON.stringify({ version: 1, voice: { keepLog: false } }))
  const snapshot = await get(); expect(snapshot.config.voice.keepLog).toBe(false); expect(snapshot.config).not.toHaveProperty('cliEnabled')
})
test('phase17 T-I-061 reads the remote file when the workspace connects and never starts a watcher', async () => {
  const watchFile = vi.spyOn(fsSync, 'watchFile')
  const read = vi.spyOn(runtime.file, 'readFile')
  try {
    await fs.writeFile(localPath(remoteFile), JSON.stringify({ version: 1, voice: { keepLog: false } }))
    await attachWorkspaceConfig('remote', root)
    expect(read).toHaveBeenCalledWith(remoteFile)
    await get()
    await expect(change('appearance', { gridStyle: 'dots' })).resolves.toStrictEqual({ ok: true })
    expect(watchFile).not.toHaveBeenCalled()
    expect(state.watch).not.toHaveBeenCalled()
  } finally { watchFile.mockRestore(); read.mockRestore() }
})
test('phase17 T-I-061 serializes remote edits, atomically replaces the file, and rereads committed values', async () => {
  await expect(Promise.all([change('voice', { keepLog: false }), change('appearance', { gridStyle: 'dots' })])).resolves.toStrictEqual([{ ok: true }, { ok: true }])
  expect(JSON.parse(await fs.readFile(localPath(remoteFile), 'utf8'))).toMatchObject({ voice: { keepLog: false }, appearance: { gridStyle: 'dots' } })
  expect((await fs.readdir(path.dirname(localPath(remoteFile)))).filter(file => file.endsWith('.tmp'))).toStrictEqual([])
})
test('phase17 T-I-061 keeps the prior remote value on a failed atomic write and removes its temporary file', async () => {
  await change('voice', { keepLog: true }); state.failRename = true
  await expect(change('voice', { keepLog: false })).resolves.toMatchObject({ ok: false, code: 'write-failed' })
  expect((await get()).config.voice.keepLog).toBe(true)
  expect((await fs.readdir(path.dirname(localPath(remoteFile)))).filter(file => file.endsWith('.tmp'))).toStrictEqual([])
})
test('phase17 T-I-061 retains the cached config while disconnected and rejects changes without touching the host', async () => {
  await change('voice', { keepLog: false }); state.connected = false
  await expect(get()).resolves.toMatchObject({ editable: false, reason: 'disconnected', config: { voice: { keepLog: false } } })
  await expect(change('voice', { keepLog: true })).resolves.toMatchObject({ ok: false, code: 'not-editable' })
  expect(JSON.parse(await fs.readFile(localPath(remoteFile), 'utf8')).voice.keepLog).toBe(false)
})
test('phase17 T-I-061 preserves corrupt remote bytes in a backup and uses defaults', async () => {
  await fs.writeFile(localPath(remoteFile), '{broken')
  const snapshot = await get()
  expect(snapshot.config.appearance.gridStyle).toBe('lines')
  await expect(fs.readFile(path.join(path.dirname(localPath(remoteFile)), snapshot.corruptBackup), 'utf8')).resolves.toBe('{broken')
})

test('attaches pending folderless appearance after an earlier attach failed while disconnected', async () => {
  state.root = ''
  await expect(change('appearance', { gridStyle: 'dots' })).resolves.toStrictEqual({ ok: true })
  state.root = root
  state.connected = false
  await expect(attachWorkspaceConfig('remote', root)).rejects.toThrow('Disconnected')
  state.connected = true
  await attachWorkspaceConfig('remote', root)
  expect(JSON.parse(await fs.readFile(localPath(remoteFile), 'utf8')).appearance.gridStyle).toBe('dots')
})

test('T-U-21a.3.12 writes and rereads the off-list through the remote runtime', async () => {
  await expect(change('externalTools', { off: ['sample', 'firecrawl'] })).resolves.toStrictEqual({ ok: true })
  expect(JSON.parse(await fs.readFile(localPath(remoteFile), 'utf8')).externalTools).toStrictEqual({ off: ['sample', 'firecrawl'] })
  expect((await get()).config.externalTools.off).toStrictEqual(['sample', 'firecrawl'])
})
