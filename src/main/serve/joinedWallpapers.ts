// =============================================================================
// Canvas wallpapers of a joined workspace, the joining app's side (Remote Works
// Like Local REQ-037): a wallpaper image in the server's own wallpaper folder is
// read from the server, and a new image picked on this computer by the screen in
// control is sent there and kept, the workspace's setting then naming it there.
// A server whose CoOperate is older, or that can't be reached: nothing is read or
// kept here in its place (this computer's copy would be its own alone).
// =============================================================================

import { canvasWallpaperExtension } from '../../shared/canvasWallpaper'
import { SERVE_WALLPAPERS_FEATURE } from '../runtime/runtimeContract'
import { BACKGROUND_PART_BYTES, backgroundHash } from '../canvasBackgroundStore'
import { callServer } from './joinedServer'
import { withinTime } from './joinedSettings'
import { routeRefusal, workspaceDataRoute } from './workspaceDataRoute'

/** How long one part may take before the server counts as not reached. */
const PART_MS = 30_000

/**
 * The server's image at `filePath` for joined `workspaceId`: its bytes, null when it has none
 * there (or can't be asked now), or 'not-joined' when the workspace's wallpapers are this
 * computer's (a local workspace, or one elsewhere that isn't joined).
 */
export async function readJoinedWallpaper(workspaceId: string, filePath: string): Promise<Buffer | null | 'not-joined'> {
  const route = workspaceDataRoute(workspaceId, SERVE_WALLPAPERS_FEATURE)
  if (route.kind === 'local' || route.kind === 'elsewhere') return 'not-joined'
  if (route.kind !== 'joined') return null
  const parts: Buffer[] = []
  let offset = 0
  for (;;) {
    const part = await withinTime(callServer(route.joined, 'wallpapers', 'read', [filePath, offset, BACKGROUND_PART_BYTES]), PART_MS) as { data?: unknown; size?: unknown } | null
    if (!part || typeof part.data !== 'string' || typeof part.size !== 'number') return null
    const data = Buffer.from(part.data, 'base64')
    parts.push(data)
    offset += data.length
    if (offset >= part.size || data.length === 0) return offset === part.size ? Buffer.concat(parts) : null
  }
}

/** Whether joined `workspaceId`'s wallpapers are its server's and it can take a new one now. */
export function joinedWallpaperRoute(workspaceId: string): ReturnType<typeof workspaceDataRoute> {
  return workspaceDataRoute(workspaceId, SERVE_WALLPAPERS_FEATURE)
}

/** Sends `bytes` (an image named like `name`) to joined `workspaceId`'s server; its path there.
 *  Throws plainly when the server can't take it (not reached, older, not in control). */
export async function sendJoinedWallpaper(workspaceId: string, name: string, bytes: Buffer): Promise<string> {
  const route = workspaceDataRoute(workspaceId, SERVE_WALLPAPERS_FEATURE)
  if (route.kind === 'local' || route.kind === 'elsewhere') throw new Error('not-joined')
  if (route.kind !== 'joined') throw routeRefusal(route, 'main:serve.workspaceData.wallpapersNeedUpdate')
  const hash = backgroundHash(bytes)
  const ext = canvasWallpaperExtension(name)
  for (let offset = 0; ; offset += BACKGROUND_PART_BYTES) {
    const data = bytes.subarray(offset, offset + BACKGROUND_PART_BYTES)
    const answer = await withinTime(callServer(route.joined, 'wallpapers', 'receive', [hash, ext, offset, bytes.length, data.toString('base64')]), PART_MS) as { path?: unknown } | null
    if (typeof answer?.path === 'string') return answer.path
    if (offset + data.length >= bytes.length) throw new Error('not-kept')
  }
}
