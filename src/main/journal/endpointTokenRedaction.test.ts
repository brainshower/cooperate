// CoOperate's own reverse-endpoint tokens are known secret values (REQ-007 AC1):
// the journal redacts them wherever they appear, bare or not, through the real
// capture runtime, writer and endpoint manager. Only Electron, the server
// identity, the workspace lookup, the runtimes and the reverse tunnel are stood in for.
// Test Plan: optimization-capture §4.1.7
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, expect, vi, test } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import { formatLocator, LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'

const profile = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({
  app: { getPath: (name: string) => path.join(profile.root, name === 'home' ? 'home' : 'profile'), getVersion: () => '9.9.9-synthetic', isPackaged: false }
}))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), hooks: [] } }))
vi.mock('../serve/computerName', () => ({ computerName: async () => 'synthetic-computer' }))
vi.mock('../serve/startServer', () => ({ startedWindowless: () => false }))
vi.mock('../serve/serverIdentity', () => ({ ensureServerId: () => 'srv_synthetic', fileSetUpMarkStore: () => ({ load: () => false }) }))
vi.mock('../serve/serveRoot', () => ({ serveRoot: () => path.join(profile.root, 'serve') }))
vi.mock('../serve/serveState', () => ({ setUpAsServer: () => false }))
vi.mock('./journalToolsAsset', () => ({ journalToolsAsset: undefined }))

const roots = vi.hoisted(() => new Map<string, string>())
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: (id: string) => ({ rootPath: roots.get(id) }) }))
vi.mock('../runtime/runtimeManager', () => ({
  runtimes: { resolve: (id: string) => ({ id, tunnel: { listen: vi.fn(), stopListen: vi.fn(), ack: vi.fn() } }) },
}))
const tokens = vi.hoisted(() => [] as string[])
vi.mock('../extensions/extensionHostReverse', () => ({
  createCateApiReverse: (options: { token: string }) => { tokens.push(options.token); return { dispose: vi.fn() } },
  bindReverseTunnel: async () => ({ port: 41000, dispose: vi.fn() }),
}))

import { configureOptimizationCapture, recordJournalEvent, stopOptimizationCapture } from './captureRuntime'
import { cateApiEndpointManager } from '../extensions/extensionHostEndpointManager'

afterAll(async () => { if (profile.root) await rm(profile.root, { recursive: true, force: true }) })

const endpoint = (key: string, workspaceId: string) => cateApiEndpointManager.ensure({
  key, owner: 'first-party', extensionId: 'cate-cli', workspaceId, listenerId: 'listener-' + key,
})

test('T-U-24.1.10 an endpoint token minted after capture starts, its rotated predecessor and a remote one are redacted when they appear bare', async () => {
  profile.root = await mkdtemp(path.join(tmpdir(), 'journal-endpoint-tokens-'))
  const folder = path.join(profile.root, 'profile', 'journal')
  await mkdir(folder, { recursive: true })
  Object.assign(process, { getSystemVersion: () => 'synthetic-os' })
  roots.set('ws-local', formatLocator({ runtimeId: LOCAL_RUNTIME_ID, path: '/work/local' }))
  roots.set('ws-remote', formatLocator({ runtimeId: 'ssh-fixture', path: '/srv/remote' }))
  await configureOptimizationCapture({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })

  // Minted after capture started: a local endpoint, then the same key again after a
  // disposal (a rotated token), and an endpoint on a remote runtime.
  const first = await endpoint('terminal-1', 'ws-local')
  cateApiEndpointManager.dispose('terminal-1')
  const rotated = await endpoint('terminal-1', 'ws-local')
  const remote = await endpoint('terminal-2', 'ws-remote')
  expect(new Set([first.token, rotated.token, remote.token]).size).toBe(3)
  expect(tokens).toStrictEqual([first.token, rotated.token, remote.token])

  recordJournalEvent({ kind: 'log.error', data: { message: `Synthetic failure: rejected ${first.token}; retry with ${rotated.token}, remote ${remote.token}` } })
  recordJournalEvent({ kind: 'app.internal', ws: 'ws-remote', data: { where: 'reverse-endpoint', message: `credential ${remote.token} refused`, error: { code: 'internal', layer: 'host', exception: { name: 'Error', message: `credential ${remote.token} refused` } } } })
  cateApiEndpointManager.dispose('terminal-1')
  cateApiEndpointManager.dispose('terminal-2')
  await stopOptimizationCapture()

  const day = (await readdir(path.join(folder, 'runs')))[0]
  const [file] = await readdir(path.join(folder, 'runs', day))
  const text = await readFile(path.join(folder, 'runs', day, file), 'utf8')
  for (const token of [first.token, rotated.token, remote.token]) expect(text).not.toContain(token)
  const lines = text.split('\n').filter(Boolean).map(line => JSON.parse(line))
  expect(lines.find(line => line.kind === 'log.error')?.data.message).toBe('Synthetic failure: rejected [redacted]; retry with [redacted], remote [redacted]')
  expect(lines.find(line => line.kind === 'app.internal')?.data.message).toBe('credential [redacted] refused')
})
