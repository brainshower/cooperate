import type { Chat, PanelState } from '../../../shared/types'

/** The first chat keeps the old panel ID. Every chat keeps its durable session identity. */
export function splitMultiChatPanel(
  panel: PanelState,
  chats: readonly Chat[],
  panelIdFor: (chat: Chat) => string,
): { panels: PanelState[]; chats: Chat[]; selected: string } | undefined {
  const hosted = chats.filter(chat => chat.hostPanelId === panel.id || chat.splitFromPanelId === panel.id)
  if (hosted.length < 2) return
  const panels = hosted.map((chat, index): PanelState => index === 0
    ? { ...panel, initialChatId: chat.id }
    : {
      ...panel, id: panelIdFor(chat), initialChatId: chat.id, name: undefined,
      requestedActorName: undefined, titleUserOverridden: false,
      title: chat.workerIdentity?.displayName ?? chat.pendingActorName ?? chat.title,
    })
  return {
    panels,
    chats: hosted.map((chat, index) => chat.hostPanelId === panels[index].id ? chat : {
      ...chat, hostPanelId: panels[index].id, splitFromPanelId: panel.id,
    }),
    selected: panels.at(-1)!.id,
  }
}
