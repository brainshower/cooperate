// Hands a "go to this heading or line" request to an editor panel, whether
// it is already open or still mounting. A mounted panel gets the request
// straight away; otherwise it waits here until the panel subscribes.
// One request per panel: a newer one replaces an older one still waiting.

import type { PanelJump } from './markdownLinks'

type Listener = (jump: PanelJump) => void

const waiting = new Map<string, PanelJump>()
const listeners = new Map<string, Listener>()

export function requestPanelJump(panelId: string, jump: PanelJump): void {
  const listener = listeners.get(panelId)
  if (listener) listener(jump)
  else waiting.set(panelId, jump)
}

/** Receive jump requests for a panel, including one already waiting. */
export function subscribePanelJump(panelId: string, listener: Listener): () => void {
  listeners.set(panelId, listener)
  const jump = waiting.get(panelId)
  if (jump) {
    waiting.delete(panelId)
    listener(jump)
  }
  return () => {
    if (listeners.get(panelId) === listener) listeners.delete(panelId)
  }
}
