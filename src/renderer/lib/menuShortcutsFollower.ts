// The native menu is one per app on macOS and shows the focused window's
// shortcuts (Always-On Server REQ-026 AC4, GAP-034): with a workspace joined to
// a server app in front, the server's custom shortcuts (the S value this window
// uses for its own keys); else this computer's (null). Sent when the window
// gains focus, its front workspace's server settings come or go, or they change.

import { useSettingsStore } from '../stores/settingsStore'

/** What the menu shows for this window now: the server's shortcuts while joined, else null. */
export function menuShortcutsFor(state: { _served: { workspaceId: string } | null; customShortcuts?: unknown }): unknown {
  return state._served ? state.customShortcuts ?? {} : null
}

/** Once per window; returns the stop. */
export function installMenuShortcutsFollower(): () => void {
  let last: string | undefined
  const send = (force = false) => {
    if (!document.hasFocus()) return
    const shown = menuShortcutsFor(useSettingsStore.getState())
    const text = JSON.stringify(shown)
    if (!force && text === last) return
    last = text
    void window.electronAPI.menuShortcutsShown?.(shown)?.catch(() => { /* the menu keeps what it shows */ })
  }
  const stop = useSettingsStore.subscribe(() => send())
  const onFocus = () => send(true)
  window.addEventListener('focus', onFocus)
  send(true)
  return () => {
    stop()
    window.removeEventListener('focus', onFocus)
  }
}
