// =============================================================================
// switcherKeys — the shape of a guest key the main process forwards to the
// host while the Ctrl+Tab switcher is open (Phase 13 REQ-009, §7.3).
// =============================================================================

export interface GuestSwitcherKey {
  type: 'keyDown' | 'keyUp'
  /** The DOM key name as Electron reports it: 'Tab', 'ArrowDown', 'Control', … */
  key: string
  meta: boolean
  control: boolean
  alt: boolean
  shift: boolean
}

/** The keys the switcher owns while open (INV-05). Shift+Tab counts as Tab. */
export const SWITCHER_KEYS: ReadonlySet<string> = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'Up', 'Down', 'Escape'])

export function isSwitcherKey(key: string): boolean {
  return SWITCHER_KEYS.has(key)
}
