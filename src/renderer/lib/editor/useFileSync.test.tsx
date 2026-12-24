// =============================================================================
// Integration tests for useFileSync — the buffer↔disk state machine.
//
// No @testing-library/react in the project, so the hook is driven through a tiny
// harness component rendered with createRoot + act (the pattern the shell tests
// use). The Monaco model is a minimal stub (getValue/setValue/isDisposed); the
// filesystem (window.electronAPI), the root watcher (watchFsRoot), and the panel
// store (useAppStore) are mocked so each scenario is deterministic.
// =============================================================================

import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'

import type { AgentFilesChangedEvent } from '../../../shared/types'
import { UPDATING_NOTICE_DELAY_MS, useFileSync, type FileSync, type UseFileSyncParams } from './useFileSync'
import EditorUpdatingStrip from '../../panels/EditorUpdatingStrip'
import EditorConflictBanner from '../../panels/EditorConflictBanner'
import { BRAND } from '../../../shared/brand'
import { DISK_CHECK_MS } from './diskCheck'
import { __resetModelCacheForTest, getBaseline, getDiskStamp, rememberBaseline, rememberDiskStamp } from './modelCache'

// --- shared mock state (hoisted so the vi.mock factories can see it) ----------

const h = vi.hoisted(() => ({
  agentListeners: new Set<(event: AgentFilesChangedEvent) => void>(),
  listeners: new Set<(e: { type: string; path: string }) => void>(),
  watchListener: null as ((e: { type: string; path: string }) => void) | null,
  watchedPath: null as string | null,
  store: {
    setPanelDirty: vi.fn(),
    updatePanelTitle: vi.fn(),
    updatePanelFilePath: vi.fn(),
    setPanelUnsavedContent: vi.fn(),
    workspaces: [] as unknown[],
  },
}))

vi.mock('../fs/fsWatchManager', () => ({
  watchFsRoot: (root: string, listener: (e: { type: string; path: string }) => void) => {
    h.watchedPath = root
    h.watchListener = listener
    h.listeners.add(listener)
    return () => {
      h.listeners.delete(listener)
      h.watchListener = null
    }
  },
}))

vi.mock('../../stores/appStore', () => ({
  useAppStore: Object.assign(() => undefined, { getState: () => h.store }),
}))

// The disk baseline lives in the model cache so it survives a panel reopen; back
// the mock with a real map so noteLoaded/save/resync round-trip through it.
vi.mock('./modelCache', async (actual) => ({
  ...await actual<typeof import('./modelCache')>(),
  isLoadFailed: () => false,
}))

// --- harness ------------------------------------------------------------------

let latest: FileSync | null = null
function Harness(props: UseFileSyncParams) {
  latest = useFileSync(props)
  return null
}

let host: HTMLDivElement
let root: Root

interface FakeModel {
  getValue: () => string
  setValue: (v: string) => void
  getVersionId: () => number
  isDisposed: () => boolean
}

function makeModel(initial: string): FakeModel {
  let value = initial
  let version = 1
  return {
    getValue: () => value,
    setValue: (v: string) => { value = v; version++ },
    getVersionId: () => version,
    isDisposed: () => false,
  }
}

const FILE = '/proj/test.txt'

function electronApi() {
  return (window as unknown as { electronAPI: Record<string, ReturnType<typeof vi.fn>> }).electronAPI
}

function mount(model: FakeModel, overrides: Partial<UseFileSyncParams> = {}) {
  const params: UseFileSyncParams = {
    workspaceId: 'w1',
    panelId: 'p1',
    filePath: FILE,
    rootPath: '/proj',
    diffMode: undefined,
    getModel: () => model as unknown as NonNullable<ReturnType<UseFileSyncParams['getModel']>>,
    ...overrides,
  }
  act(() => {
    root.render(<Harness {...params} />)
  })
}

// Flush pending microtasks + a macrotask turn (covers fsRead .then chains and
// the 150ms delete-verify timer when given enough time).
async function settle(ms = 0) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })
}

beforeEach(() => {
  h.agentListeners.clear()
  h.listeners.clear()
  h.watchListener = null
  h.watchedPath = null
  __resetModelCacheForTest()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    onAgentFilesChanged: (listener: (event: AgentFilesChangedEvent) => void) => {
      h.agentListeners.add(listener)
      return () => { h.agentListeners.delete(listener) }
    },
    fsReadFile: vi.fn(),
    fsWriteFile: vi.fn().mockResolvedValue(undefined),
    saveFileDialog: vi.fn(),
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  latest = null
})

describe('useFileSync — save guard', () => {
  it('writes the buffer when disk has not diverged from the baseline', async () => {
    const model = makeModel('hello')
    mount(model)
    act(() => { latest!.noteLoaded('hello') })
    model.setValue('hello world')
    act(() => { latest!.noteUserEdit() })
    electronApi().fsReadFile.mockResolvedValue('hello') // disk == baseline

    let ok = false
    await act(async () => { ok = await latest!.save() })

    expect(ok).toBe(true)
    expect(electronApi().fsWriteFile).toHaveBeenCalledWith(FILE, 'hello world', 'w1', 'p1')
    expect(latest!.conflict).toBeNull()
    expect(latest!.isDirtyRef.current).toBe(false)
  })

  it('refuses to overwrite when disk diverged, raising a changed conflict', async () => {
    const model = makeModel('mine')
    mount(model)
    act(() => { latest!.noteLoaded('base') })
    act(() => { latest!.noteUserEdit() })
    electronApi().fsReadFile.mockResolvedValue('theirs') // changed underneath us

    let ok = true
    await act(async () => { ok = await latest!.save() })

    expect(ok).toBe(false)
    expect(electronApi().fsWriteFile).not.toHaveBeenCalled()
    expect(latest!.conflict).toStrictEqual({ kind: 'changed', diskContent: 'theirs' })
  })
})

describe('useFileSync — external changes', () => {
  it('raises a changed conflict when the file changes under a dirty buffer', async () => {
    const model = makeModel('mine')
    mount(model)
    act(() => { latest!.noteLoaded('base') })
    act(() => { latest!.noteUserEdit() })
    electronApi().fsReadFile.mockResolvedValue('theirs')

    act(() => { h.watchListener!({ type: 'update', path: FILE }) })
    await settle()

    expect(latest!.conflict).toStrictEqual({ kind: 'changed', diskContent: 'theirs' })
    expect(model.getValue()).toBe('mine') // buffer untouched
  })

  it('silently reloads a clean buffer from disk', async () => {
    const model = makeModel('base')
    mount(model)
    act(() => { latest!.noteLoaded('base') })
    electronApi().fsReadFile.mockResolvedValue('fresh from disk')

    act(() => { h.watchListener!({ type: 'update', path: FILE }) })
    await settle()

    expect(model.getValue()).toBe('fresh from disk')
    expect(latest!.conflict).toBeNull()
  })

  it('raises a deleted conflict and marks dirty when the file is removed', async () => {
    const model = makeModel('content')
    mount(model)
    act(() => { latest!.noteLoaded('content') })
    electronApi().fsReadFile.mockRejectedValue(new Error('ENOENT'))

    act(() => { h.watchListener!({ type: 'delete', path: FILE }) })
    await settle(200) // delete is verified after a 150ms guard

    expect(latest!.conflict).toStrictEqual({ kind: 'deleted' })
    expect(latest!.isDirtyRef.current).toBe(true)
    expect(h.store.setPanelDirty).toHaveBeenCalledWith('w1', 'p1', true)
  })

  it('treats a delete+recreate (atomic write) as a normal change, not a deletion', async () => {
    const model = makeModel('base')
    mount(model)
    act(() => { latest!.noteLoaded('base') })
    // The verify-read a tick later succeeds → it was an atomic replace.
    electronApi().fsReadFile.mockResolvedValue('rewritten')

    act(() => { h.watchListener!({ type: 'delete', path: FILE }) })
    await settle(200)

    expect(latest!.conflict).toBeNull()
    expect(model.getValue()).toBe('rewritten') // clean buffer reloaded
  })
})

describe('useFileSync — resolutions', () => {
  it('reload takes the disk version and clears the conflict', async () => {
    const model = makeModel('mine')
    mount(model)
    act(() => { latest!.noteLoaded('base') })
    act(() => { latest!.noteUserEdit() })
    electronApi().fsReadFile.mockResolvedValue('theirs')
    act(() => { h.watchListener!({ type: 'update', path: FILE }) })
    await settle()

    act(() => { latest!.reload() })

    expect(model.getValue()).toBe('theirs')
    expect(latest!.conflict).toBeNull()
    expect(latest!.isDirtyRef.current).toBe(false)
  })

  it('keepBoth merges non-overlapping edits and keeps both', async () => {
    const base = 'Hallo test. AAAAA'
    const mine = 'Hallo test. AAAAAaaaaaaa'
    const theirs = 'Hallo test. AAAAA\n\nThe Quiet Machine'
    const model = makeModel(mine)
    mount(model)
    act(() => { latest!.noteLoaded(base) })
    act(() => { latest!.noteUserEdit() })
    electronApi().fsReadFile.mockResolvedValue(theirs)
    act(() => { h.watchListener!({ type: 'update', path: FILE }) })
    await settle()
    expect(latest!.conflict).toStrictEqual({ kind: 'changed', diskContent: theirs })

    act(() => { latest!.keepBoth() })

    expect(model.getValue()).toBe('Hallo test. AAAAAaaaaaaa\n\nThe Quiet Machine')
    expect(latest!.conflict).toBeNull()
  })

  it('keepMine adopts disk as baseline so the next save force-writes the buffer', async () => {
    const model = makeModel('mine')
    mount(model)
    act(() => { latest!.noteLoaded('base') })
    act(() => { latest!.noteUserEdit() })
    electronApi().fsReadFile.mockResolvedValue('theirs')
    act(() => { h.watchListener!({ type: 'update', path: FILE }) })
    await settle()

    act(() => { latest!.keepMine() })
    expect(latest!.conflict).toBeNull()

    // Disk still holds 'theirs' (now the baseline) → save no longer blocks.
    electronApi().fsReadFile.mockResolvedValue('theirs')
    let ok = false
    await act(async () => { ok = await latest!.save() })

    expect(ok).toBe(true)
    expect(electronApi().fsWriteFile).toHaveBeenCalledWith(FILE, 'mine', 'w1', 'p1')
  })

  it('saveToRestore writes a deleted file back to disk', async () => {
    const model = makeModel('rescued content')
    mount(model)
    act(() => { latest!.noteLoaded('rescued content') })
    electronApi().fsReadFile.mockRejectedValue(new Error('ENOENT'))
    act(() => { h.watchListener!({ type: 'delete', path: FILE }) })
    await settle(200)
    expect(latest!.conflict).toStrictEqual({ kind: 'deleted' })

    // The save re-read also fails (still gone) → guard falls through and writes.
    await act(async () => { await latest!.saveToRestore() })

    expect(electronApi().fsWriteFile).toHaveBeenCalledWith(FILE, 'rescued content', 'w1')
    expect(latest!.conflict).toBeNull()
  })
})

describe('useFileSync — unified root watcher', () => {
  it('subscribes to the workspace ROOT, not the file path (one shared watcher)', () => {
    mount(makeModel('x'))
    // The editor rides the single refcounted root watcher (shared with the file
    // tree). The pool's parcel `ignore` is what lets hidden-file events through
    // while pruning hidden dirs — see fileWatcher tests.
    expect(h.watchedPath).toBe('/proj')
  })

  it('reloads a clean dotfile buffer when its watch event fires', async () => {
    const DOT = '/proj/.gitignore'
    const model = makeModel('old')
    mount(model, { filePath: DOT })
    act(() => { latest!.noteLoaded('old') })
    electronApi().fsReadFile.mockResolvedValue('new from disk')

    act(() => { h.watchListener!({ type: 'update', path: DOT }) })
    await settle()

    expect(model.getValue()).toBe('new from disk')
    expect(latest!.conflict).toBeNull()
  })
})

describe('useFileSync — resyncFromDisk (reopen reconcile)', () => {
  it('catches up a clean, stale buffer to the on-disk version', async () => {
    const model = makeModel('old disk')
    mount(model)
    act(() => { latest!.noteLoaded('old disk') }) // clean: buffer === baseline
    electronApi().fsReadFile.mockResolvedValue('new disk') // changed while closed

    await act(async () => { await latest!.resyncFromDisk() })

    expect(model.getValue()).toBe('new disk')
    expect(latest!.conflict).toBeNull()
  })

  it('raises a conflict (never clobbers) when unsaved edits meet a changed disk', async () => {
    const model = makeModel('my unsaved edits')
    mount(model)
    act(() => { latest!.noteLoaded('original') }) // buffer diverges from baseline
    electronApi().fsReadFile.mockResolvedValue('their disk changes')

    await act(async () => { await latest!.resyncFromDisk() })

    expect(latest!.conflict).toStrictEqual({ kind: 'changed', diskContent: 'their disk changes' })
    expect(model.getValue()).toBe('my unsaved edits') // buffer preserved
    expect(latest!.isDirtyRef.current).toBe(true) // dirty marker restored on reopen
  })

  it('keeps unsaved edits and restores the dirty marker when disk is unchanged', async () => {
    const model = makeModel('my unsaved edits')
    mount(model)
    act(() => { latest!.noteLoaded('original') })
    electronApi().fsReadFile.mockResolvedValue('original') // disk === baseline

    await act(async () => { await latest!.resyncFromDisk() })

    expect(latest!.conflict).toBeNull()
    expect(model.getValue()).toBe('my unsaved edits')
    expect(latest!.isDirtyRef.current).toBe(true)
  })

  it('is a no-op when the file is unreadable (deleted while closed)', async () => {
    const model = makeModel('buffer')
    mount(model)
    act(() => { latest!.noteLoaded('buffer') })
    electronApi().fsReadFile.mockRejectedValue(new Error('ENOENT'))

    await act(async () => { await latest!.resyncFromDisk() })

    expect(latest!.conflict).toBeNull()
    expect(model.getValue()).toBe('buffer')
  })

  it('does not touch the buffer when no baseline is known', async () => {
    const model = makeModel('buffer')
    mount(model) // no noteLoaded → cache has no baseline for this path
    electronApi().fsReadFile.mockResolvedValue('something else')

    await act(async () => { await latest!.resyncFromDisk() })

    expect(model.getValue()).toBe('buffer')
    expect(latest!.conflict).toBeNull()
    expect(electronApi().fsReadFile).not.toHaveBeenCalled()
  })
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

describe('useFileSync — read ordering and manual reload', () => {
  it('ignores an older watcher read that finishes after the newest read', async () => {
    const model = makeModel('base')
    mount(model)
    latest!.noteLoaded('base')
    const older = deferred<string>()
    const newer = deferred<string>()
    electronApi().fsReadFile.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
    h.watchListener!({ type: 'update', path: FILE })
    h.watchListener!({ type: 'update', path: FILE })
    newer.resolve('newest')
    await settle()
    older.resolve('older')
    await settle()
    expect(model.getValue()).toBe('newest')
  })

  it('reloads directly from disk without a watcher event', async () => {
    const model = makeModel('base')
    mount(model)
    latest!.noteLoaded('base')
    electronApi().fsReadFile.mockResolvedValue('fresh')
    await act(async () => { await latest!.reloadFromDisk(async () => true) })
    expect(model.getValue()).toBe('fresh')
    expect(latest!.reloadMessage).toBe('Reloaded from disk')
    expect(electronApi().fsWriteFile).not.toHaveBeenCalled()
  })
})


describe('useFileSync — reconciliation edge cases', () => {
  it('orders reads across panels sharing a model and refreshes both previews', async () => {
    const model = makeModel('base')
    const previews = [vi.fn(), vi.fn()]
    const syncs: FileSync[] = []
    function Panel({ index }: { index: number }) {
      syncs[index] = useFileSync({ workspaceId: 'w1', panelId: `p${index}`,
        filePath: FILE, rootPath: '/proj', diffMode: undefined,
        getModel: () => model as unknown as NonNullable<ReturnType<UseFileSyncParams['getModel']>>,
        onExternalReplace: previews[index] })
      return null
    }
    act(() => root.render(<><Panel index={0} /><Panel index={1} /></>))
    syncs.forEach(sync => sync.noteLoaded('base'))
    const older = deferred<string>(), newer = deferred<string>()
    electronApi().fsReadFile.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
    h.listeners.forEach(listener => listener({ type: 'update', path: FILE }))
    newer.resolve('fresh'); await settle()
    older.resolve('stale'); await settle()
    expect(model.getValue()).toBe('fresh')
    previews.forEach(preview => expect(preview).toHaveBeenCalledWith('fresh'))
  })

  it('ignores a delayed delete check when a newer create event arrives', async () => {
    const model = makeModel('base'); mount(model); latest!.noteLoaded('base')
    electronApi().fsReadFile.mockResolvedValue('recreated')
    h.watchListener!({ type: 'delete', path: FILE })
    h.watchListener!({ type: 'create', path: FILE })
    await settle(170)
    expect(model.getValue()).toBe('recreated')
    expect(latest!.conflict).toBeNull()
    expect(electronApi().fsReadFile).toHaveBeenCalledTimes(1)
  })

  it('ignores a pending reopen read after a newer watcher read', async () => {
    const model = makeModel('base'); mount(model); latest!.noteLoaded('base')
    const older = deferred<string>()
    electronApi().fsReadFile.mockReturnValueOnce(older.promise).mockResolvedValue('fresh')
    const reopen = latest!.resyncFromDisk()
    h.watchListener!({ type: 'update', path: FILE }); await settle()
    older.resolve('stale'); await act(async () => { await reopen })
    expect(model.getValue()).toBe('fresh')
  })

  it('does not apply a read after switching files', async () => {
    const first = makeModel('first'); mount(first); latest!.noteLoaded('first')
    const read = deferred<string>(); electronApi().fsReadFile.mockReturnValue(read.promise)
    const pending = latest!.resyncFromDisk()
    const second = makeModel('second'); mount(second, { filePath: '/proj/second.txt' })
    read.resolve('wrong file'); await act(async () => { await pending })
    expect(second.getValue()).toBe('second')
    expect(first.getValue()).toBe('first')
  })

  it('does not apply a pending watcher read after unmount', async () => {
    const model = makeModel('base'); mount(model)
    const read = deferred<string>(); electronApi().fsReadFile.mockReturnValue(read.promise)
    h.watchListener!({ type: 'update', path: FILE })
    act(() => root.render(null))
    read.resolve('fresh'); await settle()
    expect(model.getValue()).toBe('base')
  })

  it('preserves dirty text when manual reload confirmation is cancelled', async () => {
    const model = makeModel('mine'); mount(model); latest!.noteUserEdit()
    await act(async () => { await latest!.reloadFromDisk(async () => false) })
    expect(model.getValue()).toBe('mine')
    expect(latest!.isDirtyRef.current).toBe(true)
    expect(electronApi().fsReadFile).not.toHaveBeenCalled()
  })

  it('clears dirty state and conflict after confirmed manual reload', async () => {
    const model = makeModel('mine'); mount(model); latest!.noteUserEdit()
    electronApi().fsReadFile.mockResolvedValue('disk')
    const confirm = vi.fn(async () => true)
    await act(async () => { await latest!.reloadFromDisk(confirm) })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(model.getValue()).toBe('disk')
    expect(latest!.isDirtyRef.current).toBe(false)
    expect(latest!.conflict).toBeNull()
  })

  it('asks again if the user edits during an approved reload read', async () => {
    const model = makeModel('mine'); mount(model); latest!.noteUserEdit()
    const read = deferred<string>(); electronApi().fsReadFile.mockReturnValue(read.promise)
    const confirm = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    let pending!: Promise<void | boolean>
    await act(async () => { pending = latest!.reloadFromDisk(confirm); await Promise.resolve() })
    model.setValue('new unsaved edits')
    read.resolve('disk'); await act(async () => { await pending })
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(model.getValue()).toBe('new unsaved edits')
  })

  it('preserves the buffer and reports an unreadable or deleted file', async () => {
    const model = makeModel('base'); mount(model)
    electronApi().fsReadFile.mockRejectedValue(new Error('ENOENT'))
    await act(async () => { await latest!.reloadFromDisk(async () => true) })
    expect(model.getValue()).toBe('base')
    expect(latest!.reloadError).toContain('ENOENT')
    expect(latest!.isReloading).toBe(false)
  })

  it('does not launch duplicate manual reload requests and reports unchanged disk', async () => {
    const model = makeModel('base'); mount(model)
    const read = deferred<string>(); electronApi().fsReadFile.mockReturnValue(read.promise)
    let pending!: Promise<void | boolean>
    act(() => { pending = latest!.reloadFromDisk(async () => true) })
    expect(latest!.isReloading).toBe(true)
    await act(async () => { await latest!.reloadFromDisk(async () => true) })
    read.resolve('base'); await act(async () => { await pending })
    expect(electronApi().fsReadFile).toHaveBeenCalledTimes(1)
    expect(latest!.reloadMessage).toBe('Already matches disk')
  })
})


describe('useFileSync — pending read safety', () => {
  it('ignores a failed in-flight delete check after a newer create', async () => {
    const model = makeModel('base'); mount(model)
    const deleted = deferred<string>()
    electronApi().fsReadFile.mockReturnValueOnce(deleted.promise).mockResolvedValue('restored')
    h.watchListener!({ type: 'delete', path: FILE }); await settle(170)
    h.watchListener!({ type: 'create', path: FILE }); await settle()
    deleted.reject(new Error('gone')); await settle()
    expect(model.getValue()).toBe('restored')
    expect(latest!.conflict).toBeNull()
  })
  it('does not replace a disposed model', async () => {
    const model = makeModel('base'); mount(model)
    const read = deferred<string>(); electronApi().fsReadFile.mockReturnValue(read.promise)
    h.watchListener!({ type: 'update', path: FILE })
    model.isDisposed = () => true
    read.resolve('fresh'); await settle()
    expect(model.getValue()).toBe('base')
  })
  it('re-reads disk when a newer watcher update overtakes manual reload', async () => {
    const model = makeModel('base'); mount(model)
    const older = deferred<string>()
    electronApi().fsReadFile.mockReturnValueOnce(older.promise).mockResolvedValue('fresh')
    let manual!: Promise<void | boolean>
    act(() => { manual = latest!.reloadFromDisk(async () => true) })
    h.watchListener!({ type: 'update', path: FILE }); await settle()
    older.resolve('stale'); await act(async () => { await manual })
    expect(model.getValue()).toBe('fresh')
    expect(latest!.reloadMessage).toBe('Already matches disk')
  })
})


describe('useFileSync — shared conflicts', () => {
  it('shows conflicts in both panels while preserving their shared unsaved buffer', async () => {
    const model = makeModel('mine')
    const syncs: FileSync[] = []
    function Panel({ index }: { index: number }) {
      syncs[index] = useFileSync({ workspaceId: 'w1', panelId: `p${index}`,
        filePath: FILE, rootPath: '/proj', diffMode: undefined,
        getModel: () => model as unknown as NonNullable<ReturnType<UseFileSyncParams['getModel']>> })
      return null
    }
    act(() => root.render(<><Panel index={0} /><Panel index={1} /></>))
    act(() => syncs.forEach(sync => { sync.noteLoaded('base'); sync.noteUserEdit() }))
    electronApi().fsReadFile.mockResolvedValue('theirs')
    h.listeners.forEach(listener => listener({ type: 'update', path: FILE }))
    await settle()
    expect(model.getValue()).toBe('mine')
    syncs.forEach(sync => expect(sync.conflict).toStrictEqual({ kind: 'changed', diskContent: 'theirs' }))
  })
})


describe('T-U-134 useFileSync — Pi file invalidation', () => {
  function invalidate(overrides: Partial<AgentFilesChangedEvent> = {}) {
    h.agentListeners.forEach(listener => listener({ workspaceId: 'w1', runtimeId: 'local', ...overrides }))
  }

  it('refreshes a clean document and its preview without writing or marking it dirty', async () => {
    const model = makeModel('base'), preview = vi.fn()
    mount(model, { onExternalReplace: preview }); latest!.noteLoaded('base')
    electronApi().fsReadFile.mockResolvedValue('agent update')
    invalidate({ paths: [FILE] }); await settle()
    expect(model.getValue()).toBe('agent update')
    expect(preview).toHaveBeenCalledWith('agent update')
    expect(latest!.isDirtyRef.current).toBe(false)
    expect(latest!.conflict).toBeNull()
    expect(electronApi().fsWriteFile).not.toHaveBeenCalled()
  })

  it('reconciles workspace-wide shell changes but skips unchanged dirty documents', async () => {
    const model = makeModel('mine'), replace = vi.spyOn(model, 'setValue')
    mount(model); latest!.noteLoaded('base')
    act(() => latest!.noteUserEdit())
    electronApi().fsReadFile.mockResolvedValue('base')
    invalidate(); await settle()
    expect(model.getValue()).toBe('mine')
    expect(replace).not.toHaveBeenCalled()
    expect(latest!.isDirtyRef.current).toBe(true)
    expect(latest!.conflict).toBeNull()
  })

  it('preserves unsaved edits and surfaces changed disk content', async () => {
    const model = makeModel('mine')
    mount(model); latest!.noteLoaded('base')
    act(() => latest!.noteUserEdit())
    electronApi().fsReadFile.mockResolvedValue('agent update')
    invalidate({ paths: [FILE] }); await settle()
    expect(model.getValue()).toBe('mine')
    expect(latest!.conflict).toStrictEqual({ kind: 'changed', diskContent: 'agent update' })
  })

  it('protects user edits made while an agent refresh is reading disk', async () => {
    const model = makeModel('base'), read = deferred<string>()
    mount(model); latest!.noteLoaded('base')
    electronApi().fsReadFile.mockReturnValue(read.promise)
    invalidate()
    act(() => { model.setValue('new user edit'); latest!.noteUserEdit() })
    read.resolve('agent update'); await settle()
    expect(model.getValue()).toBe('new user edit')
    expect(latest!.conflict).toStrictEqual({ kind: 'changed', diskContent: 'agent update' })
  })

  it('does not reset the model when disk is unchanged', async () => {
    const model = makeModel('base'), replace = vi.spyOn(model, 'setValue')
    mount(model); latest!.noteLoaded('base')
    electronApi().fsReadFile.mockResolvedValue('base')
    invalidate(); await settle()
    expect(replace).not.toHaveBeenCalled()
    expect(latest!.conflict).toBeNull()
  })

  it('filters other workspaces, runtimes and file paths', async () => {
    const model = makeModel('base')
    mount(model); latest!.noteLoaded('base')
    invalidate({ workspaceId: 'other' })
    invalidate({ runtimeId: 'remote' })
    invalidate({ paths: ['/proj/other.txt'] })
    invalidate({ paths: [] })
    await settle()
    expect(electronApi().fsReadFile).not.toHaveBeenCalled()
  })

  it('refreshes runtime-backed files through their locator', async () => {
    const filePath = 'cooperate-runtime://remote/proj/test.txt', model = makeModel('base')
    mount(model, { filePath, rootPath: 'cooperate-runtime://remote/proj' })
    latest!.noteLoaded('base')
    electronApi().fsReadFile.mockResolvedValue('remote update')
    invalidate({ runtimeId: 'remote', paths: [filePath] }); await settle()
    expect(electronApi().fsReadFile).toHaveBeenCalledWith(filePath, 'w1', true)
    expect(model.getValue()).toBe('remote update')
  })

  it('keeps the newest result when watcher and Pi refresh reads overlap', async () => {
    const model = makeModel('base'), old = deferred<string>(), recent = deferred<string>()
    mount(model); latest!.noteLoaded('base')
    electronApi().fsReadFile.mockReturnValueOnce(old.promise).mockReturnValueOnce(recent.promise)
    invalidate()
    h.watchListener!({ type: 'update', path: FILE })
    recent.resolve('newest'); await settle()
    old.resolve('stale'); await settle()
    expect(model.getValue()).toBe('newest')
  })

  it('ignores pending refreshes and unsubscribes when switching files', async () => {
    const model = makeModel('base'), read = deferred<string>()
    mount(model); latest!.noteLoaded('base')
    electronApi().fsReadFile.mockReturnValue(read.promise)
    invalidate()
    const next = makeModel('other file')
    mount(next, { filePath: '/proj/other.txt' })
    read.resolve('stale'); await settle()
    expect(model.getValue()).toBe('base')
    expect(next.getValue()).toBe('other file')
    act(() => root.render(null))
    expect(h.agentListeners.size).toBe(0)
  })

  it('updates every preview sharing the same model across panels', async () => {
    const model = makeModel('base'), previews = [vi.fn(), vi.fn()], syncs: FileSync[] = []
    function Panel({ index }: { index: number }) {
      syncs[index] = useFileSync({ workspaceId: 'w1', panelId: `p${index}`,
        filePath: FILE, rootPath: '/proj', diffMode: undefined,
        getModel: () => model as unknown as NonNullable<ReturnType<UseFileSyncParams['getModel']>>,
        onExternalReplace: previews[index] })
      return null
    }
    act(() => root.render(<><Panel index={0} /><Panel index={1} /></>))
    syncs.forEach(sync => sync.noteLoaded('base'))
    electronApi().fsReadFile.mockResolvedValue('shared update')
    invalidate(); await settle()
    expect(model.getValue()).toBe('shared update')
    previews.forEach(preview => expect(preview).toHaveBeenCalledWith('shared update'))
    syncs.forEach(sync => expect(sync.isDirtyRef.current).toBe(false))
  })
})

// Always-On Server Fixes (phase 23 sub-phase 3) REQ-012 with S2 REQ-020 AC2 (GAP-028): a
// joined (or SSH remote) workspace's editor follows a change made on the server. Its file and
// root are locators on the server; the editor watches the root through the same served watch
// the Explorer uses, and an event names the file by locator, as main's watchStart writes it.
// Test Plan: always-on-server-fixes §4.6.2
describe('T-I-23.3.25 an editor on a server\'s file follows changes made there', () => {
  const scheme = `${BRAND.pinned.runtimeLocatorScheme}://`
  const ROOT = `${scheme}srv_joined/srv%20home/proj`
  const REMOTE_FILE = `${ROOT}/my%20notes.txt`

  function mountRemote(model: FakeModel, overrides: Partial<UseFileSyncParams> = {}) {
    mount(model, { filePath: REMOTE_FILE, rootPath: ROOT, ...overrides })
    act(() => { latest!.noteLoaded('base') })
  }

  it('T-I-23.3.25 watches the workspace root, the same string the Explorer watches, once', () => {
    mountRemote(makeModel('base'))
    expect(h.watchedPath).toBe(ROOT)
    expect(h.listeners.size).toBe(1)
  })

  it('T-I-23.3.25 a change on the server reloads a clean editor through the file\'s locator', async () => {
    const model = makeModel('base')
    mountRemote(model)
    electronApi().fsReadFile.mockResolvedValue('edited on the server')
    act(() => { h.watchListener!({ type: 'update', path: REMOTE_FILE }) })
    await settle()
    expect(electronApi().fsReadFile).toHaveBeenCalledWith(REMOTE_FILE, 'w1', true)
    expect(model.getValue()).toBe('edited on the server')
    expect(latest!.conflict).toBeNull()
    expect(latest!.isDirtyRef.current).toBe(false)
  })

  it('T-I-23.3.25 an event that names the file with its segments escaped another way still reaches it', async () => {
    const model = makeModel('base')
    mountRemote(model)
    electronApi().fsReadFile.mockResolvedValue('edited on the server')
    act(() => { h.watchListener!({ type: 'update', path: `${scheme}srv_joined/srv%20home/pro%6A/my%20notes.txt` }) })
    await settle()
    expect(model.getValue()).toBe('edited on the server')
  })

  it('T-I-23.3.25 unsaved edits are kept and the change shows as a conflict, never written over', async () => {
    const model = makeModel('mine')
    mountRemote(model)
    act(() => { latest!.noteUserEdit() })
    electronApi().fsReadFile.mockResolvedValue('edited on the server')
    act(() => { h.watchListener!({ type: 'update', path: REMOTE_FILE }) })
    await settle()
    expect(model.getValue()).toBe('mine')
    expect(latest!.conflict).toStrictEqual({ kind: 'changed', diskContent: 'edited on the server' })
    expect(electronApi().fsWriteFile).not.toHaveBeenCalled()
  })

  it('T-I-23.3.25 a file deleted on the server shows the deleted conflict and keeps the text as unsaved work', async () => {
    const model = makeModel('base')
    mountRemote(model)
    electronApi().fsReadFile.mockRejectedValue(new Error('ENOENT'))
    act(() => { h.watchListener!({ type: 'delete', path: REMOTE_FILE }) })
    await settle(200)
    expect(latest!.conflict).toStrictEqual({ kind: 'deleted' })
    expect(latest!.isDirtyRef.current).toBe(true)
    expect(model.getValue()).toBe('base')
  })

  it('T-I-23.3.25 events for another file, the same path on another server, or this computer\'s path do nothing', async () => {
    const model = makeModel('base')
    mountRemote(model)
    act(() => {
      h.watchListener!({ type: 'update', path: `${ROOT}/other.txt` })
      h.watchListener!({ type: 'update', path: `${scheme}srv_other/srv%20home/proj/my%20notes.txt` })
      h.watchListener!({ type: 'update', path: '/srv home/proj/my notes.txt' })
      h.watchListener!({ type: 'update', path: `${ROOT}/my%2` })
    })
    await settle()
    expect(electronApi().fsReadFile).not.toHaveBeenCalled()
    expect(model.getValue()).toBe('base')
  })

  it('T-I-23.3.25 an SSH remote workspace\'s file follows the same way', async () => {
    const root = `${scheme}srv_3f9a/home/me/proj`, filePath = `${root}/readme.md`, model = makeModel('base')
    mount(model, { filePath, rootPath: root })
    act(() => { latest!.noteLoaded('base') })
    electronApi().fsReadFile.mockResolvedValue('changed over ssh')
    act(() => { h.watchListener!({ type: 'update', path: filePath }) })
    await settle()
    expect(h.watchedPath).toBe(root)
    expect(model.getValue()).toBe('changed over ssh')
  })

  it('T-I-23.3.25 its own save coming back as a change, after more typing, keeps the edits with no conflict', async () => {
    const model = makeModel('base')
    mountRemote(model)
    model.setValue('saved text')
    act(() => { latest!.noteUserEdit() })
    electronApi().fsReadFile.mockResolvedValue('base')
    await act(async () => { await latest!.save() })
    expect(electronApi().fsWriteFile).toHaveBeenCalledWith(REMOTE_FILE, 'saved text', 'w1', 'p1')
    model.setValue('saved text, then more')
    act(() => { latest!.noteUserEdit() })
    // The server's watch reports the save a moment later.
    electronApi().fsReadFile.mockResolvedValue('saved text')
    act(() => { h.watchListener!({ type: 'update', path: REMOTE_FILE }) })
    await settle()
    expect(model.getValue()).toBe('saved text, then more')
    expect(latest!.conflict).toBeNull()
    expect(latest!.isDirtyRef.current).toBe(true)
  })

  // Found by T-E-23.2.14 with the watch on: a change's read superseded the open's own, and
  // nothing stamped what it read, so the next reopen over a slow link waited for the whole file.
  it('T-I-23.3.25 what a change\'s read brings is stamped, so a reopen of it is editable at once (REQ-017 AC3)', async () => {
    const model = makeModel('base')
    mountRemote(model)
    electronApi().fsStat = vi.fn().mockResolvedValue({ isDirectory: false, isFile: true, size: 20, mtimeMs: 5000 })
    electronApi().fsReadFile.mockResolvedValue('edited on the server')
    act(() => { h.watchListener!({ type: 'update', path: REMOTE_FILE }) })
    await settle()
    expect(model.getValue()).toBe('edited on the server')
    expect(getBaseline(REMOTE_FILE)).toBe('edited on the server')
    expect(getDiskStamp(REMOTE_FILE)).toStrictEqual({ size: 20, mtimeMs: 5000 })
  })
})

// Always-On Server (phase 23 sub-phase 2) REQ-017 AC1–AC3; Build Spec C-13.
// Test Plan: always-on-server §4.4.3
describe('T-I-23.2.21 a reopened file never shows out-of-date text as current', () => {
  // Every render's (updating, text) pair, to prove the swap and the end of
  // "updating" arrive together.
  let seen: Array<{ updating: string | null; text: string }>
  let readOnly: boolean[]
  // The text in the editor at the moment it became editable again.
  let textWhenEditable: string[]
  function Recorder(props: UseFileSyncParams & { model: FakeModel }) {
    latest = useFileSync(props)
    seen.push({ updating: latest.updating, text: props.model.getValue() })
    return null
  }
  function renderReopened(model: FakeModel, filePath = FILE) {
    act(() => {
      root.render(<Recorder model={model} workspaceId="w1" panelId="p1" filePath={filePath} rootPath="/proj" diffMode={undefined}
        getModel={() => model as unknown as NonNullable<ReturnType<UseFileSyncParams['getModel']>>}
        onReadOnlyChange={(value) => { readOnly.push(value); if (!value) textWhenEditable.push(model.getValue()) }} />)
    })
  }
  function mountReopened(model: FakeModel, baseline: string) {
    seen = []
    readOnly = []
    textWhenEditable = []
    rememberBaseline(FILE, baseline)
    renderReopened(model)
  }

  // Found by T-E-23.2.14 once a server's file is watched (GAP-028): the change that made the
  // reopen's read stale arrives during it, and its own read supersedes the reopen's.
  it('T-I-23.2.21 a change arriving during the reopen\'s read keeps the old copy read-only until the change\'s read lands', async () => {
    const model = makeModel('old copy')
    mountReopened(model, 'old copy')
    const reopenRead = deferred<string>()
    const changeRead = deferred<string>()
    electronApi().fsReadFile.mockReturnValueOnce(reopenRead.promise).mockReturnValueOnce(changeRead.promise)
    let result: Promise<unknown> = Promise.resolve()
    act(() => { result = latest!.resyncFromDisk({ reopened: true }) })
    act(() => { h.watchListener!({ type: 'update', path: FILE }) })
    await act(async () => { reopenRead.resolve('current text'); await result })
    // The reopen's read is superseded: the old copy is still read-only.
    expect(model.getValue()).toBe('old copy')
    expect(readOnly).toStrictEqual([true])
    await act(async () => { changeRead.resolve('current text'); await settle() })
    expect(model.getValue()).toBe('current text')
    expect(readOnly).toStrictEqual([true, false])
    expect(textWhenEditable).toStrictEqual(['current text'])
  })

  // GAP-035: the watch is torn down (its effect's other inputs change) with the file still open,
  // while the change's read that superseded the reopen's is on its way.
  it('T-I-23.3.25 a change\'s read that lands after its watch was torn down, the file still open, still ends the reopen\'s read-only state with the current text', async () => {
    const model = makeModel('old copy')
    mountReopened(model, 'old copy')
    const reopenRead = deferred<string>()
    const changeRead = deferred<string>()
    electronApi().fsReadFile.mockReturnValueOnce(reopenRead.promise).mockReturnValueOnce(changeRead.promise)
    let result: Promise<unknown> = Promise.resolve()
    act(() => { result = latest!.resyncFromDisk({ reopened: true }) })
    act(() => { h.watchListener!({ type: 'update', path: FILE }) })
    // The same file, a new watch: the old one is disposed with its read on the way.
    act(() => {
      root.render(<Recorder model={model} workspaceId="w2" panelId="p1" filePath={FILE} rootPath="/proj" diffMode={undefined}
        getModel={() => model as unknown as NonNullable<ReturnType<UseFileSyncParams['getModel']>>}
        onReadOnlyChange={(value) => { readOnly.push(value); if (!value) textWhenEditable.push(model.getValue()) }} />)
    })
    await act(async () => { reopenRead.resolve('current text'); await result })
    await act(async () => { changeRead.resolve('current text'); await settle() })
    expect(readOnly).toStrictEqual([true, false])
    expect(textWhenEditable).toStrictEqual(['current text'])
    expect(latest!.updating).toBeNull()
  })

  it('T-I-23.3.25 a change\'s read that lands after the editor switched files ends nothing of the new file\'s reopen', async () => {
    const model = makeModel('old copy')
    mountReopened(model, 'old copy')
    const reopenRead = deferred<string>()
    const changeRead = deferred<string>()
    const otherRead = deferred<string>()
    electronApi().fsReadFile.mockReturnValueOnce(reopenRead.promise).mockReturnValueOnce(changeRead.promise).mockReturnValueOnce(otherRead.promise)
    act(() => { void latest!.resyncFromDisk({ reopened: true }) })
    act(() => { h.watchListener!({ type: 'update', path: FILE }) })
    const OTHER = '/proj/other.txt'
    rememberBaseline(OTHER, 'old copy')
    renderReopened(model, OTHER)
    act(() => { void latest!.resyncFromDisk({ reopened: true }) })
    expect(readOnly.at(-1), 'the new file is read-only while it is read').toBe(true)
    await act(async () => { reopenRead.resolve('current text'); changeRead.resolve('current text'); await settle() })
    expect(readOnly.at(-1), 'still read-only: the old file\'s reads end nothing of it').toBe(true)
    expect(model.getValue()).toBe('old copy')
    await act(async () => { otherRead.resolve('other text'); await settle() })
    expect(readOnly.at(-1)).toBe(false)
  })

  it('T-I-23.2.21 a reload, or an agent\'s re-read that fails, superseding the reopen\'s read ends its read-only state', async () => {
    const model = makeModel('old copy')
    mountReopened(model, 'old copy')
    const reopenRead = deferred<string>()
    electronApi().fsReadFile.mockReturnValueOnce(reopenRead.promise).mockResolvedValueOnce('current text')
    let result: Promise<unknown> = Promise.resolve()
    act(() => { result = latest!.resyncFromDisk({ reopened: true }) })
    await act(async () => { await latest!.reloadFromDisk(async () => true) })
    await act(async () => { reopenRead.resolve('current text'); await result })
    expect(model.getValue()).toBe('current text')
    expect(readOnly).toStrictEqual([true, false])

    const second = makeModel('old copy')
    act(() => { root.unmount() })
    root = createRoot(host)
    mountReopened(second, 'old copy')
    const again = deferred<string>()
    electronApi().fsReadFile.mockReset()
    electronApi().fsReadFile.mockReturnValueOnce(again.promise).mockRejectedValueOnce(new Error('EIO'))
    act(() => { result = latest!.resyncFromDisk({ reopened: true }) })
    await act(async () => { await latest!.resyncFromDisk() })
    await act(async () => { again.resolve('current text'); await result })
    expect(readOnly).toStrictEqual([true, false])
  })

  it('T-I-23.2.21 a changed file: read-only at once, says it is updating, then the current text arrives editable in one render', async () => {
    const model = makeModel('old copy')
    mountReopened(model, 'old copy')
    const read = deferred<string>()
    electronApi().fsReadFile.mockReturnValue(read.promise)

    let result: Promise<unknown> = Promise.resolve()
    act(() => { result = latest!.resyncFromDisk({ reopened: true }) })
    // Read-only before the read can answer (AC2), and nothing shown yet.
    expect(readOnly).toStrictEqual([true])
    expect(latest!.updating).toBe('checking')
    await settle(UPDATING_NOTICE_DELAY_MS + 20)
    expect(latest!.updating).toBe('shown')
    expect(model.getValue()).toBe('old copy')

    await act(async () => { read.resolve('current text'); await result })

    expect(model.getValue()).toBe('current text')
    expect(latest!.updating).toBeNull()
    expect(readOnly).toStrictEqual([true, false])
    // Editable only once the current text is there.
    expect(textWhenEditable).toStrictEqual(['current text'])
    expect(latest!.isDirtyRef.current).toBe(false)
    // No render showed the old copy as current, nor the new text still "updating".
    expect(seen.filter(row => row.updating === null && row.text === 'old copy' && seen.indexOf(row) > 0)).toStrictEqual([])
    expect(seen.some(row => row.updating !== null && row.text === 'current text')).toBe(false)
  })

  it('T-I-23.2.21 an unchanged file opens at once: editable when the stat answers, long before a slow read, and never says it is updating (REQ-017 AC3)', async () => {
    const model = makeModel('same text')
    mountReopened(model, 'same text')
    rememberDiskStamp(FILE, 'same text', { size: 9, mtimeMs: 1000 })
    electronApi().fsStat = vi.fn().mockResolvedValue({ isDirectory: false, isFile: true, size: 9, mtimeMs: 1000 })
    const read = deferred<string>()
    electronApi().fsReadFile.mockReturnValue(read.promise)

    let result: Promise<unknown> = Promise.resolve()
    act(() => { result = latest!.resyncFromDisk({ reopened: true }) })
    await settle(UPDATING_NOTICE_DELAY_MS + 20)
    // The read hasn't answered, yet the copy is editable and nothing says "updating".
    expect(readOnly).toStrictEqual([true, false])
    expect(latest!.updating).toBeNull()
    expect(seen.some(row => row.updating === 'shown')).toBe(false)
    expect(electronApi().fsReadFile).toHaveBeenCalledTimes(1)

    await act(async () => { read.resolve('same text'); await result })
    expect(readOnly).toStrictEqual([true, false])
    expect(model.getVersionId()).toBe(1)
    expect(getDiskStamp(FILE)).toStrictEqual({ size: 9, mtimeMs: 1000 })
  })

  it('T-I-23.2.21 a file whose stat moved stays read-only until the read lands; one the stat can\'t tell about waits too', async () => {
    for (const stat of [
      { isDirectory: false, isFile: true, size: 9, mtimeMs: 2000 }, // same size, rewritten
      { isDirectory: false, isFile: true }, // a back end that doesn't report size and time
    ]) {
      const model = makeModel('old copy')
      mountReopened(model, 'old copy')
      rememberDiskStamp(FILE, 'old copy', { size: 9, mtimeMs: 1000 })
      electronApi().fsStat = vi.fn().mockResolvedValue(stat)
      const read = deferred<string>()
      electronApi().fsReadFile.mockReturnValue(read.promise)

      let result: Promise<unknown> = Promise.resolve()
      act(() => { result = latest!.resyncFromDisk({ reopened: true }) })
      await settle(UPDATING_NOTICE_DELAY_MS + 20)
      expect(readOnly).toStrictEqual([true])
      expect(latest!.updating).toBe('shown')

      await act(async () => { read.resolve('new copy!'); await result })
      expect(readOnly).toStrictEqual([true, false])
      expect(textWhenEditable).toStrictEqual(['new copy!'])
      expect(getBaseline(FILE)).toBe('new copy!')
    }
  })

  it('T-I-23.2.21 a copy with no recorded stamp, or whose stat fails, waits for the read', async () => {
    const model = makeModel('same text')
    mountReopened(model, 'same text') // a new baseline drops any stamp
    electronApi().fsStat = vi.fn().mockRejectedValue(new Error('EIO'))
    const read = deferred<string>()
    electronApi().fsReadFile.mockReturnValue(read.promise)

    let result: Promise<unknown> = Promise.resolve()
    act(() => { result = latest!.resyncFromDisk({ reopened: true }) })
    await settle(20)
    expect(readOnly).toStrictEqual([true])

    await act(async () => { read.resolve('same text'); await result })
    expect(readOnly).toStrictEqual([true, false])
    expect(getDiskStamp(FILE)).toBeUndefined()
  })

  it('T-I-23.2.21 a load or save records the stamp only when the file held still across it', async () => {
    const model = makeModel('loaded')
    mountReopened(model, 'unused')
    // Changed between the stat before the read and the one after: no stamp.
    electronApi().fsStat = vi.fn()
      .mockResolvedValueOnce({ isDirectory: false, isFile: true, size: 6, mtimeMs: 2000 })
    await act(async () => {
      latest!.noteLoaded('loaded', Promise.resolve({ size: 6, mtimeMs: 1000 }))
      await settle(0)
    })
    expect(getBaseline(FILE)).toBe('loaded')
    expect(getDiskStamp(FILE)).toBeUndefined()
    // Held still: stamped.
    electronApi().fsStat = vi.fn().mockResolvedValue({ isDirectory: false, isFile: true, size: 6, mtimeMs: 1000 })
    await act(async () => {
      latest!.noteLoaded('loaded', Promise.resolve({ size: 6, mtimeMs: 1000 }))
      await settle(0)
    })
    expect(getDiskStamp(FILE)).toStrictEqual({ size: 6, mtimeMs: 1000 })
    // A save stamps what it wrote.
    model.setValue('saved text')
    electronApi().fsReadFile.mockResolvedValue('loaded')
    electronApi().fsStat = vi.fn().mockResolvedValue({ isDirectory: false, isFile: true, size: 10, mtimeMs: 3000 })
    await act(async () => { await latest!.save(); await settle(0) })
    expect(getBaseline(FILE)).toBe('saved text')
    expect(getDiskStamp(FILE)).toStrictEqual({ size: 10, mtimeMs: 3000 })
  })

  it('T-I-23.2.21 a file that can no longer be read ends updating and reports the failure', async () => {
    const model = makeModel('old copy')
    mountReopened(model, 'old copy')
    const gone = Object.assign(new Error('ENOENT: gone'), { code: 'ENOENT' })
    electronApi().fsReadFile.mockRejectedValue(gone)

    let result: unknown
    await act(async () => { result = await latest!.resyncFromDisk({ reopened: true }) })

    expect(result).toStrictEqual({ ok: false, error: gone })
    expect(latest!.updating).toBeNull()
    expect(readOnly).toStrictEqual([true, false])
    expect(model.getValue()).toBe('old copy')
  })

  it('T-I-23.2.21 a copy with unsaved edits whose file can\'t be read stays in view, with no failure reported', async () => {
    const model = makeModel('my unsaved edits')
    mountReopened(model, 'original')
    electronApi().fsReadFile.mockRejectedValue(Object.assign(new Error('ENOENT: gone'), { code: 'ENOENT' }))

    let result: unknown = 'not called'
    await act(async () => { result = await latest!.resyncFromDisk({ reopened: true }) })

    expect(result).toBeUndefined()
    expect(readOnly).toStrictEqual([])
    expect(model.getValue()).toBe('my unsaved edits')
  })

  it('T-I-23.2.21 a copy with unsaved edits stays editable; a changed file reaches it as a conflict', async () => {
    const model = makeModel('my unsaved edits')
    mountReopened(model, 'original')
    electronApi().fsReadFile.mockResolvedValue('their change')

    await act(async () => { await latest!.resyncFromDisk({ reopened: true }) })

    expect(readOnly).toStrictEqual([])
    expect(seen.every(row => row.updating === null)).toBe(true)
    expect(model.getValue()).toBe('my unsaved edits')
    expect(latest!.conflict).toStrictEqual({ kind: 'changed', diskContent: 'their change' })
  })

  it('T-I-23.2.21 an agent\'s change to an open file is not a reopen: no read-only, no strip', async () => {
    const model = makeModel('old copy')
    mountReopened(model, 'old copy')
    electronApi().fsReadFile.mockResolvedValue('agent wrote this')

    await act(async () => { await latest!.resyncFromDisk() })

    expect(readOnly).toStrictEqual([])
    expect(model.getValue()).toBe('agent wrote this')
  })

  it('T-I-23.2.21 switching files mid-read ends updating and the late read changes nothing', async () => {
    const model = makeModel('old copy')
    mountReopened(model, 'old copy')
    const read = deferred<string>()
    electronApi().fsReadFile.mockReturnValue(read.promise)
    let result: Promise<unknown> = Promise.resolve()
    act(() => { result = latest!.resyncFromDisk({ reopened: true }) })

    renderReopened(model, '/proj/other.txt')
    expect(latest!.updating).toBeNull()
    expect(readOnly).toStrictEqual([true, false])
    await act(async () => { read.resolve('late text'); await result })
    expect(model.getValue()).toBe('old copy')
    expect(readOnly).toStrictEqual([true, false])
  })

  it('T-I-23.2.21 the strip is the conflict banner\'s box, with its words and a spinner', () => {
    act(() => { root.render(<><EditorUpdatingStrip /><EditorConflictBanner kind="deleted" showDiff={false} onReload={() => {}} onKeepMine={() => {}} onKeepBoth={() => {}} onViewDiff={() => {}} onCloseDiff={() => {}} onSaveToRestore={() => {}} onDismiss={() => {}} /></>) })
    const strip = host.querySelector<HTMLElement>('[data-editor-updating]')!
    const banner = host.querySelector<HTMLElement>('[role="alert"]')!
    expect(strip.getAttribute('role')).toBe('status')
    expect(strip.className).toBe(banner.className)
    expect(strip.style.backgroundColor).toBe(banner.style.backgroundColor)
    expect(strip.textContent).toBe('Loading the latest version of this file…')
    expect(strip.querySelector('svg')?.getAttribute('class')).toContain('animate-spin')
  })
})

describe('T-I-23.3.28 a file deleted and then made again', () => {
  const scheme = `${BRAND.pinned.runtimeLocatorScheme}://`
  const ROOT = `${scheme}srv_joined/srv%20home/proj`
  const REMOTE_FILE = `${ROOT}/my%20notes.txt`
  const places = [
    { where: 'on this computer', file: FILE, root: '/proj' },
    { where: 'on a server (a joined workspace\'s locator)', file: REMOTE_FILE, root: ROOT },
  ]

  /** The file is deleted (its read fails), then made again with `content`. */
  async function deleteThenMake(file: string, content: string) {
    electronApi().fsReadFile.mockRejectedValueOnce(new Error('ENOENT'))
    act(() => { h.watchListener!({ type: 'delete', path: file }) })
    await settle(200)
    expect(latest!.conflict, 'the delete shows first').toStrictEqual({ kind: 'deleted' })
    electronApi().fsReadFile.mockResolvedValueOnce(content)
    act(() => { h.watchListener!({ type: 'create', path: file }) })
    await settle()
  }

  for (const { where, file, root } of places) {
    it(`T-I-23.3.28 ${where}: an editor with nothing typed since its last read follows the file made again, and keeps following it`, async () => {
      const model = makeModel('base')
      mount(model, { filePath: file, rootPath: root })
      act(() => { latest!.noteLoaded('base') })
      await deleteThenMake(file, 'made again')
      expect(model.getValue()).toBe('made again')
      expect(latest!.conflict).toBeNull()
      expect(latest!.isDirtyRef.current).toBe(false)
      expect(h.store.setPanelDirty).toHaveBeenLastCalledWith('w1', 'p1', false)
      electronApi().fsReadFile.mockResolvedValueOnce('changed later')
      act(() => { h.watchListener!({ type: 'update', path: file }) })
      await settle()
      expect(model.getValue(), 'still following the file').toBe('changed later')
      expect(latest!.conflict).toBeNull()
    })

    it(`T-I-23.3.28 ${where}: an editor with unsaved edits keeps them and shows the file changed, never written over`, async () => {
      const model = makeModel('base')
      mount(model, { filePath: file, rootPath: root })
      act(() => { latest!.noteLoaded('base') })
      act(() => { model.setValue('mine'); latest!.noteUserEdit() })
      await deleteThenMake(file, 'made again')
      expect(model.getValue()).toBe('mine')
      expect(latest!.conflict).toStrictEqual({ kind: 'changed', diskContent: 'made again' })
      expect(latest!.isDirtyRef.current).toBe(true)
      expect(electronApi().fsWriteFile).not.toHaveBeenCalled()
    })

    it(`T-I-23.3.28 ${where}: unsaved edits over a file made again as it was keep the edits, and the deleted banner goes`, async () => {
      const model = makeModel('base')
      mount(model, { filePath: file, rootPath: root })
      act(() => { latest!.noteLoaded('base') })
      act(() => { model.setValue('mine'); latest!.noteUserEdit() })
      await deleteThenMake(file, 'base')
      expect(model.getValue()).toBe('mine')
      expect(latest!.conflict).toBeNull()
      expect(latest!.isDirtyRef.current).toBe(true)
    })
  }

  it('T-I-23.3.28 two editors sharing one buffer both leave the deleted banner when the file is made again', async () => {
    const model = makeModel('base')
    const syncs: FileSync[] = []
    function Pair() {
      const params = { workspaceId: 'w1', rootPath: '/proj', filePath: FILE, diffMode: undefined, getModel: () => model as unknown as NonNullable<ReturnType<UseFileSyncParams['getModel']>> }
      syncs[0] = useFileSync({ ...params, panelId: 'p1' })
      syncs[1] = useFileSync({ ...params, panelId: 'p2' })
      return null
    }
    act(() => { root.render(<Pair />) })
    act(() => syncs.forEach(sync => sync.noteLoaded('base')))
    act(() => { model.setValue('mine'); syncs[0].noteUserEdit() })
    electronApi().fsReadFile.mockRejectedValueOnce(new Error('ENOENT')).mockRejectedValueOnce(new Error('ENOENT'))
    act(() => { h.listeners.forEach(listener => listener({ type: 'delete', path: FILE })) })
    await settle(200)
    expect(syncs.map(sync => sync.conflict)).toStrictEqual([{ kind: 'deleted' }, { kind: 'deleted' }])
    electronApi().fsReadFile.mockResolvedValue('base')
    act(() => { h.listeners.forEach(listener => listener({ type: 'create', path: FILE })) })
    await settle()
    expect(syncs.map(sync => sync.conflict)).toStrictEqual([null, null])
    expect(model.getValue()).toBe('mine')
  })
})

describe('T-U-23.3.31 an open editor follows its file when the folder watch is late or silent', () => {
  const scheme = `${BRAND.pinned.runtimeLocatorScheme}://`
  const ROOT = `${scheme}srv_joined/srv%20home/proj`
  const REMOTE_FILE = `${ROOT}/my%20notes.txt`
  const places = [
    { where: 'on this computer (the server window\'s plain path)', file: FILE, root: '/proj' },
    { where: 'on a server (a joined screen\'s locator)', file: REMOTE_FILE, root: ROOT },
  ]
  const OPENED = { isFile: true, isDirectory: false, size: 4, mtimeMs: 1_000 }
  const CHANGED = { isFile: true, isDirectory: false, size: 20, mtimeMs: 2_000 }

  beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }) })
  afterEach(() => { vi.useRealTimers() })

  /** The file opened with `base`, its stamp known; the watch never says anything. */
  async function open(model: FakeModel, file: string, root: string) {
    electronApi().fsStat = vi.fn().mockResolvedValue(OPENED)
    electronApi().fsProbe = vi.fn().mockResolvedValue({ status: 'ok', isFile: true, isDirectory: false })
    mount(model, { filePath: file, rootPath: root })
    act(() => { latest!.noteLoaded('base', Promise.resolve(OPENED)) })
    await settle()
  }

  /** The editor's next look at its file, and what it starts. */
  async function nextLook(ms = 0) {
    act(() => { vi.advanceTimersByTime(DISK_CHECK_MS) })
    await settle(ms)
  }

  for (const { where, file, root } of places) {
    it(`T-U-23.3.31 ${where}: a program's write reaches a clean editor at its next look, with no watch event`, async () => {
      const model = makeModel('base')
      await open(model, file, root)
      electronApi().fsStat.mockResolvedValue(CHANGED)
      electronApi().fsReadFile.mockResolvedValue('written by a program')
      await nextLook()
      expect(electronApi().fsReadFile).toHaveBeenCalledWith(file, 'w1', true)
      expect(model.getValue()).toBe('written by a program')
      expect(latest!.conflict).toBeNull()
      expect(latest!.isDirtyRef.current).toBe(false)
      await nextLook()
      expect(electronApi().fsReadFile, 'read once, not at every look').toHaveBeenCalledTimes(1)
    })

    it(`T-U-23.3.31 ${where}: an unchanged file is only stat-ed, never read`, async () => {
      const model = makeModel('base')
      await open(model, file, root)
      await nextLook(); await nextLook(); await nextLook()
      expect(electronApi().fsStat).toHaveBeenCalledWith(file, 'w1')
      expect(electronApi().fsReadFile).not.toHaveBeenCalled()
      expect(model.getValue()).toBe('base')
    })

    it(`T-U-23.3.31 ${where}: unsaved edits are kept and the write shows as a conflict`, async () => {
      const model = makeModel('base')
      await open(model, file, root)
      act(() => { model.setValue('mine'); latest!.noteUserEdit() })
      electronApi().fsStat.mockResolvedValue(CHANGED)
      electronApi().fsReadFile.mockResolvedValue('written by a program')
      await nextLook()
      expect(model.getValue()).toBe('mine')
      expect(latest!.conflict).toStrictEqual({ kind: 'changed', diskContent: 'written by a program' })
      expect(electronApi().fsWriteFile).not.toHaveBeenCalled()
    })

    it(`T-U-23.3.31 ${where}: a file deleted while open shows the deleted conflict and keeps the text, as a watch event's delete does`, async () => {
      const model = makeModel('base')
      await open(model, file, root)
      electronApi().fsStat.mockRejectedValue(new Error('ENOENT: no such file or directory'))
      electronApi().fsProbe.mockResolvedValue({ status: 'missing' })
      electronApi().fsReadFile.mockRejectedValue(new Error('ENOENT'))
      await nextLook(200)
      expect(electronApi().fsProbe).toHaveBeenCalledWith(file, 'w1')
      expect(latest!.conflict).toStrictEqual({ kind: 'deleted' })
      expect(latest!.isDirtyRef.current).toBe(true)
      expect(model.getValue()).toBe('base')
    })

    it(`T-U-23.3.31 ${where}: a stat that fails because the server can't be asked raises no conflict`, async () => {
      const model = makeModel('base')
      await open(model, file, root)
      electronApi().fsStat.mockRejectedValue(new Error('connection closed'))
      electronApi().fsProbe.mockRejectedValue(new Error('connection closed'))
      await nextLook(200); await nextLook(200)
      expect(electronApi().fsReadFile).not.toHaveBeenCalled()
      expect(latest!.conflict).toBeNull()
      expect(latest!.isDirtyRef.current).toBe(false)
    })
  }

  it('T-U-23.3.31 a change the watch already brought is not read again at the next look', async () => {
    const model = makeModel('base')
    await open(model, REMOTE_FILE, ROOT)
    electronApi().fsStat.mockResolvedValue(CHANGED)
    electronApi().fsReadFile.mockResolvedValue('written by a program')
    act(() => { h.watchListener!({ type: 'update', path: REMOTE_FILE }) })
    await settle()
    expect(model.getValue()).toBe('written by a program')
    await nextLook(); await nextLook()
    expect(electronApi().fsReadFile).toHaveBeenCalledTimes(1)
  })

  it('T-U-23.3.31 a deleted file left open logs one failed stat, then is only probed', async () => {
    const model = makeModel('base')
    await open(model, REMOTE_FILE, ROOT)
    electronApi().fsStat.mockRejectedValue(new Error('ENOENT: no such file or directory'))
    electronApi().fsProbe.mockResolvedValue({ status: 'missing' })
    electronApi().fsReadFile.mockRejectedValue(new Error('ENOENT'))
    await nextLook(200)
    expect(latest!.conflict).toStrictEqual({ kind: 'deleted' })
    const stats = electronApi().fsStat.mock.calls.length
    await nextLook(); await nextLook(); await nextLook()
    expect(electronApi().fsStat, 'no failing stat at every look').toHaveBeenCalledTimes(stats)
  })

  it('T-U-23.3.31 a joined workspace whose server can\'t be reached is not asked; once connected, the next look brings the change', async () => {
    const model = makeModel('base')
    h.store.workspaces = [{ id: 'w1', connection: { kind: 'server' }, runtime: { phase: 'reconnecting' } }]
    try {
      await open(model, REMOTE_FILE, ROOT)
      const stats = electronApi().fsStat.mock.calls.length
      electronApi().fsStat.mockResolvedValue(CHANGED)
      electronApi().fsReadFile.mockResolvedValue('written while away')
      await nextLook(); await nextLook()
      expect(electronApi().fsStat).toHaveBeenCalledTimes(stats)
      expect(electronApi().fsProbe).not.toHaveBeenCalled()
      h.store.workspaces = [{ id: 'w1', connection: { kind: 'server' }, runtime: { phase: 'connected' } }]
      await nextLook()
      expect(model.getValue()).toBe('written while away')
    } finally {
      h.store.workspaces = []
    }
  })

  it('T-U-23.3.31 a closed editor stops looking', async () => {
    const model = makeModel('base')
    await open(model, REMOTE_FILE, ROOT)
    const looked = electronApi().fsStat.mock.calls.length
    act(() => { root.unmount() })
    root = createRoot(host)
    await nextLook(); await nextLook()
    expect(electronApi().fsStat).toHaveBeenCalledTimes(looked)
  })
})
