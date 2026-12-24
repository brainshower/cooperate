// =============================================================================
// The app's control of its workspaces (control.ts) and how windows reach it
// (Always-On Server REQ-020, REQ-021; Spec §7.4):
//   - a window of this app showing a local folder screens joined: this app's
//     windows are one screen (`server`); they get what to show
//     (`CONTROL_CHANGED`) and take control here;
//   - a window of a joining app showing a joined workspace: the joined server's
//     `control` service answers, and its changes come back through
//     joinedServer.ts.
// =============================================================================

import { BrowserWindow, ipcMain } from 'electron'
import { CONTROL_CHANGED, CONTROL_GET, CONTROL_TAKE, CONTROL_UNSAVED_ELSEWHERE, CONTROL_UNSAVED_REPORT } from '../../shared/ipc-channels'
import { isLocalLocator, parseLocator } from '../../shared/runtimeLocator'
import type { WorkspaceControlEvent, WorkspaceControlView } from '../../shared/types'
import { createJoinedWindowWatch, joinedControlView, joinedUnsavedElsewhere } from '../serve/joinedControl'
import { broadcastToAll, onWindowClosed } from '../windowRegistry'
import { subscribeWindowPanels } from '../windowPanels'
import { getWorkspaceInfo, listWorkspaces, workspaceUsingRoot } from '../workspaceManager'
import { setPersonTypingGate } from '../ipc/terminal'
import { computerNameNow } from '../serve/computerName'
import log from '../logger'
import { createWorkspaceControl, SERVER_SCREEN, type ControlView, type UnsavedElsewhere } from './control'
import { windowShowsFolder } from './appLayoutModel'

export const workspaceControl = createWorkspaceControl({
  serverShows: folder => windowShowsFolder(folder),
  serverName: () => computerNameNow(),
})

const joinedWindows = createJoinedWindowWatch({
  joinedRoots: () => listWorkspaces().map(ws => ws.rootPath).filter((root): root is string => !!root && !isLocalLocator(root)),
  shown: rootPath => windowShowsFolder(rootPath),
  tell: async (rootPath, method) => {
    const { joinedServeFor, callServer, servesLayout } = await import('../serve/joinedServer')
    const workspace = workspaceUsingRoot(rootPath)
    if (!workspace || !servesLayout(parseLocator(rootPath).runtimeId)) return null
    const joined = joinedServeFor(workspace.id)
    return joined ? callServer(joined, 'control', method, []) : null
  },
})

let installed = false

export function registerControlHandlers(): void {
  if (installed) return
  installed = true
  // This app's windows are one screen: they see each change of a local folder's control.
  workspaceControl.subscribe(folder => {
    const rootPath = workspaceUsingRoot(folder)?.rootPath ?? folder
    broadcastToAll(CONTROL_CHANGED, { rootPath, view: workspaceControl.view(folder, SERVER_SCREEN) } satisfies WorkspaceControlEvent)
  })
  // A window opened, closed or moved to another folder: rule 3 for this app's side.
  subscribeWindowPanels(() => {
    try { workspaceControl.serverWindowsChanged() } catch (error) { log.warn('[control] could not hand control on: %O', error) }
    joinedWindows.windowsChanged()
  })
  // This app's window on a joined workspace closed, the app running on: control passes on there (REQ-021).
  onWindowClosed(() => joinedWindows.windowClosed())
  // A window closed: the unsaved edits it reported are gone with it (REQ-017, GAP-039).
  onWindowClosed(windowId => forgetWindowUnsaved(windowId))
  // A person's keys in this app's windows reach a local folder's terminals only
  // while this app's windows are in control of it (REQ-020 AC2). A joined
  // workspace's terminals are the server's, which refuses them there.
  setPersonTypingGate(workspaceId => {
    const rootPath = getWorkspaceInfo(workspaceId)?.rootPath
    return !rootPath || !isLocalLocator(rootPath) || workspaceControl.allows(rootPath, SERVER_SCREEN)
  })

  ipcMain.handle(CONTROL_GET, async (_event, rootPath: unknown): Promise<WorkspaceControlView> => answer(rootPath, 'get'))
  ipcMain.handle(CONTROL_TAKE, async (_event, rootPath: unknown): Promise<WorkspaceControlView> => answer(rootPath, 'take'))
  ipcMain.handle(CONTROL_UNSAVED_REPORT, async (event, rootPath: unknown, panelIds: unknown): Promise<void> => {
    const windowId = BrowserWindow.fromWebContents(event.sender)?.id ?? event.sender.id
    await reportUnsaved(windowId, rootPath, panelIds)
  })
  ipcMain.handle(CONTROL_UNSAVED_ELSEWHERE, async (_event, rootPath: unknown, panelIds: unknown) => unsavedElsewhere(rootPath, panelIds))
}

/** Panel ids as a renderer sent them (anything else: none). */
function panelIdList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && id.length > 0) : []
}

/** The joined workspaces each of this app's windows reported unsaved edits for (told again when it closes). */
const joinedReports = new Map<number, Set<string>>()

/** The joined server of `rootPath`, when it serves its layout (and so control). */
async function joinedFor(rootPath: string) {
  const { joinedServeFor, callServer, servesLayout } = await import('../serve/joinedServer')
  const workspace = workspaceUsingRoot(rootPath)
  if (!workspace || !servesLayout(parseLocator(rootPath).runtimeId)) return null
  const joined = joinedServeFor(workspace.id)
  return joined ? { workspaceId: workspace.id, call: (method: string, args: unknown[]) => callServer(joined, 'control', method, args) } : null
}

/**
 * Window `windowId` has unsaved edits in exactly these editor panels of `rootPath`
 * (REQ-017, GAP-039): this app's own folder is this app's screen; a joined one's
 * server is told. A server from before this keeps today's behaviour (nothing known).
 */
async function reportUnsaved(windowId: number, rootPath: unknown, panelIds: unknown): Promise<void> {
  if (typeof rootPath !== 'string' || !rootPath) return
  const ids = panelIdList(panelIds)
  if (isLocalLocator(rootPath)) {
    workspaceControl.reportUnsaved(rootPath, SERVER_SCREEN, String(windowId), ids)
    return
  }
  const joined = await joinedFor(rootPath)
  if (!joined) return
  const roots = joinedReports.get(windowId) ?? new Set<string>()
  if (ids.length > 0) roots.add(rootPath)
  else roots.delete(rootPath)
  if (roots.size > 0) joinedReports.set(windowId, roots)
  else joinedReports.delete(windowId)
  try {
    await joined.call('unsaved', [String(windowId), ids])
  } catch (error) {
    log.debug('[control] the joined server keeps no unsaved edits: %O', error)
  }
}

function forgetWindowUnsaved(windowId: number): void {
  workspaceControl.forgetUnsaved(SERVER_SCREEN, String(windowId))
  const roots = joinedReports.get(windowId)
  joinedReports.delete(windowId)
  for (const rootPath of roots ?? []) {
    void joinedFor(rootPath).then(joined => joined?.call('unsaved', [String(windowId), []])).catch(() => {})
  }
}

/** How long a close waits for the joined server to say which screens have unsaved edits.
 *  A join that is down or slow never holds a close: past this, nothing is known (no question). */
export const UNSAVED_ASK_MS = 1_500

/** The other screens with unsaved edits in `panelIds` of `rootPath`, named as the control strip
 *  names them. None known (an older server or screen, nobody joined, or no answer within
 *  `UNSAVED_ASK_MS`): an empty list. */
async function unsavedElsewhere(rootPath: unknown, panelIds: unknown): Promise<UnsavedElsewhere[]> {
  if (typeof rootPath !== 'string' || !rootPath) return []
  const ids = panelIdList(panelIds)
  if (ids.length === 0) return []
  if (isLocalLocator(rootPath)) return workspaceControl.unsavedElsewhere(rootPath, ids, SERVER_SCREEN)
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), UNSAVED_ASK_MS) })
  const asked = (async () => {
    const joined = await joinedFor(rootPath)
    if (!joined) return []
    return joinedUnsavedElsewhere(await joined.call('unsavedElsewhere', [ids]), joined.workspaceId)
  })()
  try {
    const found = await Promise.race([asked, late])
    if (found !== 'late') return found
    log.debug('[control] the joined server did not say within %d ms which screens have unsaved edits', UNSAVED_ASK_MS)
    asked.catch(() => {})
    return []
  } catch (error) {
    log.debug('[control] the joined server answered no unsaved edits: %O', error)
    return []
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The screens with unsaved edits in `panelIds` of `workspaceId` that a close made by no person
 * (the agent, the CLI, an extension of this app) must not lose, when a joined screen holds control
 * of this app's folder (GAP-039): nobody may be at this app's windows to be asked,
 * so the close is refused instead. Every screen counts, this app's windows too. Empty: the close
 * goes on as a window's close does (this app's windows in control, nobody joined, or a joined
 * workspace, whose server decides).
 */
export function unattendedCloseHolders(workspaceId: string, panelIds: readonly string[]): string[] {
  const rootPath = getWorkspaceInfo(workspaceId)?.rootPath
  if (!rootPath || !isLocalLocator(rootPath)) return []
  const holder = workspaceControl.holder(rootPath)
  if (!holder || holder === SERVER_SCREEN) return []
  return workspaceControl.unsavedElsewhere(rootPath, panelIds, '').map(screen => screen.name)
}

async function answer(rootPath: unknown, method: 'get' | 'take'): Promise<WorkspaceControlView> {
  const none: WorkspaceControlView = { inControl: true, holderName: null, lost: false }
  if (typeof rootPath !== 'string' || !rootPath) return none
  if (isLocalLocator(rootPath)) {
    if (method === 'take') workspaceControl.take(rootPath, SERVER_SCREEN)
    return workspaceControl.view(rootPath, SERVER_SCREEN)
  }
  const { joinedServeFor, callServer, servesLayout } = await import('../serve/joinedServer')
  const workspace = workspaceUsingRoot(rootPath)
  if (!workspace || !servesLayout(parseLocator(rootPath).runtimeId)) return none
  const joined = joinedServeFor(workspace.id)
  if (!joined) return none
  try {
    return joinedControlView(await callServer(joined, 'control', method, []) as ControlView, workspace.id)
  } catch (error) {
    // A server from before control: every screen changes the workspace, as before.
    log.debug('[control] the joined server answered no control: %O', error)
    return none
  }
}
