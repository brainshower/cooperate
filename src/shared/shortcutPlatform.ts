// =============================================================================
// shortcutPlatform — the per-platform view of the shortcut model (REQ-022).
//
// Resolution itself lives beside the definitions in ./types (so main's menu,
// the guest hooks, the renderer matcher and Settings all call one function);
// this module adds the context-action helpers and the platform key labels the
// readout and `cate context` print.
// =============================================================================

import {
  SHORTCUT_DEFINITIONS,
  defaultShortcutFor,
  defaultShortcutsFor,
  detectShortcutPlatform,
  displayString,
  isPerPlatformShortcutAction,
  resolveShortcuts,
  type ShortcutAction,
  type ShortcutPlatform,
  type StoredShortcut,
} from './types'

export { defaultShortcutFor, defaultShortcutsFor, detectShortcutPlatform, isPerPlatformShortcutAction, resolveShortcuts }
export type { ShortcutAction, ShortcutPlatform, StoredShortcut }

export const CONTEXT_ACTIONS = ['contextReadout', 'contextCopy', 'contextFlag'] as const
export type ContextAction = (typeof CONTEXT_ACTIONS)[number]
export const VOICE_ACTIONS = ['voiceNew', 'voiceContinue', 'dictate'] as const
export type VoiceAction = (typeof VOICE_ACTIONS)[number]
export const FORWARDED_ACTIONS = [...CONTEXT_ACTIONS, ...VOICE_ACTIONS] as const
export type ForwardedAction = (typeof FORWARDED_ACTIONS)[number]
/** Canvas chords a browser guest hands back to the host. FORWARDED_ACTIONS
 *  also drives the hidden menu accelerators for context and voice actions. */
export const CANVAS_KEY_ACTIONS = ['showRelated', 'releaseToCanvas', 'focusNext', 'focusPrevious', 'nextTab', 'previousTab', 'zoomToPointer', 'fitToContents', 'closePanel'] as const
export type CanvasKeyAction = (typeof CANVAS_KEY_ACTIONS)[number]
/** The quick chat key a page hands back to its window (Agent UI Redesign REQ-037 AC6).
 *  Not in FORWARDED_ACTIONS: the window's own key handler catches it everywhere
 *  else, so it needs no hidden menu item. */
export const QUICK_CHAT_ACTIONS = ['quickChat'] as const
/** Everything the guest before-input-event hook forwards as an action. */
export const GUEST_FORWARDED_ACTIONS = [...FORWARDED_ACTIONS, ...CANVAS_KEY_ACTIONS, ...QUICK_CHAT_ACTIONS, 'switchWorkspaceWindow', 'toggleTool'] as const
export type GuestForwardedAction = (typeof GUEST_FORWARDED_ACTIONS)[number]
/** Actions whose auto-repeat keydowns are forwarded too (a held Tab keeps
 *  cycling, a held Next Tab keeps stepping — REQ-008.3). */
export const REPEAT_FORWARDED_ACTIONS: ReadonlySet<string> = new Set(['focusNext', 'focusPrevious', 'nextTab', 'previousTab', 'zoomToPointer'])
export function isVoiceAction(action: string): action is VoiceAction {
  return (VOICE_ACTIONS as readonly string[]).includes(action)
}

export function isContextAction(action: string): action is ContextAction {
  return (CONTEXT_ACTIONS as readonly string[]).includes(action)
}

/** Every shortcut action id, for shortcut ownership checks. */
export const SHORTCUT_ACTION_IDS = Object.keys(SHORTCUT_DEFINITIONS)

/** True when `event`-like modifier flags and key match `shortcut`. Shared by
 *  the renderer matcher and the guest-hook recogniser so both agree. */
export function shortcutMatches(
  shortcut: StoredShortcut,
  input: { key: string; command: boolean; shift: boolean; option: boolean; control: boolean },
): boolean {
  if (!shortcut.key) return false
  return shortcut.key === input.key
    && shortcut.command === input.command
    && shortcut.shift === input.shift
    && shortcut.option === input.option
    && shortcut.control === input.control
}

export { displayString as platformKeyLabel } from './types'

/** The resolved context bindings' labels for `platform` (unbound → ''). */
export function contextKeyLabels(raw: unknown, platform: ShortcutPlatform): { readout: string; copy: string } {
  const resolved = resolveShortcuts(raw, platform)
  return { readout: displayString(resolved.contextReadout, platform), copy: displayString(resolved.contextCopy, platform) }
}

/** Plain Linux control keys reserved by the shell and terminal clipboard. */
export function terminalControlKey(key: string, code: string, shift: boolean): boolean {
  if (shift) return /^[cv]$/i.test(key)
  return /^[a-z]$/i.test(key) || /^Key[A-Z]$/.test(code) || /^Arrow(Up|Down|Left|Right)$/.test(key)
    || key === ' ' || key === '-' || code === 'Space' || code === 'Minus'
}

/** An Electron accelerator for a resolved binding on `platform`. The
 *  `command` flag is the platform's primary modifier — `Cmd` on macOS, `Ctrl`
 *  elsewhere (what `CmdOrCtrl` meant) — spelled out so a macOS Cmd+Ctrl
 *  binding never becomes `CmdOrCtrl+Ctrl`, the Linux Ctrl+C hazard (INV-09).
 *  Returns undefined when the binding is unbound. */
export function shortcutAccelerator(shortcut: StoredShortcut, platform: ShortcutPlatform = detectShortcutPlatform(), portable = false): string | undefined {
  if (!shortcut.key) return undefined
  const parts: string[] = []
  if (shortcut.command) parts.push(portable ? 'CmdOrCtrl' : platform === 'darwin' ? 'Cmd' : 'Ctrl')
  if (shortcut.control && (platform === 'darwin' || !shortcut.command)) parts.push('Ctrl')
  if (shortcut.option) parts.push('Alt')
  if (shortcut.shift) parts.push('Shift')
  const named = ({ '\t': 'Tab', '\r': 'Enter', ' ': 'Space', '↑': 'Up', '↓': 'Down', '←': 'Left', '→': 'Right', Escape: 'Esc', pageup: 'PageUp', pagedown: 'PageDown' } as Record<string, string>)[shortcut.key]
  // Electron reads letter keys case-insensitively; the canonical spelling is
  // upper-case (`Cmd+Ctrl+E`), which is also what the Test Plan asserts.
  const key = named ?? (shortcut.key.length === 1 ? shortcut.key.toUpperCase() : shortcut.key)
  return [...parts, key].join('+')
}
