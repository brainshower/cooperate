// =============================================================================
// contextAttachments — the composer's side of a pasted context reference
// (REQ-035). Pure over the draft text and the list of attached captures:
//
//   • paste: decode every `[data-cate-context]` in the HTML flavor (REQ-033
//     AC4) and attach each capture once, in paste order (AC3)
//   • identity: `capturedAt` + focus ref — the same capture pasted twice is
//     one chip; two captures are two chips
//   • a new-chat attachment shows as a standalone chip and supplies its token
//     on send. A token with no attachment behind it shows the dashed
//     "not attached · sends as text" chip (AC5).
//   • token-linked attachments follow the draft and travel when their token
//     is still present (REQ-036).
//
// Nothing here touches the store or the DOM except `readContextPayloadsFromHtml`,
// which runs the HTML through DOMParser (no scripts execute, §7.4).
// =============================================================================

import {
  buildContextToken,
  CONTEXT_HTML_ATTRIBUTE,
  contextRef,
  contextTokensIn,
  decodeContextPayload,
  displayLabelFor,
  focusOf,
  type ContextEnvelope,
  contextKindText,
} from '../../shared/contextCapture'
import type { PanelType } from '../../shared/types'

export interface ContextAttachment {
  /** `capturedAt|kind:id` — a capture's identity (REQ-035 AC3). */
  key: string
  envelope: ContextEnvelope
  /** The reference token used when sending the capture. */
  token: string
  /** The pill supplies its token on send, independently of the textarea. */
  standalone?: true
}

export type ComposerContextChip =
  | { key: string; attached: true; kind: string; label: string; panelType: PanelType | null; envelope: ContextEnvelope }
  | { key: string; attached: false; kind: string; label: string; token: string }

export function attachmentKey(envelope: ContextEnvelope): string {
  return `${envelope.capturedAt}|${contextRef(envelope)}`
}

export function toAttachment(envelope: ContextEnvelope): ContextAttachment {
  return { key: attachmentKey(envelope), envelope, token: buildContextToken(envelope) }
}

/** Every decodable payload in an HTML clipboard flavor, in document order.
 *  Undecodable payloads are skipped (REQ-035 AC6). */
export function readContextPayloadsFromHtml(html: string): ContextEnvelope[] {
  if (!html || !html.includes(CONTEXT_HTML_ATTRIBUTE)) return []
  const document = new DOMParser().parseFromString(html, 'text/html')
  const out: ContextEnvelope[] = []
  for (const element of Array.from(document.querySelectorAll(`[${CONTEXT_HTML_ATTRIBUTE}]`))) {
    const decoded = decodeContextPayload(element.getAttribute(CONTEXT_HTML_ATTRIBUTE) ?? '')
    if (decoded) out.push(decoded)
  }
  return out
}

/** The payloads a paste event carries (its `text/html` flavor). */
export function contextPayloadsFromPaste(data: Pick<DataTransfer, 'getData'> | null | undefined): ContextEnvelope[] {
  if (!data) return []
  let html = ''
  try { html = data.getData('text/html') } catch { return [] }
  return readContextPayloadsFromHtml(html)
}

/** Attach pasted captures: one attachment per identity, appended in paste order. */
export function attachPasted(
  current: readonly ContextAttachment[], envelopes: readonly ContextEnvelope[], { standalone = false } = {},
): ContextAttachment[] {
  const next = [...current]
  for (const envelope of envelopes) {
    const attachment = toAttachment(envelope)
    if (next.some((existing) => existing.key === attachment.key)) continue
    next.push(standalone ? { ...attachment, standalone: true } : attachment)
  }
  return next
}

/** Drop attachments whose token text has left the draft entirely (AC4). */
export function syncAttachmentsToDraft(draft: string, attachments: readonly ContextAttachment[]): ContextAttachment[] {
  return attachments.filter((attachment) => attachment.standalone || draft.includes(attachment.token))
}

/** Remove a pasted capture from the composer. */
export function detachAttachment(attachments: readonly ContextAttachment[], key: string): ContextAttachment[] {
  return attachments.filter((attachment) => attachment.key !== key)
}

/** The chips the strip shows: attached captures in paste order, then every
 *  well-formed token in the draft with no payload behind it, in draft order
 *  (once each). §7.4's pattern only finds candidates; text it matches that is
 *  not one of the two token forms is plain text on every surface (GAP-040),
 *  exactly as the thread treats it. */
export function composerContextChips(
  draft: string,
  attachments: readonly ContextAttachment[],
  { standalone = false } = {},
): ComposerContextChip[] {
  const chips: ComposerContextChip[] = []
  const attachedTokens = new Set<string>()
  for (const attachment of attachments) {
    if (!standalone && !attachment.standalone && !draft.includes(attachment.token)) continue
    attachedTokens.add(attachment.token)
    const focus = focusOf(attachment.envelope)
    chips.push({
      key: attachment.key,
      attached: true,
      kind: contextKindText(focus.kind, attachment.envelope),
      label: displayLabelFor(attachment.envelope),
      panelType: attachment.envelope.rendering.panel?.type ?? null,
      envelope: attachment.envelope,
    })
  }
  const seen = new Set<string>()
  for (const { token, parsed } of contextTokensIn(draft)) {
    if (!parsed || attachedTokens.has(token) || seen.has(token)) continue
    seen.add(token)
    chips.push({
      key: `text:${token}`,
      attached: false,
      kind: parsed.kind,
      label: parsed.label,
      token,
    })
  }
  return chips
}

/** The textarea text followed by tokens supplied by standalone pills. */
export function draftWithContextTokens(draft: string, attachments: readonly ContextAttachment[]): string {
  const tokens = attachments.filter((attachment) => attachment.standalone).map((attachment) => attachment.token)
  return [draft.trim(), ...tokens].filter(Boolean).join(' ')
}

/** The captures that travel with a send, in chip order (REQ-036 AC1–2). */
export function attachedForSend(draft: string, attachments: readonly ContextAttachment[]): ContextEnvelope[] {
  return syncAttachmentsToDraft(draft, attachments).map((attachment) => attachment.envelope)
}

/** Video Support REQ-028 AC1: the saved frame's path a capture-button copy put
 *  in the clipboard HTML (`data-cate-frame-path`), or null for any other paste. */
export function framePathFromHtml(html: string): string | null {
  if (!html || !html.includes('data-cate-frame-path')) return null
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const value = doc.querySelector('[data-cate-frame-path]')?.getAttribute('data-cate-frame-path')
  return value ? value : null
}

/** The saved frame's file name, shown on its chip and thumbnail (Build Spec C-12, C-14). */
export function frameFileName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
}
