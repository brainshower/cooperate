import { randomUUID } from 'node:crypto'
import { SectionIndex } from '../search/sectionIndex'
import { buildSections, type DocumentSection, type SectionInput } from '../../runtime/extract/handles'
import { STALE_SECTION, validatePageSearch, type BrowserPageSearchResult, type PageExtraction, type PageSearchTicket } from '../../shared/browserPageSearch'

const IDLE_MS = 15 * 60_000
const MAX_SECTION_CHARS = 4000
const MAX_MARKDOWN_BYTES = 2 * 1024 * 1024

/** Preserve the extracted Markdown exactly; only heading recognition ignores fences. */
export function splitPageSections(markdown: string): DocumentSection[] {
  const lines = markdown.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const headings: { offset: number; name: string }[] = []
  let offset = 0, previousOffset = 0
  let fence: { char: string; length: number } | undefined
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r?\n$/, '')
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined
    } else if (marker) {
      fence = { char: marker[1][0], length: marker[1].length }
    } else {
      const atx = /^ {0,3}#{1,6}(?:\s+|$)(.*)$/.exec(line)
      if (atx) headings.push({ offset, name: atx[1].replace(/\s+#+\s*$/, '').trim() || 'Page' })
      else if (/^ {0,3}(?:=+|-+)\s*$/.test(line) && i > 0 && lines[i - 1].trim() && !/^\s*(?:`{3,}|~{3,}|#)/.test(lines[i - 1])) {
        headings.push({ offset: previousOffset, name: lines[i - 1].trim() })
      }
    }
    previousOffset = offset
    offset += lines[i].length
  }
  if (!headings.length || headings[0].offset > 0) headings.unshift({ offset: 0, name: 'Page' })
  const inputs: SectionInput[] = []
  for (let i = 0; i < headings.length; i++) {
    const chars = Array.from(markdown.slice(headings[i].offset, headings[i + 1]?.offset))
    const parts: string[] = []
    for (let start = 0; start < chars.length;) {
      let end = Math.min(start + MAX_SECTION_CHARS, chars.length)
      if (end < chars.length) {
        for (let j = end - 1; j > start; j--) {
          if (chars[j] === '\n' && chars[j - 1] === '\n') { end = j + 1; break }
        }
      }
      parts.push(chars.slice(start, end).join(''))
      start = end
    }
    const label = Array.from(headings[i].name).slice(0, 120).join('')
    parts.forEach((text, part) => inputs.push({ kind: 'heading', name: label + (parts.length > 1 ? ` (part ${part + 1})` : ''), text }))
  }
  return buildSections(inputs).sections
}

export interface PageSearchContext {
  ownerId: number
  panelId: string
  guestId: number
  generation: number
  url: string
}
interface Entry {
  context: PageSearchContext
  snapshot: string
  lastAccess: number
  title?: string
  index?: SectionIndex
  bytes: number
  empty?: { empty: true; reason: string }
}

/** Per-page section indexes keep BM25 document frequencies independent across panels. */
export class BrowserPageSearchCache {
  private readonly entries = new Map<string, Entry>()
  private readonly now: () => number
  private readonly maxPages: number
  private readonly maxBytes: number
  private readonly timer: ReturnType<typeof setInterval>
  constructor(options: { now?: () => number; maxPages?: number; maxBytes?: number } = {}) {
    this.now = options.now ?? Date.now
    this.maxPages = options.maxPages ?? 32
    this.maxBytes = options.maxBytes ?? 32 * 1024 * 1024
    this.timer = setInterval(() => this.sweep(), 60_000)
    this.timer.unref()
  }
  private key(ownerId: number, panelId: string): string { return `${ownerId}:${panelId}` }
  private remove(key: string): void {
    this.entries.get(key)?.index?.close()
    this.entries.delete(key)
  }
  invalidate(ownerId: number, panelId: string): void { this.remove(this.key(ownerId, panelId)) }
  close(): void {
    clearInterval(this.timer)
    for (const key of this.entries.keys()) this.remove(key)
  }
  private sweep(): void {
    const now = this.now()
    for (const [key, entry] of this.entries) if (now - entry.lastAccess >= IDLE_MS) this.remove(key)
  }
  private current(context: PageSearchContext, snapshot?: string): Entry {
    this.sweep()
    const entry = this.entries.get(this.key(context.ownerId, context.panelId))
    if (!entry || entry.context.guestId !== context.guestId || entry.context.generation !== context.generation || (snapshot !== undefined && snapshot !== entry.snapshot)) throw new Error(STALE_SECTION)
    return entry
  }
  private bound(keep: string): void {
    while (this.entries.size > this.maxPages || [...this.entries.values()].reduce((sum, entry) => sum + entry.bytes, 0) > this.maxBytes) {
      const oldest = [...this.entries].filter(([key]) => key !== keep).sort((a, b) => a[1].lastAccess - b[1].lastAccess)[0]
      if (!oldest) { this.remove(keep); throw new Error('page-too-large') }
      this.remove(oldest[0])
    }
  }
  begin(context: PageSearchContext, refresh = false): PageSearchTicket {
    this.sweep()
    const key = this.key(context.ownerId, context.panelId)
    let entry = this.entries.get(key)
    if (refresh || (entry && (entry.context.guestId !== context.guestId || entry.context.generation !== context.generation))) { this.remove(key); entry = undefined }
    if (!entry) {
      entry = { context: { ...context }, snapshot: randomUUID(), lastAccess: this.now(), bytes: 0 }
      this.entries.set(key, entry)
      this.bound(key)
    }
    return { snapshot: entry.snapshot, cached: !!entry.index || !!entry.empty }
  }
  commit(context: PageSearchContext, snapshot: string, extraction: PageExtraction): void {
    const entry = this.current(context, snapshot)
    if (entry.index || entry.empty) return
    if (extraction.empty) { entry.empty = { empty: true, reason: extraction.reason }; return }
    entry.title = extraction.title
    if (Buffer.byteLength(extraction.markdown, 'utf8') > MAX_MARKDOWN_BYTES) {
      this.invalidate(context.ownerId, context.panelId)
      throw new Error('page-too-large')
    }
    try {
      const index = new SectionIndex(splitPageSections(extraction.markdown).map(section => ({
        key: `${snapshot}:${section.section}`, label: section.label, text: section.text, order: section.startLine,
      })))
      entry.bytes = index.bytes
      entry.index = index
    } catch (error) { this.invalidate(context.ownerId, context.panelId); throw error }
    this.bound(this.key(context.ownerId, context.panelId))
  }
  search(context: PageSearchContext, snapshot: string, query: string, limit = 5): BrowserPageSearchResult {
    validatePageSearch(query, limit)
    const entry = this.current(context, snapshot)
    if (!entry.index && !entry.empty) throw new Error(STALE_SECTION)
    const hits = entry.index ? entry.index.search(query, { limit }) : []
    entry.lastAccess = this.now()
    return { panelId: context.panelId, ...(entry.empty?.reason === 'bot-challenge' ? {} : { url: entry.context.url, title: entry.title }), hits: hits.map(hit => ({ section: hit.key, sectionLabel: hit.label, snippet: hit.snippet.slice(0, 240), score: hit.score })), ...entry.empty }
  }
  read(context: PageSearchContext, section: string): PageExtraction {
    const entry = this.current(context)
    const text = entry.index?.read(section) ?? null
    if (text === null) throw new Error(STALE_SECTION)
    entry.lastAccess = this.now()
    return { empty: false, url: entry.context.url, title: entry.title, markdown: text, chars: text.length, estimatedTokens: Math.ceil(text.length / 4) }
  }
}
