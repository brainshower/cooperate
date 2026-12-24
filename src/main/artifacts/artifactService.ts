// =============================================================================
// Artifact service — one store per local workspace, the host operations wired
// to windows, settings and screenshots, and the two ways a version becomes
// ready without `show`: the agent's turn ends (REQ-005.3) or the user saves
// the file in an editor (REQ-005.4).
// =============================================================================

import { app, clipboard, dialog, ipcMain, nativeTheme, type IpcMainInvokeEvent } from 'electron'
import fs from 'fs/promises'
import path from 'path'
import { uniqueScreenshotPath } from '../screenshotFiles'
import {
  ARTIFACT_CHANGED, ARTIFACT_COPY_TEXT, ARTIFACT_DELETE, ARTIFACT_EXPORT_HTML, ARTIFACT_LIST, ARTIFACT_OPENED, ARTIFACT_PICK_FOLDER, ARTIFACT_RELOCATE,
  ARTIFACT_RENAME, ARTIFACT_SEND_CHANGES, ARTIFACT_SET_CREATOR_CHAT, ARTIFACT_SET_SIZE, ARTIFACT_UNSENT_QUIT, ARTIFACT_UNSENT_QUIT_DONE, ARTIFACT_UNSENT_SETTLE, ARTIFACT_UNSENT_SETTLE_DONE, ARTIFACT_UNSENT_SETTLE_OTHERS, ARTIFACT_UNSENT_STATE, ARTIFACT_VIEW,
} from '../../shared/ipc-channels'
import { ARTIFACT_COPY_LIMIT, ARTIFACT_FILE } from '../../shared/artifacts'
import type {
  ArtifactActionErrorCode, ArtifactActionFailure, ArtifactActionResult, ArtifactChangedPayload, ArtifactExportResult, ArtifactOpenedPayload,
  ArtifactSize, ArtifactSummary, ArtifactViewResult,
} from '../../shared/artifacts'
import { t, englishT } from '../../shared/i18n'
import { artifactFrameTheme, themeForScreenshot } from '../../shared/artifactTheme'
import { resolveTheme } from '../../shared/themeResolution'
import { localFolderOf } from '../workspaceFolder'
import { servedArtifacts } from '../serve/joinedArtifacts'
import { resolveLocator } from '../runtime/runtimeManager'
import { getAllSettings } from '../settingsFile'
import { getWorkspaceInfo, listWorkspaces, setWorkspaceArtifactLifecycle } from '../workspaceManager'
import { broadcastToAll, getWindow, onWindowClosed, sendToWindow, windowFromEvent } from '../windowRegistry'
import { getWindowPanels } from '../windowPanels'
import { actorStore } from '../actorStore'
import { agentOpenSent } from '../workspaceModel/agentDrawing'
import { openViewerInLayout, windowShowingWorkspace } from '../workspaceModel/viewerOpen'
import log from '../logger'
import { ArtifactError, createArtifactStore, type ArtifactStore } from './artifactStore'
import { runArtifactOperation, type ArtifactCaller } from './artifactOps'
import { sendArtifactChanges, type ArtifactReleaseDependencies, type ArtifactReleaseResult } from './artifactRelease'
import { noteUnsentChanges, noteUnsentQuitAnswer, noteUnsentWindowClosed, noteUnsentWindowReloaded, setUnsentQuitWindows, settleOtherWindows } from './artifactUnsentChanges'
import { revealWindow } from '../windows/reveal'
import { appTempFolder } from '../../shared/appTempFolder'

const stores = new Map<string, Promise<ArtifactStore>>()
/** The stores that have finished loading, for callers that cannot wait. */
const loaded = new Map<string, ArtifactStore>()
const changeListeners = new Set<(workspaceId: string) => void>()
const changedListeners = new Set<(change: ArtifactChangedPayload) => void>()

/** Told of each artifact change as this app's windows are (the screens joined to it: artifactsServed.ts). */
export function subscribeArtifactChanged(listener: (change: ArtifactChangedPayload) => void): () => void {
  changedListeners.add(listener)
  return () => { changedListeners.delete(listener) }
}
function sendChanged(change: ArtifactChangedPayload): void {
  broadcastToAll(ARTIFACT_CHANGED, change)
  for (const listener of changedListeners) {
    try { listener(change) } catch (error) { log.warn('[artifacts] a change listener failed', error) }
  }
}

/** Told when a workspace's artifacts load or change (a label, a delete). */
export function subscribeArtifactChanges(listener: (workspaceId: string) => void): () => void {
  changeListeners.add(listener)
  return () => { changeListeners.delete(listener) }
}
function announceChange(workspaceId: string) {
  for (const listener of changeListeners) {
    try { listener(workspaceId) } catch (error) { log.warn('[artifacts] change listener failed', error) }
  }
  updateMenuSections()
}

/** Whether any loaded workspace has an artifact: the View menu lists the Artifacts section only then (REQ-025.1, .5). */
export function anyWorkspaceHasArtifacts(): boolean {
  return [...loaded.values()].some(store => store.ids().length > 0)
}
function updateMenuSections(): void {
  const listed = anyWorkspaceHasArtifacts()
  void import('../menu').then(({ setMenuListsArtifacts }) => setMenuListsArtifacts(listed)).catch(error => log.warn('[artifacts] menu update failed', error))
}

/** Each artifact's current label (null once deleted, or once its folder is
 *  gone, as the viewer and the chat card treat it: REQ-006.4), for a chat's
 *  Resources rows (REQ-017.3). Undefined until the workspace's registry has
 *  loaded; asking starts the load, and subscribers hear when it is there. */
export function artifactLabels(workspaceId: string): ((artifactId: string) => string | null) | undefined {
  const store = loaded.get(workspaceId)
  if (!store) { void getWorkspaceArtifacts(workspaceId).catch(() => undefined); return undefined }
  return id => store.has(id) && !store.isMissing(id) ? store.get(id).label : null
}
/** Match an agent's direct source-file access to its registered artifact. */
export async function artifactForFile(workspaceId: string, file: string): Promise<{ id: string; name: string } | undefined> {
  const store = await getWorkspaceArtifacts(workspaceId).catch(() => undefined)
  const id = store?.findByFile(file)
  return id && store ? { id, name: store.get(id).label } : undefined
}

/** Artifacts each actor worked with since its last turn ended. */
const touchedByActor = new Map<string, Map<string, Set<string>>>()

export function getWorkspaceArtifacts(workspaceId: string): Promise<ArtifactStore> {
  const existing = stores.get(workspaceId)
  if (existing) return existing
  const pending = (async () => {
    // A joined workspace's artifacts are its server's (asked first, joinedArtifacts.ts); WSL has none yet.
    const workspacePath = localFolderOf(getWorkspaceInfo(workspaceId)?.rootPath)
    if (!workspacePath) throw new ArtifactError('bad-args', englishT('panels:artifactService.localWorkspace'))
    const store = createArtifactStore({ workspacePath, logger: log })
    store.load()
    store.subscribe((id, removed) => {
      sendChanged({ workspaceId, id, ...(removed ? { removed: true } : {}) })
      announceChange(workspaceId)
    })
    return store
  })()
  stores.set(workspaceId, pending)
  void pending.then(store => { if (stores.get(workspaceId) === pending) { loaded.set(workspaceId, store); announceChange(workspaceId) } }, () => undefined)
  void pending.catch(() => { if (stores.get(workspaceId) === pending) stores.delete(workspaceId) })
  return pending
}

export async function closeWorkspaceArtifacts(workspaceId: string): Promise<void> {
  const pending = stores.get(workspaceId)
  stores.delete(workspaceId)
  loaded.delete(workspaceId)
  touchedByActor.delete(workspaceId)
  updateMenuSections()
  if (pending) await (await pending.catch(() => null))?.close()
}

function isOpen(workspaceId: string, id: string): boolean {
  return getWindowPanels().some(panel => panel.workspaceId === workspaceId && panel.type === 'artifact' && panel.artifactId === id)
}

/** The active theme, resolved as the renderer resolves it. */
function activeTheme() {
  const settings = getAllSettings()
  return resolveTheme(settings, settings.activeThemeId ?? 'system', nativeTheme.shouldUseDarkColors)
}

function touch(workspaceId: string, actorId: string | null, id: string) {
  if (!actorId) return
  const byActor = touchedByActor.get(workspaceId) ?? new Map<string, Set<string>>()
  touchedByActor.set(workspaceId, byActor)
  const set = byActor.get(actorId) ?? new Set<string>()
  set.add(id)
  byActor.set(actorId, set)
}

export interface ArtifactRequestContext {
  /** The caller's panel: a chat panel for the agent, a terminal for the CLI. */
  originPanelId?: string
  placementGroupId?: string
  /** The chat created, opened or showed this artifact: it joins the chat's Resources (REQ-017). */
  recordAccess?(value: { id: string; name: string }): void
}

/** `cate.artifact.*` from the host API. */
export async function runArtifactHostOperation(workspaceId: string, caller: ArtifactCaller, operation: string, args: unknown, context: ArtifactRequestContext = {}) {
  let store: ArtifactStore
  try { store = await getWorkspaceArtifacts(workspaceId) }
  catch (error) { return { ok: false as const, code: 'bad-args' as const, message: error instanceof Error ? error.message : String(error) } }
  const { placementGroupId, ...rest } = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const group = typeof placementGroupId === 'string' ? placementGroupId : context.placementGroupId
  const result = await runArtifactOperation(store, caller, operation, rest, {
    isOpen: id => isOpen(workspaceId, id),
    openViewer: (id, size) => announceOpen({ workspaceId, artifactId: id, size, actorId: caller.actorId ?? undefined,
      ...(context.originPanelId ? { panelId: context.originPanelId } : {}), ...(group ? { placementGroupId: group } : {}) }),
    frameTheme: value => {
      const settings = getAllSettings()
      const theme = themeForScreenshot(value, activeTheme(), settings.customThemes ?? [])
      return theme ? artifactFrameTheme(theme) : null
    },
    screenshot: async input => {
      const { renderArtifactScreenshot } = await import('./artifactScreenshot')
      return renderArtifactScreenshot(input)
    },
    screenshotPath: id => uniqueScreenshotPath(path.join(appTempFolder(app.getPath('temp')), 'screenshots'), `artifact-${id}`),
    touched: id => touch(workspaceId, caller.actorId, id),
  })
  if (context.recordAccess && result.ok === true && operation !== 'list') {
    const input = (rest as { artifact?: unknown }).artifact
    let id = String((result as Record<string, unknown>).id ?? '')
    if (!store.has(id) && typeof input === 'string') { try { id = store.resolve(input) } catch { /* no identifiable artifact */ } }
    if (store.has(id)) context.recordAccess({ id, name: store.get(id).label })
  }
  return result
}

/** Send the open request to the window that should show it: the one already
 *  showing it, else the caller's, else one showing the workspace (REQ-008 failure
 *  modes). With none, the viewer goes into the workspace's layout, which every
 *  screen showing it shows (Remote Works Like Local REQ-003). */
function announceOpen(payload: ArtifactOpenedPayload) {
  const panels = getWindowPanels().filter(panel => panel.workspaceId === payload.workspaceId)
  const existing = panels.find(panel => panel.type === 'artifact' && panel.artifactId === payload.artifactId)
  const origin = panels.find(panel => panel.panelId === payload.panelId)
    ?? panels.find(panel => panel.panelId === payload.placementGroupId)
    ?? (payload.actorId ? panels.find(panel => actorStore.actorForSession(`cate-agent:${payload.workspaceId}:${panel.panelId}`)?.id === payload.actorId) : undefined)
  const window = (existing ? getWindow(existing.ownerWindowId) : undefined) ?? (origin ? getWindow(origin.ownerWindowId) : undefined) ?? windowShowingWorkspace(payload.workspaceId)
  if (!window) {
    void openViewerInLayout(payload.workspaceId, { type: 'artifact', artifactId: payload.artifactId })
      .catch(error => log.warn('[artifacts] could not open a viewer with no window showing the workspace: %O', error))
    return
  }
  // Drawn as the agent's work: a joined screen in control would refuse the window's own change.
  agentOpenSent(window.webContents.id)
  sendToWindow(window.id, ARTIFACT_OPENED, { ...payload, ...(origin && !payload.panelId ? { panelId: origin.panelId } : {}) })
}

/** REQ-005.3: when a chat's turn ends, what it wrote becomes ready. */
export async function noteAgentTurnSettled(workspaceId: string, actorId: string): Promise<void> {
  const pending = stores.get(workspaceId)
  if (!pending) return
  const store = await pending.catch(() => null)
  if (!store) return
  const touched = touchedByActor.get(workspaceId)?.get(actorId) ?? new Set<string>()
  touchedByActor.get(workspaceId)?.delete(actorId)
  const ids = new Set([...touched, ...store.ids().filter(id => store.get(id).creatorChat === actorId)])
  for (const id of ids) {
    try { await store.markReadyIfChanged(id) } catch (error) { log.warn('[artifacts] end-of-turn ready failed', id, error) }
  }
}

/** REQ-005.4: a save from an editor panel shows at once. */
export async function noteUserSavedFile(absolutePath: string): Promise<void> {
  // A kept artifact lives anywhere in the workspace (REQ-020), so the folder says
  // nothing; the file name does, and spares every other save the registry lookup.
  if (!ARTIFACT_FILE_NAMES.has(path.basename(absolutePath))) return
  for (const workspace of listWorkspaces()) {
    const root = localFolderOf(workspace.rootPath)
    if (!root) continue
    if (!absolutePath.startsWith(root + path.sep)) continue
    const store = await getWorkspaceArtifacts(workspace.id).catch(() => null)
    const id = store?.findByFile(absolutePath)
    if (store && id) await store.markReadyIfChanged(id).catch(error => log.warn('[artifacts] save ready failed', error))
  }
}

const ARTIFACT_FILE_NAMES = new Set(Object.values(ARTIFACT_FILE))

function workspaceIdOf(value: unknown): string {
  const id = value && typeof value === 'object' ? (value as { workspaceId?: unknown }).workspaceId : undefined
  if (typeof id !== 'string' || !id) throw new Error(englishT('panels:artifactService.workspaceRequired'))
  return id
}

export async function artifactView(workspaceId: string, artifactId: string): Promise<ArtifactViewResult> {
  const served = servedArtifacts(workspaceId)
  if (served) return served.view(artifactId)
  const store = await getWorkspaceArtifacts(workspaceId).catch(() => null)
  if (!store || !store.has(artifactId)) return { ok: false, code: 'not-found' }
  const record = store.get(artifactId)
  // The folder is gone but the entry is not: the not-found viewer can still offer Open its chat (REQ-006.4).
  if (store.isMissing(artifactId)) return { ok: false, code: 'not-found', label: record.label, creatorChat: record.creatorChat }
  const ready = await store.readyText(artifactId)
  return { ok: true, artifact: {
    id: artifactId, label: record.label, kind: record.kind, folder: record.path, filePath: store.filePath(artifactId),
    creatorChat: record.creatorChat, kept: store.isKept(artifactId), size: record.size, ready,
    // Marked ready once, but the copy is lost: broken, not "still writing".
    ...(ready === null && record.readyHash !== null ? { readyLost: true as const } : {}),
  } }
}

// --- What only the user can do (REQ-019 – REQ-022) --------------------------------
// Reached over IPC from the app's own windows, never through `cate.artifact.*`,
// the CLI or the agent tools: an agent cannot delete, move or export (REQ-021.5).

const ACTION_CODES = new Set<ArtifactActionErrorCode>(['not-found', 'invalid-label', 'outside-workspace', 'workspace-root', 'inside-cate',
  'not-empty', 'not-a-folder', 'same-folder', 'inside-itself', 'other-artifact', 'move-failed', 'delete-failed', 'export-failed', 'bad-args'])

function actionFailure(error: unknown, fallback: ArtifactActionErrorCode): ArtifactActionFailure {
  const message = error instanceof Error ? error.message : String(error)
  const code = error instanceof ArtifactError && ACTION_CODES.has(error.code as ArtifactActionErrorCode) ? error.code as ArtifactActionErrorCode : fallback
  return { ok: false, code, message }
}

/** Every artifact in the workspace, for the Navigator: a joined workspace's from its server
 *  (Remote Works Like Local REQ-003). A failure says why, never an empty list (AC6): a
 *  workspace this process has not been told of yet (a window restoring at launch asks early),
 *  a server that can't be reached or needs updating, a folder elsewhere that isn't joined.
 *  The window keeps what it knows and asks again when told. */
export async function listArtifacts(workspaceId: string): Promise<ArtifactSummary[]> {
  if (!getWorkspaceInfo(workspaceId)?.rootPath) throw new ArtifactError('bad-args', englishT('panels:artifactService.workspaceFolderMissing'))
  const served = servedArtifacts(workspaceId)
  if (served) return served.list()
  const store = await getWorkspaceArtifacts(workspaceId)
  return store.ids().map(id => store.summary(id, isOpen(workspaceId, id)))
}

export async function renameArtifact(workspaceId: string, artifactId: string, label: string): Promise<ArtifactActionResult<{ label: string }>> {
  const served = servedArtifacts(workspaceId)
  if (served) return await served.rename(artifactId, label) as ArtifactActionResult<{ label: string }>
  try {
    const store = await getWorkspaceArtifacts(workspaceId)
    return { ok: true, label: (await store.rename(artifactId, label)).label }
  } catch (error) { return actionFailure(error, 'bad-args') }
}

/** Keep in workspace / Move (REQ-020). `destination` is the folder the user picked. */
export async function relocateArtifact(workspaceId: string, artifactId: string, destination: string): Promise<ArtifactActionResult<{ folder: string }>> {
  const served = servedArtifacts(workspaceId)
  if (served) return await served.relocate(artifactId, destination) as ArtifactActionResult<{ folder: string }>
  try {
    const store = await getWorkspaceArtifacts(workspaceId)
    return { ok: true, folder: (await store.relocate(artifactId, destination)).path }
  } catch (error) { return actionFailure(error, 'move-failed') }
}

/** Where Keep in workspace… starts (REQ-020.1). */
export const KEPT_ARTIFACTS_DIR = 'artifacts'

/** Makes `<start>/<name>` (then `-2`, `-3`, …), or reuses an empty one; returns
 *  the folder and whether it was made here. */
async function suggestedFolder(start: string, name: string): Promise<{ folder: string; made: boolean }> {
  for (let n = 1; ; n++) {
    const folder = path.join(start, n === 1 ? name : `${name}-${n}`)
    try { await fs.mkdir(folder); return { folder, made: true } }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const empty = await fs.readdir(folder).then(names => names.every(entry => entry === '.DS_Store'), () => false)
      if (empty) return { folder, made: false }
    }
  }
}

/** The folder picker for Keep in workspace… / Move… (REQ-020.1). It opens in
 *  `<workspace>/artifacts/<folder-name>`, made first (a native folder panel can
 *  only start in a folder that exists), so choosing straight away keeps the
 *  artifact in a folder of its own named like it; the user can still go up and
 *  pick or make another. Whatever it made and was not chosen is removed again
 *  when the picker closes (only while still empty), so a cancel changes
 *  nothing. Null when cancelled. */
export async function pickArtifactFolder(workspaceId: string, artifactId: string, ownerWindow?: Electron.BrowserWindow): Promise<string | null> {
  const store = await getWorkspaceArtifacts(workspaceId)
  if (!store.has(artifactId)) return null
  const record = store.get(artifactId)
  const start = path.join(store.workspacePath, KEPT_ARTIFACTS_DIR)
  const folderName = path.basename(record.path)
  // mkdir resolves to the first folder it made: undefined when it was already there.
  const madeStart = await fs.mkdir(start, { recursive: true }).then(Boolean, () => false)
  let suggested: { folder: string; made: boolean } | null = null
  let chosen: string | null = null
  try {
    suggested = await suggestedFolder(start, folderName)
    // Worded for the menu item used: Keep in workspace… for a scratch artifact, Move… for a kept one.
    const wording = store.isKept(artifactId) ? 'moveArtifact' : 'keepArtifact'
    const options: Electron.OpenDialogOptions = {
      title: t(`main:dialogs.${wording}.title`), buttonLabel: t(`main:dialogs.${wording}.choose`),
      message: t(`main:dialogs.${wording}.message`, { label: record.label, folderName: path.basename(suggested.folder) }),
      defaultPath: suggested.folder, properties: ['openDirectory', 'createDirectory'],
    }
    const result = ownerWindow ? await dialog.showOpenDialog(ownerWindow, options) : await dialog.showOpenDialog(options)
    chosen = result.canceled ? null : result.filePaths[0] ?? null
    return chosen
  } finally {
    // rmdir removes only an empty folder; one the user put something in stays.
    const picked = chosen === null ? null : path.resolve(chosen)
    if (suggested?.made && picked !== suggested.folder) await fs.rmdir(suggested.folder).catch(() => undefined)
    if (madeStart && picked !== start) await fs.rmdir(start).catch(() => undefined)
  }
}

export async function deleteArtifact(workspaceId: string, artifactId: string): Promise<ArtifactActionResult<{ folderLeft?: true }>> {
  const served = servedArtifacts(workspaceId)
  if (served) return await served.remove(artifactId) as ArtifactActionResult<{ folderLeft?: true }>
  try {
    const store = await getWorkspaceArtifacts(workspaceId)
    const { folderLeft } = await store.remove(artifactId)
    for (const touched of touchedByActor.get(workspaceId)?.values() ?? []) touched.delete(artifactId)
    return folderLeft ? { ok: true, folderLeft: true } : { ok: true }
  } catch (error) { return actionFailure(error, 'delete-failed') }
}

/** Whether a saved chat of the workspace has this actor id. */
async function savedChatExists(workspaceId: string, actorId: string): Promise<boolean> {
  const rootPath = getWorkspaceInfo(workspaceId)?.rootPath
  if (!rootPath) return false
  const [{ loadChats }, { nativeActorId }] = await Promise.all([import('../projectChatsStore'), import('../../shared/nativeActorId')])
  return (await loadChats(rootPath).catch(() => [])).some(chat => nativeActorId(workspaceId, chat) === actorId)
}

/** A new chat takes over an artifact whose creator chat was deleted (REQ-024.3).
 *  Only then: while the creator chat is still a saved chat, it stays, and the
 *  result names it, so a caller that made a chat of its own can drop it. */
export async function setArtifactCreatorChat(workspaceId: string, artifactId: string, actorId: string | null,
  chatExists: (workspaceId: string, actorId: string) => Promise<boolean> = savedChatExists): Promise<ArtifactActionResult<{ creatorChat: string | null }>> {
  const served = servedArtifacts(workspaceId)
  if (served) return await served.setCreatorChat(artifactId, actorId) as ArtifactActionResult<{ creatorChat: string | null }>
  try {
    const store = await getWorkspaceArtifacts(workspaceId)
    return { ok: true, creatorChat: (await store.setCreatorChat(artifactId, actorId, current => chatExists(workspaceId, current))).creatorChat }
  } catch (error) { return actionFailure(error, 'bad-args') }
}

/** The brief goes out the way board and map releases do (nodes/handoffRuntime.ts). */
const releaseDependencies: ArtifactReleaseDependencies = {
  async hasSession(actorId) { return (await import('../../agent/main/codingManager')).codingManager.hasActorSession(actorId) },
  async wakeActor(actorId, text) { await (await import('../../agent/main/codingManager')).codingManager.wakeActor(actorId, text) },
}

/** Send (REQ-029.4): the viewer's changes go to `changes.json` and a brief to
 *  the creator chat, which the viewer's window has opened and started first. */
export async function sendChanges(workspaceId: string, artifactId: string, input: { baseline: unknown; data: unknown; note?: string | null },
  deps: ArtifactReleaseDependencies = releaseDependencies): Promise<ArtifactReleaseResult> {
  const served = servedArtifacts(workspaceId)
  if (served) return await served.sendChanges(artifactId, { baseline: input.baseline, data: input.data, note: input.note ?? null }) as ArtifactReleaseResult
  const store = await getWorkspaceArtifacts(workspaceId).catch(() => null)
  if (!store || !store.has(artifactId) || store.isMissing(artifactId)) return { ok: false, code: 'write-failed', message: englishT('panels:artifactService.folderMissing') }
  const record = store.get(artifactId)
  return sendArtifactChanges({
    folder: path.dirname(store.filePath(artifactId)), id: artifactId, label: record.label, creatorChat: record.creatorChat,
    actor: actorStore.actorForSession('human:process')?.id ?? 'human:process', baseline: input.baseline, data: input.data, note: input.note ?? null,
  }, deps)
}

/** The exported page for an artifact: what its viewer shows (the ready
 *  version; the file itself when nothing is ready yet), in the active theme. */
export async function artifactExportHtml(workspaceId: string, artifactId: string): Promise<{ html: string; suggestedName: string }> {
  // A joined workspace's artifact is its server's: the page is built here from what
  // its viewer shows, with this computer's frame (Remote Works Like Local REQ-041, §7.2).
  const served = servedArtifacts(workspaceId)
  if (served) {
    const view = await served.view(artifactId)
    if (!view?.ok) throw new ArtifactError('not-found', englishT('panels:artifactService.artifactMissing', { id: String(artifactId) }))
    const { artifact } = view
    const source = artifact.ready?.text ?? await readServedArtifactFile(artifact.filePath)
    const [{ exportArtifactHtml }, { artifactFrameDir }] = await Promise.all([import('./artifactExport'), import('./artifactFrameProtocol')])
    const html = await exportArtifactHtml(artifactFrameDir(), { label: artifact.label, kind: artifact.kind, source, theme: artifactFrameTheme(activeTheme()) })
    return { html, suggestedName: `${artifact.folder.split(/[\\/]/).filter(Boolean).pop() ?? artifact.label}.html` }
  }
  const store = await getWorkspaceArtifacts(workspaceId)
  if (!store.has(artifactId)) throw new ArtifactError('not-found', englishT('panels:artifactService.artifactMissing', { id: String(artifactId) }))
  const record = store.get(artifactId)
  const source = (await store.readyText(artifactId))?.text ?? await store.currentText(artifactId)
  const [{ exportArtifactHtml }, { artifactFrameDir }] = await Promise.all([import('./artifactExport'), import('./artifactFrameProtocol')])
  const html = await exportArtifactHtml(artifactFrameDir(), { label: record.label, kind: record.kind, source, theme: artifactFrameTheme(activeTheme()) })
  return { html, suggestedName: `${path.basename(record.path)}.html` }
}

/** A served artifact's file when nothing is ready yet, read through its computer's runtime. */
async function readServedArtifactFile(locator: string): Promise<string> {
  const { runtime, path: filePath } = resolveLocator(locator)
  return String(await runtime.file.readFile(filePath))
}

/** Export HTML… (REQ-022.5): ask where, then write the one file. */
export async function exportArtifact(workspaceId: string, artifactId: string, ownerWindow?: Electron.BrowserWindow): Promise<ArtifactExportResult> {
  try {
    const { html, suggestedName } = await artifactExportHtml(workspaceId, artifactId)
    const options = { title: t('main:dialogs.exportArtifact.title'), defaultPath: suggestedName, filters: [{ name: 'HTML', extensions: ['html'] }] }
    const chosen = ownerWindow ? await dialog.showSaveDialog(ownerWindow, options) : await dialog.showSaveDialog(options)
    if (chosen.canceled || !chosen.filePath) return { ok: true, canceled: true }
    await fs.writeFile(chosen.filePath, html, 'utf8')
    return { ok: true, path: chosen.filePath }
  } catch (error) { return actionFailure(error, 'export-failed') }
}

/** The size the person gave the viewer (REQ-007); nothing for an artifact or size that isn't one. */
export async function setArtifactSize(workspaceId: string, artifactId: string, size: ArtifactSize | undefined): Promise<void> {
  const served = servedArtifacts(workspaceId)
  if (served) { if (size) await served.setSize(artifactId, size); return }
  const store = await getWorkspaceArtifacts(workspaceId).catch(() => null)
  if (!store || !store.has(artifactId) || !size || !Number.isFinite(size.width) || !Number.isFinite(size.height)) return
  await store.setSize(artifactId, size)
}

export function registerArtifactHandlers(): void {
  // A workspace's artifacts live in its folder. When it gets one (at launch, or a
  // folder is chosen) every window is told to ask again; when it gives one up
  // (another folder, or the workspace closes) the store on the old folder goes.
  setWorkspaceArtifactLifecycle({
    load: workspaceId => { sendChanged({ workspaceId, id: '' }) },
    close: closeWorkspaceArtifacts,
  })
  const request = (value: unknown) => {
    const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {}
    return { workspaceId: workspaceIdOf(raw), artifactId: String(raw.artifactId ?? ''), raw }
  }
  ipcMain.handle(ARTIFACT_LIST, async (_event, workspaceId: unknown) => listArtifacts(workspaceIdOf({ workspaceId })))
  ipcMain.handle(ARTIFACT_RENAME, async (_event, value: unknown) => {
    const { workspaceId, artifactId, raw } = request(value)
    return renameArtifact(workspaceId, artifactId, typeof raw.label === 'string' ? raw.label : '')
  })
  ipcMain.handle(ARTIFACT_RELOCATE, async (_event, value: unknown) => {
    const { workspaceId, artifactId, raw } = request(value)
    return relocateArtifact(workspaceId, artifactId, typeof raw.destination === 'string' ? raw.destination : '')
  })
  ipcMain.handle(ARTIFACT_PICK_FOLDER, async (event: IpcMainInvokeEvent, value: unknown) => {
    const { workspaceId, artifactId } = request(value)
    return pickArtifactFolder(workspaceId, artifactId, windowFromEvent(event) ?? undefined)
  })
  ipcMain.handle(ARTIFACT_DELETE, async (_event, value: unknown) => {
    const { workspaceId, artifactId } = request(value)
    return deleteArtifact(workspaceId, artifactId)
  })
  ipcMain.handle(ARTIFACT_SET_CREATOR_CHAT, async (_event, value: unknown) => {
    const { workspaceId, artifactId, raw } = request(value)
    return setArtifactCreatorChat(workspaceId, artifactId, typeof raw.actorId === 'string' && raw.actorId ? raw.actorId : null)
  })
  ipcMain.handle(ARTIFACT_EXPORT_HTML, async (event: IpcMainInvokeEvent, value: unknown) => {
    const { workspaceId, artifactId } = request(value)
    return exportArtifact(workspaceId, artifactId, windowFromEvent(event) ?? undefined)
  })
  ipcMain.handle(ARTIFACT_SEND_CHANGES, async (_event, value: unknown) => {
    const { workspaceId, artifactId, raw } = request(value)
    return sendChanges(workspaceId, artifactId, { baseline: raw.baseline, data: raw.data, note: typeof raw.note === 'string' ? raw.note : null })
  })
  // Unsent changes at quit (REQ-030.4): windows say which viewers hold some, and answer when asked to settle them.
  // One quit question for every window (REQ-030.4): the asked window's Send or Discard settles the others.
  const settling = new Map<number, { windowId: number; resolve(failed: string | null): void }>()
  let nextSettle = 1
  // A page that reports changes is watched from then on: when it goes away without
  // its window closing (the renderer crashed, the window reloaded), what it was
  // asked can never be answered, so the quit must not go on waiting for it.
  const watchedPages = new WeakSet<Electron.WebContents>()
  const pageWentAway = (windowId: number) => {
    noteUnsentWindowReloaded(windowId)
    for (const [id, pending] of settling) if (pending.windowId === windowId) { settling.delete(id); pending.resolve(null) }
  }
  ipcMain.on(ARTIFACT_UNSENT_STATE, (event, labels: unknown) => {
    const window = windowFromEvent(event)
    if (!window) return
    noteUnsentChanges(window.id, labels)
    const page = event.sender
    if (watchedPages.has(page) || !Array.isArray(labels) || !labels.length) return
    watchedPages.add(page)
    const windowId = window.id
    page.on('render-process-gone', () => pageWentAway(windowId))
    page.on('did-navigate', () => pageWentAway(windowId))
  })
  ipcMain.on(ARTIFACT_UNSENT_QUIT_DONE, (event, proceed: unknown) => { const window = windowFromEvent(event); if (window) noteUnsentQuitAnswer(window.id, proceed === true) })
  ipcMain.on(ARTIFACT_UNSENT_SETTLE_DONE, (_event, reply: unknown) => {
    const { id, failed } = (reply && typeof reply === 'object' ? reply : {}) as { id?: unknown; failed?: unknown }
    const pending = typeof id === 'number' ? settling.get(id) : undefined
    if (!pending) return
    settling.delete(id as number)
    pending.resolve(typeof failed === 'string' && failed ? failed : null)
  })
  ipcMain.handle(ARTIFACT_UNSENT_SETTLE_OTHERS, async (event: IpcMainInvokeEvent, action: unknown) => {
    const window = windowFromEvent(event)
    if (!window || (action !== 'send' && action !== 'discard')) return null
    return settleOtherWindows(window.id, action)
  })
  onWindowClosed(windowId => {
    noteUnsentWindowClosed(windowId)
    // A window that closes while settling has nothing left to send.
    for (const [id, pending] of settling) if (pending.windowId === windowId) { settling.delete(id); pending.resolve(null) }
  })
  setUnsentQuitWindows({
    isAlive: windowId => { const window = getWindow(windowId); return !!window && !window.isDestroyed() },
    ask: (windowId, others) => { const window = getWindow(windowId); if (window) revealWindow(window, { focus: true }); sendToWindow(windowId, ARTIFACT_UNSENT_QUIT, { others }) },
    settle: (windowId, action) => new Promise(resolve => {
      const id = nextSettle++
      settling.set(id, { windowId, resolve })
      sendToWindow(windowId, ARTIFACT_UNSENT_SETTLE, { id, action })
    }),
  })
  // A copy the user made inside an artifact (the viewer relays the frame's selection).
  ipcMain.handle(ARTIFACT_COPY_TEXT, (_event, text: unknown) => {
    if (typeof text !== 'string' || !text || text.length > ARTIFACT_COPY_LIMIT) return false
    clipboard.writeText(text)
    return true
  })
  ipcMain.handle(ARTIFACT_VIEW, async (_event, request: { workspaceId: string; artifactId: string }) => {
    return artifactView(workspaceIdOf(request), String(request.artifactId ?? ''))
  })
  ipcMain.handle(ARTIFACT_SET_SIZE, async (_event, request: { workspaceId: string; artifactId: string; size: ArtifactSize }) => {
    await setArtifactSize(workspaceIdOf(request), String(request.artifactId), request.size)
  })
}
