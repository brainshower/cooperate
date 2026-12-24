// =============================================================================
// The joining app's side of the server's settings (Always-On Server REQ-026;
// Build Spec C-18, §H.5 Option A). For a workspace joined to a server app, a
// window shows:
//
//   - S settings: the server's, read and written through the join channel's
//     `settings` service (AC1); while the server can't be reached, its values
//     last seen, read-only.
//   - D-override settings: the server's value, unless this computer keeps an
//     override for that server (AC3); an override stays here (INV-07).
//   - D settings: this computer's (AC2): nothing here sends them.
//
// The server is named as the control strip names it: the name it sent at the
// join, else what we connect with (Matt, 2026-12-08).
// =============================================================================

import { app, ipcMain } from 'electron'
import { SERVED_SETTINGS_CHANGED, SERVED_SETTINGS_GET, SERVED_SETTINGS_OVERRIDE, SERVED_SETTINGS_FILE_READ, SERVED_SETTINGS_FILE_WRITE, SERVED_SETTINGS_SET } from '../../shared/ipc-channels'
import { isSettingsKey } from '../settingsFile'
import { isRemoteRuntimeConnection, runtimeServerName } from '../../shared/runtimeConnection'
import { settingSide } from '../../shared/settingSides'
import type { AppSettings, ServedSettingsFileSave, ServedSettingsView } from '../../shared/types'
import { parseLocator } from '../../shared/runtimeLocator'
import { runtimes } from '../runtime/runtimeManager'
import { SERVE_BROWSER_SIGN_INS_FEATURE, SERVE_SETTINGS_FEATURE, SERVE_WALLPAPERS_FEATURE } from '../runtime/runtimeContract'
import { getWorkspaceInfo, listWorkspaces } from '../workspaceManager'
import { broadcastToAll } from '../windowRegistry'
import { callServer, joinedServeFor } from './joinedServer'
import { flushSettingsRecordsSync, serverSettingsRecord, updateServerSettingsRecord } from './settingsRecords'
import log from '../logger'

interface JoinedWorkspace {
  serverId: string
  serverName: string
  runtimeId: string
}

/** The joined server `workspaceId` is on, or null (a workspace of this computer, WSL or a sub-phase-1 server). */
function joinedWorkspace(workspaceId: string): JoinedWorkspace | null {
  const info = getWorkspaceInfo(workspaceId)
  const connection = info?.connection
  if (!info?.rootPath || !connection || !isRemoteRuntimeConnection(connection) || connection.kind !== 'server' || !connection.serverId) return null
  const serverName = runtimeServerName(connection)
  return { serverId: connection.serverId, serverName, runtimeId: parseLocator(info.rootPath).runtimeId }
}

/** How long a call to the server's settings may take before it counts as not reached. */
const ANSWER_MS = 5_000

/** The answer, or a failure once `ms` have gone by (a dropped join may not answer at all). */
export function withinTime<T>(work: Promise<T>, ms = ANSWER_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('not-reachable')), ms) })
  return Promise.race([work, late]).finally(() => { if (timer) clearTimeout(timer) })
}

function servesSettings(runtimeId: string): boolean {
  return serves(runtimeId, SERVE_SETTINGS_FEATURE)
}

function serves(runtimeId: string, feature: string): boolean {
  try {
    return !!runtimes.backEndHello(runtimeId)?.features?.includes(feature)
  } catch { return false }
}

/** The settings items the server keeps for a screen (REQ-037, REQ-038), as its hello said. */
function servedItems(runtimeId: string): NonNullable<ServedSettingsView['serves']> {
  return { wallpapers: serves(runtimeId, SERVE_WALLPAPERS_FEATURE), signIns: serves(runtimeId, SERVE_BROWSER_SIGN_INS_FEATURE) }
}

/** What a window with `workspaceId` in front shows of the server's settings; null when it's not a joined workspace. */
export async function servedSettingsFor(workspaceId: string): Promise<ServedSettingsView | null> {
  const joined = joinedWorkspace(workspaceId)
  if (!joined) return null
  const record = serverSettingsRecord(joined.serverId)
  const serve = servesSettings(joined.runtimeId) ? joinedServeFor(workspaceId) : null
  if (serve) {
    try {
      const values = await withinTime(callServer(serve, 'settings', 'get', [process.platform])) as Partial<AppSettings>
      updateServerSettingsRecord(joined.serverId, current => ({ ...current, known: values }))
      return { workspaceId, serverId: joined.serverId, serverName: joined.serverName, values, overrides: record.overrides, reachable: true, serves: servedItems(joined.runtimeId) }
    } catch (error) {
      log.warn('[joined settings] could not read the server\'s settings: %O', error)
    }
  }
  return { workspaceId, serverId: joined.serverId, serverName: joined.serverName, values: record.known ?? {}, overrides: record.overrides, reachable: false, serves: servedItems(joined.runtimeId) }
}

/** An S setting changed from this computer: saved on the server (AC1). Throws when it can't be. */
export async function setServedSetting(workspaceId: string, key: keyof AppSettings, value: unknown): Promise<void> {
  const joined = joinedWorkspace(workspaceId)
  const serve = joined && servesSettings(joined.runtimeId) ? joinedServeFor(workspaceId) : null
  if (!joined || !serve) throw new Error('not-reachable')
  await withinTime(callServer(serve, 'settings', 'set', [key, value, process.platform]))
}

/** This computer's override of the server's D-override setting `key` (AC3); `undefined` clears it ("Use {{server}}'s"). */
export function setServerOverride(workspaceId: string, key: keyof AppSettings, value: unknown): void {
  const joined = joinedWorkspace(workspaceId)
  if (!joined || settingSide(key) !== 'D-override') return
  updateServerSettingsRecord(joined.serverId, current => {
    const overrides = { ...current.overrides } as Record<string, unknown>
    if (value === undefined) delete overrides[key]
    else overrides[key] = value
    return { ...current, overrides: overrides as Partial<AppSettings> }
  })
  broadcastToAll(SERVED_SETTINGS_CHANGED, { serverId: joined.serverId })
}

/** The server's settings.json as text, for the editor Q-25's second button opens
 *  on this screen (GAP-B6: never a panel of the shared layout, which the server's
 *  own window couldn't open). Null when the server can't be reached. */
export async function readServedSettingsFile(workspaceId: string): Promise<string | null> {
  const joined = joinedWorkspace(workspaceId)
  const serve = joined && servesSettings(joined.runtimeId) ? joinedServeFor(workspaceId) : null
  if (!joined || !serve) return null
  const text = await withinTime(callServer(serve, 'settings', 'read', []))
  return typeof text === 'string' ? text : null
}

/** Saves the editor's text on the server: its S keys only (GAP-B5); throws when
 *  it can't be saved (not reached, or not valid JSON: nothing applied). */
export async function writeServedSettingsFile(workspaceId: string, text: string): Promise<ServedSettingsFileSave> {
  const joined = joinedWorkspace(workspaceId)
  const serve = joined && servesSettings(joined.runtimeId) ? joinedServeFor(workspaceId) : null
  if (!joined || !serve) throw new Error('not-reachable')
  return await withinTime(callServer(serve, 'settings', 'write', [text])) as ServedSettingsFileSave
}

/** The server of `runtimeId`'s settings changed, or it came or went: windows ask again. */
export function servedSettingsChanged(runtimeId: string): void {
  const workspace = listWorkspaces().find(info => info.rootPath && parseLocator(info.rootPath).runtimeId === runtimeId)
  const joined = workspace ? joinedWorkspace(workspace.id) : null
  if (joined) broadcastToAll(SERVED_SETTINGS_CHANGED, { serverId: joined.serverId })
}

/** Once, at startup: a server coming or going changes what its rows can do. */
export function installJoinedSettings(): void {
  ipcMain.handle(SERVED_SETTINGS_GET, (_event, workspaceId: unknown) => typeof workspaceId === 'string' ? servedSettingsFor(workspaceId) : null)
  ipcMain.handle(SERVED_SETTINGS_SET, async (_event, workspaceId: unknown, key: unknown, value: unknown) => {
    if (typeof workspaceId !== 'string' || typeof key !== 'string' || !isSettingsKey(key)) throw new Error('bad-args')
    await setServedSetting(workspaceId, key, value)
  })
  // `change` is `{ value }` to keep an override, null to clear it (a value may itself be null).
  ipcMain.handle(SERVED_SETTINGS_OVERRIDE, (_event, workspaceId: unknown, key: unknown, change: unknown) => {
    if (typeof workspaceId !== 'string' || typeof key !== 'string' || !isSettingsKey(key)) return
    const kept = change && typeof change === 'object' && 'value' in change
    setServerOverride(workspaceId, key, kept ? (change as { value: unknown }).value : undefined)
  })
  ipcMain.handle(SERVED_SETTINGS_FILE_READ, (_event, workspaceId: unknown) => typeof workspaceId === 'string' ? readServedSettingsFile(workspaceId) : null)
  ipcMain.handle(SERVED_SETTINGS_FILE_WRITE, (_event, workspaceId: unknown, text: unknown) => {
    if (typeof workspaceId !== 'string' || typeof text !== 'string') throw new Error('bad-args')
    return writeServedSettingsFile(workspaceId, text)
  })
  app.on('will-quit', () => flushSettingsRecordsSync())
  runtimes.onConnected(id => servedSettingsChanged(id))
  runtimes.onDisconnected(id => servedSettingsChanged(id))
}
