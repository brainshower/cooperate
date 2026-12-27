import { useFlagStore } from '../context/flag/flagStore'
import { useMemo } from 'react'
import type { ShortcutAction, ShortcutPlatform, StoredShortcut, StoredShortcutOverride } from '../../shared/types'
import {
  SHORTCUT_ACTIONS,
  defaultShortcutFor,
  detectShortcutPlatform,
  isPerPlatformShortcutAction,
  normaliseShortcutKey,
  platformOverridesOf,
  resolveShortcuts,
  storedShortcut,
} from '../../shared/types'
import { useSettingsStore } from './settingsStore'

function normaliseKey(event: KeyboardEvent): string {
  return normaliseShortcutKey(event.key, event.code, event)
}

function sameShortcut(a: StoredShortcut, b: StoredShortcut): boolean {
  return a.key === b.key &&
    a.command === b.command &&
    a.shift === b.shift &&
    a.option === b.option &&
    a.control === b.control
}

export function getResolvedShortcuts(): Record<ShortcutAction, StoredShortcut> {
  return resolveShortcuts(useSettingsStore.getState().customShortcuts)
}

export function useResolvedShortcuts(): Record<ShortcutAction, StoredShortcut> {
  const overrides = useSettingsStore((state) => state.customShortcuts)
  return useMemo(() => resolveShortcuts(overrides), [overrides])
}

function persist(shortcuts: Record<ShortcutAction, StoredShortcut>, changedAction: ShortcutAction): void {
  const platform = detectShortcutPlatform()
  const previous = useSettingsStore.getState().customShortcuts ?? {}
  const previousResolved = resolveShortcuts(previous, platform)
  const overrides: Partial<Record<ShortcutAction, StoredShortcutOverride>> = {}
  for (const action of SHORTCUT_ACTIONS) {
    // Keep a legacy section key scoped to its platform until Fit itself changes.
    if (action === 'fitToContents' && changedAction !== action && !previous[action] &&
        'fitSection' in previous && sameShortcut(shortcuts[action], previousResolved[action])) {
      Object.assign(overrides, { fitSection: previous.fitSection })
      continue
    }
    const defaultShortcut = defaultShortcutFor(action, platform)
    // Editing a different shortcut should not persist a temporarily displaced default as unbound.
    if (action !== changedAction && !previous[action] && defaultShortcut.key && !previousResolved[action].key && !shortcuts[action].key) continue
    const isDefault = sameShortcut(shortcuts[action], defaultShortcut)
    if (!isPerPlatformShortcutAction(action)) {
      if (!isDefault) overrides[action] = shortcuts[action]
      continue
    }
    // A per-platform action's override records the platform it was made on,
    // so a settings file carried to another platform never applies it there
    // (REQ-022 AC4). Overrides recorded on OTHER platforms are kept, one per
    // platform, so saving here never deletes a rebinding made there (GAP-010).
    const byPlatform = platformOverridesOf(previous[action])
    delete byPlatform[platform]
    if (!isDefault) byPlatform[platform] = shortcuts[action]
    const platforms = Object.keys(byPlatform) as ShortcutPlatform[]
    if (platforms.length === 0) continue
    // This platform's entry is the tagged one when it exists; otherwise the
    // first foreign one carries the rest.
    const primary = byPlatform[platform] ? platform : platforms[0]
    const foreign: Partial<Record<ShortcutPlatform, StoredShortcut>> = {}
    for (const other of platforms) if (other !== primary) foreign[other] = byPlatform[other]
    overrides[action] = { ...byPlatform[primary]!, platform: primary, ...(Object.keys(foreign).length > 0 ? { foreign } : {}) }
  }
  useSettingsStore.getState().setSetting('customShortcuts', overrides)
}

function sameEffectiveShortcut(a: StoredShortcut, b: StoredShortcut, platform: ShortcutPlatform): boolean {
  const comparable = (value: StoredShortcut) => platform === 'darwin' ? value : { ...value, command: value.command || value.control, control: false }
  return sameShortcut(comparable(a), comparable(b))
}

export function findShortcutConflict(action: ShortcutAction, shortcut: StoredShortcut, platform = detectShortcutPlatform()): ShortcutAction | undefined {
  if (!shortcut.key) return undefined
  const resolved = resolveShortcuts(useSettingsStore.getState().customShortcuts, platform)
  return SHORTCUT_ACTIONS.find(other => other !== action && sameEffectiveShortcut(resolved[other], shortcut, platform))
}

export function assignShortcut(action: ShortcutAction, shortcut: StoredShortcut): void {
  const resolved = getResolvedShortcuts()
  for (const other of SHORTCUT_ACTIONS) {
    if (other !== action && !!shortcut.key && sameEffectiveShortcut(resolved[other], shortcut, detectShortcutPlatform())) resolved[other] = storedShortcut('')
  }
  persist({ ...resolved, [action]: shortcut }, action)
}

export function setShortcut(action: ShortcutAction, shortcut: StoredShortcut): boolean {
  if (findShortcutConflict(action, shortcut)) return false
  persist({ ...getResolvedShortcuts(), [action]: shortcut }, action)
  return true
}

export function clearShortcut(action: ShortcutAction): void {
  persist({ ...getResolvedShortcuts(), [action]: storedShortcut('') }, action)
}

export function resetAllShortcuts(): void {
  useSettingsStore.getState().setSetting('customShortcuts', {})
}

export function matchShortcutEvent(event: KeyboardEvent): ShortcutAction | null {
  if (event.getModifierState?.('AltGraph')) return null
  const eventKey = normaliseKey(event)
  const platform = detectShortcutPlatform()
  const shortcuts = getResolvedShortcuts()
  for (const action of SHORTCUT_ACTIONS) {
    if (action === 'contextFlag' && !useSettingsStore.getState().optimizationCapture?.enabled && !useFlagStore.getState().server?.settings.enabled) continue
    const stored = shortcuts[action]
    if (!stored.key) continue
    const graveKey = action === 'switchWorkspaceWindow' && stored.key === '`' && event.code === 'Backquote' && !event.altKey && !event.shiftKey
    if ((stored.key === eventKey || graveKey) &&
        stored.shift === event.shiftKey &&
        stored.option === event.altKey &&
        (platform === 'darwin'
          ? stored.command === event.metaKey && stored.control === event.ctrlKey
          : !event.metaKey && (stored.command || stored.control) === event.ctrlKey)) return action
  }
  // A shifted plus is an alias only after explicit bindings had first pick.
  if (platform === 'darwin' && eventKey === '=' && event.metaKey && event.shiftKey && !event.ctrlKey) {
    const action = event.altKey ? 'interfaceBigger' : 'zoomIn'
    const binding = shortcuts[action]
    if (binding.key === '=' && binding.command && binding.option === event.altKey && !binding.control && !binding.shift) return action
  }
  return null
}
