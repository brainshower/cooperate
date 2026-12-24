// Who is closing a panel, noted just before it goes: an agent's display name,
// or nothing when the user is. An unmarked close is the user's.
const closing = new Map<string, string | undefined>()
export function markPanelClose(panelId: string, agentName?: string) { closing.set(panelId, agentName) }
export function clearPanelClose(panelId: string) { closing.delete(panelId) }
/** The closing agent's name; undefined when the user closed it. */
export function consumePanelClose(panelId: string): string | undefined { const name = closing.get(panelId); closing.delete(panelId); return name }
