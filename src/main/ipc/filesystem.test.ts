import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, afterEach, describe, expect, test, vi, it } from 'vitest'
import { makeTestTemp } from '../../test/testTempFolder'

// Capture the handlers registered via ipcMain.handle so we can invoke them
// directly without a live Electron main process.
const handlers = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      handlers.set(channel, fn)
    },
  },
}))

vi.mock('../windowRegistry', () => ({
  // Tests that need a window attach it as `__win` on the event; the import
  // tests pass a bare event and keep the original "no window" behavior.
  windowFromEvent: (event: { __win?: unknown }) => event?.__win,
  sendToWindow: vi.fn(),
}))

const { registerHandlers } = await import('./filesystem')
const { addAllowedRoot, removeAllowedRoot } = await import('./pathValidation')
const { FS_IMPORT_ENTRIES, FS_WATCH_START, FS_WATCH_STOP, FS_HOME_DIRECTORY, FS_PROBE, FS_READ_FILE, FS_READ_BINARY, FS_STAT, FS_READ_DIR, FS_DELETE } = await import('../../shared/ipc-channels')
const { registerTestDaemonRuntime } = await import('../runtime/testHarness')

registerHandlers()
const testRuntime = registerTestDaemonRuntime()
const importEntries = handlers.get(FS_IMPORT_ENTRIES)!
const watchStartHandler = handlers.get(FS_WATCH_START)!
const watchStopHandler = handlers.get(FS_WATCH_STOP)!
const fakeEvent = { sender: {} } as unknown

// A throwaway event arg + helper to call the handler ergonomically.
function callImport(sources: string[], destDir: string, mode: 'copy' | 'move') {
  // 'local' is the workspaceId the renderer would pass; roots here are
  // registered under that scope.
  return importEntries(fakeEvent, sources, destDir, mode, 'local') as Promise<{ created: string[]; failed: number }>
}

describe('FS_IMPORT_ENTRIES', () => {
  let root: string // workspace destination (an allowed root: lives under tmpdir)
  let extern: string // "external" source location

  beforeEach(async () => {
    // realpath so the registered allowed root matches validatePathStrict's
    // symlink-resolved comparison (e.g. /tmp → /private/tmp on macOS).
    root = await fs.realpath(makeTestTemp('import-dest-'))
    extern = await fs.realpath(makeTestTemp('import-src-'))
    addAllowedRoot(root, 'local') // destination must be inside a workspace root; source need not be
  })

  afterEach(async () => {
    removeAllowedRoot(root, 'local')
    await fs.rm(root, { recursive: true, force: true })
    await fs.rm(extern, { recursive: true, force: true })
  })

  it('copy leaves the original in place and creates a copy in the destination', async () => {
    const src = path.join(extern, 'note.txt')
    await fs.writeFile(src, 'hello', 'utf8')

    const result = await callImport([src], root, 'copy')

    expect(result.failed).toBe(0)
    expect(result.created).toStrictEqual([path.join(root, 'note.txt')])
    await expect(fs.readFile(path.join(root, 'note.txt'), 'utf8')).resolves.toBe('hello')
    // Original untouched.
    await expect(fs.readFile(src, 'utf8')).resolves.toBe('hello')
  })

  it('move relocates the entry and removes the original', async () => {
    const src = path.join(extern, 'data.bin')
    await fs.writeFile(src, 'x', 'utf8')

    const result = await callImport([src], root, 'move')

    expect(result.failed).toBe(0)
    await expect(fs.readFile(path.join(root, 'data.bin'), 'utf8')).resolves.toBe('x')
    await expect(fs.lstat(src)).rejects.toThrow() // gone
  })

  it('copies a directory recursively', async () => {
    const dir = path.join(extern, 'folder')
    await fs.mkdir(path.join(dir, 'sub'), { recursive: true })
    await fs.writeFile(path.join(dir, 'sub', 'a.txt'), 'a', 'utf8')

    const result = await callImport([dir], root, 'copy')

    expect(result.failed).toBe(0)
    await expect(fs.readFile(path.join(root, 'folder', 'sub', 'a.txt'), 'utf8')).resolves.toBe('a')
  })

  it('renames on name collision instead of overwriting', async () => {
    await fs.writeFile(path.join(root, 'dup.txt'), 'existing', 'utf8')
    const src = path.join(extern, 'dup.txt')
    await fs.writeFile(src, 'incoming', 'utf8')

    const result = await callImport([src], root, 'copy')

    expect(result.failed).toBe(0)
    // Existing file preserved; the import landed under a non-colliding name.
    await expect(fs.readFile(path.join(root, 'dup.txt'), 'utf8')).resolves.toBe('existing')
    expect(result.created).toHaveLength(1)
    expect(result.created[0]).not.toBe(path.join(root, 'dup.txt'))
    await expect(fs.readFile(result.created[0], 'utf8')).resolves.toBe('incoming')
  })

  it('refuses to import a folder into itself', async () => {
    // destDir is inside the source folder → must be rejected.
    const inner = path.join(root, 'child')
    await fs.mkdir(inner)

    const result = await callImport([root], inner, 'copy')

    expect(result.created).toHaveLength(0)
    expect(result.failed).toBe(1)
  })
})

describe('in-process fs subscriptions', () => {
  let root: string

  beforeEach(async () => {
    root = await fs.realpath(makeTestTemp('fswatch-'))
    addAllowedRoot(root, 'local')
  })

  afterEach(async () => {
    await watchStopHandler({ __win: { id: 1 } }, root)
    removeAllowedRoot(root, 'local')
    await fs.rm(root, { recursive: true, force: true })
  })

  const startWatch = () => watchStartHandler({ __win: { id: 1 } }, root, 'local')

  // Wait until `got()` reaches `count` (or time out). chokidar drops events that
  // fire before its initial scan finishes, so `poke` re-applies the change each
  // iteration until it's observed (same pattern as fsWatch.test.ts).
  const waitFor = async (
    got: () => number,
    count: number,
    poke: () => Promise<void>,
    ms = 5000,
  ): Promise<void> => {
    const deadline = Date.now() + ms
    while (got() < count && Date.now() < deadline) {
      await poke()
      await new Promise((r) => setTimeout(r, 50))
    }
  }

  // Two independent in-proc subscribers under the same root share ONE pooled OS
  // watcher (covering-root reuse) yet each receives every event — no key
  // collision drops one. Registering both before the renderer watch also
  // exercises the active in-proc path: the first subscribe opens the watcher
  // itself, the renderer watchStart then reuses it.
  it('two subscribers under one watch root both receive events', async () => {
    const aEvents: string[] = []
    const bEvents: string[] = []

    const unsubA = testRuntime.file.watch(root, (fp) => aEvents.push(fp), { scopeId: 'local' })
    const unsubB = testRuntime.file.watch(root, (fp) => bEvents.push(fp), { scopeId: 'local' })

    startWatch()

    const file = path.join(root, 'touched.txt')
    let rev = 0
    await waitFor(
      () => Math.min(aEvents.length, bEvents.length),
      1,
      () => fs.writeFile(file, `hi${++rev}`, 'utf8'),
    )

    expect(aEvents).toContain(file)
    expect(bEvents).toContain(file)

    unsubA()
    unsubB()
  }, 20_000)

  // In-proc subscriptions are ACTIVE: each opens its own watcher when no
  // covering one exists (matching the daemon's runtime.file.watch), so a fresh
  // subscriber receives events even with no renderer watch and after a prior one
  // was torn down. Unsubscribed listeners receive nothing — clean teardown.
  it('a fresh in-proc subscriber watches actively after a prior teardown', async () => {
    const earlyEvents: string[] = []
    const unsubA = testRuntime.file.watch(root, (fp) => earlyEvents.push(fp), { scopeId: 'local' })
    startWatch()
    unsubA()
    await watchStopHandler({ __win: { id: 1 } }, root)
    const earlyCountAtTeardown = earlyEvents.length

    // A brand-new subscriber opens its own watcher and DOES receive events.
    const lateEvents: string[] = []
    const unsubLate = testRuntime.file.watch(root, (fp) => lateEvents.push(fp), { scopeId: 'local' })

    const file = path.join(root, 'after.txt')
    let rev = 0
    // A fresh watcher armed right after the prior one was torn down can be slow
    // to start delivering on Windows CI, so give the poke loop extra headroom.
    await waitFor(() => lateEvents.length, 1, () => fs.writeFile(file, `x${++rev}`, 'utf8'), 15_000)

    expect(lateEvents).toContain(file)
    // The unsubscribed listener got nothing more after it left.
    expect(earlyEvents).toHaveLength(earlyCountAtTeardown)
    unsubLate()
  }, 20_000)
})

test('activity paths use the local home even when the workspace is elsewhere', async () => {
  await expect(handlers.get(FS_HOME_DIRECTORY)!(fakeEvent, '/Volumes/work')).resolves.toBe(os.homedir())
  await expect(testRuntime.file.homeDirectory?.()).resolves.toBe(os.homedir())
})

describe('FS_PROBE', () => {
  const scope = 'probe-scope'
  let root: string

  beforeEach(async () => {
    root = await fs.realpath(makeTestTemp('probe-'))
    addAllowedRoot(root, scope)
  })

  afterEach(async () => {
    removeAllowedRoot(root, scope)
    await fs.rm(root, { recursive: true, force: true })
  })

  it('returns ok, missing, and denied as values', async () => {
    const probe = handlers.get(FS_PROBE)!
    const file = path.join(root, 'present.txt')
    await fs.writeFile(file, 'present')

    await expect(probe(fakeEvent, file, scope)).resolves.toStrictEqual({ status: 'ok', isFile: true, isDirectory: false })
    await expect(probe(fakeEvent, path.join(root, 'missing.txt'), scope)).resolves.toStrictEqual({ status: 'missing' })
    await expect(probe(fakeEvent, import.meta.filename, scope)).resolves.toStrictEqual({ status: 'denied' })
  })

  it('still rejects unexpected stat failures', async () => {
    const failure = new Error('unexpected probe failure')
    const stat = vi.spyOn(testRuntime.file, 'stat').mockRejectedValueOnce(failure)
    await expect(handlers.get(FS_PROBE)!(fakeEvent, path.join(root, 'file.txt'), scope)).rejects.toThrow(failure.message)
    stat.mockRestore()
  })
})

describe('file-system rejections carry their message ref', () => {
  const scope = 'tag-scope'
  let root: string

  beforeEach(async () => {
    root = await fs.realpath(makeTestTemp('fs-tag-'))
    addAllowedRoot(root, scope)
  })

  afterEach(async () => {
    removeAllowedRoot(root, scope)
    await fs.rm(root, { recursive: true, force: true })
  })

  it('a refused path leaves tagged; the screen, the main log and the renderer log read the same English', async () => {
    const { shownText, taggedRef, untaggedText, untaggedError } = await import('../../shared/i18n/messageError')
    const { ACCESS_DENIED } = await import('../runtime/runtimeErrors')
    const { default: log } = await import('../logger')
    const outside = import.meta.filename
    const english = `Access denied: path "${outside}" is outside allowed directories`
    const logged: string[] = []
    const spy = vi.spyOn(log, 'error').mockImplementation((...args: unknown[]) => { logged.push(String((args[1] as Error).message)) })
    try {
      for (const channel of [FS_READ_FILE, FS_READ_BINARY, FS_STAT, FS_READ_DIR, FS_DELETE]) {
        logged.length = 0
        const thrown = await (handlers.get(channel)!(fakeEvent, outside, scope) as Promise<unknown>).then(() => undefined, (error: Error) => error)
        expect(thrown, channel).toBeInstanceOf(Error)
        // The code and the ref are carried…
        expect((thrown as Error & { code?: string }).code, channel).toBe(ACCESS_DENIED)
        expect(taggedRef(thrown!.message), channel).toStrictEqual({ key: 'workspace:files.errors.outside', params: { path: outside } })
        // …the main log was written before the tag was added…
        expect(logged, channel).toStrictEqual([english])
        // …and what a window receives shows, and logs, as the English it always was.
        const wire = new Error(`Error invoking remote method '${channel}': Error: ${thrown!.message}`)
        expect(wire.message, channel).not.toBe(`Error invoking remote method '${channel}': Error: ${english}`)
        expect(shownText(wire.message), channel).toBe(`Error invoking remote method '${channel}': Error: ${english}`)
        expect(untaggedText(wire.message), channel).toBe(`Error invoking remote method '${channel}': Error: ${english}`)
        const plain = untaggedError(wire) as Error
        expect(plain.message, channel).toBe(`Error invoking remote method '${channel}': Error: ${english}`)
        expect(plain.stack, channel).not.toContain('⟪msg:')
      }
      const failed = await (importEntries(fakeEvent, [outside], path.dirname(outside), 'copy', scope) as Promise<unknown>).then(() => undefined, (error: Error) => error)
      expect(taggedRef(failed!.message)?.key).toMatch(/^workspace:files\.errors\./)
    } finally { spy.mockRestore() }
  })

  it('reads a file up to a size, and not one larger than that', async () => {
    const file = path.join(root, 'a.bin')
    await fs.writeFile(file, 'four')
    const read = (max?: number) => handlers.get(FS_READ_BINARY)!(fakeEvent, file, scope, max) as Promise<Buffer | null>
    expect(String(await read(4))).toBe('four')
    expect(String(await read())).toBe('four')
    await expect(read(3)).resolves.toBeNull()
  })

  it('reads present files and returns missing files without an IPC error', async () => {
    const { unwrapFileRead, isMissingFileRead } = await import('../../shared/fileReadResult')
    const { default: log } = await import('../logger')
    const errorLog = vi.spyOn(log, 'error')
    const present = path.join(root, 'present.md')
    const missing = path.join(root, 'missing.md')
    await fs.writeFile(present, 'content')
    const read = handlers.get(FS_READ_FILE)!
    expect(unwrapFileRead(await read(fakeEvent, present, scope) as { status: 'ok'; content: string })).toBe('content')
    const result = await read(fakeEvent, missing, scope)
    expect(result).toStrictEqual({ status: 'missing' })
    let thrown: unknown
    try { unwrapFileRead(result as { status: 'missing' }) } catch (error) { thrown = error }
    expect(isMissingFileRead(thrown)).toBe(true)
    expect(errorLog).not.toHaveBeenCalled()
    errorLog.mockRestore()
  })

  it('editor reads reject binary and oversized files across the runtime boundary', async () => {
    const { EDITOR_MAX_BYTES } = await import('../../runtime/capabilities/file')
    const file = path.join(root, 'video.mp4')
    const read = handlers.get(FS_READ_FILE)!
    await fs.writeFile(file, Buffer.from([0, 0, 0, 24, 102, 116, 121, 112]))
    await expect(read(fakeEvent, file, scope, true)).resolves.toStrictEqual({ status: 'binary' })
    await fs.writeFile(file, Buffer.alloc(EDITOR_MAX_BYTES + 1, 97))
    await expect(read(fakeEvent, file, scope, true)).resolves.toStrictEqual({ status: 'too-large' })
  })

  it('each of the eight access-denied messages shows as its English, and a third-party failure crosses unchanged', async () => {
    const { shownText, untaggedText } = await import('../../shared/i18n/messageError')
    const { AccessDeniedError } = await import('../runtime/runtimeErrors')
    const { errorMessage } = await import('../../renderer/lib/errorMessage')
    const cases: Array<[ConstructorParameters<typeof AccessDeniedError>[0], string]> = [
      [{ key: 'workspace:files.errors.outside', params: { path: '/x/a' } }, 'Access denied: path "/x/a" is outside allowed directories'],
      [{ key: 'workspace:files.errors.symlink', params: { path: '/x/a' } }, 'Access denied: "/x/a" is a symbolic link'],
      [{ key: 'workspace:files.errors.invalidPath' }, 'Access denied: invalid path'],
      [{ key: 'workspace:files.errors.invalidEntryName', params: { name: '..' } }, 'Access denied: invalid entry name ".."'],
      [{ key: 'workspace:files.errors.unresolved', params: { path: '/x/a', detail: 'loop' } }, 'Access denied: cannot resolve real path for "/x/a": loop'],
      [{ key: 'workspace:files.errors.parentUnresolved', params: { path: '/x', detail: 'loop' } }, 'Access denied: cannot resolve real path for parent "/x": loop'],
      [{ key: 'workspace:files.errors.resolvedOutside', params: { path: '/y/a' } }, 'Access denied: resolved path "/y/a" is outside allowed directories'],
      [{ key: 'workspace:files.errors.resolvedParentOutside', params: { path: '/y' } }, 'Access denied: resolved parent "/y" is outside allowed directories'],
    ]
    for (const [ref, english] of cases) {
      const error = new AccessDeniedError(ref)
      expect(error.message, ref.key).toBe(english)
      const stat = vi.spyOn(testRuntime.file, 'stat').mockRejectedValueOnce(error)
      const thrown = await (handlers.get(FS_STAT)!(fakeEvent, path.join(root, 'a'), scope) as Promise<unknown>).then(() => undefined, (failure: Error) => failure)
      stat.mockRestore()
      const wire = `Error invoking remote method '${FS_STAT}': Error: ${thrown!.message}`
      expect(wire, ref.key).toContain('⟪msg:')
      expect(shownText(wire), ref.key).toBe(`Error invoking remote method '${FS_STAT}': Error: ${english}`)
      expect(untaggedText(wire), ref.key).toBe(`Error invoking remote method '${FS_STAT}': Error: ${english}`)
      expect(errorMessage(new Error(wire)), ref.key).toBe(english)
      // The same message on a channel that was not tagged, as before this change.
      expect(errorMessage(new Error(`Error invoking remote method '${FS_STAT}': Error: ${english}`)), ref.key).toBe(english)
    }
    const stat = vi.spyOn(testRuntime.file, 'stat').mockRejectedValueOnce(new Error('EIO: i/o error'))
    await expect(handlers.get(FS_STAT)!(fakeEvent, path.join(root, 'a'), scope)).rejects.toThrow(/^EIO: i\/o error$/)
    stat.mockRestore()
  })
})
