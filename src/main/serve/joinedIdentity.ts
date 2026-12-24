// =============================================================================
// "Your name and colour" for a joined workspace, the joining app's side
// (Always-On Server; configuration-ownership.md Q-23: the server's). With a
// workspace joined to a server app in front, Settings › General shows and changes
// the server app's own name and colour through the join channel's `identity`
// service, never this computer's actor; while the server can't be reached the row
// is read-only. A local workspace, a back end of its own (sub-phase 1), WSL or an
// older server app: null, this computer's own.
// =============================================================================

import { ipcMain } from 'electron'
import { SERVED_IDENTITY_GET, SERVED_IDENTITY_SET } from '../../shared/ipc-channels'
import type { ServedIdentityAnswer } from '../../shared/types'
import { SERVE_IDENTITY_FEATURE } from '../runtime/runtimeContract'
import { callServer } from './joinedServer'
import { servedFeatureFor } from './joinedLayouts'
import { withinTime } from './joinedSettings'
import log from '../logger'

/** The server's name and colour for `workspaceId`, or null when this computer's own apply. */
export async function servedIdentity(workspaceId: string): Promise<ServedIdentityAnswer | null> {
  const joined = servedFeatureFor(workspaceId, SERVE_IDENTITY_FEATURE)
  if (!joined) return null
  if (joined === 'unreachable') return { reachable: false }
  try {
    const value = await withinTime(callServer(joined, 'identity', 'get', [])) as { displayName?: unknown; color?: unknown } | null
    const { displayName: name, color } = value ?? {}
    return { reachable: true, displayName: typeof name === 'string' ? name : '', color: typeof color === 'string' ? color : '' }
  } catch (error) {
    log.warn('[joined identity] could not read the server\'s name and colour: %O', error)
    return { reachable: false }
  }
}

/** Changes the server's name or colour; throws when it can't be (not reached, refused). */
export async function setServedIdentity(workspaceId: string, change: { displayName?: string; color?: string }): Promise<void> {
  const joined = servedFeatureFor(workspaceId, SERVE_IDENTITY_FEATURE)
  if (!joined || joined === 'unreachable') throw new Error('not-reachable')
  const { displayName: name } = change
  if (typeof name === 'string') await withinTime(callServer(joined, 'identity', 'rename', [name]))
  if (typeof change.color === 'string') await withinTime(callServer(joined, 'identity', 'setColor', [change.color]))
}

export function installJoinedIdentity(): void {
  ipcMain.handle(SERVED_IDENTITY_GET, (_event, workspaceId: unknown) => typeof workspaceId === 'string' ? servedIdentity(workspaceId) : null)
  ipcMain.handle(SERVED_IDENTITY_SET, async (_event, workspaceId: unknown, change: unknown) => {
    if (typeof workspaceId !== 'string' || !change || typeof change !== 'object') throw new Error('bad-args')
    await setServedIdentity(workspaceId, change as { displayName?: string; color?: string })
  })
}
