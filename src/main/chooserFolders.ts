// =============================================================================
// The New workspace step's folders (Remote Works Like Local REQ-027, REQ-028,
// REQ-010): on this computer, whether a folder the system dialog chose holds a
// workspace, and making one there; on a server, before joining, its home
// folder, a folder's folders, the check, New Folder and making the workspace,
// each asked of the server's CoOperate (serverSession.ts) signed in as its
// record says, never prompting.
//
// A folder of this computer is checked and made by serverFolders.ts, the same
// code a server runs for its own disk: the folder is this computer's by nature
// (the person chose it in the system dialog). Nothing here is asked before the
// person chooses (INV-10).
// =============================================================================

import { ipcMain } from 'electron'
import log from './logger'
import { CHOOSER_LOCAL_FOLDER, CHOOSER_MAKE_LOCAL_WORKSPACE, CHOOSER_SERVER_FOLDERS } from '../shared/ipc-channels'
import type { FolderAskRefusal, ServerFolderAnswer, ServerFolderAsk } from '../shared/workspaceChooser'
import { checkFolder, makeWorkspaceFolder } from './serve/serverFolders'
import { FOLDERS_FEATURE, WORKSPACE_CHECK_FEATURE } from './serve/joinContract'
import { ServerSessionError, type ServerSession } from './serve/serverSession'
import { serverRecordById } from './runtime/sshSecretStore'
import { askServer } from './ipc/connectionSteps'
import { signInNeededOf } from '../shared/serverSignIn'
import { folderListDelay } from './e2eFolderListDelay'

const SERVER_REFUSALS: readonly FolderAskRefusal[] = ['older', 'cant-open', 'not-found', 'exists', 'bad-name', 'cant-write']

/** A refusal said in the screen's words: the server's own reason, or that it couldn't be reached. */
export function folderRefusal(error: unknown): FolderAskRefusal {
  const reason = error instanceof ServerSessionError ? error.reason : null
  return reason && (SERVER_REFUSALS as readonly string[]).includes(reason) ? reason as FolderAskRefusal : 'unreachable'
}

/** One ask of a session; a refusal comes back as a value (askServer would take it for "not reached"). */
export async function answerFolderAsk(session: ServerSession, ask: ServerFolderAsk): Promise<ServerFolderAnswer> {
  // An older server can't browse: said plainly, never a silent failure (INV-05).
  if (!session.supports(FOLDERS_FEATURE)) return { ok: false, reason: 'older' }
  try {
    switch (ask.op) {
      case 'home': return { ok: true, home: await session.home() }
      case 'list': return { ok: true, folders: (await session.folders(ask.folder)).folders }
      case 'check': {
        if (!session.supports(WORKSPACE_CHECK_FEATURE)) return { ok: false, reason: 'older' }
        return { ok: true, ...await session.checkFolder(ask.folder) }
      }
      case 'make-folder': return { ok: true, path: await session.makeFolder(ask.parent, ask.name) }
      case 'make-workspace': return { ok: true, ...(await session.makeWorkspace(ask.folder)) }
    }
  } catch (error) {
    return { ok: false, reason: folderRefusal(error) }
  }
}

export function asFolderAsk(raw: unknown): ServerFolderAsk | null {
  const ask = raw as Record<string, unknown> | null
  const absolute = (value: unknown): value is string => typeof value === 'string' && value.startsWith('/') && value.length < 4096
  if (ask?.op === 'home') return { op: 'home' }
  if ((ask?.op === 'list' || ask?.op === 'check' || ask?.op === 'make-workspace') && absolute(ask.folder)) return { op: ask.op, folder: ask.folder }
  if (ask?.op === 'make-folder' && absolute(ask.parent) && typeof ask.name === 'string' && ask.name.length < 1024) return { op: 'make-folder', parent: ask.parent, name: ask.name }
  return null
}

/** Once, at startup. */
export function registerChooserFolderHandlers(): void {
  ipcMain.handle(CHOOSER_LOCAL_FOLDER, async (_event, folder: unknown) => {
    if (typeof folder !== 'string' || !folder) return { ok: false, reason: 'not-found' }
    return checkFolder(folder, { forOpening: true })
  })
  ipcMain.handle(CHOOSER_MAKE_LOCAL_WORKSPACE, async (_event, folder: unknown) => {
    if (typeof folder !== 'string' || !folder) return { ok: false, reason: 'not-found' }
    const made = await makeWorkspaceFolder(folder)
    if (!made.ok) log.warn('[chooser] no workspace was made in a folder here: %s', made.reason)
    return made
  })
  ipcMain.handle(CHOOSER_SERVER_FOLDERS, async (_event, serverId: unknown, raw: unknown): Promise<ServerFolderAnswer> => {
    const ask = asFolderAsk(raw)
    if (typeof serverId !== 'string' || !ask) return { ok: false, reason: 'not-found' }
    if (ask.op === 'list') await folderListDelay()
    const record = await serverRecordById(serverId).catch(() => undefined)
    if (!record) return { ok: false, reason: 'unreachable' }
    const asked = await askServer(record, session => answerFolderAsk(session, ask))
    if (asked.ok) return asked.value
    // Its key refused, or its identity changed: Sign in again or A3, not "can't reach" (REQ-028 AC2).
    const needed = signInNeededOf(asked.error)
    return { ok: false, reason: needed === 'refused' ? 'sign-in-refused' : needed ?? 'unreachable' }
  })
}
