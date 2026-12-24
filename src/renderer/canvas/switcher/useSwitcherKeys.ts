// =============================================================================
// useSwitcherKeys — while the switcher is open, its keys reach it from every
// surface and reach nothing else (Phase 13 REQ-009, INV-05).
//
//   keydown (capture)  Tab / Shift+Tab / Up / Down move the highlight; Escape
//                      cancels. Each is prevented and stopped so a terminal,
//                      Monaco or a page never sees it. The focusNext /
//                      focusPrevious chord itself is left to useShortcuts,
//                      which steps the open switcher through runAction.
//   keyup (capture)    when no hold modifier remains pressed → commit.
//   window blur        the app lost OS focus → cancel ([ASSUMPTION-03]).
//   guest keys         the same two handlers, fed by main while a focused
//                      browser guest holds the keyboard (CANVAS_SWITCHER_KEY).
// =============================================================================

import { useEffect } from 'react'
import { matchShortcutEvent } from '../../stores/shortcutStore'
import type { GuestSwitcherKey } from '../../../shared/switcherKeys'
import { cancelSwitcher, commitSwitcher, holdReleased, moveHighlight, useSwitcherStore } from './switcherStore'

const UP_KEYS = new Set(['ArrowUp', 'Up'])
const DOWN_KEYS = new Set(['ArrowDown', 'Down'])

/** Handle a key-down while open. Returns true when the key was consumed. */
export function handleSwitcherKeyDown(key: string, shift: boolean): boolean {
  if (!useSwitcherStore.getState().open) return false
  if (key === 'Tab') { moveHighlight(shift ? -1 : 1); return true }
  if (UP_KEYS.has(key)) { moveHighlight(-1); return true }
  if (DOWN_KEYS.has(key)) { moveHighlight(1); return true }
  if (key === 'Escape') { cancelSwitcher(); return true }
  return false
}

/** Handle a key-up while open: commit once every hold modifier is released. */
export function handleSwitcherKeyUp(mods: { meta: boolean; control: boolean; alt: boolean }): boolean {
  if (!useSwitcherStore.getState().open) return false
  if (!holdReleased(mods)) return false
  commitSwitcher()
  return true
}

export function handleGuestSwitcherKey(event: GuestSwitcherKey): void {
  if (event.type === 'keyUp') { handleSwitcherKeyUp(event); return }
  handleSwitcherKeyDown(event.key, event.shift)
}

export function useSwitcherKeys(): void {
  const open = useSwitcherStore((state) => state.open)
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent): void => {
      // useShortcuts routes the switcher chord itself (REQ-018.8); taking it
      // here as a plain Tab would step the highlight twice.
      const action = matchShortcutEvent(e)
      if (action === 'focusNext' || action === 'focusPrevious') return
      if (!handleSwitcherKeyDown(e.key, e.shiftKey)) return
      e.preventDefault()
      e.stopPropagation()
    }
    const onKeyUp = (e: KeyboardEvent): void => {
      if (handleSwitcherKeyUp({ meta: e.metaKey, control: e.ctrlKey, alt: e.altKey })) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    const onBlur = (): void => cancelSwitcher()
    document.addEventListener('keydown', onKeyDown, { capture: true })
    document.addEventListener('keyup', onKeyUp, { capture: true })
    window.addEventListener('blur', onBlur)
    const unsubscribeGuest = window.electronAPI?.onCanvasSwitcherKey?.(handleGuestSwitcherKey) ?? (() => {})
    return () => {
      document.removeEventListener('keydown', onKeyDown, { capture: true })
      document.removeEventListener('keyup', onKeyUp, { capture: true })
      window.removeEventListener('blur', onBlur)
      unsubscribeGuest()
    }
  }, [open])
}
