// =============================================================================
// The session ends here: CoOperate quits, or its last main window closes and it
// keeps running (Remote Works Like Local REQ-025 AC1). Called while the windows
// are still open, so what they show can still be read.
// =============================================================================

export type SessionEndReason = 'quit' | 'last-window'

const listeners = new Set<(reason: SessionEndReason) => void>()

/** Listen for the session's end. Returns the unsubscribe. */
export function onSessionEnding(listener: (reason: SessionEndReason) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The session ends now. A listener that throws never stops the others. */
export function sessionEnding(reason: SessionEndReason): void {
  for (const listener of listeners) {
    try { listener(reason) } catch { /* the others still run */ }
  }
}
