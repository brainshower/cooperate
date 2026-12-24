import { SHORTCUT_GROUPS, shortcutGroup } from '../shortcutGroups'
import { SHORTCUT_ACTIONS, SHORTCUT_DEFINITIONS } from '../../../shared/types'
import type { SettingEntry } from './types'
export const globalKeyboardShortcuts = [
  ...SHORTCUT_GROUPS.map((group) => ({
    screen: 'global' as const,
    section: 'keyboard-shortcuts' as const,
    kind: 'group' as const,
    group: 'keyboard-shortcuts',
    anchor: `shortcuts-${group}`,
    labelKey: `settings:keyboardShortcuts.groups.${group}` as const,
    descriptionKey: 'settings:intros.keyboardShortcuts' as const,
  })),
  {
    screen: 'global',
    section: 'keyboard-shortcuts',
    kind: 'group',
    anchor: 'keyboard-shortcuts',
    labelKey: 'settings:sections.keyboardShortcuts',
    descriptionKey: 'settings:intros.keyboardShortcuts',
  },
  ...SHORTCUT_ACTIONS.map((action) => ({
    screen: 'global' as const,
    section: 'keyboard-shortcuts' as const,
    kind: 'row' as const,
    anchor: action.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`),
    group: `shortcuts-${shortcutGroup(action)}`,
    labelKey: SHORTCUT_DEFINITIONS[action].labelKey,
    descriptionKey: 'settings:keyboardShortcuts.actionDescription' as const,
  })),
] as const satisfies readonly SettingEntry[]
