// =============================================================================
// Opening a chat at a message (workspace search). The request is made before
// the chat's window may exist or its messages have loaded, so it waits here
// until a thread showing that chat finds the row, or gives up after a while.
// =============================================================================

import type { ChatMessageTarget } from '../../shared/panelRevealTarget'

/** How long a request waits for its chat's messages. */
export const CHAT_JUMP_WAIT_MS = 5000

interface Pending { target: ChatMessageTarget; since: number; done: (found: boolean) => void }
const pending = new Map<string, Pending>()
const listeners = new Set<() => void>()
const notify = (): void => { for (const listener of listeners) listener() }

/** Ask the thread showing `target.chatId` to show the message. `done` says
 *  whether the row was found. A newer request for the same chat replaces it. */
export function requestChatJump(target: ChatMessageTarget, done: (found: boolean) => void = () => {}): void {
  pending.get(target.chatId)?.done(false)
  pending.set(target.chatId, { target, since: Date.now(), done })
  notify()
}

export function pendingChatJump(chatId: string): { target: ChatMessageTarget; since: number } | undefined {
  return pending.get(chatId)
}

/** End the request: found, or given up. */
export function settleChatJump(chatId: string, found: boolean): void {
  const request = pending.get(chatId)
  if (!request) return
  pending.delete(chatId)
  request.done(found)
}

export function subscribeChatJumps(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Markdown marks and spacing differ between the transcript and the rendered row. */
const normalise = (text: string): string => text.replace(/[*_`#>~[\]()]/g, '').replace(/\s+/g, ' ').trim().toLocaleLowerCase()

/** The row a request names in a transcript: by entry id, by tool call, then by
 *  role and the start of its text. */
export function findChatRow(transcript: HTMLElement, target: ChatMessageTarget): HTMLElement | null {
  const rows = [...transcript.querySelectorAll<HTMLElement>('[data-message-id]')]
  if (target.entryId) {
    const row = rows.find(candidate => candidate.getAttribute('data-entry-id') === target.entryId)
    if (row) return row
  }
  if (target.toolCallId) {
    const row = [...transcript.querySelectorAll<HTMLElement>('[data-tool-call-id]')].find(candidate => candidate.getAttribute('data-tool-call-id') === target.toolCallId)
    if (row) return row
  }
  const start = normalise(target.text).slice(0, 80)
  if (!start) return null
  return rows.find(candidate => candidate.getAttribute('data-message-role') === target.role && normalise(candidate.textContent ?? '').includes(start)) ?? null
}
