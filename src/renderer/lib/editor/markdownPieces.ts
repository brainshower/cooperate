// A long Markdown document in pieces that render to the same thing apart as together, so that the preview can show
// the first at once and add the others in short steps. Reading Markdown takes longer than in proportion to its
// length, so the pieces also take less time than the whole.
//
// A piece ends only where every block before it has ended whatever came before: at a heading or, after a blank line,
// at a line in the first column that isn't a list item. Never inside a fenced code block or an HTML block. What a
// piece needs from elsewhere in the document comes with it: the link definitions it uses, and its footnotes' numbers.

/** A shorter document is rendered whole. */
export const WHOLE_MAX = 60_000
const PIECE_MIN = 8_000
const PIECE_MAX = 24_000
/** A paragraph longer than this, of many lines, is shown as plain text: there is nowhere to cut it, and reading it as
 *  Markdown takes very long. One of few lines (a picture inside the document, say) is quick however long. */
export const PLAIN_MIN = 150_000
const PLAIN_LINES = 500

export interface MarkdownPiece {
  /** What to render: the piece's text, after the link definitions and footnote stubs it uses. */
  source: string
  /** Shown as it is, without reading it as Markdown. */
  plain: boolean
  /** The numbers of the footnotes it refers to, by label. Null for the piece that lists them. */
  notes: Record<string, number> | null
}

const ATX_HEADING = /^#{1,6}(?:[ \t]|$)/
/** What isn't a paragraph, starting a block: a table, a quotation, HTML. */
const OTHER_BLOCK = /^[|><]/
/** `> `, `- ` and `1. ` in front of a line's own content. */
const CONTAINERS = /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))+/
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/
const FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/
/** HTML blocks that go on past blank lines, and what ends each (CommonMark §4.6, kinds 1 to 5). */
const HTML_BLOCKS: Array<[start: RegExp, end: RegExp]> = [
  [/^ {0,3}<(?:script|pre|style|textarea)(?:\s|>|$)/i, /<\/(?:script|pre|style|textarea)>/i],
  [/^ {0,3}<!--/, /-->/], [/^ {0,3}<\?/, /\?>/], [/^ {0,3}<!\[CDATA\[/, /\]\]>/], [/^ {0,3}<![A-Za-z]/, />/],
]
const LINK_DEFINITION = /^ {0,3}\[((?!\^)(?:[^[\]\\]|\\.)+)\]:[ \t]*\S/
const NOTE_DEFINITION = /^ {0,3}\[\^([^\]\s]+)\]:/
const NOTE_REFERENCE = /\[\^([^\]\s]+)\](?!:)/g
const LABEL = /\[((?!\^)(?:[^[\]\\]|\\.)+)\]/g

/** As Markdown matches a label to its definition: spacing and case don't count. */
const labelOf = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase()

/** For each line: whether it is in a fenced code or HTML block. */
function closedLines(lines: readonly string[]): boolean[] {
  const inside = new Array<boolean>(lines.length).fill(false)
  let fence: { char: string; length: number; nested: boolean } | null = null
  let html: RegExp | null = null
  let inList = false
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (html) {
      inside[index] = true
      if (html.test(line)) html = null
      continue
    }
    const atMargin = /^\S/.test(line)
    // A block inside a list or a quotation ends with it.
    if (fence?.nested && atMargin && !line.startsWith('>')) fence = null
    const container = CONTAINERS.exec(line)?.[0] ?? ''
    const marks = FENCE.exec(line.slice(container.length))
    if (fence) {
      inside[index] = true
      if (marks && marks[1][0] === fence.char && marks[1].length >= fence.length && !marks[2].trim()) fence = null
      continue
    }
    if (atMargin) inList = LIST_ITEM.test(line) || (inList && lines[index - 1]?.trim() !== '' && !ATX_HEADING.test(line))
    const indent = /^[ \t]*/.exec(line)![0].replace(/\t/g, '    ').length
    if (marks && (inList || container || indent <= 3) && !(marks[1][0] === '`' && marks[2].includes('`'))) {
      fence = { char: marks[1][0], length: marks[1].length, nested: !!container || (inList && indent > 0) }
      inside[index] = true
      continue
    }
    const block = HTML_BLOCKS.find(([start]) => start.test(line))
    if (block) {
      inside[index] = true
      if (!block[1].test(line.replace(block[0], ''))) html = block[1]
    }
  }
  return inside
}

/** A cheap, stable hash: where pieces end follows from what the text says there, so an edit moves few of them. */
function hash(text: string): number {
  let value = 0
  for (let index = 0; index < text.length; index++) value = (Math.imul(value, 31) + text.charCodeAt(index)) | 0
  return value >>> 0
}

/** The document in pieces, or null for one to render whole. */
export function splitMarkdown(text: string): MarkdownPiece[] | null {
  if (text.length < WHOLE_MAX) return null
  const lines = text.split('\n').map(line => line.endsWith('\r') ? line.slice(0, -1) : line)
  const closed = closedLines(lines)

  // How long the stretch without a blank line is from each line on, and of how many lines. Code is quick, however long.
  const stretch = new Array<number>(lines.length).fill(0)
  const stretchLines = new Array<number>(lines.length).fill(0)
  for (let index = lines.length - 1; index >= 0; index--) {
    if (!lines[index].trim() || closed[index] || ATX_HEADING.test(lines[index])) continue
    stretch[index] = lines[index].length + 1 + (stretch[index + 1] ?? 0)
    stretchLines[index] = 1 + (stretchLines[index + 1] ?? 0)
  }

  const texts: Array<{ from: number; to: number; plain: boolean }> = []
  let from = 0, length = 0, plain = false
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const first = index === 0 || !lines[index - 1].trim() || ATX_HEADING.test(lines[index - 1])
    const atMargin = /^\S/.test(line) && !LIST_ITEM.test(line)
    const long = first && atMargin && !OTHER_BLOCK.test(line) && stretch[index] >= PLAIN_MIN && stretchLines[index] >= PLAIN_LINES
    if (index > from && !closed[index] && atMargin && (first || ATX_HEADING.test(line))) {
      if (plain || long || length >= PIECE_MAX || (length >= PIECE_MIN && hash(line) % 8 === 0)) {
        texts.push({ from, to: index, plain })
        from = index; length = 0; plain = false
      }
    }
    if (long) plain = true
    length += line.length + 1
  }
  texts.push({ from, to: lines.length, plain })

  const links = new Map<string, string>()
  const notes = new Map<string, string>()
  for (let index = 0; index < lines.length; index++) {
    if (closed[index]) continue
    const link = LINK_DEFINITION.exec(lines[index])
    if (link && !links.has(labelOf(link[1]))) links.set(labelOf(link[1]), lines[index])
    const note = NOTE_DEFINITION.exec(lines[index])
    if (!note) continue
    let end = index + 1
    while (end < lines.length && !NOTE_DEFINITION.test(lines[end]) && !ATX_HEADING.test(lines[end])
      && (lines[end - 1].trim() ? true : !lines[end].trim() || /^(?: {4}|\t)/.test(lines[end]))) end++
    if (!notes.has(labelOf(note[1]))) notes.set(labelOf(note[1]), lines.slice(index, end).join('\n').trimEnd())
    index = end - 1
  }

  const numbers = new Map<string, number>()
  if (notes.size) {
    for (let index = 0; index < lines.length; index++) {
      if (closed[index]) continue
      for (const match of lines[index].replace(/(`+).*?\1/g, '').matchAll(NOTE_REFERENCE)) {
        const label = labelOf(match[1])
        if (notes.has(label) && !numbers.has(label)) numbers.set(label, numbers.size + 1)
      }
    }
  }

  const pieces = texts.map(({ from: start, to, plain: asIs }): MarkdownPiece => {
    const own = lines.slice(start, to).join('\n')
    if (asIs) return { source: own, plain: true, notes: {} }
    const used: string[] = []
    const seen = new Set<string>()
    const usedNotes: Record<string, number> = {}
    if (links.size) {
      for (const match of own.matchAll(LABEL)) {
        const label = labelOf(match[1])
        const definition = links.get(label)
        if (definition !== undefined && !seen.has(label)) { seen.add(label); used.push(definition) }
      }
    }
    if (numbers.size) {
      for (const match of own.matchAll(NOTE_REFERENCE)) {
        const label = labelOf(match[1])
        const number = numbers.get(label)
        if (number === undefined || label in usedNotes) continue
        usedNotes[label] = number
        // Enough for the reference to be one; what it says is listed at the end of the document.
        used.push(`[^${match[1]}]: ${number}`)
      }
    }
    // An indented first line would go on with the footnote in front of it.
    if (Object.keys(usedNotes).length && /^\s/.test(own)) used.push('[end of the stubs]: #')
    return { source: used.length ? `${used.join('\n\n')}\n\n${own}` : own, plain: false, notes: usedNotes }
  })
  if (numbers.size) {
    const order = [...numbers.keys()]
    const bodies = order.map(label => notes.get(label)!)
    const linksUsed = [...links].filter(([label]) => bodies.some(body => [...body.matchAll(LABEL)].some(match => labelOf(match[1]) === label))).map(([, definition]) => definition)
    pieces.push({ source: [order.map(label => `[^${label}]`).join(' '), ...linksUsed, ...bodies].join('\n\n'), plain: false, notes: null })
  }
  return pieces
}

/** Keys for the new pieces that keep an unchanged piece's, and give a changed one the key of the piece it replaces:
 *  what is on screen then stays the same element, with the selection in it. */
export function pieceKeys(before: ReadonlyArray<{ key: number; source: string }>, sources: readonly string[], nextKey: () => number): number[] {
  let start = 0, end = 0
  while (start < before.length && start < sources.length && before[start].source === sources[start]) start++
  while (end < before.length - start && end < sources.length - start && before[before.length - 1 - end].source === sources[sources.length - 1 - end]) end++
  const replaced = before.slice(start, before.length - end)
  return sources.map((_, index) => index < start ? before[index].key
    : index >= sources.length - end ? before[before.length - (sources.length - index)].key
      : replaced[index - start]?.key ?? nextKey())
}
