// =============================================================================
// The agent's cursor, as main sees it (Always-On Server Build Spec C-17): each
// acting agent-browser command's pointer and target box, by the page's web
// contents. The window that ran the command draws it itself (renderer
// browserDriver.ts); this lets the server app send it on to joined screens
// showing the same hosted page as pictures (hostedBrowsers.ts). Plain node, no
// Electron: an observation channel only, a listener's failure never reaches the
// command.
// =============================================================================

export type AgentCursorKind = 'move' | 'click' | 'dblclick' | 'hover' | 'drag' | 'scroll' | 'type' | 'press'

/** Page coordinates only: never the command's label (it may hold typed text or selectors).
 *  `done`: the agent's cursor goes (a person used the page). */
export interface PageAgentCursor {
  kind: AgentCursorKind | 'done'
  x?: number
  y?: number
  rect?: [number, number, number, number]
}

type Listener = (contentsId: number, cursor: PageAgentCursor) => void
const listeners = new Set<Listener>()

export function onAgentCursor(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Publish an acting command's cursor for the page `contentsId`. Never throws. */
export function publishAgentCursor(contentsId: number, cursor: { kind: AgentCursorKind; x?: number; y?: number; rect?: [number, number, number, number] } | undefined): void {
  if (!cursor || listeners.size === 0) return
  const event: PageAgentCursor = { kind: cursor.kind }
  if (finite(cursor.x) && finite(cursor.y)) { event.x = cursor.x; event.y = cursor.y }
  if (Array.isArray(cursor.rect) && cursor.rect.length === 4 && cursor.rect.every(finite)) event.rect = [...cursor.rect] as PageAgentCursor['rect']
  for (const listener of listeners) {
    try { listener(contentsId, event) } catch { /* an observer's error is not the command's */ }
  }
}
