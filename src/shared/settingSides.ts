// =============================================================================
// Which side each app setting is on once a server is in the picture
// (Always-On Server REQ-026; configuration-ownership.md "App settings, section
// by section"):
//
//   S          the server's: saved there, changed from any screen (principle 6)
//   D          the device's: this computer's own, never sent (principle 2, 4)
//   D-override the server's value, which a device may override for itself (5)
//
// Typed over every key of `AppSettings`, so a new setting without a side fails
// the typecheck (and T-U-23.2.22).
// =============================================================================

import type { AppSettings } from './types'

export type SettingSide = 'S' | 'D' | 'D-override'

export const SETTING_SIDES: Record<keyof AppSettings, SettingSide> = {
  optimizationCapture: 'D',
  // General: about this installation and the screen I'm at.
  warnBeforeQuit: 'D',
  // The server switch changes only on the computer itself (Matt, step 11a answer 3).
  acceptConnections: 'D',
  notificationsEnabled: 'D',
  notifyOnlyWhenUnfocused: 'D',
  telemetryNoticeAcknowledgedVersion: 'D',
  onboardingCompleted: 'D',
  betaUpdatesEnabled: 'D',
  // Appearance: how it looks, about me, overridable per device.
  activeThemeId: 'D-override',
  systemLightThemeId: 'D-override',
  systemDarkThemeId: 'D-override',
  toolbarPosition: 'D-override',
  uiScale: 'D-override',
  tabTextScale: 'D-override',
  canvasTextScale: 'D-override',
  editorFontSize: 'D-override',
  editorFontFamily: 'D-override',
  markdownPreviewFontSize: 'D-override',
  terminalFontFamily: 'D-override',
  terminalFontSize: 'D-override',
  captionTextSize: 'D-override',
  captionHighContrast: 'D-override',
  // My own themes: every device can pick them.
  customThemes: 'S',
  // AI.
  agentDefaultModel: 'S',
  agentDefaultThinkingLevel: 'S',
  agentSleepMinutes: 'S',
  searchProvider: 'S',
  agentCollapseFinishedWork: 'D-override',
  agentDetailsDefault: 'D-override',
  agentTextWidth: 'D-override',
  agentTimeline: 'S',
  agentTimelineModel: 'S',
  // Voice: choices about me (Q-7); the microphone and sounds are the device's.
  // Speech is sent from this computer; an entry names this computer's own endpoints (Voice Models Plan §3).
  voiceSpeechChain: 'D',
  voiceSpeechChainChosen: 'D',
  voiceLiveWords: 'D',
  voiceModel: 'D-override',
  voiceSendImmediately: 'D-override',
  voiceInputDeviceId: 'D',
  voiceSoundsEnabled: 'D',
  voiceFinishedChime: 'D',
  voiceDeckFolded: 'D',
  // Canvas.
  zoomSpeed: 'D-override',
  showMinimap: 'D-override',
  snapToGrid: 'D-override',
  autoFocusLargestVisibleNode: 'D-override',
  placementPicker: 'D-override',
  showWorktreeTerritory: 'D-override',
  // Browser: the server's (Q-9).
  browserHomepage: 'S',
  browserSearchEngine: 'S',
  browserNewTabBehavior: 'S',
  terminalLinkOpenTarget: 'S',
  browserProxyUrl: 'S',
  // Extensions (Q-8).
  enabledExtensions: 'S',
  extensionCatalogSources: 'S',
  extensionSideloadPaths: 'S',
  // Keyboard shortcuts: the server's, kept per platform (Q-6).
  customShortcuts: 'S',
  // Terminal: terminals run on the server.
  defaultShellPath: 'S',
  terminalScrollback: 'S',
  autoSuspendIdleTerminals: 'S',
  terminalScrollSpeed: 'D-override',
  terminalContrast: 'D-override',
  terminalCursorBlink: 'D-override',
  terminalOptionIsMeta: 'D-override',
  // Terminal agents: the server's rules (Q-15).
  cliEnabled: 'S',
  cliBrowserReadEnabled: 'S',
  cliBrowserNavigateEnabled: 'S',
  cliBrowserControlEnabled: 'S',
  cliTerminalReadEnabled: 'S',
  cliTerminalInputEnabled: 'S',
  cliPanelReadEnabled: 'S',
  cliPanelControlEnabled: 'S',
  cliEditorReadEnabled: 'S',
  cliEditorControlEnabled: 'S',
  cliNotifyEnabled: 'S',
  cliAgentReadEnabled: 'S',
  cliAgentControlEnabled: 'S',
  cliWorkspaceReadEnabled: 'S',
  cliSearchEnabled: 'S',
  cliToolsReadEnabled: 'S',
  cliToolsControlEnabled: 'S',
  // Sidebar: the arrangement follows me, a device may override it (Q-10);
  // showing the file tree on launch is how this screen looks.
  sidebarLayout: 'D-override',
  showFileExplorerOnLaunch: 'D-override',
  // Files.
  fileExplorerShowDotFiles: 'D-override',
  fileExplorerShowModifiedTimes: 'D',
  // Advanced.
  worktreeTerritoryChoice: 'S',
  closeWorktreePanelsOnDelete: 'S',
  disableGpuRasterization: 'D',
}

/** S settings this computer still keeps for itself while joined: the server
 *  has no path for them yet (extensions are installed and run per app today),
 *  so a joined screen neither reads nor writes the server's. */
const NOT_SERVED_YET = new Set<keyof AppSettings>(['enabledExtensions', 'extensionCatalogSources', 'extensionSideloadPaths'])

/** The keys of `settings` that have no side: none for `DEFAULT_SETTINGS`
 *  (T-U-23.2.22). A setting added without one fails there and in the typecheck. */
export function settingsWithoutSide(settings: object): string[] {
  return Object.keys(settings).filter(key => !Object.prototype.hasOwnProperty.call(SETTING_SIDES, key))
}

export function settingSide(key: keyof AppSettings): SettingSide {
  return SETTING_SIDES[key] ?? 'D'
}

/** The keys a joined server sends a screen: its S values (those it serves) and
 *  its D-override values (the screen shows them unless it overrides them). */
export function servedKeys(): Array<keyof AppSettings> {
  return (Object.keys(SETTING_SIDES) as Array<keyof AppSettings>).filter(key => SETTING_SIDES[key] !== 'D' && !NOT_SERVED_YET.has(key))
}

/** A screen may change this key on the server: an S setting the server serves.
 *  D-override values are changed at the server's own window (Build Spec C-18). */
export function changeableFromScreen(key: string): key is keyof AppSettings {
  return Object.prototype.hasOwnProperty.call(SETTING_SIDES, key)
    && SETTING_SIDES[key as keyof AppSettings] === 'S'
    && !NOT_SERVED_YET.has(key as keyof AppSettings)
}

/** Whether a joined screen reads and writes this key on the server. */
export function servedOnJoin(key: keyof AppSettings): boolean {
  return SETTING_SIDES[key] !== 'D' && !NOT_SERVED_YET.has(key)
}

/**
 * What a window shows for a joined workspace in front: S values are the
 * server's, D-override values the server's unless this computer overrides them,
 * D values this computer's. With no server values (working locally) it is
 * this computer's settings as they are.
 */
export function effectiveSettings(
  local: AppSettings,
  server: Partial<AppSettings> | null,
  overrides: Partial<AppSettings>,
): AppSettings {
  if (!server) return local
  const next = { ...local } as Record<string, unknown>
  for (const key of Object.keys(SETTING_SIDES) as Array<keyof AppSettings>) {
    if (!servedOnJoin(key)) continue
    if (SETTING_SIDES[key] === 'D-override' && Object.prototype.hasOwnProperty.call(overrides, key)) {
      next[key] = overrides[key]
    } else if (Object.prototype.hasOwnProperty.call(server, key)) {
      next[key] = server[key]
    }
  }
  return next as unknown as AppSettings
}
