import { globalGeneral } from './global-general'
import { globalConnections } from './global-connections'
import { globalAppearance } from './global-appearance'
import { globalAi } from './global-ai'
import { globalVoice } from './global-voice'
import { globalCanvas } from './global-canvas'
import { globalBrowser } from './global-browser'
import { globalExternalTools, workspaceExternalTools } from './global-external-tools'
import { globalExtensions } from './global-extensions'
import { globalKeyboardShortcuts } from './global-keyboard-shortcuts'
import { globalTerminal } from './global-terminal'
import { globalTerminalAgents } from './global-terminal-agents'
import { globalAdvanced } from './global-advanced'
import { workspaceAbout } from './workspace-about'
import { workspaceAppearance } from './workspace-appearance'
import { workspaceSkills } from './workspace-skills'
import { workspaceFiles } from './workspace-files'
import { workspaceVoice } from './workspace-voice'
import { workspaceChats } from './workspace-chats'
import { workspaceTerminalAgents } from './workspace-terminal-agents'
import { workspaceWorktrees } from './workspace-worktrees'
import type { SettingEntry } from './types'
import type { AppTFunction } from '../../../shared/i18n'
import { RELEASE_SERVICES_ENABLED } from '../../../shared/localBuild'
import { SKILLS_CATALOG_ENABLED } from '../../../shared/skillsCatalogSwitch'
const ALL_SETTINGS: readonly SettingEntry[] = [
  ...globalGeneral,
  ...globalConnections,
  ...globalAppearance,
  ...globalAi,
  ...globalVoice,
  ...globalCanvas,
  ...globalBrowser,
  ...globalExtensions,
  ...globalExternalTools,
  ...globalKeyboardShortcuts,
  ...globalTerminal,
  ...globalTerminalAgents,
  ...globalAdvanced,
  ...workspaceAbout,
  ...workspaceAppearance,
  ...workspaceSkills,
  ...workspaceExternalTools,
  ...workspaceFiles,
  ...workspaceVoice,
  ...workspaceChats,
  ...workspaceTerminalAgents,
  ...workspaceWorktrees,
]
/** Settings that exist only when the build talks to the release services
 *  (shared/localBuild.ts); a local build doesn't show them, so search must not
 *  find them either. */
export const RELEASE_SERVICE_ANCHORS: ReadonlySet<string> = new Set([
  'updates',
  'receive-beta-builds',
  'privacy',
])
/** Settings of the hidden skills catalog (shared/skillsCatalogSwitch.ts): the
 *  GitHub token it uses. Hidden from the screen, so search must not find them. */
export const SKILLS_CATALOG_ANCHORS: ReadonlySet<string> = new Set(['github', 'github-token'])
export function settingsRegistryFor(releaseServices: boolean, skillsCatalog = SKILLS_CATALOG_ENABLED): readonly SettingEntry[] {
  return ALL_SETTINGS.filter((entry) =>
    (releaseServices || !RELEASE_SERVICE_ANCHORS.has(entry.anchor)) &&
    (skillsCatalog || !SKILLS_CATALOG_ANCHORS.has(entry.anchor)))
}
export const SETTINGS_REGISTRY: readonly SettingEntry[] = settingsRegistryFor(RELEASE_SERVICES_ENABLED)
export function searchSettings(
  query: string,
  t: AppTFunction,
  platform = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)
    ? 'mac'
    : typeof navigator !== 'undefined' && /Win/.test(navigator.platform)
      ? 'windows'
      : 'linux',
  externalToolNames: readonly string[] = [],
): SettingEntry[] {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return []
  return SETTINGS_REGISTRY.filter((entry) => {
    if (entry.platforms && !entry.platforms.includes(platform as 'mac' | 'windows' | 'linux'))
      return false
    if (entry.screen === 'global' && entry.anchor === 'external-tools' &&
      externalToolNames.some(name => terms.every(term => name.toLocaleLowerCase().includes(term)))) return true
    const text = [
      t(entry.labelKey),
      t(entry.descriptionKey, { action: t(entry.labelKey) }),
      entry.keywordsKey ? t(entry.keywordsKey) : '',
    ]
      .join(' ')
      .toLocaleLowerCase()
    return terms.every((term) => text.includes(term))
  })
}
