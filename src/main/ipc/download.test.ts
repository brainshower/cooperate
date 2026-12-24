// Download… — a file on another computer saved to this one, range by range, through a temporary file
// Test Plan: remote-works-like-local §4.7.1
//
// The file is read range by range into a temporary file beside the place chosen and renamed there
// once whole; Cancel or a failure leaves no file; the window hears of it only after ~2 s.
// `runDownload` is driven directly for the reading rules (its ranges come from a function), and the
// FILE_DOWNLOAD and FILE_DOWNLOAD_CANCEL channels for the window's side.
//
// Faked: Electron (the save dialog, the Downloads folder, the window), the window registry and the
// runtime (the other computer, answering `file.readRange`). The workspace list
// (`../workspaceManager`) is faked: a workspace only enters it by being opened through the app.
// Files are written to a real temp folder.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { FileHost } from '../runtime/types'
import { makeTestTemp } from '../../test/testTempFolder'

type Handler = (event: unknown, ...args: unknown[]) => unknown
type ReadRangeHost = FileHost['readRange']

const electron = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  downloads: '',
}))
const remote = vi.hoisted(() => ({ runtimes: new Map<string, { file: { readRange: unknown } }>() }))
const workspaces = vi.hoisted(() => new Map<string, { connection: { kind: string, serverName: string } }>())
const showSaveDialog = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<{ canceled: boolean, filePath?: string }>>())

vi.mock(import('electron'), () => ({
  app: { getPath: () => electron.downloads },
  dialog: { showSaveDialog },
  ipcMain: { handle: (channel: string, handler: Handler) => { electron.handlers.set(channel, handler) } },
}) as unknown as typeof import('electron'))
vi.mock(import('../windowRegistry'), () => ({
  windowFromEvent: (event: { window?: unknown }) => event.window,
}) as unknown as typeof import('../windowRegistry'))
vi.mock(import('../workspaceManager'), () => ({
  getWorkspaceInfo: (id: string) => workspaces.get(id) as ReturnType<typeof import('../workspaceManager').getWorkspaceInfo>,
}))
vi.mock(import('../runtime/runtimeManager'), async () => {
  const { parseLocator } = await import('../../shared/runtimeLocator')
  return {
    resolveLocator: (locator: string) => {
      const { runtimeId, path } = parseLocator(locator)
      const runtime = remote.runtimes.get(runtimeId)
      if (!runtime) throw new Error(`runtime ${runtimeId} is not connected`)
      return { runtimeId, path, runtime }
    },
  } as unknown as typeof import('../runtime/runtimeManager')
})

const { DOWNLOAD_CHUNK_BYTES, DOWNLOAD_NOTICE_AFTER_MS, DOWNLOAD_RANGE_MS, registerDownloadHandlers, runDownload } = await import('./download')
const { FILE_DOWNLOAD, FILE_DOWNLOAD_CANCEL } = await import('../../shared/ipc-channels')
const { formatLocator } = await import('../../shared/runtimeLocator')
type ReadRange = import('./download').ReadRange

const REPORT = formatLocator({ runtimeId: 'server-copy', path: '/srv/work/report.pdf' })

let folder: string

beforeAll(() => {
  registerDownloadHandlers()
})

beforeEach(async () => {
  folder = await fs.realpath(makeTestTemp('download-'))
  electron.downloads = path.join(folder, 'Downloads')
  workspaces.set('ws-joined', { connection: { kind: 'server', serverName: 'studio' } })
})

afterEach(async () => {
  vi.useRealTimers()
  remote.runtimes.clear()
  workspaces.clear()
  await fs.rm(folder, { recursive: true, force: true })
})

/** A file on the other computer: answers each range as `file.readRange` does. */
function source(bytes: Buffer, calls: Array<[number, number]> = []): ReadRange {
  return async (offset, length) => {
    calls.push([offset, length])
    return { data: bytes.subarray(offset, offset + length), size: bytes.length }
  }
}

/** A signal the test can wait on, for the moment a range is asked for. */
function signal(): { reached: Promise<void>, reach: () => void } {
  let reach = () => {}
  const reached = new Promise<void>(resolve => { reach = resolve })
  return { reached, reach }
}

const never = () => new Promise<never>(() => { /* the other computer never answers */ })

// Requirement: REQ-041: When the person downloads a file from a server, the file shall be saved with its exact bytes, read in ranges of at most 4 MiB; Cancel or a failure shall leave no partial file; the window shall hear of it only after about 2 s.
describe('T-U-23.4.35 Download… reads ranges into a temporary file and leaves nothing behind but the whole file', () => {
  describe('reading', () => {
    it('saves a file over 4 MiB byte for byte, in ranges of at most 4 MiB, and leaves no temporary file', async () => {
      const bytes = randomBytes(DOWNLOAD_CHUNK_BYTES * 2 + 12_345)
      const calls: Array<[number, number]> = []
      const destination = path.join(folder, 'recording.bin')
      const notify = vi.fn<(state: string, cause?: string) => void>()

      const outcome = await runDownload({ read: source(bytes, calls), destination, signal: new AbortController().signal, notify })

      expect(outcome).toBe('done')
      expect(Buffer.compare(await fs.readFile(destination), bytes)).toBe(0)
      expect(calls).toStrictEqual([[0, DOWNLOAD_CHUNK_BYTES], [DOWNLOAD_CHUNK_BYTES, DOWNLOAD_CHUNK_BYTES], [DOWNLOAD_CHUNK_BYTES * 2, DOWNLOAD_CHUNK_BYTES]])
      await expect(fs.readdir(folder)).resolves.toStrictEqual(['recording.bin'])
      // Done in well under 2 s: nothing was shown, so nothing more is said.
      expect(notify).not.toHaveBeenCalled()
    })

    it('writes to a temporary file beside the destination and renames it only once whole', async () => {
      const bytes = Buffer.from('0123456789')
      const destination = path.join(folder, 'notes.txt')
      const seen: string[][] = []
      const read: ReadRange = async (offset, length) => {
        seen.push(await fs.readdir(folder))
        return { data: bytes.subarray(offset, offset + length), size: bytes.length }
      }

      await runDownload({ read, destination, signal: new AbortController().signal, notify: vi.fn<(state: string, cause?: string) => void>(), chunkBytes: 4 })

      expect(seen).toStrictEqual(Array.from({ length: 3 }, () => [expect.stringMatching(/^\.notes\.txt\.[0-9a-f]{8}\.download$/)]))
      expect(new Set(seen.flat()).size).toBe(1)
      await expect(fs.readFile(destination, 'utf8')).resolves.toBe('0123456789')
    })

    it('saves an empty file', async () => {
      const destination = path.join(folder, 'empty.txt')

      const outcome = await runDownload({ read: source(Buffer.alloc(0)), destination, signal: new AbortController().signal, notify: vi.fn<(state: string, cause?: string) => void>() })

      expect(outcome).toBe('done')
      expect((await fs.stat(destination)).size).toBe(0)
    })

    it('fails rather than saving a short file when the file ends early', async () => {
      const read: ReadRange = async () => ({ data: Buffer.alloc(0), size: 10 })

      await expect(runDownload({ read, destination: path.join(folder, 'short.bin'), signal: new AbortController().signal, notify: vi.fn<(state: string, cause?: string) => void>() })).rejects.toThrow('short-read')
      await expect(fs.readdir(folder)).resolves.toStrictEqual([])
    })
  })

  describe('Cancel', () => {
    it('stops it between ranges, says nothing more, and leaves no file', async () => {
      const bytes = randomBytes(64)
      const controller = new AbortController()
      const notify = vi.fn<(state: string, cause?: string) => void>()
      const calls: Array<[number, number]> = []
      const read: ReadRange = async (offset, length) => {
        calls.push([offset, length])
        if (offset >= 16) controller.abort()
        return { data: bytes.subarray(offset, offset + length), size: bytes.length }
      }

      const outcome = await runDownload({ read, destination: path.join(folder, 'big.bin'), signal: controller.signal, notify, chunkBytes: 16 })

      expect(outcome).toBe('cancelled')
      await expect(fs.readdir(folder)).resolves.toStrictEqual([])
      expect(notify).not.toHaveBeenCalled()
      expect(calls).toStrictEqual([[0, 16], [16, 16]])
    })

    it('stops at once while a range is still on its way', async () => {
      const controller = new AbortController()
      const { reached, reach } = signal()
      const run = runDownload({ read: () => { reach(); return never() }, destination: path.join(folder, 'slow.bin'), signal: controller.signal, notify: vi.fn<(state: string, cause?: string) => void>() })
      await reached

      controller.abort()

      await expect(run).resolves.toBe('cancelled')
      await expect(fs.readdir(folder)).resolves.toStrictEqual([])
    })
  })

  describe('failures', () => {
    it('a failure part-way says so, blaming the file\'s computer, and leaves no file', async () => {
      const bytes = randomBytes(64)
      const notify = vi.fn<(state: string, cause?: string) => void>()
      const read: ReadRange = async (offset, length) => {
        if (offset >= 32) throw new Error('connection closed')
        return { data: bytes.subarray(offset, offset + length), size: bytes.length }
      }

      await expect(runDownload({ read, destination: path.join(folder, 'part.bin'), signal: new AbortController().signal, notify, chunkBytes: 16 })).rejects.toThrow('connection closed')
      await expect(fs.readdir(folder)).resolves.toStrictEqual([])
      expect(notify).toHaveBeenCalledExactlyOnceWith('failed', 'source')
    })

    it('a range not answered in time counts as the computer not answering (AC6)', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const notify = vi.fn<(state: string, cause?: string) => void>()
      const { reached, reach } = signal()
      const run = runDownload({ read: () => { reach(); return never() }, destination: path.join(folder, 'stalled.bin'), signal: new AbortController().signal, notify })
      // eslint-disable-next-line vitest/valid-expect -- attached before the timers run, so the rejection is never unhandled
      const failed = expect(run).rejects.toThrow('not-answering')
      await reached

      await vi.advanceTimersByTimeAsync(DOWNLOAD_RANGE_MS)

      await failed
      expect(notify.mock.calls).toStrictEqual([['progress'], ['failed', 'source']])
      await expect(fs.readdir(folder)).resolves.toStrictEqual([])
    })

    it('a place this computer cannot write to fails as this computer\'s, before anything is read', async () => {
      const notify = vi.fn<(state: string, cause?: string) => void>()
      const calls: Array<[number, number]> = []

      await expect(runDownload({ read: source(Buffer.from('x'), calls), destination: path.join(folder, 'missing-folder', 'x.txt'), signal: new AbortController().signal, notify }))
        .rejects.toThrow(/ENOENT/)
      expect(notify).toHaveBeenCalledExactlyOnceWith('failed', 'here')
      expect(calls).toStrictEqual([])
    })
  })

  it('shows "Downloading" only once it has taken ~2 s, then "done" (AC3)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const bytes = randomBytes(32)
    const notify = vi.fn<(state: string, cause?: string) => void>()
    const { reached, reach } = signal()
    let release = () => {}
    const read: ReadRange = async (offset, length) => {
      if (offset === 16) {
        reach()
        await new Promise<void>(resolve => { release = resolve })
      }
      return { data: bytes.subarray(offset, offset + length), size: bytes.length }
    }
    const run = runDownload({ read, destination: path.join(folder, 'timed.bin'), signal: new AbortController().signal, notify, chunkBytes: 16 })
    await reached

    await vi.advanceTimersByTimeAsync(DOWNLOAD_NOTICE_AFTER_MS - 1)
    expect(notify).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(notify).toHaveBeenCalledExactlyOnceWith('progress')
    release()

    await expect(run).resolves.toBe('done')
    expect(notify.mock.calls).toStrictEqual([['progress'], ['done']])
  })

  describe('from a window', () => {
    const owner = () => {
      const sent: unknown[] = []
      const window = { id: 7, isDestroyed: () => false, webContents: { send: (_channel: string, state: unknown) => sent.push(state) } }
      return { sent, window, event: { window } }
    }
    const download = (event: object, locator: unknown, workspaceId?: unknown) => electron.handlers.get(FILE_DOWNLOAD)!(event, locator, workspaceId) as Promise<unknown>
    const cancel = (id: unknown) => electron.handlers.get(FILE_DOWNLOAD_CANCEL)!({}, id)

    it('a file of this computer has nothing to download: no dialog opens (AC7)', async () => {
      const result = await download(owner().event, path.join(folder, 'notes.txt'), 'ws-local')

      expect(result).toStrictEqual({ ok: false, reason: 'local' })
      expect(showSaveDialog).not.toHaveBeenCalled()
    })

    it('opens the save dialog in Downloads with the file\'s name; Cancel there reads and saves nothing', async () => {
      showSaveDialog.mockResolvedValue({ canceled: true, filePath: path.join(folder, 'report.pdf') })
      const readRange = vi.fn<ReadRangeHost>()
      remote.runtimes.set('server-copy', { file: { readRange } })
      const { window, event } = owner()

      const result = await download(event, REPORT, 'ws-joined')

      expect(result).toStrictEqual({ ok: false, reason: 'canceled' })
      expect(showSaveDialog).toHaveBeenCalledExactlyOnceWith(window, { title: expect.any(String), defaultPath: path.join(electron.downloads, 'report.pdf') })
      expect(readRange).not.toHaveBeenCalled()
      await expect(fs.readdir(folder)).resolves.toStrictEqual([])
    })

    it('reads the file through its own computer\'s runtime into the place chosen, with the asking window\'s scope', async () => {
      const bytes = randomBytes(100)
      const destination = path.join(folder, 'report.pdf')
      showSaveDialog.mockResolvedValue({ canceled: false, filePath: destination })
      const readRange = vi.fn<ReadRangeHost>(async (_file, offset, length) => ({ data: bytes.subarray(offset, offset + length), size: bytes.length }))
      remote.runtimes.set('server-copy', { file: { readRange } })
      const { sent, event } = owner()

      const result = await download(event, REPORT, 'ws-joined')

      expect(result).toStrictEqual({ ok: true, path: destination })
      expect(Buffer.compare(await fs.readFile(destination), bytes)).toBe(0)
      expect(readRange).toHaveBeenCalledExactlyOnceWith('/srv/work/report.pdf', 0, DOWNLOAD_CHUNK_BYTES, { scopeId: 'ws-joined', ownerWindowId: 7 })
      // Quick: the window was told nothing.
      expect(sent).toStrictEqual([])
    })

    it('a failure tells the asking window, naming the server', async () => {
      showSaveDialog.mockResolvedValue({ canceled: false, filePath: path.join(folder, 'report.pdf') })
      remote.runtimes.set('server-copy', { file: { readRange: async () => { throw new Error('closed') } } })
      const { sent, event } = owner()

      const result = await download(event, REPORT, 'ws-joined')

      expect(result).toStrictEqual({ ok: false, reason: 'failed' })
      expect(sent).toStrictEqual([{ id: expect.any(String), phase: 'failed', file: 'report.pdf', server: 'studio', cause: 'source' }])
      await expect(fs.readdir(folder)).resolves.toStrictEqual([])
    })

    it('a file whose computer is not connected fails, telling the window it was that computer', async () => {
      showSaveDialog.mockResolvedValue({ canceled: false, filePath: path.join(folder, 'report.pdf') })
      const { sent, event } = owner()

      const result = await download(event, REPORT, 'ws-joined')

      expect(result).toStrictEqual({ ok: false, reason: 'failed' })
      expect(sent).toStrictEqual([{ id: expect.any(String), phase: 'failed', file: 'report.pdf', server: 'studio', cause: 'source' }])
    })

    it('Cancel from the window\'s notice stops the download it names and leaves no file (AC4)', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      showSaveDialog.mockResolvedValue({ canceled: false, filePath: path.join(folder, 'report.pdf') })
      const { reached, reach } = signal()
      remote.runtimes.set('server-copy', { file: { readRange: () => { reach(); return never() } } })
      const { sent, event } = owner()
      const result = download(event, REPORT, 'ws-joined')
      await reached
      await vi.advanceTimersByTimeAsync(DOWNLOAD_NOTICE_AFTER_MS)
      expect(sent).toStrictEqual([{ id: expect.any(String), phase: 'progress', file: 'report.pdf', server: 'studio' }])

      cancel((sent[0] as { id: string }).id)

      await expect(result).resolves.toStrictEqual({ ok: false, reason: 'canceled' })
      await expect(fs.readdir(folder)).resolves.toStrictEqual([])
      expect(sent).toHaveLength(1)
    })
  })
})
