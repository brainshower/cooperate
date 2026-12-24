import { detectShortcutPlatform, shortcutAccelerator, type ShortcutAction } from '../../shared/shortcutPlatform'
import { getResolvedShortcuts } from '../stores/shortcutStore'

const creationActions: Record<string, ShortcutAction | undefined> = {
  terminal: 'newTerminal', browser: 'newBrowser', editor: 'newEditor', cateAgent: 'newAgent', canvas: 'newCanvas',
}

export function creationAction(type: string) {
  return creationActions[type]
}

/** Context menus are built on demand, including after a key changes. */
export function accelerator(action: ShortcutAction | undefined) {
  if (!action) return undefined
  return shortcutAccelerator(getResolvedShortcuts()[action], detectShortcutPlatform(), true)
}
