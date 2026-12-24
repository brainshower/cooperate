// A folder watch that fails in the runtime reaches the journal as ws.watch.fail
// (Optimization Capture REQ-030 AC1, Test Plan T-U-24.1.35): through the real
// renderer watch handler, the RPC server's error frame and the RemoteRuntime
// client, with only the OS watcher's failure stood in for.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'
import { FS_WATCH_START, FS_WATCH_STOP } from '../../shared/ipc-channels'
import type { Runtime } from '../runtime/types'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) } },
}))
vi.mock('../windowRegistry', () => ({ windowFromEvent: (event: { __win?: unknown }) => event?.__win, sendToWindow: vi.fn() }))
const journal = vi.hoisted(() => ({ events: [] as unknown[] }))
vi.mock('../journal/captureRuntime', () => ({ recordJournalEvent: (event: unknown) => { journal.events.push(event); return true } }))

const { registerHandlers } = await import('./filesystem')
const { buildDaemonRuntime } = await import('../../runtime/capabilities')
const { loopbackRuntime } = await import('../runtime/testHarness')
const { runtimes } = await import('../runtime/runtimeManager')
const { addAllowedRoot, removeAllowedRoot } = await import('./pathValidation')

// The daemon's own capability assembly, whose OS watcher fails on demand.
const watcher = { failure: undefined as unknown }
const daemon = buildDaemonRuntime({ id: LOCAL_RUNTIME_ID }).runtime
const realWatch = daemon.file.watch.bind(daemon.file)
const failingDaemon: Runtime = {
  ...daemon,
  file: {
    ...daemon.file,
    watch: (prefix, onChange, access, onEnd, onError) => {
      const stop = realWatch(prefix, onChange, access, onEnd, onError)
      if (watcher.failure !== undefined) setTimeout(() => onError?.(watcher.failure), 0)
      return stop
    },
  },
}
runtimes.registerLocalForTest(loopbackRuntime(failingDaemon, LOCAL_RUNTIME_ID))
registerHandlers()
const window = { __win: { id: 7 } }
let folder: string
const start = (watched = folder) => handlers.get(FS_WATCH_START)!(window, watched, 'ws-fixture')
const waitForEvents = async (count: number) => {
  const deadline = Date.now() + 2_000
  while (journal.events.length < count && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
}

describe('T-U-24.1.35 ws.watch.fail through the renderer watch', () => {
  beforeEach(async () => {
    journal.events = []
    watcher.failure = undefined
    folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'watch-journal-')))
    addAllowedRoot(folder, 'ws-fixture')
  })
  afterEach(async () => {
    await handlers.get(FS_WATCH_STOP)!(window, folder)
    removeAllowedRoot(folder, 'ws-fixture')
    await fs.rm(folder, { recursive: true, force: true })
  })

  it('a watcher that fails with a code is written with the workspace id, the code and the text', async () => {
    watcher.failure = Object.assign(new Error('Synthetic watcher limit reached'), { code: 'EMFILE' })
    await start()
    await waitForEvents(1)
    expect(journal.events).toStrictEqual([{ kind: 'ws.watch.fail', ws: 'ws-fixture', data: { code: 'emfile', error: 'Synthetic watcher limit reached' } }])
  })

  it('a failure without a code is written as watch-failed', async () => {
    watcher.failure = new Error('Synthetic watcher failure')
    await start()
    await waitForEvents(1)
    expect(journal.events).toStrictEqual([{ kind: 'ws.watch.fail', ws: 'ws-fixture', data: { code: 'watch-failed', error: 'Synthetic watcher failure' } }])
  })

  it('a folder that does not exist fails in the runtime itself and is written', async () => {
    const missing = path.join(folder, 'missing-folder')
    try {
      await start(missing)
      await waitForEvents(1)
      // Parcel's Linux inotify backend can report EBADF when the watched directory is missing.
      expect(journal.events).toStrictEqual([{ kind: 'ws.watch.fail', ws: 'ws-fixture', data: { code: expect.any(String), error: expect.stringMatching(/no such file|bad file descriptor/i) } }])
    } finally {
      await handlers.get(FS_WATCH_STOP)!(window, missing)
    }
  })

  it('a watch that does not fail writes nothing', async () => {
    await start()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(journal.events).toStrictEqual([])
  })
})
