// =============================================================================
// Keep in workspace… / Move… in a joined workspace (REQ-036 AC2, AC3): where the
// folder is chosen. The joined workspace's own folders are read and made through
// its server, like the Files tree; the browser starts where the local dialog does
// (an artifact in `artifacts/`, an item at the workspace's top), can't go above
// the workspace, and answers the folder relative to the workspace. Kept free of
// the app's stores so the actions that ask (artifactActions, itemActions) stay
// light: the window's host (nav/WorkspaceFolderPicker.tsx) says which workspaces
// are joined and shows the browser for each request.
// =============================================================================

import { create } from 'zustand'
import { formatLocator, parseLocator } from '../../../shared/runtimeLocator'
import type { BrowsedFolder } from '../../../shared/workspaceChooser'
import type { FolderSource } from '../../chooser/ServerFolderBrowser'

const ROOT = '/'
/** Where kept artifacts go, as main's KEPT_ARTIFACTS_DIR. */
const KEPT_ARTIFACTS_FOLDER = 'artifacts'

/** `virtual` ('/' is the workspace's folder, '/plans' a folder in it) as the workspace names it. */
function realPath(rootPath: string, virtual: string): string {
  if (virtual === ROOT) return rootPath
  const root = parseLocator(rootPath)
  return formatLocator({ ...root, path: `${root.path.replace(/\/+$/, '')}${virtual}` })
}

function childOf(parent: string, name: string): string {
  return parent === ROOT ? `/${name}` : `${parent}/${name}`
}

/** The folder chosen, relative to the workspace ('' for the workspace itself). */
export function relativeFolder(virtual: string): string {
  return virtual.replace(/^\/+/, '')
}

/** The joined workspace's folders, read and made through its server. Hidden folders
 *  (`.cooperate` among them) aren't listed: nothing can be kept there. */
export function workspaceFolderSource(workspaceId: string, rootPath: string, startIn: 'root' | 'artifacts'): FolderSource {
  const list = async (folder: string) => {
    try {
      const nodes = await window.electronAPI.fsReadDir(realPath(rootPath, folder), workspaceId)
      const folders: BrowsedFolder[] = nodes
        .filter(node => node.isDirectory && !node.name.startsWith('.'))
        .map(node => ({ name: node.name, path: childOf(folder, node.name), hasWorkspace: false }))
        .sort((a, b) => a.name.localeCompare(b.name))
      return { ok: true as const, folders }
    } catch {
      return { ok: false as const, reason: 'cant-open' as const }
    }
  }
  return {
    async start() {
      if (startIn === 'artifacts') {
        const top = await list(ROOT)
        if (top.ok && top.folders.some(folder => folder.name === KEPT_ARTIFACTS_FOLDER)) return { ok: true, folder: childOf(ROOT, KEPT_ARTIFACTS_FOLDER) }
      }
      return { ok: true, folder: ROOT }
    },
    list,
    async makeFolder(parent, name) {
      const trimmed = name.trim()
      if (!trimmed || trimmed === '.' || trimmed === '..' || /[\\/]/.test(trimmed)) return { ok: false, reason: 'bad-name' }
      const existing = await list(parent)
      if (existing.ok && existing.folders.some(folder => folder.name === trimmed)) return { ok: false, reason: 'exists' }
      const path = childOf(parent, trimmed)
      try {
        await window.electronAPI.fsMkdir(realPath(rootPath, path), workspaceId)
        return { ok: true, path }
      } catch {
        return { ok: false, reason: 'cant-write' }
      }
    },
  }
}

/** A joined workspace, as the window's host knows it. */
export interface JoinedKeepWorkspace { rootPath: string; name: string }

let lookup: (workspaceId: string) => JoinedKeepWorkspace | null = () => null

/** The window's host says which workspaces are joined (registered once per window). */
export function registerJoinedWorkspaces(find: (workspaceId: string) => JoinedKeepWorkspace | null): void {
  lookup = find
}

/** The workspace when it is a server's this screen joined: Keep / Move choose in the browser. */
export function joinedWorkspace(workspaceId: string): JoinedKeepWorkspace | null {
  return lookup(workspaceId)
}

export interface PickRequest {
  source: FolderSource
  workspaceName: string
  server: string
  resolve: (folder: string | null) => void
}

/** The request the window's host shows, one at a time. */
export const useKeepFolderRequest = create<{ request: PickRequest | null }>(() => ({ request: null }))

/** Keep / Move in a joined workspace: the folder chosen in the browser, relative to the
 *  workspace, or null when cancelled (nothing changes). */
export async function pickJoinedFolder(workspaceId: string, startIn: 'root' | 'artifacts'): Promise<string | null> {
  const joined = joinedWorkspace(workspaceId)
  if (!joined) return null
  const server = await Promise.resolve().then(() => window.electronAPI.serveJoinedServer(workspaceId)).then(answer => answer?.server ?? '', () => '')
  useKeepFolderRequest.getState().request?.resolve(null)
  return new Promise(resolve => {
    useKeepFolderRequest.setState({ request: { source: workspaceFolderSource(workspaceId, joined.rootPath, startIn), workspaceName: joined.name, server, resolve } })
  })
}

/** Open board / map from folder… (REQ-036, Spec §7.2): on a joined screen the folder is
 *  chosen in the browser, as Keep chooses one; elsewhere `{}`, and main's own dialog asks.
 *  Null when the browser was cancelled. */
export async function folderToOpen(workspaceId: string): Promise<{ path?: string } | null> {
  if (!joinedWorkspace(workspaceId)) return {}
  const path = await pickJoinedFolder(workspaceId, 'root')
  return path === null ? null : { path }
}
