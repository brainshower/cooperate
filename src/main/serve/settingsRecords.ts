// =============================================================================
// Two small files of the settings sides (Always-On Server REQ-026), each a
// hand-editable JSON file under userData:
//
//   shortcuts-by-platform.json  On a server: custom shortcuts kept for the
//                               platforms other than its own (AC4: Mac
//                               shortcuts on every Mac, Linux on every Linux).
//   server-settings.json        On a joining computer: per server (by its id),
//                               this computer's overrides of the server's
//                               D-override settings (AC3, INV-07: never sent),
//                               and the server's values last seen, shown
//                               read-only while it can't be reached.
// =============================================================================

import { createJsonStateFile } from '../jsonStateFile'
import { isPlainObject } from '../jsonUtils'
import type { AppSettings } from '../../shared/types'

type Shortcuts = AppSettings['customShortcuts']

interface PlatformShortcutsFile { platforms: Record<string, Shortcuts> }

const platformShortcuts = createJsonStateFile<PlatformShortcutsFile>({
  filename: 'shortcuts-by-platform.json',
  defaults: { platforms: {} },
  normalize: (parsed, defaults) => {
    const platforms = isPlainObject(parsed) && isPlainObject(parsed.platforms) ? parsed.platforms : defaults.platforms
    const kept: Record<string, Shortcuts> = {}
    for (const [platform, value] of Object.entries(platforms)) if (isPlainObject(value)) kept[platform] = value as Shortcuts
    return { platforms: kept }
  },
})

export function shortcutsForPlatform(platform: string): Shortcuts {
  return platformShortcuts.get().platforms[platform] ?? {}
}

export function saveShortcutsForPlatform(platform: string, shortcuts: Shortcuts): void {
  platformShortcuts.update(current => ({ platforms: { ...current.platforms, [platform]: shortcuts } }))
}

export interface ServerSettingsRecord {
  /** This computer's overrides of the server's D-override settings. */
  overrides: Partial<AppSettings>
  /** The server's values last seen. */
  known?: Partial<AppSettings>
}

interface ServerSettingsFile { servers: Record<string, ServerSettingsRecord> }

const serverSettings = createJsonStateFile<ServerSettingsFile>({
  filename: 'server-settings.json',
  defaults: { servers: {} },
  normalize: (parsed, defaults) => {
    const servers = isPlainObject(parsed) && isPlainObject(parsed.servers) ? parsed.servers : defaults.servers
    const kept: Record<string, ServerSettingsRecord> = {}
    for (const [id, value] of Object.entries(servers)) {
      if (!isPlainObject(value)) continue
      kept[id] = {
        overrides: isPlainObject(value.overrides) ? value.overrides as Partial<AppSettings> : {},
        ...(isPlainObject(value.known) ? { known: value.known as Partial<AppSettings> } : {}),
      }
    }
    return { servers: kept }
  },
})

export function serverSettingsRecord(serverId: string): ServerSettingsRecord {
  return serverSettings.get().servers[serverId] ?? { overrides: {} }
}

export function updateServerSettingsRecord(serverId: string, change: (record: ServerSettingsRecord) => ServerSettingsRecord): ServerSettingsRecord {
  let next: ServerSettingsRecord = { overrides: {} }
  serverSettings.update(current => {
    next = change(current.servers[serverId] ?? { overrides: {} })
    return { servers: { ...current.servers, [serverId]: next } }
  })
  return next
}

/** Flush pending writes synchronously (quit). */
export function flushSettingsRecordsSync(): void {
  platformShortcuts.flushPendingWritesSync()
  serverSettings.flushPendingWritesSync()
}
