// =============================================================================
// The server's list of its workspaces in the app (Remote Works Like Local
// REQ-008): `server-workspaces.json` in this computer's data folder, told of
// every workspace opened here on a folder of this computer
// (workspaceManager.onLocalWorkspaceOpened) and of each save of its file
// (projectWorkspaceStore.onWorkspaceFileSaved), and served to computers that ask
// before joining (joinServerWiring.ts → joinServer.ts `workspaceList`).
// =============================================================================

import path from 'node:path'
import { createJsonStateFile } from '../jsonStateFile'
import log from '../logger'
import { quarantineCorruptFile } from '../quarantineCorruptFile'
import { listWorkspaces, onLocalWorkspaceOpened } from '../workspaceManager'
import { historyRoots } from '../workspaceHistoryWiring'
import { loadProjectState, onWorkspaceFileSaved } from '../projectWorkspaceStore'
import { isLocalLocator } from '../../shared/runtimeLocator'
import type { WorkspaceInfo } from '../../shared/types'
import type { JoinWorkspaceList } from './joinServer'
import {
  createServerWorkspaces, describeWorkspaceFile, EMPTY_SERVER_WORKSPACES, normalizeServerWorkspaces,
  SERVER_WORKSPACES_FILE, type FolderDescription, type ServerWorkspaces, type ServerWorkspacesFile,
} from './serverWorkspaces'

let corrupt = false
let list: ServerWorkspaces | null = null

const store = createJsonStateFile<ServerWorkspacesFile>({
  filename: SERVER_WORKSPACES_FILE,
  defaults: EMPTY_SERVER_WORKSPACES,
  normalize: parsed => normalizeServerWorkspaces(parsed),
  onCorrupt: file => {
    corrupt = true
    quarantineCorruptFile(file)
  },
})

async function describeFolder(folder: string): Promise<FolderDescription | null> {
  try {
    return describeWorkspaceFile((await loadProjectState(folder))?.workspace ?? null)
  } catch {
    return null
  }
}

/** A folder of this computer that a workspace here has (not a server's locator). */
const localFolder = (workspace: WorkspaceInfo): boolean => !!workspace.rootPath && isLocalLocator(workspace.rootPath)

/** Once, at startup: load the list, seed it on the first day, and keep it told of opens. */
export function installServerWorkspaces(): void {
  try {
    store.load()
    const workspaces = createServerWorkspaces({
      store,
      wasCorrupt: () => corrupt,
      openFolders: async () => Promise.all(listWorkspaces().filter(localFolder).map(async workspace => ({
        folder: workspace.rootPath,
        name: workspace.name,
        canvases: (await describeFolder(workspace.rootPath))?.canvases ?? [],
      }))),
      // This computer's folders from the history (recent-projects.json only before the first day's seed).
      recentFolders: () => historyRoots().filter(folder => isLocalLocator(folder) && path.isAbsolute(folder)),
      describe: describeFolder,
      now: () => Date.now(),
      log,
    })
    list = workspaces
    onLocalWorkspaceOpened(workspace => {
      const folder = workspace.rootPath
      workspaces.opened({ folder, name: workspace.name })
      // Its canvases' names, from its saved layout, once read.
      void describeFolder(folder).then(described => {
        const current = workspaces.list().find(entry => entry.folder === folder)
        if (described && current) workspaces.opened({ folder, name: current.name, canvases: described.canvases })
      })
    })
    // Canvases added or renamed and the workspace renamed later show too (AC1); only a
    // folder on the list (this computer's own) is changed.
    onWorkspaceFileSaved((folder, file) => {
      const described = describeWorkspaceFile(file)
      if (described) workspaces.described(folder, described)
    })
    void workspaces.start()
      .then(() => { corrupt = false })
      .catch(error => log.warn('[server workspaces] could not start the list: %O', error))
  } catch (error) {
    log.warn('[server workspaces] could not install the list: %O', error)
  }
}

/** The list as the join server serves it; null before it is installed. */
export function servedWorkspaceList(): JoinWorkspaceList | null {
  const workspaces = list
  if (!workspaces) return null
  return {
    list: () => workspaces.list(),
    remove: folder => workspaces.remove(folder),
    made: folder => workspaces.opened({ folder, name: path.basename(folder) || folder }),
  }
}

/** On quit: write a pending change now. */
export function flushServerWorkspaces(): void {
  try { store.flushPendingWritesSync() } catch (error) { log.warn('[server workspaces] could not save the list: %O', error) }
}
