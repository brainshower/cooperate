// =============================================================================
// Reply cards (Smart Agent Replies) — the pure side.
//
// A reply card quotes text the user selected in a Pi reply and holds their
// answer to it. Cards queue in the composer and go out with the typed prompt
// as one ordinary message, in the `>` quote format people type by hand:
//
//   > quoted line
//   > quoted line
//
//   the answer
//
// Saved cards created by the earlier paste behavior carry a capture as their
// `source`. Their quote names the source with the
// capture's token, and the capture's context block goes at the end of the
// message (Context Service §7.4), so Pi can open the item itself.
//
// Nothing here touches React, stores or the DOM.
// =============================================================================

import { buildContextToken, focusOf, type ContextEnvelope } from '../../shared/contextCapture'
import { t } from '../../shared/i18n'
import type { ContextAttachment } from './contextAttachments'

export interface ReplyCard {
  id: string
  /** The selected text, as the user saw it. */
  quote: string
  /** The thread row the quote came from, when it came from this chat. */
  sourceMessageId: string | null
  /** The capture behind a saved card created by the earlier paste behavior. */
  source?: ContextEnvelope | null
  reply: string
  /** Context attached to the answer independently of the quote's source. */
  attachments?: ContextAttachment[]
}

/** True when the capture's text hit the length cap. */
export function captureTruncated(envelope: ContextEnvelope): boolean {
  const focus = focusOf(envelope)
  return !!focus.detail?.truncated && typeof focus.detail.text === 'string'
}

/** The source label of a pasted capture, worded per window type (see the
 *  "Pasted reply cards by source" mock-up), e.g. `Roadmap › Doing › CSV parser`,
 *  `csvImport.ts · lines 42–44 · parseRows`, `Terminal · npm test`. */
export function sourceLabel(envelope: ContextEnvelope): string {
  const path = envelope.path.slice(1)
  const find = (kind: string) => path.find((level) => level.kind === kind)
  const last = (...kinds: string[]) => [...path].reverse().find((level) => kinds.includes(level.kind))
  const joined = () => {
    const labels = path.filter((level) => level.kind !== 'selection' && level.kind !== 'cursor').map((level) => level.label)
    return (labels.length > 0 ? labels : envelope.path.map((level) => level.label)).join(' › ')
  }
  const parts = (...items: Array<string | null | undefined>) => items.filter(Boolean).join(' · ')
  switch (envelope.rendering.panel?.type) {
    case 'kanban': {
      const card = find('card')
      const comment = find('comment')
      return card && comment ? `${card.label} › Comment by ${comment.label}` : joined()
    }
    case 'browser': {
      const page = find('page')
      const url = page?.detail?.url
      return page ? parts(page.label, typeof url === 'string' ? shortUrl(url) : null) : joined()
    }
    case 'editor': {
      const file = find('file')
      if (!file) return joined()
      const range = find('selection')?.range
      const line = find('cursor')?.position?.line
      const lines = range
        ? range.startLine === range.endLine ? `line ${range.startLine}` : `lines ${range.startLine}–${range.endLine}`
        : typeof line === 'number' ? `line ${line}` : null
      return parts(file.label, lines, last('symbol', 'heading')?.label)
    }
    case 'terminal': {
      const terminal = find('terminal')
      return !terminal || terminal.label === 'Terminal' ? 'Terminal' : `Terminal · ${terminal.label}`
    }
    case 'cateAgent': {
      const session = find('session')
      const message = find('message')
      const said = message?.label.match(/^(user|assistant), (.+)$/)
      const what = said ? `${said[1] === 'user' ? 'your message' : 'reply'} at ${said[2]}` : message?.label
      return `Pi · ${session?.label ?? 'chat'}${what ? ` › ${what}` : ''}`
    }
    case 'document': {
      const file = find('file')
      // Video Support REQ-029 AC5: `<file> · <time>` for a moment.
      const moment = find('moment')
      if (file && moment) return parts(file.label, moment.label)
      const page = find('page')?.detail?.page
      return file ? parts(file.label, typeof page === 'number' ? `page ${page}` : last('heading')?.label) : joined()
    }
    case 'search': {
      const search = find('search')
      const query = search && search.label !== 'Search' ? `"${search.label}"` : null
      const file = find('file')
      if (file) return `${parts('Search', query)} › ${file.label}`
      const count = search?.detail?.resultCount
      return parts('Search', query, typeof count === 'number' ? `${count} ${count === 1 ? 'result' : 'results'}` : null)
    }
    default:
      return joined()
  }
}

/** `papaparse.com/docs` — host and path, without the scheme or query. */
function shortUrl(url: string): string {
  try {
    const parsed = new URL(url)
    if (!/^https?:$/.test(parsed.protocol)) return url
    return (parsed.host.replace(/^www\./, '') + parsed.pathname).replace(/\/$/, '')
  } catch {
    return url
  }
}

/** The quote and answer captures, in card order. */
export function replySources(cards: readonly ReplyCard[]): ContextEnvelope[] {
  return cards.flatMap((card) => [
    ...(card.source ? [card.source] : []),
    ...(card.attachments ?? []).map((attachment) => attachment.envelope),
  ])
}

/** Collapse runs of whitespace so a quote matches the text it was taken from
 *  however the renderer wrapped it. */
export function normalizeQuote(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function quoteLines(quote: string): string {
  return quote.trim().split(/\r?\n/).map((line) => (line.trim() ? `> ${line.trimEnd()}` : '>')).join('\n')
}

function generalCommentsHeading(): string {
  return `## ${t('chat:replies.generalComments')}`
}

/** The message text for the queued cards followed by the typed prompt. */
export function encodeReplies(cards: readonly ReplyCard[], typed: string): string {
  const parts = cards
    .map((card) => {
      const token = card.source ? buildContextToken(card.source) : ''
      const quote = card.quote.trim()
        ? quoteLines(card.quote) + (token ? `\n> — ${token}` : '')
        : token
      const references = (card.attachments ?? []).map((attachment) => attachment.token).join('\n')
      return [quote, card.reply.trim(), references].filter(Boolean).join('\n\n')
    })
    .filter(Boolean)
  const general = typed.trim()
  if (general && parts.length > 0) parts.push('---', generalCommentsHeading())
  if (general) parts.push(general)
  return parts.join('\n\n')
}

/** A sent quote's text and its `— @context[…]` source line, if it has one. */
export function quoteParts(text: string): { body: string; attribution: string | null } {
  const lines = text.split('\n')
  const last = lines[lines.length - 1] ?? ''
  if (lines.length > 1 && /^— @context\[/.test(last)) return { body: lines.slice(0, -1).join('\n'), attribution: last.slice(2) }
  return { body: text, attribution: null }
}

export type MessageSegment =
  | { kind: 'text'; text: string }
  | { kind: 'quote'; text: string; index: number }
  | { kind: 'generalComments' }

/** Split a sent message into plain text, numbered `>` quote blocks and the
 *  boundary between the reply cards and the general comments. */
export function splitQuoteBlocks(text: string): MessageSegment[] {
  const lines = text.split('\n')
  const heading = generalCommentsHeading()
  const out: MessageSegment[] = []
  let buffer: string[] = []
  let quote: string[] = []
  let index = 0
  let foundBoundary = false
  const flushText = () => {
    if (buffer.length === 0) return
    const joined = buffer.join('\n').replace(/^\n+|\n+$/g, '')
    if (joined) out.push({ kind: 'text', text: joined })
    buffer = []
  }
  const flushQuote = () => {
    if (quote.length === 0) return
    index += 1
    out.push({ kind: 'quote', text: quote.join('\n'), index })
    quote = []
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!foundBoundary && line === '---' && i > 1 && lines[i - 1] === '' &&
        lines[i + 1] === '' && lines[i + 2] === heading && lines[i + 3] === '' && i + 4 < lines.length) {
      flushText()
      out.push({ kind: 'generalComments' })
      foundBoundary = true
      i += 3
    } else if (/^>( |$)/.test(line)) {
      flushText()
      quote.push(line.replace(/^> ?/, ''))
    } else {
      flushQuote()
      buffer.push(line)
    }
  }
  flushQuote()
  flushText()
  return out
}
