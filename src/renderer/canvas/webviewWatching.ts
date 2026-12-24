// =============================================================================
// A page in its own process (an extension page, an artifact frame, a local
// browser panel's page) while this screen watches (Always-On Server Fixes
// REQ-011, REQ-012 AC3, REQ-014). Its input never passes this window's capture
// listeners, so the page is told: its preload refuses presses, keys, pastes and
// drops itself (and drops its own focus), lets the keys of the actions that change
// nothing through, lets the wheel through too except in a local browser panel's
// page (REQ-013 AC5), and reports each refused gesture, on which
// the control strip flashes. The server's refusal stays as the backstop (INV-03).
// =============================================================================

import { detectShortcutPlatform } from '../../shared/types'
import { passingChords } from '../../shared/watchingShortcuts'
import { getResolvedShortcuts } from '../stores/shortcutStore'
import { useAppStore } from '../stores/appStore'
import { refuseWhileWatching, thisWindowWorkspaceId, useControlStore, watchingWorkspace, WHEEL_GESTURE_GAP_MS } from '../lib/workspace/workspaceControl'

/** What the page is sent (kept in sync with the guest preloads' watching block). */
export const WATCHING_CHANNEL = 'cooperate:watching'
/** What the page sends back for each refused gesture. */
export const REFUSED_INPUT_CHANNEL = 'cooperate:refused-input'

/** A <webview>, or a local browser panel's native view, which answers the same way. */
export interface WatchingGuest {
  send(channel: string, ...args: unknown[]): void
  addEventListener(type: string, listener: (event: Event) => void): void
  removeEventListener(type: string, listener: (event: Event) => void): void
}

/** How the page treats the wheel while watching: an extension page or an artifact
 *  frame scrolls as this screen's own; a local browser panel's page is the
 *  server's, shared by every screen, so it refuses the wheel once per gesture
 *  (REQ-013 AC5, Matt's ruling, 2026-12-11; GAP-025). */
export interface WatchingOptions { refuseWheel?: boolean }

/** Keep the page told while it is shown; returns the unbinding. `workspaceId`
 *  defaults to this window's workspace. */
export function bindWebviewWatching(guest: WatchingGuest, workspaceId?: string, options: WatchingOptions = {}): () => void {
  const workspace = () => workspaceId ?? thisWindowWorkspaceId()
  let told: boolean | null = null
  const sync = (force = false) => {
    const watching = watchingWorkspace(workspace())
    if (!force && watching === told) return
    told = watching
    try {
      guest.send(WATCHING_CHANNEL, {
        watching, pass: watching ? passingChords(getResolvedShortcuts()) : [], platform: detectShortcutPlatform(),
        ...(options.refuseWheel ? { wheelGap: WHEEL_GESTURE_GAP_MS } : {}),
      })
    } catch { /* The page may not be attached yet: dom-ready tells it again. */ }
  }
  // A new page (a load or a reload) starts not knowing.
  const onReady = () => sync(true)
  const onMessage = (event: Event) => {
    if ((event as Event & { channel?: string }).channel === REFUSED_INPUT_CHANNEL) refuseWhileWatching(workspace())
  }
  guest.addEventListener('dom-ready', onReady)
  guest.addEventListener('ipc-message', onMessage)
  const stopControl = useControlStore.subscribe(() => sync())
  const stopWorkspace = useAppStore.subscribe((state, prev) => { if (state.selectedWorkspaceId !== prev.selectedWorkspaceId) sync() })
  sync(true)
  return () => {
    guest.removeEventListener('dom-ready', onReady)
    guest.removeEventListener('ipc-message', onMessage)
    stopControl()
    stopWorkspace()
  }
}
