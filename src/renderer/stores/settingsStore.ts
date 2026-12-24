// =============================================================================
// Settings Store — Zustand state for application settings.
// Ported from AppSettings.swift
// =============================================================================

import { create } from 'zustand'
import log from '../lib/logger'
import type { AppSettings, ServedSettingsView } from '../../shared/types'
import { DEFAULT_SETTINGS } from '../../shared/types'
import { effectiveSettings, servedOnJoin, settingSide } from '../../shared/settingSides'
import { getElectronAPI as getAPI, loadOnce, mergeKnown } from './jsonProjection'
import { countStoreUpdates } from '../lib/perf/workCounts'

// -----------------------------------------------------------------------------
// Electron API type (exposed via preload)
// -----------------------------------------------------------------------------

interface ElectronSettingsAPI {
  settingsGet: (key: string) => Promise<unknown>
  settingsSet: (key: string, value: unknown) => Promise<void>
  settingsGetAll: () => Promise<Partial<AppSettings>>
  settingsReset: (key?: string) => Promise<void>
  settingsOpenInEditor?: () => Promise<string>
  onSettingsReloaded?: (callback: (settings: Partial<AppSettings>) => void) => () => void
  servedSettingsSet?: (workspaceId: string, key: string, value: unknown) => Promise<void>
  servedSettingsOverride?: (workspaceId: string, key: string, change: { value: unknown } | null) => Promise<void>
}

// -----------------------------------------------------------------------------
// The server's side (Always-On Server REQ-026). The store shows what applies in
// this window: this computer's settings, and, while a joined workspace is in
// front, the server's S values and its D-override values unless this computer
// overrides them (shared/settingSides.ts). Both inputs are kept here and the
// store is composed from them on every change, so a reload of this computer's
// settings never wipes the server's.
// -----------------------------------------------------------------------------

let localSettings: AppSettings = { ...DEFAULT_SETTINGS }
let served: ServedSettingsView | null = null

function compose(): void {
  useSettingsStore.setState({
    ...effectiveSettings(localSettings, served ? served.values : null, served?.overrides ?? {}),
    _served: served,
  })
}

/** The server's settings for the joined workspace in front, or null (lib/settings/servedSettings.ts). */
export function setServedSettings(view: ServedSettingsView | null): void {
  if (!served && !view) return
  // Working locally the store is this computer's settings: keep them as they
  // are now (a direct store change included) before the server's are shown.
  if (!served) localSettings = { ...localSettings, ...pickKnownSettings(useSettingsStore.getState()) }
  served = view
  compose()
}

/** This computer's own value of a setting, whatever is in front. */
export function localSettingValue<K extends keyof AppSettings>(key: K): AppSettings[K] {
  return localSettings[key]
}

// Copy only known AppSettings keys from a source object onto a target patch.
function pickKnownSettings(source: Partial<AppSettings>): Partial<AppSettings> {
  return mergeKnown(DEFAULT_SETTINGS, source)
}

// Subscribe once (per window) to SETTINGS_RELOADED. Main broadcasts the full
// settings through one funnel on EVERY change — UI-driven SETTINGS_SET/RESET,
// main-driven writes, and external hand-edits of settings.json — so this store
// is a pure projection of the authoritative main file and multi-window copies
// never drift. Guarded so repeat loadSettings() calls (e.g. in detached windows)
// don't stack listeners.
let reloadSubscribed = false

function getElectronAPI(): ElectronSettingsAPI | null {
  return getAPI<ElectronSettingsAPI>()
}

// -----------------------------------------------------------------------------
// Store interface
// -----------------------------------------------------------------------------

interface SettingsStoreState extends AppSettings {
  _loaded: boolean
  /** The joined server whose settings this window shows, or null (working locally). */
  _served: ServedSettingsView | null
}

interface SettingsStoreActions {
  setSetting: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void
  resetSetting: (key: keyof AppSettings) => void
  resetAll: () => void
  /** "Use {{server}}'s": drops this computer's override of a D-override setting (AC3). */
  clearOverride: (key: keyof AppSettings) => void
  loadSettings: () => Promise<void>
}

export type SettingsStore = SettingsStoreState & SettingsStoreActions

// -----------------------------------------------------------------------------
// Store
// -----------------------------------------------------------------------------

const loadSettingsOnce = loadOnce(async () => {
  const api = getElectronAPI()
  if (!api) {
    useSettingsStore.setState({ _loaded: true })
    return
  }

  try {
    const stored = await api.settingsGetAll()
    localSettings = { ...DEFAULT_SETTINGS, ...mergeKnown(DEFAULT_SETTINGS, stored) }
    compose()
    useSettingsStore.setState({ _loaded: true })
  } catch {
    useSettingsStore.setState({ _loaded: true })
  }

  if (!reloadSubscribed && api.onSettingsReloaded) {
    reloadSubscribed = true
    api.onSettingsReloaded((settings) => {
      localSettings = { ...localSettings, ...pickKnownSettings(settings) }
      compose()
    })
  }
})

export const useSettingsStore = create<SettingsStore>((set) => ({
  // --- State: all settings with defaults ---
  ...DEFAULT_SETTINGS,
  _loaded: false,
  _served: null,

  // --- Actions ---

  setSetting(key, value) {
    const view = served
    const api0 = getElectronAPI()
    if (view && servedOnJoin(key)) {
      if (settingSide(key) === 'S') {
        // The server's (AC1): saved there; nothing to change while it can't be reached.
        if (!view.reachable) return
        const before = view.values
        served = { ...view, values: { ...view.values, [key]: value } }
        compose()
        api0?.servedSettingsSet?.(view.workspaceId, key, value).catch((err) => {
          log.warn('[settings] The server did not save %s:', key, err)
          if (served?.workspaceId !== view.workspaceId) return
          const values = { ...served.values } as Record<string, unknown>
          if (Object.prototype.hasOwnProperty.call(before, key)) values[key] = before[key]
          else delete values[key]
          served = { ...served, values: values as Partial<AppSettings> }
          compose()
        })
        return
      }
      // D-override: an override on this computer (AC3), never sent to the server.
      served = { ...view, overrides: { ...view.overrides, [key]: value } }
      compose()
      api0?.servedSettingsOverride?.(view.workspaceId, key, { value }).catch((err) => log.warn('[settings] Override failed for %s:', key, err))
      return
    }
    localSettings = { ...localSettings, [key]: value }
    set({ [key]: value } as Partial<SettingsStoreState>)
    // Fire-and-forget IPC save
    const api = getElectronAPI()
    if (api) {
      api.settingsSet(key, value).catch((err) => log.warn('[settings] Save failed for %s:', key, err))
    }
  },

  resetSetting(key) {
    const defaultValue = DEFAULT_SETTINGS[key]
    if (served && servedOnJoin(key)) {
      useSettingsStore.getState().setSetting(key, defaultValue)
      return
    }
    localSettings = { ...localSettings, [key]: defaultValue }
    set({ [key]: defaultValue } as Partial<SettingsStoreState>)
    const api = getElectronAPI()
    if (api) {
      api.settingsReset(key).catch((err) => log.warn('[settings] Reset failed for %s:', key, err))
    }
  },

  clearOverride(key) {
    const view = served
    if (!view || !Object.prototype.hasOwnProperty.call(view.overrides, key)) return
    const overrides = { ...view.overrides } as Record<string, unknown>
    delete overrides[key]
    served = { ...view, overrides: overrides as Partial<AppSettings> }
    compose()
    getElectronAPI()?.servedSettingsOverride?.(view.workspaceId, key, null).catch((err) => log.warn('[settings] Clearing the override of %s failed:', key, err))
  },

  resetAll() {
    // This computer's settings; the server's stay as they are.
    localSettings = { ...DEFAULT_SETTINGS }
    if (served) compose()
    else set({ ...DEFAULT_SETTINGS })
    const api = getElectronAPI()
    if (api) {
      api.settingsReset().catch((err) => log.warn('[settings] Reset failed:', err))
    }
  },

  loadSettings: loadSettingsOnce,
}))

// Updates counted while capture records, for storms of repeated work (REQ-073).
countStoreUpdates('settings', useSettingsStore)
