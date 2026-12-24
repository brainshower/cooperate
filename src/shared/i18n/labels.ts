// =============================================================================
// Display labels for the shared tables. The tables (shortcut actions, panel
// definitions, tools) hold resource keys so nothing translated is frozen at
// module load; these helpers turn a stable id into text where it is shown.
// =============================================================================

import { t } from './index'
import { getSharedPanelDef } from '../panels'
import { SHORTCUT_DEFINITIONS, displayString, type PanelType, type ShortcutAction, type StoredShortcut } from '../types'

/** A panel type's label, e.g. "Terminal". Unknown types read as the editor's. */
export function panelLabel(type: PanelType | string): string {
  return t(getSharedPanelDef(type).labelKey)
}

/** A shortcut action's label, e.g. "New Terminal". */
export function shortcutLabel(action: ShortcutAction): string {
  return t(SHORTCUT_DEFINITIONS[action].labelKey)
}

/** The current platform label, empty when unbound. */
export function shortcutKeysLabel(shortcut: StoredShortcut): string {
  return displayString(shortcut)
}
