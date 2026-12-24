// =============================================================================
// Paths and ids between a joined screen and the server (Remote Works Like
// Local §7.2).
// A screen names the workspace's folder as it typed it (`screenFolder`); the
// server knows it by its real path here (`folder`). A path the screen sends is
// put in the server's terms (`hereFrom`); a path the server sends back is put in
// the screen's (`thereFrom`). Anything outside the folder is kept as it is.
//
// Each app names the workspace by its own id, and a direct chat's actor id
// carries it (`nativeActorId`). What one side sends about a screen's workspace
// concerns that workspace only, so `inWorkspace` gives every direct chat id in
// it, and its `workspaceId` field, the receiving side's own id.
// =============================================================================

import { parseLocator } from '../../shared/runtimeLocator'

/** A path the screen named, as this server sees it. */
export function hereFrom(screenFolder: string, folder: string, raw: string | undefined): string | undefined {
  if (!raw) return raw
  const { path } = parseLocator(raw)
  if (!path) return raw
  if (path === screenFolder) return folder
  if (path.startsWith(`${screenFolder}/`)) return `${folder}${path.slice(screenFolder.length)}`
  return path
}

/** A path of this server's, as the screen names it. */
export function thereFrom(screenFolder: string, folder: string, path: string): string {
  if (path === folder) return screenFolder
  if (path.startsWith(`${folder}/`)) return `${screenFolder}${path.slice(folder.length)}`
  return path
}

const DIRECT_CHAT = /cate-agent:[^:"\\]+:cate-direct:/g

/** `value` (plain data) with each direct chat id, and a top-level `workspaceId`, in `workspaceId`'s terms. */
export function inWorkspace<T>(value: T, workspaceId: string): T {
  if (value === undefined || value === null) return value
  const text = JSON.stringify(value)
  if (text === undefined) return value
  const copy = JSON.parse(text.replace(DIRECT_CHAT, `cate-agent:${workspaceId}:cate-direct:`)) as T
  if (copy && typeof copy === 'object' && !Array.isArray(copy) && 'workspaceId' in copy) (copy as { workspaceId: string }).workspaceId = workspaceId
  return copy
}
