// Build Spec C-25 — the jump highlight. A jump scrolls one chat row into view
// and rings it for about two seconds (a 1.4s hold, then a 600ms fade — the
// `cate-jump-highlight` keyframes in globals.css). Shared by the header's
// "Why it failed" link (REQ-027 AC4) and, in Phase 9.3, the event cards.

import type { AgentFailure } from '../../shared/agentOverview'

export const JUMP_HIGHLIGHT_MS = 2000
const HIGHLIGHT_ATTR = 'data-jump-highlight'
const timers = new WeakMap<Element, ReturnType<typeof setTimeout>>()

/** The chat transcript of the Pi Agent host containing `from`. */
export function transcriptFor(from: Element | null): HTMLElement | null {
  const host = from?.closest('[data-cate-agent-host]')
  return host?.querySelector<HTMLElement>('[data-pi-transcript]') ?? null
}

/** Scroll `row` into view and apply the jump highlight. */
export function highlightChatRow(row: HTMLElement): void {
  if (row.hasAttribute('data-jump-fallback')) row = row.closest<HTMLElement>('[data-message-role],[data-live-line]') ?? row
  if (row.closest('[hidden]')) {
    row.dispatchEvent(new CustomEvent('cate-activity-reveal', { bubbles: true }))
    requestAnimationFrame(() => { if (row.isConnected && !row.closest('[hidden]')) highlightChatRow(row) })
    return
  }
  row.dispatchEvent(new CustomEvent('cate-chat-jump', { bubbles: true }))
  row.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  const previous = timers.get(row)
  if (previous) clearTimeout(previous)
  // Re-adding the attribute restarts the CSS animation on a repeated jump.
  row.removeAttribute(HIGHLIGHT_ATTR)
  void row.offsetWidth
  row.setAttribute(HIGHLIGHT_ATTR, 'true')
  timers.set(row, setTimeout(() => {
    row.removeAttribute(HIGHLIGHT_ATTR)
    timers.delete(row)
  }, JUMP_HIGHLIGHT_MS))
}

/** REQ-027 AC4: the row where a failure is recorded, by its REQ-008 source. */
export function failureRow(transcript: HTMLElement, failure: AgentFailure): HTMLElement | null {
  if (failure.toolCallId) {
    const row = [...transcript.querySelectorAll<HTMLElement>('[data-tool-call-id]')]
      .find(candidate => candidate.getAttribute('data-tool-call-id') === failure.toolCallId)
    if (row) return row
  }
  const errors = transcript.querySelectorAll<HTMLElement>('[data-message-error="true"]')
  return errors[errors.length - 1] ?? null
}

/** REQ-027 AC10: the final assistant message (the end-of-turn question). */
export function finalAssistantRow(transcript: HTMLElement): HTMLElement | null {
  const rows = transcript.querySelectorAll<HTMLElement>('[data-message-role="assistant"]')
  return rows[rows.length - 1] ?? null
}

export function jumpTo(from: Element | null, find: (transcript: HTMLElement) => HTMLElement | null): boolean {
  const transcript = transcriptFor(from)
  const row = transcript ? find(transcript) : null
  if (!row) return false
  highlightChatRow(row)
  return true
}
