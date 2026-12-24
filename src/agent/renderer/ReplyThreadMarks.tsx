// =============================================================================
// Reply marks in the Pi thread (Smart Agent Replies).
//
//   • useReplyMarks — every passage with a queued or sent reply is highlighted
//     (CSS Custom Highlight API, no DOM changes to the text) and its paragraph
//     ends with a small "Reply N ↓" label. A queued reply's label focuses its
//     card; a sent reply's label scrolls to the message that answered it.
//   • Jumps back the other way: a card's ↑ and a sent quote's link scroll to
//     the passage and flash it.
//
// Labels are appended at the end of the passage's block element (never inside
// a text node), so React's own nodes are left untouched.
// =============================================================================

import React, { useEffect, useLayoutEffect, useRef } from 'react'
import { useT } from '../../renderer/i18n'
import { parsePromptedText } from '../../shared/contextCapture'
import type { CodingMessage } from './codingStore'
import { normalizeQuote, quoteParts, splitQuoteBlocks } from './replyCards'
import { highlightChatRow } from './chatJump'
import { useReplyCards, useReplyCardsStore } from './replyCardsStore'

const HIGHLIGHT = 'cate-reply'
const FLASH = 'cate-reply-flash'
const CHIP_ATTR = 'data-reply-chip'
const QUOTE_LINE = /(^|\n)>( |$)/m
/** Fired (bubbling) by a sent quote in the thread; detail = { text, messageId }. */
export const QUOTE_JUMP_EVENT = 'cate-reply-quote-jump'

type Highlights = { set(name: string, value: unknown): void; delete(name: string): void }
function highlights(): Highlights | null {
  const registry = (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights
  return registry && typeof (globalThis as { Highlight?: unknown }).Highlight === 'function' ? registry : null
}
function makeHighlight(ranges: Range[]): unknown {
  const Ctor = (globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }).Highlight
  return new Ctor(...ranges)
}

/** The rendered text of a thread row, as a Range over its text nodes. */
export function findPassage(row: Element, quote: string): Range | null {
  const target = normalizeQuote(quote)
  if (!target) return null
  const nodes: Text[] = []
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest(`[${CHIP_ATTR}]`) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text)
  // Normalised text plus, per normalised char, where it came from.
  let text = ''
  const from: Array<{ node: Text; offset: number }> = []
  let pendingSpace: { node: Text; offset: number } | null = null
  for (const node of nodes) {
    const value = node.data
    for (let i = 0; i < value.length; i++) {
      if (/\s/.test(value[i])) { if (text && !pendingSpace) pendingSpace = { node, offset: i }; continue }
      if (pendingSpace) { text += ' '; from.push(pendingSpace); pendingSpace = null }
      text += value[i]; from.push({ node, offset: i })
    }
    // Block boundaries read as a space too.
    if (text && !pendingSpace) pendingSpace = { node, offset: value.length }
  }
  const at = text.indexOf(target)
  if (at < 0) return null
  const start = from[at], end = from[at + target.length - 1]
  const range = document.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd(end.node, end.offset + 1)
  return range
}

function blockOf(node: Node, row: Element): Element {
  const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
  return element?.closest('p, li, h1, h2, h3, h4, h5, h6, td, th, pre, blockquote') ?? element ?? row
}

function flash(range: Range): void {
  const registry = highlights()
  const element = range.startContainer.parentElement
  // The thread undoes scrolls it wasn't told about; announce this one.
  element?.dispatchEvent(new CustomEvent('cate-chat-jump', { bubbles: true }))
  element?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  if (!registry) return
  registry.set(FLASH, makeHighlight([range]))
  window.setTimeout(() => registry.delete(FLASH), 1400)
}

/** Briefly highlight each of `terms` inside `row` (a search result opened at
 *  this message). Matches inside one text node only, ignoring case. */
export function flashWords(row: Element, terms: string[]): void {
  const registry = highlights()
  const words = terms.map(term => term.trim()).filter(Boolean)
  if (!registry || !words.length) return
  const pattern = new RegExp(words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'giu')
  const ranges: Range[] = []
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode() as Text | null; node && ranges.length < 50; node = walker.nextNode() as Text | null) {
    for (const match of node.data.matchAll(pattern)) {
      const range = document.createRange()
      range.setStart(node, match.index!)
      range.setEnd(node, match.index! + match[0].length)
      ranges.push(range)
    }
  }
  if (!ranges.length) return
  registry.set(FLASH, makeHighlight(ranges))
  window.setTimeout(() => registry.delete(FLASH), 1400)
}

interface Mark { quote: string; row: Element; label: string; title: string; key: string }

/** Highlights and labels for queued and sent replies; handles the jumps. */
export function useReplyMarks(contentRef: React.RefObject<HTMLElement>, chatKey: string | undefined, messages: CodingMessage[]): void {
  const t = useT()
  const cards = useReplyCards(chatKey)
  const jumpRequest = useReplyCardsStore((state) => state.jumpRequest)
  const handled = useRef(0)
  // Labels stay in place across renders: rebuilding them on every render would
  // swap the element out between a click's press and release, losing the click.
  const chipsRef = useRef(new Map<string, HTMLButtonElement>())

  useEffect(() => () => {
    for (const chip of chipsRef.current.values()) chip.remove()
    chipsRef.current.clear()
    highlights()?.delete(HIGHLIGHT)
  }, [])

  useLayoutEffect(() => {
    const root = contentRef.current
    const placed = chipsRef.current
    const clear = () => { for (const chip of placed.values()) chip.remove(); placed.clear(); highlights()?.delete(HIGHLIGHT) }
    if (!root || !chatKey) { clear(); return }
    if (cards.length === 0 && !messages.some((message) => message.type === 'user' && QUOTE_LINE.test(message.text))) { clear(); return }
    const rows = (id: string) => root.querySelector(`[data-message-id="${CSS.escape(id)}"]`)
    const marks: Mark[] = []
    const assistantRows = Array.from(root.querySelectorAll('[data-message-role="assistant"]'))
    cards.forEach((card, index) => {
      if (card.source || !card.quote) return
      // Row ids are local to this session; after a reload find the quote by its text.
      const byId = card.sourceMessageId ? rows(card.sourceMessageId) : null
      const row = byId && findPassage(byId, card.quote) ? byId : [...assistantRows].reverse().find((candidate) => findPassage(candidate, card.quote))
      if (row) marks.push({ quote: card.quote, row, label: t('chat:replies.chip', { n: index + 1 }), title: t('chat:replies.chipPending', { n: index + 1 }), key: `card:${card.id}` })
    })
    // Sent replies: a quote in a user message answers the nearest earlier Pi
    // reply that contains it.
    for (const message of messages) {
      if (message.type !== 'user' || !QUOTE_LINE.test(message.text)) continue
      const segments = splitQuoteBlocks(parsePromptedText(message.text).typed)
      const userRow = rows(message.id)
      if (!userRow) continue
      for (const segment of segments) {
        if (segment.kind !== 'quote') continue
        const quote = quoteParts(segment.text).body
        const row = assistantRows.filter((candidate) => candidate.compareDocumentPosition(userRow) & Node.DOCUMENT_POSITION_FOLLOWING)
          .reverse().find((candidate) => findPassage(candidate, quote))
        if (row) marks.push({ quote, row, label: t('chat:replies.chip', { n: segment.index }), title: t('chat:replies.chipSent'), key: `sent:${message.id}:${segment.index}` })
      }
    }
    const ranges: Range[] = []
    const keep = new Set<string>()
    for (const mark of marks) {
      const range = findPassage(mark.row, mark.quote)
      if (!range) continue
      ranges.push(range)
      const block = blockOf(range.endContainer, mark.row)
      let chip = placed.get(mark.key)
      if (!chip || chip.parentElement !== block) {
        chip?.remove()
        chip = document.createElement('button')
        chip.type = 'button'
        chip.setAttribute(CHIP_ATTR, mark.key)
        chip.className = 'cate-reply-chip'
        block.appendChild(chip)
        placed.set(mark.key, chip)
      }
      const text = `${mark.label} ↓`
      if (chip.textContent !== text) chip.textContent = text
      chip.title = mark.title
      keep.add(mark.key)
    }
    for (const [key, chip] of placed) if (!keep.has(key)) { chip.remove(); placed.delete(key) }
    const registry = highlights()
    if (registry) {
      if (ranges.length > 0) registry.set(HIGHLIGHT, makeHighlight(ranges))
      else registry.delete(HIGHLIGHT)
    }
  })

  // Label clicks and sent-quote jumps, by delegation.
  useEffect(() => {
    const root = contentRef.current
    if (!root || !chatKey) return
    const onClick = (event: MouseEvent) => {
      const chip = (event.target as Element | null)?.closest?.(`[${CHIP_ATTR}]`)
      if (!chip) return
      event.preventDefault()
      const key = chip.getAttribute(CHIP_ATTR) ?? ''
      if (key.startsWith('card:')) { useReplyCardsStore.getState().requestFocus(chatKey, key.slice(5)); return }
      // sent:<message id>:<n> — go to that numbered quote in the sent message.
      const rest = key.slice(5)
      const cut = rest.lastIndexOf(':')
      const row = root.querySelector(`[data-message-id="${CSS.escape(rest.slice(0, cut))}"]`)
      const target = row?.querySelector(`[data-reply-quote="${CSS.escape(rest.slice(cut + 1))}"]`) ?? row
      if (target) highlightChatRow(target as HTMLElement)
    }
    const onQuoteJump = (event: Event) => {
      const { text, messageId } = (event as CustomEvent<{ text: string; messageId?: string }>).detail
      const userRow = messageId ? root.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`) : null
      const candidates = Array.from(root.querySelectorAll('[data-message-role="assistant"]'))
        .filter((row) => !userRow || row.compareDocumentPosition(userRow) & Node.DOCUMENT_POSITION_FOLLOWING).reverse()
      for (const row of candidates) {
        const range = findPassage(row, text)
        if (range) { flash(range); return }
      }
    }
    root.addEventListener('click', onClick)
    root.addEventListener(QUOTE_JUMP_EVENT, onQuoteJump)
    return () => { root.removeEventListener('click', onClick); root.removeEventListener(QUOTE_JUMP_EVENT, onQuoteJump) }
  }, [chatKey, contentRef])

  // A card's ↑.
  useEffect(() => {
    const root = contentRef.current
    if (!root || !chatKey || !jumpRequest || jumpRequest.chatKey !== chatKey || jumpRequest.n === handled.current) return
    handled.current = jumpRequest.n
    const card = cards.find((candidate) => candidate.id === jumpRequest.cardId)
    if (!card) return
    const byId = card.sourceMessageId ? root.querySelector(`[data-message-id="${CSS.escape(card.sourceMessageId)}"]`) : null
    const candidates = [byId, ...Array.from(root.querySelectorAll('[data-message-role="assistant"]')).reverse()].filter((row): row is Element => !!row)
    for (const row of candidates) {
      const range = findPassage(row, card.quote)
      if (range) { flash(range); return }
    }
    if (byId) highlightChatRow(byId as HTMLElement)
  }, [cards, chatKey, contentRef, jumpRequest])
}

export { SelectionPopup as ReplySelectionToolbar } from './selection/SelectionPopup'
