// =============================================================================
// Settings' side marks (Always-On Server REQ-026 AC6; Build Spec C-18, §H.5
// Option A). Shown only while a joined workspace is in front (Q-26), naming its
// server (Q-27):
//
//   S                       "On {{server}}" with the server glyph
//   D-override, as server   "Same as {{server}}"
//   D-override, overridden  "Only on this computer" + "Use {{server}}'s"
//   D                       nothing
//
// Rows find their setting by their anchor (`ANCHOR_SETTINGS`); list sections
// get one S mark by their title (`SECTION_SIDES`).
// =============================================================================

import { HardDrives } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { useSettingsStore } from '../stores/settingsStore'
import type { AppSettings, ServedSettingsView } from '../../shared/types'
import { servedOnJoin, settingSide } from '../../shared/settingSides'
import { useAppStore } from '../stores/appStore'
import { isJoinedRecord } from '../lib/workspace/joinedRecord'

/** The settings each row of Global Settings changes, by the row's anchor. */
export const ANCHOR_SETTINGS: Record<string, Array<keyof AppSettings>> = {
  // AI
  'default-model': ['agentDefaultModel'],
  'web-search-provider': ['searchProvider'],
  'collapse-finished-work': ['agentCollapseFinishedWork'],
  'agent-details': ['agentDetailsDefault'],
  'agent-width': ['agentTextWidth'],
  'timeline': ['agentTimeline'],
  'timeline-model': ['agentTimelineModel'],
  // Appearance
  'your-own-themes': ['customThemes'],
  'light-appearance': ['systemLightThemeId'],
  'dark-appearance': ['systemDarkThemeId'],
  'interface-size': ['uiScale'],
  'text-size-in-tabs': ['tabTextScale'],
  'text-size-on-the-canvas': ['canvasTextScale'],
  'editor-font': ['editorFontFamily', 'editorFontSize'],
  'markdown-preview-text-size': ['markdownPreviewFontSize'],
  'terminal-font': ['terminalFontFamily', 'terminalFontSize'],
  'toolbar-position': ['toolbarPosition'],
  // Browser
  homepage: ['browserHomepage'],
  'search-engine': ['browserSearchEngine'],
  'new-tab-opens': ['browserNewTabBehavior'],
  proxy: ['browserProxyUrl'],
  'open-terminal-links': ['terminalLinkOpenTarget'],
  // Canvas
  'zoom-speed': ['zoomSpeed'],
  'snap-to-grid': ['snapToGrid'],
  'auto-focus-largest-visible-panel': ['autoFocusLargestVisibleNode'],
  'recommend-where-new-panels-go': ['placementPicker'],
  // Terminal
  'default-shell': ['defaultShellPath'],
  'scroll-speed': ['terminalScrollSpeed'],
  'text-contrast': ['terminalContrast'],
  'blink-cursor': ['terminalCursorBlink'],
  'use-option-as-meta': ['terminalOptionIsMeta'],
  'auto-suspend-idle-background-terminals': ['autoSuspendIdleTerminals'],
  // Terminal agents
  'let-terminal-agents-control-cooperate': ['cliEnabled'],
  // Voice
  'speech-services': ['voiceSpeechChain'],
  'show-words-as-you-speak': ['voiceLiveWords'],
  'voice-model': ['voiceModel'],
  'send-immediately': ['voiceSendImmediately'],
  'play-sounds': ['voiceSoundsEnabled'],
  'input-device': ['voiceInputDeviceId'],
  // General
  'warn-before-quit': ['warnBeforeQuit'],
  'enable-notifications': ['notificationsEnabled'],
  'only-when-window-unfocused': ['notifyOnlyWhenUnfocused'],
  'receive-beta-builds': ['betaUpdatesEnabled'],
  'let-other-computers-connect': ['acceptConnections'],
  'open-files-for-new-workspaces': ['showFileExplorerOnLaunch'],
  // Advanced
  'close-panels-when-discarding-a-worktree': ['closeWorktreePanelsOnDelete'],
  'worktree-territories': ['worktreeTerritoryChoice'],
  'disable-gpu-text-rendering': ['disableGpuRasterization'],
}

/** List sections whose rows aren't settings rows: one S mark by the section
 *  title, when the whole list is read and written on the server (Parked 28 A).
 *  Extensions and External tools get theirs from ServedLists.tsx (`ServedListsMark`:
 *  the server's lists, read only); Connections mixes sides, so its server rows are
 *  marked one by one (ConnectionRow.tsx `ServerRows`). */
export const SECTION_SIDES: Record<string, Array<keyof AppSettings>> = {
  'keyboard-shortcuts': ['customShortcuts'],
}

/** The joined server whose settings this window shows, or null (working locally). */
export function useServedSettings(): ServedSettingsView | null {
  const served = useSettingsStore((s) => s._served)
  return served && typeof served.serverId === 'string' && served.overrides ? served : null
}

/** The server joined `workspaceId` is on, as the marks name it (its computer name once Settings
 *  has it, else the address); null for a workspace of this computer's. */
export function useJoinedServerName(workspaceId: string | undefined): string | null {
  const served = useServedSettings()
  const workspace = useAppStore((s) => s.workspaces.find((w) => w.id === workspaceId))
  if (!isJoinedRecord(workspace)) return null
  if (served && served.workspaceId === workspaceId) return served.serverName
  return workspace?.connection?.kind === 'server' ? workspace.connection.host : null
}

const MARK = 'inline-flex items-center gap-1 h-[18px] px-1.5 rounded-[5px] ml-2 align-[2px] bg-surface-3 text-[11px] leading-none font-medium text-secondary whitespace-nowrap'

/** "On {{server}}": the row's values are the server's, read and changed there. */
export function ServerMark({ server }: { server: string }) {
  const t = useT()
  return (
    <span data-side-mark="server" className={MARK} title={t('settings:serverSide.onTooltip', { server })}>
      <HardDrives size={11} className="flex-none text-muted" aria-hidden />
      {t('settings:serverSide.on', { server })}
    </span>
  )
}

/** The mark for a row that changes `keys`, or nothing (working locally, a D setting, or keys of no side here). */
export function SideMark({ keys }: { keys: Array<keyof AppSettings> | undefined }) {
  const t = useT()
  const served = useServedSettings()
  const clearOverride = useSettingsStore((s) => s.clearOverride)
  if (!served || !keys || keys.length === 0) return null
  const routed = keys.filter((key) => servedOnJoin(key))
  if (routed.length === 0) return null
  const server = served.serverName
  if (routed.some((key) => settingSide(key) === 'S')) return <ServerMark server={server} />
  const overridden = routed.filter((key) => Object.prototype.hasOwnProperty.call(served.overrides, key))
  if (overridden.length === 0) {
    return <span data-side-mark="same" className={MARK}>{t('settings:serverSide.sameAs', { server })}</span>
  }
  return (
    <>
      <span data-side-mark="here" className={MARK}>{t('settings:serverSide.thisComputerOnly')}</span>
      <button
        type="button"
        data-side-use
        className="ml-2 text-[12px] font-normal text-[var(--link)] underline align-baseline"
        onClick={() => { for (const key of overridden) clearOverride(key) }}
      >
        {t('settings:serverSide.useServers', { server })}
      </button>
    </>
  )
}

/** The reason an S row can't be changed now, or null. */
export function useServerUnreachable(keys: Array<keyof AppSettings> | undefined): string | null {
  const t = useT()
  const served = useServedSettings()
  if (!served || served.reachable || !keys?.some((key) => servedOnJoin(key) && settingSide(key) === 'S')) return null
  return t('settings:serverSide.unreachable', { server: served.serverName })
}
