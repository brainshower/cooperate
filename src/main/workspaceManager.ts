import { optimizationCaptureActive, recordJournalEvent } from './journal/captureRuntime'
import { runtimeConnectEvent, workspaceCloseEvent, workspaceOpenEvent } from './journal/runtimeEvents'
// =============================================================================
// Workspace Manager — main-process source of truth for workspace metadata.
//
// Stores WorkspaceInfo[] (id, name, color, rootPath).
// Canvas/panel state lives in each renderer window — only metadata is shared.
// =============================================================================

import { releaseWorkspaceAbout } from './workspaceAbout'
import { t } from '../shared/i18n'
import { app, ipcMain, dialog } from 'electron'
import { randomUUID } from 'crypto'
import path from 'path'
import fs from 'fs/promises'
import { PROJECT_DIR } from '../shared/brandFolders'
import log from './logger'
import {
  WORKSPACE_CREATE,
  WORKSPACE_UPDATE,
  WORKSPACE_REMOVE,
  WORKSPACE_CHANGED,
  WORKSPACE_WINDOW_SESSION,
  WORKSPACE_LIST,
  WORKSPACE_ACTIVATE,
  WORKSPACE_SELECT,
  WORKSPACE_START_FOLDER,
} from '../shared/ipc-channels'
import type { WorkspaceInfo, WorkspaceMutationError, WorkspaceMutationResult } from '../shared/types'
import {
  broadcastToAll, windowFromEvent, closeWindowsForWorkspace, claimMainWorkspace,
  releaseMainWorkspace, mainWorkspaceOwner, mainWorkspaceOf, takeInitialSession, getWindow, getWindowType,
  sendToWindow, holdMainWorkspace, mainWorkspaceHolder,
} from './windowRegistry'
import { bringWindowForward } from './windows/bringForward'
import { addAllowedRoot, removeAllowedRoot } from './ipc/pathValidation'
import { resolveTrustedWorkspaceRoot } from './workspaceRoots'
import { acquireProjectLock, projectLockHeldElsewhere, releaseProjectLock } from './projectLock'
import { isLocalLocator, parseLocator } from '../shared/runtimeLocator'
import { isRemoteRuntimeConnection } from '../shared/runtimeConnection'
import { runtimes } from './runtime/runtimeManager'
import { workspaceCateApi } from './extensions/workspaceHostApi'
import { refreshWorkspaceAbout } from './workspaceAbout'
import { attachWorkspaceConfig, releaseWorkspaceConfig } from './workspaceConfigStore'
import { seedCateCliSkill } from '../skills/main/seedWorkspaceCliSkill'
import type { RuntimeConnection } from '../shared/types'
import { defaultWorkspaceName } from '../shared/defaultTitles'
import { notifyWorkspaceClosed } from './workspaceClosed'
import { upgradeOnOpen } from './workspaceUpgrade'
import { setProjectTrusted } from './workspaceStateStore'
import { traceWorkspaceWindow } from './workspaceWindowTrace'
import { makeWorkspaceFolder } from './serve/serverFolders'
import { launchStart, START_FOLDER_NAME, type LaunchStart } from './launchOptions'
import { takeWindowPlan, takeViewSnapshot } from './windowPlans'
import { windowStart } from '../shared/workspaceChooser'
import { appTempFolder } from '../shared/appTempFolder'

// In-memory workspace list — authoritative source of truth
const workspaces: Map<string, WorkspaceInfo> = new Map()
let workspaceMutations: Promise<unknown> = Promise.resolve()

const journalledOpen = new Set<string>()

/** Told of every workspace opened here on a folder of this computer (the server's
 *  list of its workspaces, Remote Works Like Local REQ-008 AC1: from a window, a
 *  joined screen, or the agent). */
const localOpenListeners = new Set<(workspace: WorkspaceInfo) => void>()
export function onLocalWorkspaceOpened(listener: (workspace: WorkspaceInfo) => void): () => void {
  localOpenListeners.add(listener)
  return () => { localOpenListeners.delete(listener) }
}
function tellLocalWorkspaceOpened(workspace: WorkspaceInfo): void {
  for (const listener of localOpenListeners) {
    try { listener(workspace) } catch (err) { log.warn('workspaceManager: an open listener failed: %O', err) }
  }
}

/**
 * A workspace is made with its folder's `.cooperate/workspace.json` written at
 * once, before any window shows it (Remote Works Like Local REQ-010 AC2, INV-09);
 * a folder that holds one already opens as saved (AC3). Null when it is written
 * (or was there); the error when the folder can't be written, and then no
 * workspace is made (AC6). A folder whose `.cooperate` folder is there already
 * is an existing workspace: it opens even when it can't be written, as it did
 * before (the orchestrator's interim ruling on Gaps GAP-024, pending Matt).
 */
async function writeWorkspaceFolder(root: string, name: string): Promise<WorkspaceMutationError | null> {
  let made
  try { made = await makeWorkspaceFolder(root, name) }
  catch (error) {
    return { code: 'ROOT_REGISTRATION_FAILED', message: t('main:errors.workspaceRootRegistrationFailed', { reason: String(error) }) }
  }
  if (made.ok) return null
  if (made.reason === 'cant-write' && (await fs.stat(path.join(root, PROJECT_DIR)).catch(() => null))?.isDirectory()) {
    log.info('workspaceManager: %s can\'t be written; its workspace opens as it is', root)
    return null
  }
  log.warn('workspaceManager: could not make a workspace in %s (%s)', root, made.reason)
  return made.reason === 'not-found'
    ? { code: 'INVALID_ROOT_PATH', message: t('main:errors.workspaceRootUnreadable', { path: root }) }
    : { code: 'FOLDER_NOT_WRITABLE', message: t('main:errors.workspaceFolderNotWritable', { path: root }) }
}

function recordWorkspaceOpen(workspace: WorkspaceInfo, recordReconnect = false): void {
  if (!optimizationCaptureActive()) return
  const connection = workspace.connection
  if (!isRemoteRuntimeConnection(connection)) {
    recordJournalEvent(workspaceOpenEvent(workspace.id, workspace.name, { kind: 'local' }))
    return
  }
  const runtime = runtimes.journalConnection(connection.runtimeId)
  if (!runtime) return
  void runtime.clockOffset.then(clockOffset => {
    const current = workspaces.get(workspace.id)
    if (!runtime.current() || !current || !isRemoteRuntimeConnection(current.connection) ||
      current.connection.runtimeId !== connection.runtimeId || !optimizationCaptureActive()) return
    const kind = connection.kind === 'wsl' ? 'wsl' : 'ssh'
    if (!journalledOpen.has(workspace.id)) {
      const opened = recordJournalEvent(workspaceOpenEvent(workspace.id, current.name, runtime.joinedServer
        ? { kind: 'joined', server: runtime.joinedServer, clockOffset } : { kind }))
      if (opened) journalledOpen.add(workspace.id)
    } else if (!recordReconnect) return
    if (!runtime.joinedServer) {
      const host = connection.kind === 'wsl' ? connection.distro : connection.host
      recordJournalEvent(runtimeConnectEvent(workspace.id, host, kind, runtime.hello, clockOffset))
    }
  })
}

function serializeMutation<T>(mutate: () => Promise<T>): Promise<T> {
  const result = workspaceMutations.then(mutate, mutate)
  workspaceMutations = result
  return result
}

function duplicateWorkspace(workspace: WorkspaceInfo): WorkspaceMutationError {
  return {
    code: 'DUPLICATE_ROOT',
    message: t('main:errors.workspaceRootDuplicate', { path: workspace.rootPath || workspace.name }),
    conflictingWorkspaceId: workspace.id,
  }
}

// ---------------------------------------------------------------------------
// Security helpers
// ---------------------------------------------------------------------------

/** Accepts standard UUIDs (from randomUUID) and any safe alphanumeric id. */
const WORKSPACE_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/

function isValidWorkspaceId(id: string): boolean {
  return WORKSPACE_ID_RE.test(id)
}

function generateId(): string {
  return randomUUID()
}

// -----------------------------------------------------------------------------
// Per-project lock — claim ownership of a project's .cooperate/workspace.json when
// it's opened here, so a second Cate (dev vs installed) won't autosave over us.
// -----------------------------------------------------------------------------

/** Workspace other than `exceptId` rooted at `rootPath`, if one exists. */

/** Told when a workspace is pointed at a folder (Always-On Server: a joined server
 *  reached before its workspace was known starts its events now). */
const rootSetListeners = new Set<(workspaceId: string) => void>()
export function onWorkspaceRootSet(listener: (workspaceId: string) => void): () => void {
  rootSetListeners.add(listener)
  return () => { rootSetListeners.delete(listener) }
}

/** Told each time a workspace is given a folder, local or on a server, once main has it (the
 *  history, Remote Works Like Local REQ-024: a window shows the folder before main has it). */
const folderGivenListeners = new Set<(workspace: WorkspaceInfo) => void>()
export function onWorkspaceFolderGiven(listener: (workspace: WorkspaceInfo) => void): () => void {
  folderGivenListeners.add(listener)
  return () => { folderGivenListeners.delete(listener) }
}
function tellWorkspaceFolderGiven(workspace: WorkspaceInfo): void {
  for (const listener of folderGivenListeners) {
    try { listener(workspace) } catch (err) { log.warn('workspaceManager: a folder listener failed: %O', err) }
  }
}

/** Told when a workspace leaves its folder: it closed, or was pointed at another
 *  (the history drops a server workspace's saved layout, so it reopens from its server). */
let workspaceRootLeft: ((rootPath: string) => void) | null = null
export function onWorkspaceRootLeft(listener: (rootPath: string) => void): void {
  workspaceRootLeft = listener
}

export function workspaceUsingRoot(rootPath: string, exceptId?: string): WorkspaceInfo | undefined {
  for (const [id, w] of workspaces) {
    if (id === exceptId) continue
    if (w.rootPath === rootPath) return w
  }
  return undefined
}

/** Only the window owning the registered root publishes its canvas state. */
export function mainWindowOwnsRoot(windowId: number, rootPath: string): boolean {
  const workspace = workspaceUsingRoot(rootPath)
  return workspace !== undefined && mainWorkspaceOf(windowId) === workspace.id
}

function rootInUse(rootPath: string, exceptId?: string): boolean {
  return workspaceUsingRoot(rootPath, exceptId) !== undefined
}

/** Claim the lock for a root; if a live instance already owns it, warn that
 *  layout changes here won't be saved (autosave is suppressed for it). */
function claimProjectLock(rootPath: string, name?: string): boolean {
  if (!rootPath) return false
  if (acquireProjectLock(rootPath)) return true
  void dialog.showMessageBox({
    type: 'warning',
    message: t('main:projectLock.message'),
    detail: name ? t('main:projectLock.detailNamed', { name }) : t('main:projectLock.detail'),
    buttons: [t('main:projectLock.ok')],
    noLink: true,
  })
  return false
}

/** Drop the project lock once no remaining workspace here uses that root. */
function dropProjectLock(rootPath: string, exceptId?: string): void {
  if (!rootPath || rootInUse(rootPath, exceptId)) return
  releaseProjectLock(rootPath)
}

// -----------------------------------------------------------------------------
// Runtime root forwarding — the main process keeps its own allowed-root set
// (file grants), but the runtime that OWNS this workspace runs its own
// authoritative path check. When local runs as a daemon (or the root lives on a
// remote/WSL runtime), forward the root change there too. A not-yet-connected
// runtime is replayed on connect. A live runtime must acknowledge additions
// before workspace creation/update can report success.
// -----------------------------------------------------------------------------

function forwardAllowedRoot(rootPath: string, op: 'add' | 'remove', scopeId: string): Promise<void> {
  const { runtimeId, path } = parseLocator(rootPath)
  if (!path || !runtimes.isConnected(runtimeId)) return Promise.resolve()
  const runtime = runtimes.resolve(runtimeId)
  return op === 'add' ? runtime.addAllowedRoot(path, scopeId) : runtime.removeAllowedRoot(path, scopeId)
}

function removeAllowedRootBestEffort(rootPath: string, scopeId: string): void {
  void forwardAllowedRoot(rootPath, 'remove', scopeId).catch((err) => {
    log.warn('Could not remove runtime root for workspace %s: %O', scopeId, err)
  })
}

/** Re-register every workspace root owned by a runtime after connect. Daemon
 *  root state is process-local, so a reconnect starts with none of the
 *  workspace-scoped roots previously forwarded by this process. */
function replayAllowedRoots(runtimeId: string, runtime: ReturnType<typeof runtimes.resolve>): void {
  for (const workspace of workspaces.values()) {
    const locator = parseLocator(workspace.rootPath)
    if (!locator.path || locator.runtimeId !== runtimeId) continue
    runtime.addAllowedRoot(locator.path, workspace.id).then(async () => {
      if (workspaces.get(workspace.id)?.rootPath !== workspace.rootPath) return
      if (!await prepareRegisteredWorkspace(workspace)) return
      await attachWorkspaceConfig(workspace.id, workspace.rootPath)
      await seedCateCliSkill(workspace.rootPath, { scopeId: workspace.id })
    }).catch(() => {
      /* best-effort: a rejected registration must not break runtime connect */
    })
  }
}

// -----------------------------------------------------------------------------
// Public API (called by IPC handlers)
// -----------------------------------------------------------------------------

export function listWorkspaces(): WorkspaceInfo[] {
  return Array.from(workspaces.values())
}

/** Look up a workspace's metadata by id, or undefined if unknown. Exported for
 *  consumers outside the IPC layer (e.g. the extension reverse-API bridge that
 *  resolves a workspace's rootPath/locator). */
export function getWorkspaceInfo(id: string): WorkspaceInfo | undefined {
  return workspaces.get(id)
}

let mapLifecycle: { load: (workspaceId: string) => Promise<unknown>; close: (workspaceId: string) => Promise<void> } | undefined
export function setWorkspaceMapLifecycle(lifecycle: NonNullable<typeof mapLifecycle>): void { mapLifecycle = lifecycle }
let boardLifecycle: { load: (workspaceId: string) => Promise<unknown>; close: (workspaceId: string) => Promise<void> } | undefined
/** Board integration registers at startup; metadata remains independent of panel/UI modules. */
export function setWorkspaceBoardLifecycle(lifecycle: NonNullable<typeof boardLifecycle>): void { boardLifecycle = lifecycle }
let artifactLifecycle: { load: (workspaceId: string) => unknown; close: (workspaceId: string) => Promise<void> } | undefined
/** Artifacts are read from the workspace's folder: told when it has one, and when it is given up. */
export function setWorkspaceArtifactLifecycle(lifecycle: NonNullable<typeof artifactLifecycle>): void { artifactLifecycle = lifecycle }
let extensionDataLifecycle: { load: (workspaceId: string) => unknown; close: (workspaceId: string) => Promise<void> } | undefined
/** Extension items live in the workspace's folder, local or remote: told when it has one, and when it is given up. */
export function setWorkspaceExtensionDataLifecycle(lifecycle: NonNullable<typeof extensionDataLifecycle>): void { extensionDataLifecycle = lifecycle }
let attachedChatLifecycle: { load: (root: string) => Promise<void>; close: (workspaceId: string) => Promise<boolean> } | undefined
export function setWorkspaceAttachedChatLifecycle(lifecycle: NonNullable<typeof attachedChatLifecycle>): void { attachedChatLifecycle = lifecycle }
async function loadWorkspaceBoards(info: WorkspaceInfo): Promise<void> {
  if (!info.rootPath) return
  // A joined or remote folder restored at startup is made before its server is
  // connected, when every call to it fails with "No runtime registered" and nothing
  // asks again: its configuration, extension data and chats are read once the
  // server is connected instead (Always-On Server Fixes REQ-009, GAP-047).
  if (waitForServer(info)) return
  await loadWorkspaceData(info)
}

// Trust approval and reconnect both resume an already registered owner.
async function prepareRegisteredWorkspace(info: WorkspaceInfo, windowId?: number) {
  if (isLocalLocator(info.rootPath) && !acquireProjectLock(info.rootPath)) return false
  return await upgradeOnOpen(info.rootPath, info.id, windowId) !== 'deferred'
}

// Trust may first be granted by a joining screen, after the server has
// registered the folder. Resume the same startup sequence on its owner.
export async function resumeWorkspaceAfterTrust(root: string): Promise<void> {
  const info = workspaceUsingRoot(root)
  if (!info) return
  if (!await prepareRegisteredWorkspace(info, mainWorkspaceOwner(info.id))) return
  if (workspaces.get(info.id)?.rootPath !== root) return
  await loadWorkspaceBoards(info)
  void seedCateCliSkill(root, { scopeId: info.id })
}

async function loadWorkspaceData(info: WorkspaceInfo): Promise<void> {
  if (!info.rootPath) return
  void attachedChatLifecycle?.load(info.rootPath).catch(error => log.warn('Could not clean up attached chat transcripts: %O', error))
  try { await attachWorkspaceConfig(info.id, info.rootPath); await refreshWorkspaceAbout(info.id) } catch (error) { log.warn('Could not load workspace configuration', error) }
  // Opening a workspace registers item folders that appeared and upgrades old items (Extensions REQ-028.5, REQ-034.3).
  try { void Promise.resolve(extensionDataLifecycle?.load(info.id)).catch(error => log.warn('Could not load workspace extension data', error)) } catch (error) { log.warn('Could not load workspace extension data', error) }
  if (!isLocalLocator(info.rootPath)) return
  try { await mapLifecycle?.load(info.id) } catch (error) { log.error('Could not load workspace maps', error) }
  try { await boardLifecycle?.load(info.id) } catch (error) { log.error('Could not load workspace boards', error) }
  try { artifactLifecycle?.load(info.id) } catch (error) { log.error('Could not load workspace artifacts', error) }
}

/** True when the workspace's folder is on a server not connected yet: its load then
 *  runs once that server connects, if the workspace still has that folder. */
function waitForServer(info: WorkspaceInfo): boolean {
  if (!info.rootPath || isLocalLocator(info.rootPath)) return false
  let runtimeId: string
  try { runtimeId = parseLocator(info.rootPath).runtimeId } catch { return false }
  if (runtimes.has(runtimeId)) return false
  const stop = runtimes.onConnected((id) => {
    if (id !== runtimeId) return
    stop()
    const current = workspaces.get(info.id)
    if (current?.rootPath === info.rootPath) {
      void upgradeOnOpen(current.rootPath, current.id).then(status => {
        if (status !== 'deferred' && workspaces.get(current.id)?.rootPath === current.rootPath) return loadWorkspaceData(current)
      }).catch(error => log.error('Could not prepare reconnected workspace', error))
    }
  })
  return true
}

async function createWorkspace(
  name?: string,
  rootPath?: string,
  id?: string,
  connection?: RuntimeConnection,
  nameIsDefault?: boolean,
  windowId?: number,
  deferActivation = false,
): Promise<WorkspaceMutationResult> {
  // Validate caller-supplied id; fall back to a fresh UUID if invalid.
  const resolvedId = id && isValidWorkspaceId(id) ? id : generateId()
  if (id && resolvedId !== id) {
    log.warn('workspaceManager: invalid workspace id supplied, generating new one (supplied: %s)', id)
  }

  let trustedRoot = ''
  const remote = !!rootPath && !isLocalLocator(rootPath)
  if (rootPath) {
    if (remote) {
      // Remote/WSL: rootPath is a cate-runtime:// locator. The daemon validates
      // its own filesystem, so we don't realpath/lock/allow-root it locally.
      trustedRoot = rootPath
    } else {
      const resolvedRoot = await resolveTrustedWorkspaceRoot(rootPath)
      if (!resolvedRoot) {
        return {
          ok: false,
          error: { code: 'INVALID_ROOT_PATH', message: t('main:errors.workspaceRootUnreadable', { path: rootPath }) },
        }
      }
      trustedRoot = resolvedRoot
    }
  }

  const duplicate = trustedRoot ? workspaceUsingRoot(trustedRoot, resolvedId) : undefined
  if (trustedRoot && !remote && !duplicate) {
    const failed = await writeWorkspaceFolder(trustedRoot, name ?? path.basename(trustedRoot))
    if (failed) return { ok: false, error: failed }
  }
  if (duplicate) {
    return { ok: false, error: duplicateWorkspace(duplicate) }
  }

  const existing = workspaces.get(resolvedId)
  const claimWindowId = deferActivation && trustedRoot ? undefined : windowId
  if (claimWindowId !== undefined && !claimMainWorkspace(resolvedId, claimWindowId)) {
    return existing
      ? { ok: false, error: duplicateWorkspace(existing) }
      : { ok: false, error: { code: 'WORKSPACE_NOT_FOUND', message: t('main:errors.workspaceNotFound', { id: resolvedId }) } }
  }
  // Restored unselected: the window holds it until it shows it (the sessions, REQ-025).
  if (claimWindowId === undefined && windowId !== undefined) holdMainWorkspace(resolvedId, windowId)
  if (existing && windowId !== undefined) return { ok: true, workspace: existing }

  const info: WorkspaceInfo = {
    id: resolvedId,
    name: name ?? defaultWorkspaceName(),
    ...(name === undefined ? { nameIsDefault: true } : nameIsDefault !== undefined ? { nameIsDefault } : {}),
    color: '',
    rootPath: trustedRoot,
    ...(connection ? { connection } : {}),
  }
  let deferred = false
  workspaces.set(info.id, info)
  recordWorkspaceOpen(info)
  if (info.rootPath) {
    if (!remote) addAllowedRoot(info.rootPath, info.id)
    try {
      await forwardAllowedRoot(info.rootPath, 'add', info.id)
      if (remote || claimProjectLock(info.rootPath, info.name)) {
        deferred = await upgradeOnOpen(info.rootPath, info.id, windowId) === 'deferred'
      } else deferred = true
    } catch (err) {
      if (!remote) {
        releaseProjectLock(info.rootPath)
        removeAllowedRoot(info.rootPath, info.id)
      }
      removeAllowedRootBestEffort(info.rootPath, info.id)
      workspaces.delete(info.id)
      if (claimWindowId !== undefined) releaseMainWorkspace(info.id)
      return {
        ok: false,
        error: { code: 'ROOT_REGISTRATION_FAILED', message: t('main:errors.workspaceRootRegistrationFailed', { reason: err instanceof Error ? err.message : String(err) }) },
      }
    }
  }
  log.info('Workspace created: %s (%s%s)', info.id, info.rootPath || 'no root', remote ? ', remote' : '')
  if (!deferred) await loadWorkspaceBoards(info)
  // Seed the bundled cate-cli skill for the agents used in this workspace (same install
  // path as the skills modal). It runs after the workspace's configuration is read, so a
  // remote folder's "teach the cate command" choice applies instead of the defaults.
  // Best effort, never blocks open.
  if (!deferred && info.rootPath) void seedCateCliSkill(info.rootPath, { scopeId: info.id })
  if (info.rootPath && !remote) tellLocalWorkspaceOpened(info)
  return { ok: true, workspace: info }
}

async function updateWorkspace(id: string, changes: Partial<Omit<WorkspaceInfo, 'id'>>, windowId?: number): Promise<WorkspaceMutationResult> {
  if (!isValidWorkspaceId(id)) {
    log.warn('workspaceManager: updateWorkspace called with invalid id: %s', id)
    return {
      ok: false,
      error: {
        code: 'INVALID_WORKSPACE_ID',
        message: t('main:errors.workspaceIdInvalid', { id }),
      },
    }
  }
  const existing = workspaces.get(id)
  if (!existing) {
    return {
      ok: false,
      error: {
        code: 'WORKSPACE_NOT_FOUND',
        message: t('main:errors.workspaceNotFound', { id }),
      },
    }
  }

  let nextRootPath = existing.rootPath
  const existingLocal = !!existing.rootPath && isLocalLocator(existing.rootPath)
  let nextLocal = existingLocal
  if (typeof changes.rootPath === 'string') {
    nextLocal = !!changes.rootPath && isLocalLocator(changes.rootPath)
    if (!changes.rootPath) {
      nextRootPath = ''
    } else if (!nextLocal) {
      // Remote/WSL locator — trusted as-is; the daemon validates its own fs.
      nextRootPath = changes.rootPath
    } else {
      const resolvedRoot = await resolveTrustedWorkspaceRoot(changes.rootPath)
      if (!resolvedRoot) {
        return {
          ok: false,
          error: {
            code: 'INVALID_ROOT_PATH',
            message: t('main:errors.workspaceRootUnreadable', { path: changes.rootPath }),
          },
        }
      }
      nextRootPath = resolvedRoot
    }
  }

  // Refuse to point a second workspace at a folder already open here. Two
  // workspaces sharing one root would share its .cooperate/ state and clobber each
  // other's autosave; the per-pid project lock can't catch a same-instance
  // duplicate. The renderer redirects to the existing tab before reaching this,
  // but the resolved path is the authority — it catches symlink/trailing-slash
  // aliases the renderer's raw string compare misses.
  const duplicate = nextRootPath && existing.rootPath !== nextRootPath
    ? workspaceUsingRoot(nextRootPath, id)
    : undefined
  if (duplicate) {
    return {
      ok: false,
      error: {
        code: 'DUPLICATE_ROOT',
        message: t('main:errors.workspaceRootDuplicate', { path: nextRootPath }),
        conflictingWorkspaceId: duplicate.id,
      },
    }
  }

  const rootChanged = existing.rootPath !== nextRootPath
  // A workspace given a folder of this computer is made there now (REQ-010 AC2, AC6).
  if (rootChanged && nextLocal) {
    const failed = await writeWorkspaceFolder(nextRootPath, changes.name ?? existing.name)
    if (failed) return { ok: false, error: failed }
  }
  let deferred = false
  const updated = { ...existing, ...changes, rootPath: nextRootPath }
  if (updated.rootPath && rootChanged) {
    if (nextLocal) addAllowedRoot(updated.rootPath, id)
    try {
      await forwardAllowedRoot(updated.rootPath, 'add', id)
      if (!nextLocal || claimProjectLock(updated.rootPath, updated.name)) {
        deferred = await upgradeOnOpen(updated.rootPath, id, windowId) === 'deferred'
      } else deferred = true
    } catch (err) {
      if (nextLocal) {
        releaseProjectLock(updated.rootPath)
        removeAllowedRoot(updated.rootPath, id)
      }
      removeAllowedRootBestEffort(updated.rootPath, id)
      return {
        ok: false,
        error: { code: 'ROOT_REGISTRATION_FAILED', message: t('main:errors.workspaceRootRegistrationFailed', { reason: err instanceof Error ? err.message : String(err) }) },
      }
    }
  }
  if (existing.rootPath && rootChanged && await attachedChatLifecycle?.close(id) === false) {
    if (updated.rootPath) {
      if (nextLocal) {
        releaseProjectLock(updated.rootPath)
        removeAllowedRoot(updated.rootPath, id)
      }
      removeAllowedRootBestEffort(updated.rootPath, id)
    }
    return { ok: false, error: { code: 'ATTACHED_CHAT_BUSY', message: t('canvas:attachedChat.closeBusy') } }
  }
  workspaces.set(id, updated)
  if (existing.rootPath && rootChanged) {
    if (existingLocal) removeAllowedRoot(existing.rootPath, id)
    removeAllowedRootBestEffort(existing.rootPath, id)
  }
  if (rootChanged) {
    await mapLifecycle?.close(id)
    await boardLifecycle?.close(id)
    await artifactLifecycle?.close(id)
    await extensionDataLifecycle?.close(id)
    if (!deferred) await loadWorkspaceBoards(updated)
    // Release the lock on the old root (local only) and claim the new one.
    if (existingLocal) dropProjectLock(existing.rootPath, id)
    // A workspace first gets its folder through here (local folder pick, remote
    // attach) — seed exactly like createWorkspace. Best effort, never blocks.
    if (!deferred && updated.rootPath) void seedCateCliSkill(updated.rootPath, { scopeId: updated.id })
    if (nextLocal) tellLocalWorkspaceOpened(updated)
    if (updated.rootPath) tellWorkspaceFolderGiven(updated)
  }
  return { ok: true, workspace: updated }
}

function removeWorkspace(id: string): boolean {
  if (!isValidWorkspaceId(id)) {
    log.warn('workspaceManager: removeWorkspace called with invalid id: %s', id)
    return false
  }
  const existing = workspaces.get(id)
  const removed = workspaces.delete(id)
  if (existing) { releaseWorkspaceConfig(id, existing.rootPath); releaseWorkspaceAbout(existing.rootPath) }
  // Closing a remote workspace stops its automatic reconnects and closes its
  // connection, so a later drop can't start them again (phase 23 REQ-005 AC7).
  if (isRemoteRuntimeConnection(existing?.connection)) {
    const runtimeId = existing.connection.runtimeId
    void runtimes.closeRemote(runtimeId).catch((err) => log.warn('workspaceManager: closing runtime %s failed: %O', runtimeId, err))
  }
  if (existing?.rootPath) {
    const local = isLocalLocator(existing.rootPath)
    if (local) removeAllowedRoot(existing.rootPath, id)
    removeAllowedRootBestEffort(existing.rootPath, id)
    // Delete first so rootInUse() doesn't count the workspace we just removed.
    if (local) dropProjectLock(existing.rootPath, id)
  }
  if (removed) {
    journalledOpen.delete(id)
    recordJournalEvent(workspaceCloseEvent(id))
    log.info('Workspace removed: %s', id)
    notifyWorkspaceClosed(id)
  }
  return removed
}

// -----------------------------------------------------------------------------
// Broadcast helper — notify all windows of workspace list change
// -----------------------------------------------------------------------------

function withHolder(workspace: WorkspaceInfo): WorkspaceInfo {
  return { ...workspace, holderWindowId: mainWorkspaceHolder(workspace.id) }
}

function broadcastWorkspaceChange(originWindowId?: number): void {
  broadcastToAll(WORKSPACE_CHANGED, listWorkspaces().map(withHolder), originWindowId ?? null)
}

/** The code of the error a joined folder held by another copy's lock gets. */
export const FOLDER_LOCKED = 'folder-locked'

/**
 * Refuse a joined screen's folder that another copy of the app holds (its
 * project lock), unless this app has it open already (REQ-001 AC2, Matt,
 * 2026-12-08): the join is refused and nothing opens here, instead of today's
 * lock warning showing where nobody is. Rejects with code FOLDER_LOCKED.
 */
export async function refuseFolderHeldElsewhere(folder: string): Promise<void> {
  const root = await resolveTrustedWorkspaceRoot(folder)
  if (!root || workspaceUsingRoot(root)) return
  if (projectLockHeldElsewhere(root)) {
    throw Object.assign(new Error(t('main:projectLock.message')), { code: FOLDER_LOCKED })
  }
}

/** The workspace id the folder's session file keeps. A folder opened here for a joined screen
 *  takes it, as a window's restore does, so what this app keeps under the workspace's id
 *  (install requests, extension holds) is still its own after a restart. */
async function savedWorkspaceId(root: string): Promise<string | null> {
  for (const file of ['session.json', 'session.json.bak']) {
    try {
      const saved = JSON.parse(await fs.readFile(path.join(root, PROJECT_DIR, file), 'utf-8')) as { workspaceId?: unknown }
      if (typeof saved?.workspaceId === 'string' && isValidWorkspaceId(saved.workspaceId)) return saved.workspaceId
    } catch { /* missing or unreadable: try the next */ }
  }
  return null
}

/**
 * A joined screen's folder (Always-On Server REQ-001 AC2): the workspace open
 * here for it, opened now if it isn't. A folder another copy holds is refused
 * (refuseFolderHeldElsewhere). Opening a workspace in main opens no
 * window: with none open the app stays windowless, and open windows learn of it
 * as of any other workspace change. Resolves to the workspace; rejects when the
 * folder can't be opened here.
 */
export async function ensureWorkspaceForFolder(folder: string): Promise<WorkspaceInfo> {
  const root = await resolveTrustedWorkspaceRoot(folder)
  if (!root) throw new Error(t('main:errors.workspaceRootUnreadable', { path: folder }))
  const open = workspaceUsingRoot(root)
  if (open) return open
  await refuseFolderHeldElsewhere(root)
  const savedId = await savedWorkspaceId(root)
  const id = savedId && !workspaces.has(savedId) ? savedId : undefined
  const result = await serializeMutation(() => createWorkspace(path.basename(root) || undefined, root, id, undefined, true))
  if (!result.ok) {
    // Opened meanwhile by another join or a window: that one is it.
    const raced = workspaceUsingRoot(root)
    if (raced) return raced
    throw new Error(result.error.message)
  }
  broadcastWorkspaceChange()
  return result.workspace
}

/** How this launch starts (launchOptions.ts), read once. */
let launchStartChoice: LaunchStart | null = null
function thisLaunchStart(): LaunchStart {
  launchStartChoice ??= launchStart(process.env, app.isPackaged)
  return launchStartChoice
}

/**
 * The folder a test copy opens when it has nothing to reopen (REQ-020 AC1): the one
 * its start option names, or a fresh temporary one named as an untitled workspace
 * was. Made on first ask and trusted, so the copy opens it with no question. Null
 * outside a test copy.
 */
async function startFolder(): Promise<string | null> {
  const start = thisLaunchStart()
  if (start.kind !== 'folder') return null
  let folder = start.folder
  if (!folder) {
    folder = path.join(await fs.mkdtemp(path.join(appTempFolder(), 'e2e-start-')), START_FOLDER_NAME)
    launchStartChoice = { kind: 'folder', folder }
  }
  await fs.mkdir(folder, { recursive: true })
  const root = await resolveTrustedWorkspaceRoot(folder) ?? folder
  setProjectTrusted(root, true)
  return root
}

// -----------------------------------------------------------------------------
// IPC handler registration
// -----------------------------------------------------------------------------

export function registerWorkspaceHandlers(): void {
  // A runtime daemon loses its in-memory allowed-root registry whenever its
  // process disconnects. Rebuild the workspace-scoped entries on every initial
  // connection and reconnect; workspace ids deliberately differ from runtime
  // ids and are the scope carried by renderer fs/git requests.
  runtimes.onConnected(replayAllowedRoots)
  runtimes.onConnected(id => {
    for (const workspace of workspaces.values()) {
      if (isRemoteRuntimeConnection(workspace.connection) && workspace.connection.runtimeId === id) {
        recordWorkspaceOpen(workspace, true)
      }
    }
  })

  ipcMain.handle(WORKSPACE_WINDOW_SESSION, (event) => {
    const win = windowFromEvent(event)
    if (!win || getWindowType(win.id) !== 'main') return { restoreAll: false, owned: [] }
    const restoreAll = takeInitialSession(win.id)
    const view = takeViewSnapshot(win.id)
    if (view) return { restoreAll: false, owned: [], view }
    traceWorkspaceWindow('renderer-initialized', { windowId: win.id, restoreAll })
    const plan = takeWindowPlan(win.id)
    // How a window made with none open starts (REQ-020, REQ-021): at the chooser, or
    // (a test copy) in a folder. Workspaces this copy still holds with no window
    // (it kept running) come back as before.
    const start = windowStart({ restoreAll, hasPlan: !!plan, launch: thisLaunchStart().kind, workspacesHeld: listWorkspaces().length })
    return {
      restoreAll: restoreAll && !plan,
      owned: listWorkspaces().filter(ws => mainWorkspaceOf(win.id) === ws.id),
      ...(start ? { start } : {}),
      // What the "open workspaces" request made this window for (REQ-025, REQ-026).
      ...(plan ? { plan } : {}),
    }
  })
  // A test copy's start folder, made and trusted on first ask (REQ-020 AC1); null
  // outside a test copy.
  ipcMain.handle(WORKSPACE_START_FOLDER, () => startFolder())
  ipcMain.handle(WORKSPACE_LIST, () => listWorkspaces().map(withHolder))
  ipcMain.handle(WORKSPACE_ACTIVATE, (event, id: string) => serializeMutation(async () => {
    const win = windowFromEvent(event)
    const windowId = win?.id
    const workspace = workspaces.get(id)
    const ownerId = mainWorkspaceOwner(id)
    const finish = (outcome: 'local' | 'restore' | 'forwarded' | 'missing') => {
      traceWorkspaceWindow('activate', { windowId, workspaceId: id, ownerWindowId: ownerId, outcome })
      return outcome
    }
    if (!win || getWindowType(win.id) !== 'main' || !workspace) return finish('missing')
    const holder = mainWorkspaceHolder(id)
    if (mainWorkspaceOf(win.id) === id) return finish('local')
    if ((holder === undefined || holder === win.id) && claimMainWorkspace(id, win.id)) {
      if (holder === undefined) broadcastWorkspaceChange(win.id)
      return finish(ownerId === undefined && workspace.rootPath ? 'restore' : 'local')
    }
    const owner = holder === undefined ? undefined : getWindow(holder)
    if (!owner) return finish('missing')
    sendToWindow(owner.id, WORKSPACE_SELECT, id)
    bringWindowForward(owner)
    return finish('forwarded')
  }))

  // Create a new workspace
  ipcMain.handle(
    WORKSPACE_CREATE,
    async (event, options?: { name?: string; nameIsDefault?: boolean; rootPath?: string; id?: string; connection?: RuntimeConnection; deferActivation?: boolean }) => {
      const win = windowFromEvent(event)
      const ownerId = win && getWindowType(win.id) === 'main' ? win.id : undefined
      const result = await serializeMutation(() =>
        createWorkspace(options?.name, options?.rootPath, options?.id, options?.connection, options?.nameIsDefault, ownerId, options?.deferActivation === true),
      )
      if (!result.ok) return result
      broadcastWorkspaceChange(win?.id)
      return { ...result, workspace: withHolder(result.workspace) }
    },
  )

  // Update workspace metadata
  ipcMain.handle(
    WORKSPACE_UPDATE,
    async (event, id: string, changes: Partial<Omit<WorkspaceInfo, 'id'>>) => {
      const win = windowFromEvent(event)
      const result = await serializeMutation(() => {
        const existing = workspaces.get(id)
        const owner = win && mainWorkspaceOwner(id)
        if (changes.rootPath !== undefined && existing && win && getWindowType(win.id) === 'main' && owner !== undefined && mainWorkspaceOf(win.id) !== id) {
          return Promise.resolve({ ok: false, error: duplicateWorkspace(existing) } as const)
        }
        return updateWorkspace(id, changes, win?.id).then(updated => {
          if (updated.ok && existing?.rootPath && updated.workspace.rootPath !== existing.rootPath) {
            workspaceRootLeft?.(existing.rootPath)
          }
          return updated
        })
      })
      if (result.ok) {
        broadcastWorkspaceChange(win?.id)
        if (changes.rootPath) for (const listener of rootSetListeners) listener(id)
      }
      return result
    },
  )

  // Remove a workspace
  ipcMain.handle(WORKSPACE_REMOVE, async (event, id: string) => {
    const win = windowFromEvent(event)
    const windowId = win?.id
    const owner = win && mainWorkspaceOwner(id)
    if (win && owner !== undefined && getWindowType(win.id) === 'main' && mainWorkspaceOf(win.id) !== id) return false
    if (await attachedChatLifecycle?.close(id) === false) return false
    // Closing a workspace tab also closes its detached (dock) windows — they
    // belong to the workspace and have no home once it's gone.
    closeWindowsForWorkspace(id)
    // Release the workspace's first-party CATE_API endpoint. The local runtime
    // never disconnects during app life, so disposeForRuntime alone would let
    // this endpoint leak until quit.
    workspaceCateApi.disposeForWorkspace(id)
    await mapLifecycle?.close(id)
    await boardLifecycle?.close(id)
    await artifactLifecycle?.close(id)
    await extensionDataLifecycle?.close(id)
    const leaving = workspaces.get(id)?.rootPath
    const removed = removeWorkspace(id)
    if (removed) {
      traceWorkspaceWindow('workspace-removed', { windowId, workspaceId: id, ownerWindowId: owner })
      if (win) releaseMainWorkspace(id)
      if (leaving) workspaceRootLeft?.(leaving)
      broadcastWorkspaceChange(win?.id)
    }
    return removed
  })
}
