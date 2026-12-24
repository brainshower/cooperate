// =============================================================================
// useThemeAndScaleHydration — applies the active theme and global UI scale on
// mount and re-applies whenever they change. Shared by the main App and the
// detached panel/dock window shells so every window mirrors the user's
// appearance preferences identically.
//
// This hook only owns the apply-on-change effects. Loading settings differs by
// caller (the shells call loadSettings()/loadUIState() in a bare mount effect;
// the main App loads them inside its awaited init effect), so that stays at the
// call site.
//
// The main window also tells the boot cache which workspace is in front, so a
// cold start with a joined workspace in front paints the server's theme first
// (Always-On Server GAP-034): main passes that theme as `bootTheme`, shown until
// the window knows its front workspace (a joined one: until the server's
// settings arrive; one of this computer: at once).
// =============================================================================

import { useEffect, useState } from 'react'
import { useSettingsStore } from '../../stores/settingsStore'
import { useAppStore } from '../../stores/appStore'
import { applyTheme, setBootFront } from '../themeManager'
import { applyUiScale } from '../uiScale'
import { isLocalLocator } from '../../../shared/runtimeLocator'

const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams()
const IS_MAIN_WINDOW = (params.get('type') ?? 'main') === 'main'
/** How long the boot theme may wait for the front workspace's own. */
const BOOT_THEME_MS = 15_000

/** The front workspace for the boot cache: a joined one's locator once its
 *  server's settings are shown, null for one of this computer, undefined while
 *  not known. */
export function bootFrontOf(rootPath: string | undefined, workspaceId: string | undefined, servedWorkspaceId: string | undefined): string | null | undefined {
  if (!rootPath || !workspaceId) return undefined
  if (isLocalLocator(rootPath)) return null
  return servedWorkspaceId === workspaceId ? rootPath : undefined
}

export function useThemeAndScaleHydration(): void {
  // Theme — apply on mount and re-apply whenever the selection, the custom-theme
  // list, or the system light/dark mapping changes (so imports/edits go live).
  const activeThemeId = useSettingsStore((s) => s.activeThemeId)
  const customThemes = useSettingsStore((s) => s.customThemes)
  const systemLightThemeId = useSettingsStore((s) => s.systemLightThemeId)
  const systemDarkThemeId = useSettingsStore((s) => s.systemDarkThemeId)
  const servedWorkspaceId = useSettingsStore((s) => s._served?.workspaceId)
  const front = useAppStore((s) => {
    const ws = s.workspaces.find(candidate => candidate.id === s.selectedWorkspaceId)
    return bootFrontOf(ws?.rootPath, ws?.id, servedWorkspaceId)
  })
  const [bootTheme, setBootTheme] = useState(() => IS_MAIN_WINDOW ? params.get('bootTheme') : null)
  useEffect(() => {
    if (!bootTheme) return
    if (front !== undefined) { setBootTheme(null); return }
    const timer = setTimeout(() => setBootTheme(null), BOOT_THEME_MS)
    return () => clearTimeout(timer)
  }, [bootTheme, front])
  useEffect(() => {
    if (!IS_MAIN_WINDOW) return
    // Not known yet: with a boot theme showing, nothing is written as either side's.
    setBootFront(front === undefined && !bootTheme ? null : front)
  }, [front, bootTheme])
  useEffect(() => {
    applyTheme(bootTheme ?? activeThemeId)
  }, [bootTheme, activeThemeId, customThemes, systemLightThemeId, systemDarkThemeId])

  // Global UI scale — re-apply whenever the setting changes (and on mount).
  const uiScale = useSettingsStore((s) => s.uiScale)
  useEffect(() => {
    applyUiScale(uiScale)
  }, [uiScale])
}
