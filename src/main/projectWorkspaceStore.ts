import { containedStateFolder } from './serve/serverFolders'
import { englishT } from '../shared/i18n'
import { restoreDirectories } from './workspaceReferences'
import { isValidWorkspace, checkFormat, readOptional, previewLegacyLayout } from './workspaceFormat'
import { storeReference, resolveReference } from '../shared/workspaceReference'
import { BRAND } from '../shared/brand'
import { ipcMain } from 'electron'
import fs from 'fs/promises'
import fsSync from 'fs'
import crypto from 'crypto'
import path from 'path'
import log from './logger'
import { KeyedLock } from './keyedLock'
import {
  PROJECT_STATE_SAVE,
  PROJECT_STATE_LOAD,
  WORKSPACE_EXTERNAL_EDIT,
  WORKSPACE_EXTERNAL_EDIT_DISMISS,
} from '../shared/ipc-channels'
import { holdsProjectLock, acquireProjectLock } from './projectLock'
import { writeTextAtomic, writeTextAtomicSync } from './writeJsonAtomic'
import { isPlainObject } from './jsonUtils'
import { quarantineCorruptFile } from './quarantineCorruptFile'
import type { ProjectWorkspaceFile, ProjectSessionFile, WorktreeMeta } from '../shared/types'
import { broadcastToAll, getWindowType, windowFromEvent } from './windowRegistry'
import { mainWindowOwnsRoot } from './workspaceManager'
import { ensureCateGitignore, CATE_GITIGNORE_CONTENT } from './projectStateGitignore'
import { isLocalLocator, parseLocator } from '../shared/runtimeLocator'
import { isLayoutLive } from './workspaceModel/liveFolders'
import { workspaceFileRuntime } from './workspaceFileRuntime'
import { PROJECT_DIR } from '../shared/brandFolders'
import { carryUnknownWorkspaceFields, carryUnknownSessionFields, parseExisting } from './carryUnknownFields'
import { getScreenState, setScreenState } from './workspaceStateStore'
import { screenStateOf, withScreenState } from './serve/screenState'

const CATE_DIR = PROJECT_DIR
const WORKSPACE_FILE = 'workspace.json'
const SESSION_FILE = 'session.json'

function cateDir(rootPath: string): string {
  return path.join(rootPath, CATE_DIR)
}

function workspacePath(rootPath: string): string {
  return path.join(rootPath, CATE_DIR, WORKSPACE_FILE)
}

function sessionPath(rootPath: string): string {
  return path.join(rootPath, CATE_DIR, SESSION_FILE)
}

// ---------------------------------------------------------------------------
// External-edit guard for workspace.json
//
// workspace.json is committable and may be edited on disk (by hand or another
// tool) while Cate is running. But the renderer also autosaves the live layout
// back over it (~30s + on quit), which would clobber any such edit. To prevent
// that, we remember the hash of the content we last wrote/read per project;
// before any autosave overwrite we compare it against what's on disk. A mismatch means the file was edited
// behind our back, so we skip the overwrite and preserve the edit until the
// user reloads the workspace from disk.
// ---------------------------------------------------------------------------

const lastWrittenWorkspaceHash = new Map<string, string>()

function hashContent(content: string): string {
  return crypto.createHash('sha1').update(content).digest('hex')
}

/** Told after each workspace file written here: a window's save or the layout
 *  model's change (the server's list keeps its name and canvases, REQ-008 AC1). */
const workspaceSavedListeners = new Set<(rootPath: string, workspace: ProjectWorkspaceFile) => void>()
export function onWorkspaceFileSaved(listener: (rootPath: string, workspace: ProjectWorkspaceFile) => void): () => void {
  workspaceSavedListeners.add(listener)
  return () => { workspaceSavedListeners.delete(listener) }
}
function tellWorkspaceFileSaved(rootPath: string, workspace: ProjectWorkspaceFile): void {
  for (const listener of workspaceSavedListeners) {
    try { listener(rootPath, workspace) } catch (err) { log.warn('projectWorkspaceStore: a saved listener failed: %O', err) }
  }
}

/** Record the hash of the exact content now living on disk for this project. */
function rememberWorkspaceContent(rootPath: string, content: string): void {
  lastWrittenWorkspaceHash.set(rootPath, hashContent(content))
}

/**
 * True iff the on-disk workspace.json differs from what we last wrote/read —
 * i.e. it was edited externally and an autosave would clobber that edit. When
 * we've never tracked this project, or the file is gone, returns false (nothing
 * to protect, let the write proceed).
 */
function workspaceEditedExternallyAsync(rootPath: string): Promise<boolean> {
  const known = lastWrittenWorkspaceHash.get(rootPath)
  if (known === undefined) return Promise.resolve(false)
  return fs
    .readFile(workspacePath(rootPath), 'utf-8')
    .then((current) => hashContent(current) !== known)
    .catch(() => false)
}

function workspaceEditedExternallySync(rootPath: string): boolean {
  const known = lastWrittenWorkspaceHash.get(rootPath)
  if (known === undefined) return false
  try {
    return hashContent(fsSync.readFileSync(workspacePath(rootPath), 'utf-8')) !== known
  } catch {
    return false
  }
}

// The tmp+rename mechanics live in the shared writeJsonAtomic primitive (which
// uniquifies each tmp as `<file>.<pid>.<seq>.tmp`); these wrappers add the
// `.cate` recovery tier on top: back up the current file by *copying* (not
// renaming) it to `<file>.bak` — so the primary never vanishes if the write
// races a concurrent writer — before renaming the new content into place.
// `.bak` is what the issue #220 prefer-richer load reads.
async function atomicWriteWithBak(filePath: string, json: string): Promise<void> {
  await fs.copyFile(filePath, filePath + '.bak').catch(() => {})
  await writeTextAtomic(filePath, json)
}

function atomicWriteWithBakSync(filePath: string, json: string): void {
  try { fsSync.copyFileSync(filePath, filePath + '.bak') } catch { /* no current file to back up */ }
  writeTextAtomicSync(filePath, json)
}

async function tryReadJson<T>(filePath: string): Promise<T | null> {
  let data: string
  try {
    data = await fs.readFile(filePath, 'utf-8')
  } catch {
    return null
  }
  try {
    return JSON.parse(data) as T
  } catch {
    // The file exists but is unparseable: quarantine it so the broken content
    // survives for recovery (the .bak tier handles the actual load fallback).
    const backup = quarantineCorruptFile(filePath)
    log.warn('Corrupt JSON at %s%s; ignoring', filePath, backup ? `, backed up to ${backup}` : '')
    return null
  }
}

// Count of canvas nodes in a workspace file, or -1 when the value isn't a
// readable workspace. Used by the data-loss guards (issue #220) to compare the
// richness of two candidate files / an incoming write vs. what's on disk.
function workspaceNodeCount(data: unknown): number {
  if (!isValidWorkspace(data)) return -1
  // Total canvas nodes across every canvas (primary + secondary). The richness
  // comparison only cares about the aggregate count, not which canvas owns them.
  const canvases = (data as ProjectWorkspaceFile).canvases
  if (!canvases) return 0
  let count = 0
  for (const canvas of Object.values(canvases)) {
    count += Object.keys(canvas.canvasNodes ?? {}).length
  }
  return count
}

// A layout whose canvases the user emptied, or any with windows on one: not the
// momentarily empty canvas the guards below are for.
function isIntendedLayout(data: unknown): data is ProjectWorkspaceFile {
  return workspaceNodeCount(data) > 0 || (isValidWorkspace(data) && data.canvasesEmptied === true)
}

// True when writing `incoming` over the workspace.json at `rootPath` would replace a non-empty saved canvas with an empty one — the
// issue #220 data-loss footgun. The async variant reads the richest of
// primary/.bak so a momentarily-empty primary still counts the .bak's nodes;
// the sync variant keeps the quit-time fallback (saveProjectStateSync) honest
// without an await.
async function wouldEmptyOverwriteWorkspace(rootPath: string, incoming: ProjectWorkspaceFile): Promise<boolean> {
  if (isIntendedLayout(incoming)) return false
  const existing = await readWorkspaceWithFallback(workspacePath(rootPath))
  return workspaceNodeCount(existing) > 0
}

function wouldEmptyOverwriteWorkspaceSync(rootPath: string, incoming: ProjectWorkspaceFile): boolean {
  if (isIntendedLayout(incoming)) return false
  try {
    const existing = JSON.parse(fsSync.readFileSync(workspacePath(rootPath), 'utf-8'))
    if (isIntendedLayout(existing)) return workspaceNodeCount(existing) > 0
  } catch {
    /* primary missing/corrupt — fall through to the .bak check */
  }
  // The primary may already have been emptied by an earlier live write; the
  // rich canvas survives in .bak. Consult it so the quit-time flush never
  // copies an empty primary over a good .bak.
  try {
    const bak = JSON.parse(fsSync.readFileSync(workspacePath(rootPath) + '.bak', 'utf-8'))
    return workspaceNodeCount(bak) > 0
  } catch {
    return false
  }
}

// Recovery tiers are primary then .bak. The shared atomic writer never leaves a
// fixed `<file>.tmp` behind — it uniquifies each tmp as `<file>.<pid>.<seq>.tmp`
// — so reading that stale name only ever found nothing.
// When a validator is given, a parseable-but-invalid primary also falls through
// to the .bak tier instead of masking a still-good backup.
async function tryReadWithFallback<T>(filePath: string, isValid?: (v: unknown) => boolean): Promise<T | null> {
  const result = await tryReadJson<T>(filePath)
  if (result && (!isValid || isValid(result))) return result
  const bak = await tryReadJson<T>(filePath + '.bak')
  if (bak && (!isValid || isValid(bak))) return bak
  return null
}

// Sweep orphaned `<file>.<pid>.<seq>.tmp` files next to `filePath`. A crash
// between writeFile and rename can leave these behind; they're never re-read
// (recovery is primary/.bak), so left alone they'd accumulate forever.
async function cleanOrphanedTmpFiles(filePath: string): Promise<void> {
  const dir = path.dirname(filePath)
  const base = path.basename(filePath)
  const tmpPattern = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.\\d+\\.\\d+\\.tmp$`)
  try {
    const entries = await fs.readdir(dir)
    await Promise.all(
      entries
        .filter((name) => tmpPattern.test(name))
        .map((name) => fs.unlink(path.join(dir, name)).catch(() => {})),
    )
  } catch {
    /* dir gone or unreadable — nothing to sweep */
  }
}

// Workspace-aware read (issue #220): a valid, non-empty primary is authoritative
// even when .bak has more nodes (the difference may be a legitimate deletion).
// Fall back only when the primary is invalid, or empty without the user having
// emptied it and the backup is not, which still recovers the original empty-workspace wipe without resurrecting older panels on every load.
async function readWorkspaceWithFallback(filePath: string): Promise<ProjectWorkspaceFile | null> {
  const [primary, backup] = await Promise.all([
    tryReadJson<ProjectWorkspaceFile>(filePath),
    tryReadJson<ProjectWorkspaceFile>(filePath + '.bak'),
  ])
  if (isIntendedLayout(primary)) return primary
  if (workspaceNodeCount(backup) > 0 || !primary || !isValidWorkspace(primary)) return isValidWorkspace(backup) ? backup : null
  return primary
}

// Session consumers include the windowless server and worktree listeners.
// Convert on the disk boundary so neither consumer needs the renderer.
function sessionPaths(root: string, session: ProjectSessionFile, mode: 'save' | 'load'): ProjectSessionFile {
  const convert = mode === 'save' ? storeReference : resolveReference
  const panels = Object.fromEntries(Object.entries(session.panels ?? {}).map(([id, panel]) => {
    const copy = { ...panel }
    if (panel.workingDirectory) copy.workingDirectory = convert(root, panel.workingDirectory)
    if (panel.agentSession?.cwd) {
      const cwd = convert(root, panel.agentSession.cwd)
      copy.agentSession = cwd ? { ...panel.agentSession, cwd } : undefined
    }
    return [id, copy]
  }))
  const worktrees = session.worktrees?.flatMap(tree => {
    if (typeof tree?.path !== 'string') return []
    const path = convert(root, tree.path)
    return path ? [{ ...tree, path }] : []
  })
  const dockWindows = session.dockWindows?.map(dock => {
    const copy = structuredClone(dock)
    for (const panel of Object.values(copy.panels ?? {})) {
      if (panel.filePath) panel.filePath = convert(root, panel.filePath)
      if (panel.cwd) panel.cwd = convert(root, panel.cwd)
    }
    if (copy.terminalCwds) for (const [id, cwd] of Object.entries(copy.terminalCwds)) {
      copy.terminalCwds[id] = convert(root, cwd) ?? (mode === 'save' ? '.' : root)
    }
    return copy
  })
  return { ...session, panels, ...(worktrees ? { worktrees } : {}), ...(dockWindows ? { dockWindows } : {}) }
}

function isValidSession(data: unknown): data is ProjectSessionFile {
  if (!isPlainObject(data)) return false
  if (data.version !== 1 || !isPlainObject(data.panels)) return false
  for (const panel of Object.values(data.panels)) {
    if (!isPlainObject(panel)) return false
  }
  if (data.dockWindows !== undefined) {
    if (!Array.isArray(data.dockWindows)) return false
    for (const dw of data.dockWindows) {
      if (!isPlainObject(dw) || !isPlainObject(dw.panels)) return false
    }
  }
  if (data.worktrees !== undefined && !Array.isArray(data.worktrees)) return false
  return true
}

// Core local save: serializes the per-root write and applies both disk-boundary
// guards (external-edit + issue #220 empty-overwrite) before touching
// workspace.json. The live PROJECT_STATE_SAVE handler is the only caller; it
// records `lastSavedProjectStates` / acquires the project lock first, then
// hands the queued write here. Exposed for the production-path tests.
/** Told after a local workspace's session.json is written, with its worktree list
 *  (Always-On Server REQ-007 AC2: a joined screen gets the server's worktrees). */
const sessionWorktreeListeners = new Set<(rootPath: string, worktrees: WorktreeMeta[]) => void>()

/** Follow every local session.json write's worktree list; returns the stop. */
export function onSessionWorktreesSaved(listener: (rootPath: string, worktrees: WorktreeMeta[]) => void): () => void {
  sessionWorktreeListeners.add(listener)
  return () => { sessionWorktreeListeners.delete(listener) }
}

function tellSessionWorktrees(rootPath: string, session: ProjectSessionFile): void {
  for (const listener of sessionWorktreeListeners) {
    try { listener(rootPath, session.worktrees ?? []) } catch (error) { log.warn('[session] a worktree listener failed: %O', error) }
  }
}

export async function saveProjectStateLocal(
  rootPath: string,
  workspace: ProjectWorkspaceFile,
  session: ProjectSessionFile,
  opts: { layoutHeld?: boolean } = {},
): Promise<void> {
  await enqueueLocalSave(rootPath, async () => {
    // Autosaves must never recreate a workspace that was moved or removed.
    if (!(await fs.stat(rootPath).catch(() => null))?.isDirectory()) return
    await ensureCateGitignore(cateDir(rootPath))
    // Fields another release wrote and this one doesn't know are kept (INV-12).
    const [wsOnDisk, sessOnDisk] = await Promise.all([
      fs.readFile(workspacePath(rootPath), 'utf-8').catch(() => null),
      fs.readFile(sessionPath(rootPath), 'utf-8').catch(() => null),
    ])
    const wsJson = JSON.stringify(carryUnknownWorkspaceFields(workspace, parseExisting(wsOnDisk)), null, 2)
    const sessJson = JSON.stringify(carryUnknownSessionFields(sessionPaths(rootPath, session, 'save'), parseExisting(sessOnDisk)), null, 2)
    // session.json is machine-local and never hand-edited, so always write it.
    const writes: Promise<void>[] = [atomicWriteWithBak(sessionPath(rootPath), sessJson)]
    if (opts.layoutHeld) {
      // The layout model writes the layout (Always-On Server REQ-019): this
      // window's changes reached it as intents.
    } else if (await workspaceEditedExternallyAsync(rootPath)) {
      // Hold the overwrite and ask the renderer to prompt for a reload. The
      // file stays steady until the user reloads or dismisses the prompt.
      log.info('Skipping workspace.json overwrite for %s — edited externally; prompting reload', cateDir(rootPath))
      broadcastToAll(WORKSPACE_EXTERNAL_EDIT, { rootPath })
    } else if (await wouldEmptyOverwriteWorkspace(rootPath, workspace)) {
      // Data-loss backstop (issue #220): never overwrite a non-empty saved
      // canvas with an empty one. A renderer-side race while activating a
      // deferred (non-selected) workspace can momentarily serialize an empty
      // canvas; without this guard that empty snapshot clobbers the good
      // workspace.json and the loss is permanent — the empty file is still
      // structurally "valid", so the .bak fallback is never consulted on the
      // next load. This disk-boundary guard is the backstop that also covers
      // deferred/non-selected workspaces serializing a momentarily-empty canvas.
      log.warn('Refusing to overwrite a non-empty canvas with an empty one for %s (issue #220 guard)', cateDir(rootPath))
    } else {
      writes.push(atomicWriteWithBak(workspacePath(rootPath), wsJson).then(() => { rememberWorkspaceContent(rootPath, wsJson); tellWorkspaceFileSaved(rootPath, workspace) }))
    }
    await Promise.all(writes)
    tellSessionWorktrees(rootPath, session)
    log.debug('Project state saved to %s', cateDir(rootPath))
  })
}

export async function loadProjectState(rootPath: string): Promise<{
  workspace: ProjectWorkspaceFile
  session: ProjectSessionFile | null
} | null> {
  if (!await containedStateFolder(rootPath)) throw new Error(englishT('main:workspaceFormat.invalid'))
  const local = { readFile: (file: string) => fs.readFile(file, 'utf8'), canonical: (file: string) => fs.realpath(file) }
  const format = checkFormat(await readOptional(local, path.join(cateDir(rootPath), 'format.json')))
  let ws = await readWorkspaceWithFallback(workspacePath(rootPath))
  if (!ws || !isValidWorkspace(ws)) return null
  // Track the on-disk content so a later autosave can tell our own writes apart
  // from an external edit. Hash the raw file (not a re-serialization) so the
  // comparison is byte-exact.
  await fs
    .readFile(workspacePath(rootPath), 'utf-8')
    .then((raw) => rememberWorkspaceContent(rootPath, raw))
    .catch(() => {})
  let sess = await tryReadWithFallback<ProjectSessionFile>(sessionPath(rootPath), isValidSession)
  if (!format || format.formatVersion === 1) {
    const chats = await readOptional(local, path.join(cateDir(rootPath), 'chats.json'))
    const skills = await readOptional(local, path.join(cateDir(rootPath), 'skills.json'))
    const preview = await previewLegacyLayout(rootPath, ws, sess ?? { version: 1, panels: {} }, chats, skills, local)
    ws = preview.workspace
    if (sess) sess = preview.session
  }
  await restoreDirectories(rootPath, ws, sess, async target => {
    const [base, actual] = await Promise.all([fs.realpath(rootPath), fs.realpath(target)])
    return storeReference(base, actual) !== actual && (await fs.stat(actual)).isDirectory()
  })
  // Sweep any orphaned tmp files a crashed write may have left behind.
  await Promise.all([
    cleanOrphanedTmpFiles(workspacePath(rootPath)),
    cleanOrphanedTmpFiles(sessionPath(rootPath)),
  ])
  return {
    workspace: ws,
    session: sess && sessionPaths(rootPath, sess, 'load'),
  }
}

// Last-saved JSON for sync fallback on quit
const lastSavedProjectStates: Map<string, { workspace: string; session: string }> = new Map()

export function saveProjectStateSync(): void {
  for (const [rootPath, saved] of lastSavedProjectStates) {
    let { workspace, session } = saved
    try {
      if (!fsSync.existsSync(rootPath)) continue
      const readOnDisk = (file: string): string | null => {
        try { return fsSync.readFileSync(file, 'utf-8') } catch { return null }
      }
      const dir = cateDir(rootPath)
      const marker = checkFormat(readOnDisk(path.join(dir, 'format.json')))
      if ((!marker || marker.formatVersion === 1) && fsSync.existsSync(path.join(dir, 'recovery/v1/pending.json'))) continue
      session = JSON.stringify(carryUnknownSessionFields(sessionPaths(rootPath, JSON.parse(session) as ProjectSessionFile, 'save'), parseExisting(readOnDisk(sessionPath(rootPath)))), null, 2)
      atomicWriteWithBakSync(sessionPath(rootPath), session)
      if (workspaceEditedExternallySync(rootPath)) {
        log.info('Skipping workspace.json sync overwrite for %s — edited externally', cateDir(rootPath))
      } else if (wouldEmptyOverwriteWorkspaceSync(rootPath, JSON.parse(workspace) as ProjectWorkspaceFile)) {
        // issue #220 guard: don't let the quit-time fallback flush an empty
        // canvas over a good one (mirrors the async saveProjectStateLocal guard).
        log.warn('Refusing empty workspace.json sync overwrite for %s (issue #220 guard)', cateDir(rootPath))
      } else {
        workspace = JSON.stringify(carryUnknownWorkspaceFields(JSON.parse(workspace) as ProjectWorkspaceFile, parseExisting(readOnDisk(workspacePath(rootPath)))), null, 2)
        atomicWriteWithBakSync(workspacePath(rootPath), workspace)
        rememberWorkspaceContent(rootPath, workspace)
      }
    } catch (err) {
      log.warn('Sync project state save failed for %s: %O', rootPath, err)
    }
  }
}

/**
 * Change a local workspace's saved layout from main, with no window drawing it
 * (Always-On Server REQ-007, the windowless workspace model): read what is on
 * disk, apply `change`, write it back, in the same queue as window saves so
 * the two never interleave. `change` returns null to leave the file as it is.
 * The quit-time fallback copy follows, so a window's older layout isn't
 * flushed over the change at quit.
 */
export async function updateWorkspaceFromModel(
  rootPath: string,
  change: (current: ProjectWorkspaceFile | null) => ProjectWorkspaceFile | null,
): Promise<ProjectWorkspaceFile | null> {
  let result: ProjectWorkspaceFile | null = null
  await enqueueLocalSave(rootPath, async () => {
    if (!(await fs.stat(rootPath).catch(() => null))?.isDirectory()) return
    const current = await readWorkspaceWithFallback(workspacePath(rootPath))
    const next = change(current && isValidWorkspace(current) ? current : null)
    result = next ?? current
    if (!next) return
    await fs.mkdir(cateDir(rootPath), { recursive: true })
    await ensureCateGitignore(cateDir(rootPath))
    const wsOnDisk = await fs.readFile(workspacePath(rootPath), 'utf-8').catch(() => null)
    const wsJson = JSON.stringify(carryUnknownWorkspaceFields(next, parseExisting(wsOnDisk)), null, 2)
    await atomicWriteWithBak(workspacePath(rootPath), wsJson)
    rememberWorkspaceContent(rootPath, wsJson)
    const saved = lastSavedProjectStates.get(rootPath)
    if (saved) lastSavedProjectStates.set(rootPath, { ...saved, workspace: wsJson })
    tellWorkspaceFileSaved(rootPath, next)
  })
  return result
}

/**
 * Change a local workspace's saved session (session.json) from main, with no
 * window (Always-On Server REQ-007 AC3: a coding agent's new worktree is kept
 * with the workspace). Same queue as window saves; a missing session starts
 * empty; `change` returns null to leave it. The quit-time fallback copy
 * follows, so a window's older session isn't flushed over the change at quit.
 */
export async function updateSessionFromModel(
  rootPath: string,
  change: (current: ProjectSessionFile) => ProjectSessionFile | null,
): Promise<void> {
  await enqueueLocalSave(rootPath, async () => {
    if (!(await fs.stat(rootPath).catch(() => null))?.isDirectory()) return
    const current = await tryReadWithFallback<ProjectSessionFile>(sessionPath(rootPath), isValidSession)
    const next = change(current ? sessionPaths(rootPath, current, 'load') : { version: 1, panels: {} })
    if (!next) return
    await fs.mkdir(cateDir(rootPath), { recursive: true })
    await ensureCateGitignore(cateDir(rootPath))
    const sessOnDisk = await fs.readFile(sessionPath(rootPath), 'utf-8').catch(() => null)
    const sessJson = JSON.stringify(carryUnknownSessionFields(sessionPaths(rootPath, next, 'save'), parseExisting(sessOnDisk)), null, 2)
    await atomicWriteWithBak(sessionPath(rootPath), sessJson)
    tellSessionWorktrees(rootPath, next)
    const saved = lastSavedProjectStates.get(rootPath)
    if (saved) lastSavedProjectStates.set(rootPath, { ...saved, session: sessJson })
  })
}

// Serialize saves per root. Overlapping saves race both disk and the remembered
// hash guard, so they share the same keyed queue used by other main-process
// lifecycle managers.
const saveQueues = new KeyedLock()

async function checkWritableFormat(files: { readFile(file: string): Promise<string> }, dir: string) {
  const marker = checkFormat(await readOptional(files, dir + '/format.json'))
  if ((!marker || marker.formatVersion === 1) && await readOptional(files, dir + '/recovery/v1/pending.json') !== null) {
    throw new Error(englishT('main:workspaceFormat.conflict', { recovery: dir + '/recovery/v1' }))
  }
}

function enqueueLocalSave(rootPath: string, task: () => Promise<void>): Promise<void> {
  return saveQueues.run(rootPath, async () => {
    if (!await containedStateFolder(rootPath)) throw new Error(englishT('main:workspaceFormat.invalid'))
    await checkWritableFormat({ readFile: file => fs.readFile(file, 'utf8') }, cateDir(rootPath))
    await task()
  })
}

// ---------------------------------------------------------------------------
// Remote (cate-runtime://) project state.
//
// A remote workspace's tree lives on a runtime, so its `.cooperate/` files are
// written next to the remote repo THROUGH the runtime file API — the same
// `.cooperate/workspace.json` + `session.json` layout as local, just over RPC. This
// is what lets remote and local round-trip identically (open/close/reopen).
//
// The local-only machinery does NOT apply here: there's no sync quit-time path
// over an async RPC, the project lock guards local multi-instance writes, and
// the external-edit SHA guard is tied to the local chokidar watcher. Remote
// keeps the data-loss backstop (don't clobber a non-empty canvas with an empty
// one) and writes the same `.cooperate/.gitignore`.
// ---------------------------------------------------------------------------

function remoteCateTargets(rootPath: string) {
  const { runtime, path: base } = workspaceFileRuntime(rootPath)
  const dir = path.posix.join(base, CATE_DIR)
  return {
    runtime,
    cateDir: dir,
    workspaceFile: path.posix.join(dir, WORKSPACE_FILE),
    sessionFile: path.posix.join(dir, SESSION_FILE),
    gitignoreFile: path.posix.join(dir, '.gitignore'),
  }
}

async function saveProjectStateRemote(
  rootPath: string,
  workspace: ProjectWorkspaceFile,
  session: ProjectSessionFile,
): Promise<void> {
  const { runtime, workspaceFile, sessionFile, gitignoreFile } = remoteCateTargets(rootPath)

  // Data-loss backstop (issue #220), mirrored for remote: never overwrite a
  // non-empty saved canvas with an empty one.
  if (!isIntendedLayout(workspace)) {
    const existing = await runtime.file
      .readFile(workspaceFile)
      .then((raw) => JSON.parse(raw) as unknown)
      .catch(() => null)
    if (workspaceNodeCount(existing) > 0) {
      log.warn('Refusing to overwrite remote %s with an empty canvas (issue #220 guard)', workspaceFile)
      return
    }
  }

  // Leave the workspace owner’s Git policy in place.
  await runtime.file
    .stat(gitignoreFile)
    .catch(() => runtime.file.writeFile(gitignoreFile, CATE_GITIGNORE_CONTENT))

  // Fields another release wrote and this one doesn't know are kept (INV-12).
  const [wsOnServer, sessOnServer] = await Promise.all([
    runtime.file.readFile(workspaceFile).catch(() => null),
    runtime.file.readFile(sessionFile).catch(() => null),
  ])
  await Promise.all([
    runtime.file.writeFile(workspaceFile, JSON.stringify(carryUnknownWorkspaceFields(workspace, parseExisting(wsOnServer)), null, 2)),
    runtime.file.writeFile(sessionFile, JSON.stringify(carryUnknownSessionFields(sessionPaths(rootPath, session, 'save'), parseExisting(sessOnServer)), null, 2)),
  ])
  log.debug('Remote project state saved to %s', rootPath)
}

async function loadProjectStateRemote(rootPath: string): Promise<{
  workspace: ProjectWorkspaceFile
  session: ProjectSessionFile | null
} | null> {
  const { runtime, workspaceFile, sessionFile, cateDir: dir } = remoteCateTargets(rootPath)
  checkFormat(await readOptional(runtime.file, path.posix.join(dir, 'format.json')))
  const wsRaw = await runtime.file.readFile(workspaceFile).catch(() => null)
  if (!wsRaw) return null
  let ws: unknown
  try {
    ws = JSON.parse(wsRaw)
  } catch {
    return null
  }
  if (!isValidWorkspace(ws)) return null

  const sessRaw = await runtime.file.readFile(sessionFile).catch(() => null)
  let sess: ProjectSessionFile | null = null
  if (sessRaw) {
    try {
      const parsed = JSON.parse(sessRaw)
      if (isValidSession(parsed)) sess = parsed
    } catch {
      /* malformed session.json — fall back to no session */
    }
  }
  await restoreDirectories(rootPath, ws, sess, async target => (await runtime.file.stat(target)).isDirectory)
  return { workspace: ws, session: sess && sessionPaths(rootPath, sess, 'load') }
}

export function registerProjectStateHandlers(): void {
  ipcMain.handle(
    PROJECT_STATE_SAVE,
    async (event, rootPath: string, workspace: ProjectWorkspaceFile, session: ProjectSessionFile) => {
      const win = event?.sender && windowFromEvent(event)
      if (win && getWindowType(win.id) === 'main' && !mainWindowOwnsRoot(win.id, rootPath)) return
      // Remote workspaces save `.cooperate/` on their runtime. No local lock,
      // sync-fallback, or external-edit guard applies; just serialize per root.
      if (!isLocalLocator(rootPath)) {
        // A joined server app holds the workspace's layout and gets this
        // window's changes as intents; its files are its own to write, and this
        // screen's own state stays on this computer (Always-On Server REQ-019, REQ-022).
        const { servesLayout } = await import('./serve/joinedServer')
        if (servesLayout(parseLocator(rootPath).runtimeId)) {
          setScreenState(rootPath, screenStateOf(workspace, session))
          return
        }
        return saveQueues.run(rootPath, async () => {
          const { runtime, cateDir: dir } = remoteCateTargets(rootPath)
          await checkWritableFormat(runtime.file, dir)
          await saveProjectStateRemote(rootPath, workspace, session).catch((err) =>
            log.warn('Remote project state save failed for %s: %O', rootPath, err),
          )
        })
      }
      const wsJson = JSON.stringify(workspace, null, 2)
      const sessJson = JSON.stringify(session, null, 2)
      const layoutHeld = isLayoutLive(rootPath)
      // The window's layout lost a panel whose page the agent made here with nobody there: its page closes.
      // (Loaded when first needed: the page code brings Electron's views and windows with it.)
      if (!layoutHeld) {
        const panelIds = Object.keys(workspace?.panels ?? {})
        void import('./browser/hostedBrowsers').then(hosted => hosted.closeHostedPagesNotIn(rootPath, panelIds))
          .catch(error => log.warn('[browser] could not close the pages of removed panels: %O', error))
      }
      // A layout the model holds keeps the model's copy for the quit-time write.
      const kept = layoutHeld ? lastSavedProjectStates.get(rootPath)?.workspace : undefined
      lastSavedProjectStates.set(rootPath, { workspace: kept ?? wsJson, session: sessJson })
      // If another live Cate instance owns this project, don't autosave over
      // it — that's the two-writers loop. Re-acquire each time so we resume
      // saving once the owner exits; only skip while it's genuinely held.
      if (!holdsProjectLock(rootPath) && !acquireProjectLock(rootPath)) {
        log.debug('Skipping save for %s — another %s instance owns it', cateDir(rootPath), BRAND.name)
        lastSavedProjectStates.delete(rootPath) // keep the quit-time sync fallback out too
        return
      }
      await saveProjectStateLocal(rootPath, workspace, session, { layoutHeld })
    },
  )

  ipcMain.handle(PROJECT_STATE_LOAD, async (_event, rootPath: string) => {
    if (isLocalLocator(rootPath)) return loadProjectState(rootPath)
    const loaded = await loadProjectStateRemote(rootPath)
    // A joined workspace: the server's layout, with this screen's own view, zooms and dock windows (REQ-022).
    const { servesLayout } = await import('./serve/joinedServer')
    const runtimeId = parseLocator(rootPath).runtimeId
    if (!loaded || !servesLayout(runtimeId)) return loaded
    const shown = withScreenState(loaded, getScreenState(rootPath))
    // The server's worktrees, their paths as this app reaches them there (GAP-039).
    const { worktreesAsLocators } = await import('./serve/joinedWorktrees')
    const worktrees = worktreesAsLocators(runtimeId, shown.session?.worktrees ?? [])
    return { ...shown, session: shown.session ? { ...shown.session, worktrees } : shown.session }
  })

  // User dismissed the "reload?" prompt (chose to keep the in-app layout).
  // Drop the tracked hash so the next autosave overwrites the external edit —
  // i.e. resume normal saving with the current canvas winning.
  ipcMain.handle(WORKSPACE_EXTERNAL_EDIT_DISMISS, async (_event, rootPath: string) => {
    lastWrittenWorkspaceHash.delete(rootPath)
  })
}
