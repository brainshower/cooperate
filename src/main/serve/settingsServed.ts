// =============================================================================
// The server's settings for a joined screen (Always-On Server REQ-026; Build
// Spec C-18, §H.5 Option A): the `settings` service.
//
//   - `get(platform)`: the server's S values and its D-override values (the
//     screen shows those unless it overrides them); never a D value. Custom
//     shortcuts are the ones kept for the screen's platform (AC4).
//   - `set(key, value, platform)`: an S setting changed from the screen, saved
//     here and used here with nobody connected (AC1). Any screen may change
//     them, in control or not (Q-28). D and D-override settings are refused:
//     a D setting is the screen's own (AC2), and the server's own D-override
//     value is changed at its own window (C-18).
//   - `read()` / `write(text)`: the server's settings.json as text, for the
//     editor Q-25's second button opens on the screen (GAP-B6: it stays on that
//     screen, never a panel of the shared layout). A save applies the S keys
//     that changed and leaves every other key as the server has it, saying
//     which and why (GAP-B5, parked for Matt, built meanwhile): the server
//     switch and the other D keys are changed only at the server itself.
//
// The screen gets `SERVE_SETTINGS_EVENT` whenever the server's settings change,
// from any screen or its own window, and asks again.
//
// Plain node: the settings are injected; joinServerWiring.ts gives the app's own.
// =============================================================================

import type { AppSettings, ServedSettingsFileSave } from '../../shared/types'
import { changeableFromScreen, servedKeys, SETTING_SIDES } from '../../shared/settingSides'
import { englishT } from '../../shared/i18n'

/** The event a screen gets when the server's settings changed. */
export const SERVE_SETTINGS_EVENT = 'serve:settings'

export interface ServedSettings {
  /** The server's settings now. */
  all(): AppSettings
  /** Saves one setting here, with its side effects; false when the value is refused. */
  set(key: keyof AppSettings, value: unknown): Promise<boolean>
  /** The server's own platform. */
  platform: string
  /** Custom shortcuts kept for another platform (AC4). */
  shortcutsFor(platform: string): AppSettings['customShortcuts']
  /** Keeps another platform's shortcuts and tells every subscriber, as a change of the settings does. */
  saveShortcutsFor(platform: string, shortcuts: AppSettings['customShortcuts']): void
  /** Told after every change of the server's settings. */
  subscribe(listener: () => void): () => void
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export class SettingsRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

const PLATFORMS = new Set(['darwin', 'linux', 'win32'])

function platformOf(value: unknown, fallback: string): string {
  return typeof value === 'string' && PLATFORMS.has(value) ? value : fallback
}

/** The settings service of one screen. */
export function createSettingsService(served: ServedSettings) {
  function values(platform: string): Partial<AppSettings> {
    const all = served.all()
    const picked: Record<string, unknown> = {}
    for (const key of servedKeys()) picked[key] = all[key]
    if (platform !== served.platform) picked.customShortcuts = served.shortcutsFor(platform)
    return picked as Partial<AppSettings>
  }

  /** A screen saved the server's settings.json: its S keys that changed are set
   *  one by one (side effects included); the rest stay as the server has them. */
  async function writeFile(text: unknown): Promise<ServedSettingsFileSave> {
    let parsed: unknown
    try { parsed = typeof text === 'string' ? JSON.parse(text) : null } catch { parsed = null }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new SettingsRefusal('bad-json', englishT('main:serve.settingsFileInvalid'))
    }
    const now = served.all() as unknown as Record<string, unknown>
    const save: ServedSettingsFileSave = { applied: [], notApplied: [] }
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (Object.prototype.hasOwnProperty.call(now, key) && sameValue(now[key], value)) continue
      if (!Object.prototype.hasOwnProperty.call(SETTING_SIDES, key)) save.notApplied.push({ key, reason: 'unknown' })
      else if (SETTING_SIDES[key as keyof AppSettings] !== 'S') save.notApplied.push({ key, reason: 'server-only' })
      else if (!changeableFromScreen(key)) save.notApplied.push({ key, reason: 'not-served' })
      // The file's shortcuts are the server's own platform's, as in its own window.
      else if (await served.set(key, value)) save.applied.push(key)
      else save.notApplied.push({ key, reason: 'refused' })
    }
    return save
  }

  return {
    async call(method: string, args: unknown[]): Promise<unknown> {
      if (method === 'get') return values(platformOf(args[0], served.platform))
      // The server's settings.json as text (the file as it is saved, from the values now).
      if (method === 'read') return `${JSON.stringify(served.all(), null, 2)}\n`
      if (method === 'write') return writeFile(args[0])
      if (method === 'set') {
        const [key, value, platformArg] = args
        if (typeof key !== 'string' || !changeableFromScreen(key)) {
          throw new SettingsRefusal('not-server-side', englishT('main:serve.settingNotServers', { key: String(key) }))
        }
        const platform = platformOf(platformArg, served.platform)
        if (key === 'customShortcuts' && platform !== served.platform) {
          // Another platform's shortcuts: kept for it, the server's own menu untouched (AC4).
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SettingsRefusal('bad-args', englishT('main:serve.settingRefused', { key }))
          served.saveShortcutsFor(platform, value as AppSettings['customShortcuts'])
          return null
        }
        if (!await served.set(key, value)) throw new SettingsRefusal('bad-args', englishT('main:serve.settingRefused', { key }))
        return null
      }
      throw new SettingsRefusal('unknown', englishT('main:runtimeRpc.unknownMethod', { method }))
    },
    /** Told after every change of the server's settings, until the returned stop. */
    subscribe(listener: () => void): () => void {
      return served.subscribe(listener)
    },
  }
}
