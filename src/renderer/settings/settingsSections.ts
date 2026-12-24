import type { AppKey } from '../../shared/i18n'

export const GLOBAL_SECTION_IDS = ['general', 'connections', 'appearance', 'ai', 'voice', 'canvas', 'browser', 'extensions', 'external-tools', 'keyboard-shortcuts', 'terminal', 'terminal-agents', 'advanced'] as const
export const WORKSPACE_SECTION_IDS = ['about', 'appearance', 'skills', 'external-tools', 'files', 'voice', 'chats', 'terminal-agents', 'worktrees'] as const
export type GlobalSectionId = typeof GLOBAL_SECTION_IDS[number]
export type WorkspaceSectionId = typeof WORKSPACE_SECTION_IDS[number]
export type SettingsTarget =
  | { screen: 'global'; section?: GlobalSectionId; anchor?: string; startSignIn?: boolean }
  | { screen: 'workspace'; workspaceId: string; section?: WorkspaceSectionId; anchor?: string }
export function resolveSectionForScreen(screen: 'global', requested?: string | null): GlobalSectionId
export function resolveSectionForScreen(screen: 'workspace', requested?: string | null): WorkspaceSectionId
export function resolveSectionForScreen(screen: 'global' | 'workspace', requested?: string | null): GlobalSectionId | WorkspaceSectionId
export function resolveSectionForScreen(screen: 'global' | 'workspace', requested?: string | null): GlobalSectionId | WorkspaceSectionId {
  const ids = screen === 'global' ? GLOBAL_SECTION_IDS : WORKSPACE_SECTION_IDS
  return (ids as readonly string[]).includes(requested ?? '') ? requested as GlobalSectionId | WorkspaceSectionId : ids[0]
}

export const globalKeys = {
  'keyboard-shortcuts': 'keyboardShortcuts',
  'terminal-agents': 'terminalAgents',
} as const
export function sectionKey(screen: 'global' | 'workspace', section: string, intro = false): AppKey {
  if (section === 'external-tools') {
    return screen === 'global' ? (intro ? 'externalTools:section.intro' : 'externalTools:section.title')
      : (intro ? 'externalTools:workspace.intro' : 'externalTools:workspace.title')
  }
  const key =
    screen === 'global' && section in globalKeys
      ? globalKeys[section as keyof typeof globalKeys]
      : section
  return `${screen === 'global' ? 'settings' : 'workspaceConfig'}:${intro ? 'intros' : 'sections'}.${key}` as AppKey
}
