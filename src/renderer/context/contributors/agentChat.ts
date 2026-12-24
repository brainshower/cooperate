// =============================================================================
// cateAgent (Pi chat) contributor — session → message (REQ-018). The session
// identity alone when the conversation is focused; the selected text and its
// message id when the user selects text in the thread. Nothing outside the
// selection is included; a selection in the composer textarea is not a
// message.
// =============================================================================

import type { ContextContribution, ContextLevel } from '../../../shared/contextCapture'
import { useCateAgentStore } from '../../../agent/renderer/agentChatStore'
import { useCodingStore, type CodingMessage } from '../../../agent/renderer/codingStore'
import { directAgentKey } from '../../../agent/renderer/directChatSession'
import { useChatsStore } from '../../stores/chatsStore'
import { clockTime, defineContributor, selectedText, selectionAncestor } from './contributor'

export interface AgentReadInput {
  sessionId: string | null
  sessionLabel: string
  messages: CodingMessage[]
  selection: Selection | null
  panelElement: Element | null
}

/** A selection that lives in a textarea or input (the composer): the DOM
 *  selection then anchors on the field's parent with the field at its offset,
 *  or the field itself is the active element. */
function selectionInTextField(selection: Selection): boolean {
  const isField = (node: Node | null | undefined): boolean => node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement
  const anchor = selection.anchorNode
  const element = anchor && anchor.nodeType === Node.ELEMENT_NODE ? (anchor as Element) : anchor?.parentElement
  if (element?.closest('textarea, input')) return true
  if (selection.rangeCount > 0) {
    const range = selection.getRangeAt(0)
    if (isField(range.startContainer.childNodes[range.startOffset])) return true
  }
  const active = typeof document !== 'undefined' ? document.activeElement : null
  return isField(active) && !!element && element.contains(active)
}

/** REQ-018 AC3 admits two roles: the user's turn, or the assistant's — a tool
 *  call or system note is a row of the assistant's turn (GAP-014). */
function roleOf(type: string | undefined): 'user' | 'assistant' {
  return type === 'user' ? 'user' : 'assistant'
}

export function messageLabel(message: CodingMessage | undefined, fallbackRole?: string): string {
  const role = roleOf(message ? message.type : fallbackRole)
  const at = message && 'createdAt' in message && typeof message.createdAt === 'number' ? message.createdAt : undefined
  return at ? `${role}, ${clockTime(at)}` : role
}

export function contributeAgent(input: AgentReadInput): ContextContribution {
  const session: ContextLevel = { kind: 'session', id: input.sessionId, label: input.sessionLabel }
  const row = selectionAncestor(input.selection, input.panelElement, '[data-message-id]')
  const text = row ? selectedText(input.selection) : ''
  if (!row || !text) return { levels: [{ ...session, detail: { truncated: false } }] }
  if (selectionInTextField(input.selection!)) return { levels: [{ ...session, detail: { truncated: false } }] }
  const id = row.getAttribute('data-message-id') || null
  const message = id ? input.messages.find((candidate) => candidate.id === id) : undefined
  const role = row.getAttribute('data-message-role') ?? undefined
  if (role === 'event' || message?.type === 'event') return { levels: [{ ...session, detail: { truncated: false } }] }
  const leaf: ContextLevel = { kind: 'message', id, label: messageLabel(message, role), detail: { truncated: false, text } }
  return { levels: [session, leaf] }
}

function sessionFor(panelId: string, workspaceId: string): { id: string | null; label: string; messages: CodingMessage[] } {
  const chatId = useCateAgentStore.getState().activeChatByPanel[panelId] ?? null
  let label = ''
  if (chatId) {
    for (const chats of Object.values(useChatsStore.getState().chatsByRoot)) {
      const chat = chats.find((candidate) => candidate.id === chatId)
      if (chat) { label = chat.title; break }
    }
  }
  void workspaceId
  const messages = chatId ? useCodingStore.getState().panels[directAgentKey(chatId)]?.messages ?? [] : []
  return { id: chatId, label, messages }
}

export const cateAgentContributor = defineContributor({
  kind: 'session',
  // A panel with no active chat has no session id: `null`, never the panel id
  // (REQ-018 AC2, GAP-014).
  identity: (panel, ctx) => {
    const session = sessionFor(panel.id, ctx.workspaceId)
    return { kind: 'session', id: session.id, label: session.label || panel.title }
  },
  deepen: (panel, ctx) => {
    const session = sessionFor(panel.id, ctx.workspaceId)
    return contributeAgent({
      sessionId: session.id,
      sessionLabel: session.label || panel.title,
      messages: session.messages,
      selection: ctx.selection,
      panelElement: ctx.panelElement,
    })
  },
})
