// =============================================================================
// useFileSync — the single owner of an editor buffer's relationship with its
// file on disk.
//
// One hook, one state machine. Everything about keeping a Monaco buffer in sync
// with disk lives here so EditorPanel can stay a thin Monaco-lifecycle + render
// component:
//
//   • baseline   — the disk content we last synced with (load / save)
//   • dirty      — whether the buffer has unsaved user edits
//   • conflict   — none | changed (external edit vs our unsaved edits)
//                       | deleted (file removed while open)
//
// Inputs of divergence and how they resolve:
//   - user edit            → mark dirty (noteUserEdit)
//   - external change, clean buffer → silent reload + advance baseline
//   - external change, dirty buffer → `changed` conflict
//   - external delete      → `deleted` conflict (+ keep buffer as unsaved work)
//   - save                 → re-read disk and refuse to clobber a divergence
//                            (watcher-independent guard)
//
// Resolutions: reload (take disk), keepMine (my buffer wins), keepBoth (3-way
// merge), saveToRestore (re-create a deleted file), dismiss.
//
// The heavy lifting is delegated to pure, separately-tested helpers:
// classifyExternalEvent, shouldBlockOverwrite, threeWayMerge.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import type * as monaco from 'monaco-editor'
import log from '../logger'
import { useAppStore } from '../../stores/appStore'
import { watchFsRoot } from '../fs/fsWatchManager'
import { startDiskCheck, type DiskChange } from './diskCheck'
import { workspaceRuntime } from '../workspace/workspaceRuntime'
import { pathDisplayName } from '../fs/displayPath'
import { parseLocator, sameLocatedFile } from '../../../shared/runtimeLocator'
import { isLoadFailed, getBaseline, rememberBaseline, diskStampOf, sameDiskStamp, rememberDiskStamp, getDiskStamp, type DiskStamp } from './modelCache'
import { shouldBlockOverwrite } from './externalConflict'
import { threeWayMerge } from './threeWayMerge'
import { t } from '../../../shared/i18n'
import { shownText, untaggedError } from '../../../shared/i18n/messageError'
import { isDefaultPanelTitle } from '../../../shared/defaultTitles'
import { withDirtyMark, withoutDirtyMark } from './dirtyMark'

// Paths whose model is mid programmatic replace (reload/merge pulled from disk).
// A shared cached model can back several editors, so setValue fires
// onDidChangeModelContent on every one of them — marking the path here for the
// synchronous duration of setValue lets each panel's change listener tell that
// apart from a real user edit. Module-level so it's shared across hook instances
// that point at the same file.
const externalReplacePaths = new Set<string>()
// Models are shared across panels. Request identity must be shared as well.
const diskRequests = new WeakMap<monaco.editor.ITextModel, object>()
const diskSyncListeners = new Set<(model: monaco.editor.ITextModel, content: string) => void>()

export type EditorConflict = { kind: 'changed'; diskContent?: string } | { kind: 'deleted' } | null

/** A reopened copy that may be out of date (Always-On Server REQ-017): read-only
 *  while its file is read (`checking`), and saying so once the read takes longer
 *  than UPDATING_NOTICE_DELAY_MS (`shown`). */
export type EditorUpdating = 'checking' | 'shown' | null
/** How long a reopened copy stays read-only before it says it is updating: a
 *  read that lands sooner opens the file as at once, with no strip. */
export const UPDATING_NOTICE_DELAY_MS = 200

/** What a reopen's read found: the disk text was current or replaced the copy,
 *  or the file could not be read. */
export type ResyncResult = { ok: true } | { ok: false; error: unknown }
const diskConflictListeners = new Set<(model: monaco.editor.ITextModel, conflict: EditorConflict) => void>()

export interface UseFileSyncParams {
  workspaceId: string
  panelId: string
  filePath: string | undefined
  rootPath: string | undefined
  diffMode: 'staged' | 'working' | undefined
  /** Live accessor for the panel's Monaco model (owned by EditorPanel). */
  getModel: () => monaco.editor.ITextModel | null
  /** Called when the hook replaces the buffer from disk (reload / merge), so the
   *  markdown preview can refresh. */
  onExternalReplace?: (content: string) => void
  /** Called at once when a reopened copy must become read-only, and again when
   *  it may be edited (REQ-017 AC2), so the editor never takes a keystroke in between. */
  onReadOnlyChange?: (readOnly: boolean) => void
}

export interface FileSync {
  /** Authoritative file path; updated in place after a Save-As. */
  filePathRef: MutableRefObject<string | undefined>
  /** Whether the buffer has unsaved edits. */
  isDirtyRef: MutableRefObject<boolean>
  conflict: EditorConflict
  showDiff: boolean
  openDiff: () => void
  closeDiff: () => void
  /** Record the disk content the buffer was loaded from (the sync baseline). `statBefore`,
   *  a stat taken before the read, lets a later reopen tell the file is unchanged. */
  noteLoaded: (content: string, statBefore?: Promise<DiskStamp | undefined>) => void
  /** The file's size and modified time now, or undefined when they can't be told. */
  statDisk: (path: string) => Promise<DiskStamp | undefined>
  /** Flag a real user edit (mark dirty + title marker). */
  noteUserEdit: () => void
  /** True while a programmatic disk-driven replace is in flight for this file —
   *  the change listener uses it to ignore the resulting content event. */
  isExternalReplace: () => boolean
  /** Guarded save (Save-As when untitled, overwrite-guard otherwise). */
  save: () => Promise<boolean>
  /** Reconcile a warm model with disk (reopen or agent invalidation). Reloads a clean stale
   *  buffer, raises a conflict for unsaved edits, no-ops if disk is unchanged. With
   *  `reopened`, a clean copy is read-only until the read lands, and a failed read is returned. */
  resyncFromDisk: (options?: { reopened?: boolean }) => Promise<ResyncResult | undefined>
  /** A reopened copy waiting for its file (REQ-017). */
  updating: EditorUpdating
  reloadFromDisk: (confirmDiscard: () => Promise<boolean>) => Promise<void | boolean>
  isReloading: boolean
  reloadMessage: string | null
  reloadError: string | null
  reload: () => void
  keepMine: () => void
  keepBoth: () => void
  saveToRestore: () => Promise<void>
  dismiss: () => void
}

export function useFileSync({
  workspaceId,
  panelId,
  filePath,
  rootPath,
  diffMode,
  getModel,
  onExternalReplace,
  onReadOnlyChange,
}: UseFileSyncParams): FileSync {
  const isDirtyRef = useRef(false)
  const filePathRef = useRef(filePath)
  // The disk content we last synced with: set on load and after every save. The
  // save guard and 3-way merge use it; null = no baseline (untitled / unloaded).
  const baselineRef = useRef<string | null>(null)

  // Only overwrite the ref from the prop when the prop is itself defined. In
  // detached/dock windows the shell keeps its own local `panels` state and never
  // emits the global appStore update we issue after a Save-As, so the prop stays
  // undefined for this mount's lifetime — without this guard every re-render
  // would wipe the path we just learned and the next Cmd+S would reopen Save-As.
  if (filePath !== undefined) filePathRef.current = filePath

  const [conflict, setConflict] = useState<EditorConflict>(null)
  const [showDiff, setShowDiff] = useState(false)
  const [isReloading, setIsReloading] = useState(false)
  const [reloadMessage, setReloadMessage] = useState<string | null>(null)
  const [reloadError, setReloadError] = useState<string | null>(null)
  const reloadingRef = useRef<object | null>(null)
  const lifetimeRef = useRef<object>({})
  const mountedRef = useRef(true)
  useEffect(() => {
    const lifetime = {}
    lifetimeRef.current = lifetime
    reloadingRef.current = null
    return () => { lifetimeRef.current = {} }
  }, [filePath, workspaceId, panelId, diffMode])

  const beginDiskRead = useCallback(() => {
    const model = getModel()
    if (!model || model.isDisposed()) return null
    const path = filePathRef.current
    const lifetime = lifetimeRef.current
    const request = {}
    diskRequests.set(model, request)
    const alive = () => lifetimeRef.current === lifetime && filePathRef.current === path
      && getModel() === model && !model.isDisposed()
    const claimed = () => diskRequests.get(model) === request
    return { model, alive, claimed, current: () => alive() && claimed() }
  }, [getModel])

  const onExternalReplaceRef = useRef(onExternalReplace)
  onExternalReplaceRef.current = onExternalReplace
  const onReadOnlyChangeRef = useRef(onReadOnlyChange)
  onReadOnlyChangeRef.current = onReadOnlyChange

  // ---------------------------------------------------------------------------
  // Updating (REQ-017): a reopened copy is never editable while it may be stale
  // ---------------------------------------------------------------------------

  const [updating, setUpdating] = useState<EditorUpdating>(null)
  const updatingRef = useRef<{ timer: number } | null>(null)
  const endUpdating = useCallback((token?: { timer: number }) => {
    const current = updatingRef.current
    if (!current || (token && current !== token)) return
    window.clearTimeout(current.timer)
    updatingRef.current = null
    setUpdating(null)
    onReadOnlyChangeRef.current?.(false)
  }, [])
  const beginUpdating = useCallback(() => {
    endUpdating()
    const token = { timer: 0 }
    token.timer = window.setTimeout(() => { if (updatingRef.current === token) setUpdating('shown') }, UPDATING_NOTICE_DELAY_MS)
    updatingRef.current = token
    onReadOnlyChangeRef.current?.(true)
    setUpdating('checking')
    return token
  }, [endUpdating])

  // ---------------------------------------------------------------------------
  // Dirty marker (buffer ↔ panel title/state)
  // ---------------------------------------------------------------------------

  const noteUserEdit = useCallback(() => {
    if (isDirtyRef.current) return
    isDirtyRef.current = true
    useAppStore.getState().setPanelDirty(workspaceId, panelId, true)
    if (filePathRef.current) {
      const fileName = pathDisplayName(filePathRef.current) || t('common:defaults.panelTitle.untitled')
      useAppStore.getState().updatePanelTitle(workspaceId, panelId, withDirtyMark(fileName))
    }
  }, [workspaceId, panelId])

  const clearDirty = useCallback(() => {
    isDirtyRef.current = false
    useAppStore.getState().setPanelDirty(workspaceId, panelId, false)
    if (filePathRef.current) {
      const fileName = pathDisplayName(filePathRef.current) || t('common:defaults.panelTitle.untitled')
      useAppStore.getState().updatePanelTitle(workspaceId, panelId, fileName)
    }
  }, [workspaceId, panelId])

  // Set the sync baseline (the disk content we last synced with) both locally
  // and in the shared model cache, so a later reopen of this file can recover it
  // and tell unsaved edits apart from a stale-but-clean buffer.
  const setBaseline = useCallback((content: string) => {
    baselineRef.current = content
    const path = filePathRef.current
    if (path) rememberBaseline(path, content)
  }, [])

  const statDisk = useCallback((path: string): Promise<DiskStamp | undefined> =>
    Promise.resolve().then(() => window.electronAPI.fsStat(path, workspaceId)).then(diskStampOf, () => undefined),
  [workspaceId])

  // Tie a stat to the content read between it and a second stat: kept only when the
  // two agree, so a file changed during the read is never stamped as unchanged.
  const stampWhenSteady = useCallback((path: string, content: string, before: Promise<DiskStamp | undefined>) => {
    void Promise.all([before, before.then(() => statDisk(path))]).then(([first, second]) => {
      if (sameDiskStamp(first, second)) rememberDiskStamp(path, content, first)
    })
  }, [statDisk])

  const noteLoaded = useCallback((content: string, statBefore?: Promise<DiskStamp | undefined>) => {
    setBaseline(content)
    const path = filePathRef.current
    if (path && statBefore) stampWhenSteady(path, content, statBefore)
  }, [setBaseline, stampWhenSteady])

  const isExternalReplace = useCallback(
    () => !!filePathRef.current && externalReplacePaths.has(filePathRef.current),
    [],
  )

  // Replace the buffer from a disk-derived string without it being mistaken for a
  // user edit. Returns false if there's no live model to write into.
  const replaceBuffer = useCallback((content: string): boolean => {
    const model = getModel()
    if (!model || model.isDisposed()) return false
    const path = filePathRef.current
    if (path) externalReplacePaths.add(path)
    try {
      model.setValue(content)
    } finally {
      if (path) externalReplacePaths.delete(path)
    }
    onExternalReplaceRef.current?.(content)
    return true
  }, [getModel])

  // All panels displaying the shared model must adopt its new baseline and
  // refresh their previews, even if another panel performed the winning read.
  useEffect(() => {
    const listener = (model: monaco.editor.ITextModel, content: string) => {
      if (getModel() !== model || model.isDisposed()) return
      setBaseline(content)
      clearDirty()
      setConflict(null)
      setShowDiff(false)
      onExternalReplaceRef.current?.(content)
    }
    const conflictListener = (model: monaco.editor.ITextModel, next: EditorConflict) => {
      if (getModel() !== model || model.isDisposed()) return
      // The file is back: only a deleted banner goes (a changed one stays to be answered).
      if (next === null) { setConflict(current => current?.kind === 'deleted' ? null : current); return }
      noteUserEdit()
      setConflict(next)
    }
    diskSyncListeners.add(listener)
    diskConflictListeners.add(conflictListener)
    return () => {
      diskSyncListeners.delete(listener)
      diskConflictListeners.delete(conflictListener)
    }
  }, [getModel, setBaseline, clearDirty, noteUserEdit])

  const notifyConflict = useCallback((next: EditorConflict) => {
    const model = getModel()
    if (!model || model.isDisposed()) return
    setConflict(next)
    diskConflictListeners.forEach(listener => listener(model, next))
  }, [getModel])

  const adoptDisk = useCallback((content: string) => {
    const model = getModel()
    if (!model || model.isDisposed()) return
    if (model.getValue() !== content) replaceBuffer(content)
    setBaseline(content)
    clearDirty()
    setConflict(null)
    setShowDiff(false)
    diskSyncListeners.forEach((listener) => listener(model, content))
  }, [getModel, replaceBuffer, setBaseline, clearDirty])

  const reloadFromDisk = useCallback(async (confirmDiscard: () => Promise<boolean>) => {
    const path = filePathRef.current
    if (!path || diffMode || reloadingRef.current) return
    const initial = beginDiskRead()
    if (!initial) return false
    const operation = {}
    reloadingRef.current = operation
    setIsReloading(true)
    setReloadMessage(null)
    setReloadError(null)
    try {
      let approvedVersion: number | undefined
      if (isDirtyRef.current) {
        const version = initial.model.getVersionId()
        if (!await confirmDiscard() || !initial.alive()) return
        approvedVersion = version
      }
      while (initial.alive()) {
        const read = beginDiskRead()
        if (!read) return
        const version = read.model.getVersionId()
        const content = await window.electronAPI.fsReadFile(path, workspaceId, true)
        if (!read.alive()) return
        if (!read.current()) continue // a newer event won; read disk again
        if ((isDirtyRef.current && approvedVersion !== read.model.getVersionId())
          || read.model.getVersionId() !== version) {
          const beforeConfirm = read.model.getVersionId()
          if (!await confirmDiscard() || !read.alive()) return
          approvedVersion = beforeConfirm
          continue // confirmation may take time; always re-read disk afterwards
        }
        const unchanged = read.model.getValue() === content
        adoptDisk(content)
        endUpdating() // a reopen's read this one superseded
        setReloadMessage(unchanged ? t('panels:editor.reload.unchanged') : t('panels:editor.reload.done'))
        return
      }
    } catch (err) {
      if (initial.alive()) {
        endUpdating()
        setReloadError(t('panels:editor.reload.failed', { error: shownText(String(err)) }))
      }
    } finally {
      if (reloadingRef.current === operation) {
        reloadingRef.current = null
        if (initial.alive()) setIsReloading(false)
      }
    }
  }, [diffMode, workspaceId, beginDiskRead, adoptDisk, endUpdating])

  // ---------------------------------------------------------------------------
  // Save (guarded)
  // ---------------------------------------------------------------------------

  const save = useCallback(async (): Promise<boolean> => {
    if (diffMode) return false
    const model = getModel()
    if (!model || model.isDisposed()) return false

    // Never write a buffer that failed to load — its contents are an empty
    // placeholder, and saving would truncate the real file.
    if (filePathRef.current && isLoadFailed(filePathRef.current)) {
      log.warn('[useFileSync] Refusing to save — file never loaded successfully:', filePathRef.current)
      return false
    }

    const content = model.getValue()

    // Untitled buffer: prompt for a destination via the native Save-As dialog.
    let targetPath = filePathRef.current
    let isInitialSave = false
    if (!targetPath) {
      const currentPanel = useAppStore
        .getState()
        .workspaces.find((w) => w.id === workspaceId)?.panels[panelId]
      const cleanTitle = currentPanel?.title !== undefined ? withoutDirtyMark(currentPanel.title).trim() : undefined
      const defaultName = cleanTitle && !isDefaultPanelTitle(currentPanel, cleanTitle) ? cleanTitle : t('panels:editor.save.defaultName')
      const sep = rootPath?.includes('\\') ? '\\' : '/'
      const defaultPath = rootPath ? `${rootPath}${sep}${defaultName}` : defaultName
      const chosen = await window.electronAPI.saveFileDialog({ defaultName, defaultPath })
      if (!chosen) return false
      targetPath = chosen
      isInitialSave = true
    }

    // External-change guard (watcher-independent): re-read before overwriting.
    // If the file changed on disk since we last synced AND that version differs
    // from our buffer, surface the conflict instead of clobbering it. Skipped for
    // the initial Save-As (no baseline) and when the read fails (deleted file →
    // fall through so a Save-to-restore re-creates it).
    if (!isInitialSave && baselineRef.current !== null) {
      let diskNow: string | null = null
      try {
        diskNow = await window.electronAPI.fsReadFile(targetPath, workspaceId, true)
      } catch {
        diskNow = null
      }
      if (shouldBlockOverwrite(baselineRef.current, diskNow, content)) {
        setConflict({ kind: 'changed', diskContent: diskNow ?? undefined })
        return false
      }
    }

    try {
      if (!isInitialSave && baselineRef.current !== null && baselineRef.current !== content) {
        await window.electronAPI.fsWriteFile(targetPath, content, workspaceId, panelId)
      } else {
        await window.electronAPI.fsWriteFile(targetPath, content, workspaceId)
      }
    } catch (err) {
      log.error('[useFileSync] Failed to save file:', untaggedError(err))
      return false
    }

    diskRequests.set(model, {}) // invalidate reads started before this save
    void window.electronAPI.workspaceView?.({ kind: 'editor', panel: panelId, saved: true })
    baselineRef.current = content
    rememberBaseline(targetPath, content)
    void statDisk(targetPath).then(stamp => rememberDiskStamp(targetPath, content, stamp))
    clearDirty()
    // clearDirty restores the title for an already-known path; for the initial
    // Save-As below we also set the freshly-derived name.
    const fileName = targetPath.split(/[\\/]/).pop() || t('common:defaults.panelTitle.untitled')
    useAppStore.getState().updatePanelTitle(workspaceId, panelId, fileName)

    if (isInitialSave) {
      filePathRef.current = targetPath
      useAppStore.getState().updatePanelFilePath(workspaceId, panelId, targetPath)
      useAppStore.getState().setPanelUnsavedContent(workspaceId, panelId, undefined)
      window.dispatchEvent(
        new CustomEvent('editor:panel-saved-as', {
          detail: { panelId, filePath: targetPath, title: fileName },
        }),
      )
    }
    return true
  }, [workspaceId, panelId, diffMode, rootPath, getModel, clearDirty, statDisk])

  // ---------------------------------------------------------------------------
  // Conflict resolutions
  // ---------------------------------------------------------------------------

  // Take the on-disk version, discarding the unsaved buffer edits.
  const reload = useCallback(() => {
    const content = conflict?.kind === 'changed' ? conflict.diskContent ?? '' : ''
    const model = getModel()
    if (model) diskRequests.set(model, {})
    adoptDisk(content)
  }, [conflict, getModel, adoptDisk])

  // Keep the unsaved buffer over the external version. Adopt the on-disk content
  // as the new baseline so the next save writes the buffer straight over it
  // instead of re-flagging the same conflict.
  const keepMine = useCallback(() => {
    if (conflict?.kind === 'changed' && conflict.diskContent !== undefined) {
      setBaseline(conflict.diskContent)
    }
    setShowDiff(false)
    setConflict(null)
  }, [conflict, setBaseline])

  // Merge both sides: baseline = common ancestor, buffer = mine, disk = theirs.
  // Non-overlapping edits combine cleanly; overlapping edits get conflict
  // markers. The result lands in the buffer (dirty) for the user to review and
  // save — nothing is written to disk here.
  const keepBoth = useCallback(() => {
    if (conflict?.kind !== 'changed') return
    const model = getModel()
    if (!model || model.isDisposed()) return
    const theirs = conflict.diskContent ?? ''
    const { merged } = threeWayMerge(baselineRef.current ?? '', model.getValue(), theirs, {
      mine: t('panels:editor.merge.mine'),
      theirs: t('panels:editor.merge.theirs'),
    })
    if (!replaceBuffer(merged)) return
    noteUserEdit()
    // Disk still holds `theirs`; make it the baseline so saving the merged buffer
    // passes the guard (disk === baseline) and writes cleanly.
    setBaseline(theirs)
    setShowDiff(false)
    setConflict(null)
  }, [conflict, getModel, replaceBuffer, noteUserEdit, setBaseline])

  // Re-create a deleted file from the buffer contents.
  const saveToRestore = useCallback(async () => {
    const ok = await save()
    if (ok) {
      setShowDiff(false)
      setConflict(null)
    }
  }, [save])

  // Dismiss without resolving (deleted-conflict Dismiss). The buffer stays dirty
  // so the close-confirm still protects it.
  const dismiss = useCallback(() => {
    setShowDiff(false)
    setConflict(null)
  }, [])

  // ---------------------------------------------------------------------------
  // Reconcile the buffer against disk
  // ---------------------------------------------------------------------------

  // Apply a fresh on-disk version after an external event KNOWN to have changed
  // disk: silently reload a clean buffer, or raise a `changed` conflict when the
  // buffer is dirty so unsaved edits aren't lost.
  const applyDiskContent = useCallback((content: string) => {
    const model = getModel()
    if (!model || model.isDisposed()) return
    // Disk already matches the buffer (e.g. our own save fired the event) —
    // nothing diverges, so clear any stale conflict and skip the reset.
    if (model.getValue() === content) {
      adoptDisk(content)
      return
    }
    if (isDirtyRef.current) {
      // Nothing typed since the buffer last matched disk: it is marked unsaved only
      // because its file was deleted (kept as unsaved work), or the edits were undone.
      // The file made again is followed, as a clean editor follows a change (GAP-038).
      if (model.getValue() === baselineRef.current) {
        adoptDisk(content)
        return
      }
      // Disk still holds what this buffer last synced with (its own save, reported
      // after more typing; over a server's watch that is a round trip late, or the
      // file made again as it was): nothing diverged, so the edits stay with no
      // conflict, and a deleted banner goes.
      if (content === baselineRef.current) {
        diskConflictListeners.forEach(listener => listener(model, null))
        return
      }
      notifyConflict({ kind: 'changed', diskContent: content })
      return
    }
    adoptDisk(content)
  }, [getModel, adoptDisk, notifyConflict])

  // Reconcile the buffer with disk when a warm cached model is reattached on
  // reopen: while the panel was closed no watcher kept it current, so the buffer
  // may be stale-but-clean or hold unsaved edits. Recover the baseline the model
  // was last synced with (kept in the model cache) to tell those apart safely:
  //   • clean buffer, disk moved → silent reload (the buffer catches up)
  //   • unsaved edits, disk moved → `changed` conflict (never clobber edits)
  //   • disk unchanged            → leave the buffer, just restore the dirty dot
  //
  // A reopened clean copy may be out of date (REQ-017): it is read-only until the
  // read lands, then current text, editable and no strip arrive in one render. When
  // a stat shows the file unchanged since its baseline was read, it is editable as
  // soon as the stat answers; the read still runs and reaches it as a live change.
  // A copy with unsaved edits stays editable; disk changes reach it as a conflict.
  const resyncFromDisk = useCallback(async (options: { reopened?: boolean } = {}): Promise<ResyncResult | undefined> => {
    const path = filePathRef.current
    if (!path || diffMode) return
    const model = getModel()
    if (!model || model.isDisposed()) return
    const baseline = getBaseline(path)
    if (baseline === undefined) return // unknown baseline → don't risk a reload
    baselineRef.current = baseline
    const buffer = model.getValue()
    const dirty = buffer !== baseline
    // A warm reopen starts a fresh hook (isDirty=false); restore the marker so a
    // genuinely-dirty buffer is treated as such by the reconcile below and the UI.
    if (dirty && !isDirtyRef.current) noteUserEdit()
    const read = beginDiskRead()
    if (!read) return
    const reopenedClean = options.reopened && !dirty
    const known = reopenedClean ? getDiskStamp(path) : undefined
    let guard = reopenedClean ? beginUpdating() : undefined
    const before = statDisk(path)
    // The stat is one small round trip; the read may be megabytes over a slow link.
    if (guard && known && sameDiskStamp(known, await before)) {
      endUpdating(guard)
      guard = undefined
    }
    let disk: string
    try {
      disk = await window.electronAPI.fsReadFile(path, workspaceId, true)
    } catch (error) {
      if (!reopenedClean) {
        if (read.current()) endUpdating() // a reopen's read this one superseded
        return // unsaved edits stay in view; the live watcher handles the file
      }
      if (guard) endUpdating(guard)
      // A clean reopened copy says the file can't be read.
      return read.alive() ? { ok: false, error } : undefined
    }
    if (read.current() && disk !== baseline) applyDiskContent(disk)
    // Superseded by a change's read: that read brings the current text and ends it.
    if (read.current()) endUpdating()
    if (read.current()) stampWhenSteady(path, disk, before)
    return { ok: true }
  }, [workspaceId, diffMode, getModel, noteUserEdit, applyDiskContent, beginDiskRead, beginUpdating, endUpdating, statDisk, stampWhenSteady])

  // Pi explicitly invalidates files after tool completion, independently of
  // filesystem notifications. Keep the model/panel mounted so preview mode and
  // the surrounding sidebar/layout stay intact.
  useEffect(() => window.electronAPI.onAgentFilesChanged?.((event) => {
    const path = filePathRef.current
    if (!path || diffMode || event.workspaceId !== workspaceId
      || parseLocator(path).runtimeId !== event.runtimeId) return
    if (event.paths && !event.paths.some(changed => changed.replace(/\\/g, '/') === path.replace(/\\/g, '/'))) return
    void resyncFromDisk()
  }), [workspaceId, diffMode, resyncFromDisk])

  // ---------------------------------------------------------------------------
  // Watch the file on disk for external edits / deletion
  // ---------------------------------------------------------------------------

  useEffect(() => {
    if (!filePath || !rootPath || diffMode) return
    // A joined or remote workspace's root and file are locators on the server: the root
    // is watched there (the served watch the Explorer shares) and each event names the
    // file by locator (Always-On Server Fixes REQ-012, GAP-028).
    // The folder watch can be late when the OS's file events are (fseventsd busy on
    // macOS), so the editor also looks at its own file (diskCheck, GAP-046); both
    // reach the same handler.
    let disposed = false

    const onDiskChange = (type: DiskChange) => {
      // Claim the request when the EVENT arrives, before a deletion timer.
      // A later create/update invalidates that timer and any in-flight read.
      const read = beginDiskRead()
      if (!read) return
      // A reopen's read-only state this read supersedes: this read ends it, even if the
      // watch is torn down first while the file stays open (GAP-035).
      const reopening = updatingRef.current ?? undefined
      const endReopening = () => { if (reopening) endUpdating(reopening) }
      const reconcile = () => {
        if (disposed) { endReopening(); return }
        if (!read.current()) return
        // The content read is stamped, as an open's read is, so a reopen of it is
        // editable at once (REQ-017 AC3); this read supersedes the open's own.
        const before = statDisk(filePath)
        // A reopen's read this one superseded left its copy read-only: what this
        // read brings ends that (the reopen's own read no longer may).
        const readDisk = () => window.electronAPI.fsReadFile(filePath, workspaceId, true)
          .then((content) => {
            if (disposed) {
              // Torn down with the same file open (its effect's other inputs changed):
              // what was read is still the newest read of this buffer, so it is shown.
              if (mountedRef.current && read.claimed() && filePathRef.current === filePath && getModel() === read.model && !read.model.isDisposed()) applyDiskContent(content)
              endReopening()
              return
            }
            if (!read.current()) return
            applyDiskContent(content)
            endUpdating()
            stampWhenSteady(filePath, content, before)
          })
          .catch(() => {
            if (disposed) { endReopening(); return }
            if (!read.current()) return
            endUpdating()
            if (type !== 'delete') return
            noteUserEdit()
            notifyConflict({ kind: 'deleted' })
          })
        void readDisk()
      }
      if (type === 'delete') window.setTimeout(reconcile, 150)
      else reconcile()
    }

    const stop = watchFsRoot(
      rootPath,
      (event) => { if (sameLocatedFile(event.path, filePath)) onDiskChange(event.type) },
      workspaceId,
    )
    const stopCheck = startDiskCheck({
      stat: () => statDisk(filePath),
      probe: () => window.electronAPI.fsProbe(filePath, workspaceId).then(probe => probe.status),
      knownStamp: () => getDiskStamp(filePath),
      reachable: () => {
        const workspace = useAppStore.getState().workspaces.find(item => item.id === workspaceId)
        return ['local', 'connected'].includes(workspaceRuntime(workspace).status)
      },
      onChange: onDiskChange,
    })

    return () => {
      disposed = true
      stop()
      stopCheck()
    }
  }, [filePath, rootPath, workspaceId, diffMode, getModel, applyDiskContent, noteUserEdit, beginDiskRead, notifyConflict, statDisk, stampWhenSteady, endUpdating])

  // Reset conflict state when the panel switches files (a single EditorPanel
  // mount is reused across dock tabs, so stale conflict UI must not carry over).
  useEffect(() => {
    isDirtyRef.current = false
    baselineRef.current = null
    endUpdating()
    setConflict(null)
    setShowDiff(false)
    setIsReloading(false)
    setReloadMessage(null)
    setReloadError(null)
  }, [filePath, endUpdating])
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (updatingRef.current) window.clearTimeout(updatingRef.current.timer)
      updatingRef.current = null
    }
  }, [])

  const openDiff = useCallback(() => setShowDiff(true), [])
  const closeDiff = useCallback(() => setShowDiff(false), [])

  return {
    filePathRef,
    isDirtyRef,
    conflict,
    showDiff,
    openDiff,
    closeDiff,
    noteLoaded,
    statDisk,
    noteUserEdit,
    isExternalReplace,
    save,
    resyncFromDisk,
    updating,
    reloadFromDisk,
    isReloading,
    reloadMessage,
    reloadError,
    reload,
    keepMine,
    keepBoth,
    saveToRestore,
    dismiss,
  }
}
