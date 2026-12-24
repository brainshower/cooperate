import type { ShortcutAction } from '../../shared/types'
export const SHORTCUT_GROUPS = ['view', 'panels', 'navigator', 'canvas', 'context', 'voice'] as const
export function shortcutGroup(action: ShortcutAction): typeof SHORTCUT_GROUPS[number] {
  if (/^(voice|dictate)/.test(action)) return 'voice'
  if (/^context/.test(action)) return 'context'
  if (/^(pan|navigate|zoomTo|fitToContents$|tidyUp$|fitSection$|autoLayout|undo$|redo$|deleteNode$|toggleTool$)/.test(action)) return 'canvas'
  if (/Workspace|workspace|commandPalette|quickOpen/.test(action)) return 'navigator'
  if (action === 'toggleOutline') return 'panels'
  if (/^(interface|toggle|focusSidebar|showRelated)/.test(action)) return 'view'
  return 'panels'
}
