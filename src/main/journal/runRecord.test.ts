// Test Plan: optimization-capture §4.1.15
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, expect, vi, test } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import type { JournalEvent } from './envelope'
import { JournalWriter } from './journalWriter'

const profile = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({
  app: { getPath: (name: string) => path.join(profile.root, name === 'home' ? 'home' : 'profile'), getVersion: () => '9.9.9-synthetic', isPackaged: false }
}))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), hooks: [] } }))
vi.mock('../serve/computerName', () => ({ computerName: async () => 'synthetic-computer' }))
vi.mock('../serve/startServer', () => ({ startedWindowless: () => false }))
vi.mock('../serve/serverIdentity', () => ({ ensureServerId: () => 'srv_synthetic', fileSetUpMarkStore: () => ({ load: () => false }) }))
vi.mock('../serve/serveRoot', () => ({ serveRoot: () => path.join(profile.root, 'serve') }))
vi.mock('../serve/serveState', () => ({ setUpAsServer: () => false }))
vi.mock('./journalToolsAsset', () => ({ journalToolsAsset: undefined }))

import { configureOptimizationCapture, recordJournalEvent, stopOptimizationCapture } from './captureRuntime'
import { PI_VERSION } from '../../runtime/piVersion'

const build = { version: '1.0', commit: 'synthetic', build: 'test', pi: '1.0', computer: 'synthetic', electron: '1.0', node: '22', os: 'fixture', role: 'computer' } as const

async function runFiles(folder: string): Promise<JournalEvent[][]> {
  const runs: JournalEvent[][] = []
  for (const day of (await readdir(path.join(folder, 'runs'))).sort()) {
    for (const file of (await readdir(path.join(folder, 'runs', day))).sort()) {
      runs.push((await readFile(path.join(folder, 'runs', day, file), 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line)))
    }
  }
  return runs
}

afterAll(async () => { if (profile.root) await rm(profile.root, { recursive: true, force: true }) })

test('T-U-24.1.19 run.start names the build (commit unknown outside a build), Pi version, zone and settings, and agent events keep the remote runtime version', async () => {
  profile.root = await mkdtemp(path.join(tmpdir(), 'journal-run-record-'))
  const folder = path.join(profile.root, 'profile', 'journal')
  await mkdir(folder, { recursive: true })
  const settings = { ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true }
  // Electron's own process API, absent under Node.
  Object.assign(process, { getSystemVersion: () => 'synthetic-os' })
  await configureOptimizationCapture(settings)
  recordJournalEvent({ kind: 'agent.tool.call', model: 'synthetic-model', runtime: '2.3.4', ref: { session: 'ses_synthetic', toolCall: 'call_1' }, data: { tool: 'read', ok: true, ms: 1 } })
  await stopOptimizationCapture()
  const [[start, call, end]] = await runFiles(folder)
  expect(start).toMatchObject({
    kind: 'run.start',
    data: {
      build: 'test', version: '9.9.9-synthetic', commit: 'unknown', electron: expect.any(String), node: process.versions.node,
      os: `${process.platform} synthetic-os`, pi: PI_VERSION, computer: 'synthetic-computer', role: 'computer',
      tzOffset: expect.any(Number), capture: settings
    }
  })
  expect(call).toMatchObject({ kind: 'agent.tool.call', run: start.run, model: 'synthetic-model', runtime: '2.3.4' })
  expect(end).toMatchObject({ kind: 'run.end', run: start.run, data: { reason: 'quit', counts: { info: 2, debug: 0, warn: 0, error: 0 } } })
})

test('T-U-24.1.19 run.end carries each reason with the run\'s counts: capture-off, folder-changed and cleared', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-run-end-'))
  const first = path.join(root, 'first')
  const second = path.join(root, 'second')
  const writer = new JournalWriter({ userData: root, build, onFailure: () => {} })
  try {
    await Promise.all([mkdir(first), mkdir(second)])
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder: first, enabled: true })
    writer.record({ kind: 'log.warn', data: { message: 'Synthetic warning' } })
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder: second, enabled: true })
    expect((await runFiles(first))[0].at(-1)).toMatchObject({ kind: 'run.end', data: { reason: 'folder-changed', counts: { info: 1, warn: 1, debug: 0, error: 0 } } })
    writer.record({ kind: 'ws.close', ws: 'synthetic' })
    await writer.clear()
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder: second, enabled: false })
    const [run] = await runFiles(second)
    // Clear removes the old lines; the run.end before it is gone with them, the run goes on and ends at capture off.
    expect(run.map(event => event.kind)).toStrictEqual(['run.start', 'run.end'])
    expect(run[0].data).toMatchObject({ afterClear: true })
    expect(run[1]).toMatchObject({ data: { reason: 'capture-off', counts: { info: 1, warn: 0, debug: 0, error: 0 } } })
  } finally {
    await writer.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})
