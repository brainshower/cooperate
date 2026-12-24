// =============================================================================
// themeBootCache — compute boot.json's theme cache fields in MAIN, from the
// authoritative settings (activeThemeId + customThemes + the system light/dark
// mapping).
//
// boot.json's theme/backgroundColor/appearance are a denormalized cache of the
// active theme: read synchronously at cold launch so the BrowserWindow is built
// with the right color and native appearance before any JS runs (no white flash).
// Previously this cache was only kept fresh by the renderer remembering to call
// bootSnapshotWrite, so a hand-edit of activeThemeId in settings.json left
// boot.json stale → a one-frame wrong-color flash on the next launch.
//
// This module mirrors renderer/lib/themeManager's `applyResolved` math (theme
// lookup, surface-0 fallback, dark/light appearance) so main can rebuild the
// cache whenever settings change (UI write OR external file edit).
// =============================================================================

import { nativeTheme } from 'electron'
import type { Theme } from '../shared/theme'
import type { AppSettings } from '../shared/types'
import { mergeThemeApp, resolveTheme } from '../shared/themeResolution'

export interface ThemeBootFields {
  theme: string
  backgroundColor: string
  appearance: 'dark' | 'light' | 'system'
}

function prefersDark(): boolean {
  try {
    return nativeTheme.shouldUseDarkColors
  } catch {
    return true
  }
}

/** Resolve the active Theme with its app palette fully merged over the base, so
 *  callers (e.g. the extension `cate.theme.get` bridge) get a complete token map
 *  rather than a partial override set. */
export function resolveActiveTheme(settings: AppSettings): Theme {
  const theme = resolveTheme(settings, settings.activeThemeId, prefersDark())
  return { ...theme, app: mergeThemeApp(theme) }
}

/** Compute the theme cache fields for boot.json from the current settings. */
export function computeThemeBootFields(settings: AppSettings): ThemeBootFields {
  const theme = resolveTheme(settings, settings.activeThemeId, prefersDark())
  const merged = mergeThemeApp(theme)
  const backgroundColor = theme.bootBackground ?? merged['surface-0']
  // While the selection is 'system' the native appearance tracks the OS; an
  // explicit theme pins the appearance to its dark/light so native chrome
  // (the title bar in native-tabs mode) follows the theme, not the OS.
  const appearance: 'dark' | 'light' | 'system' =
    settings.activeThemeId === 'system' ? 'system' : theme.type
  return { theme: theme.id, backgroundColor, appearance }
}

/** The boot cache's theme fields, and per joined workspace the server's theme
 *  last shown for it (Always-On Server GAP-034). */
export interface BootThemeCache extends Partial<ThemeBootFields> {
  /** The joined workspace (its locator) in front when the theme was last
   *  shown; absent when a workspace of this computer was. */
  front?: string
  /** Per joined workspace (its locator): the theme last shown for it. */
  joinedThemes?: Record<string, ThemeBootFields>
}

/** How many joined workspaces' themes the boot cache keeps. */
const JOINED_THEMES_KEPT = 20

/** The theme a cold start paints first: the server's last shown for the joined
 *  workspace that was in front, else this computer's own. */
export function bootThemeFields(cache: BootThemeCache): Partial<ThemeBootFields> & { joined?: true } {
  const joined = cache.front ? cache.joinedThemes?.[cache.front] : undefined
  if (joined) return { ...joined, joined: true }
  return { theme: cache.theme, backgroundColor: cache.backgroundColor, appearance: cache.appearance }
}

/** A window showed `fields`: with a joined workspace in front (`front`) they
 *  are kept as that workspace's, never as this computer's own theme. */
export function bootThemeChange(current: BootThemeCache, fields: ThemeBootFields, front: string | null | undefined): Partial<BootThemeCache> {
  if (!front) return { ...fields, front: undefined }
  const joinedThemes = { ...(current.joinedThemes ?? {}) }
  delete joinedThemes[front]
  joinedThemes[front] = fields
  const keys = Object.keys(joinedThemes)
  for (const key of keys.slice(0, Math.max(0, keys.length - JOINED_THEMES_KEPT))) delete joinedThemes[key]
  return { front, joinedThemes }
}

/**
 * A window's write of the boot snapshot. Its theme fields, shown while a joined
 * workspace was in front (`front`, sent by the main window: its locator, or null
 * for a workspace of this computer), are kept as that workspace's and never as
 * this computer's own theme (GAP-034). A write without `front` (a dock window)
 * goes with the front last sent.
 */
export function bootSnapshotChange<T extends BootThemeCache>(current: T, partial: Omit<Partial<T>, 'front'> & { front?: string | null }): Partial<T> {
  const { theme, backgroundColor, appearance, front: sentFront, joinedThemes: _never, ...rest } = partial
  if (typeof theme !== 'string' || typeof backgroundColor !== 'string' || (appearance !== 'dark' && appearance !== 'light' && appearance !== 'system')) {
    return ('front' in partial ? { ...rest, front: sentFront || undefined } : rest) as Partial<T>
  }
  const front = 'front' in partial ? (typeof sentFront === 'string' && sentFront ? sentFront : null) : current.front
  return { ...rest, ...bootThemeChange(current, { theme, backgroundColor, appearance }, front) } as Partial<T>
}

