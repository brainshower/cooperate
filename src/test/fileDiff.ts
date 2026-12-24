// What a write did to a file, as a reviewer would read it: the lines (or, in a workbook, the XML
// pieces) that went and came, and nothing else. A test compares the result with a hand-written
// list, so any change the write wasn't meant to make fails it: a neighbouring cell, a line ending,
// a lost byte-order mark, a reordered key.
//
// It reads the bytes itself and never asks an engine: no engine reader, parser or differ is used,
// so a test built on it can't agree with the engine just because both share a mistake.
import JSZip from 'jszip'

/** One run of changed lines: `line` is where it starts in the file before (1-based); `removed`
 *  are the lines that went, `added` the lines that came, each with its own line ending. */
export type Hunk = { line: number; removed: string[]; added: string[] }

/** A file's text with nothing smoothed over: UTF-8 when the bytes are UTF-8 (a byte-order mark
 *  stays as U+FEFF), and Latin-1 otherwise, one character per byte. */
export function exactText(bytes: Buffer | string): string {
  if (typeof bytes === 'string') return bytes
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
  catch { return bytes.toString('latin1') }
}

/** The lines of a text, each with its ending: "\r\n", "\n", a lone "\r", or none at the end. */
export function linesOf(text: string): string[] {
  return text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? []
}

/** The changed runs between two lists of lines, shortest edit first (an LCS diff). */
export function diffLines(before: string[], after: string[]): Hunk[] {
  let head = 0
  while (head < before.length && head < after.length && before[head] === after[head]) head++
  let tail = 0
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++
  const a = before.slice(head, before.length - tail), b = after.slice(head, after.length - tail)
  if (a.length * b.length > 25_000_000) throw new Error('fileDiff: the changed middle is too large to compare line by line')
  // Longest common subsequence of the middle, then walk it into hunks.
  const width = b.length + 1
  const common = new Uint32Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    common[i * width + j] = a[i] === b[j] ? common[(i + 1) * width + j + 1] + 1 : Math.max(common[(i + 1) * width + j], common[i * width + j + 1])
  }
  const hunks: Hunk[] = []
  let open: Hunk | null = null
  const into = (i: number) => (open ??= { line: head + i + 1, removed: [], added: [] })
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { if (open) hunks.push(open); open = null; i++; j++ }
    else if (j < b.length && (i === a.length || common[i * width + j + 1] >= common[(i + 1) * width + j])) into(i).added.push(b[j++])
    else into(i).removed.push(a[i++])
  }
  if (open) hunks.push(open)
  return hunks
}

/** The changed lines between two versions of a text file (CSV, JSON, YAML, Markdown). Both
 *  sides are read the same way: as UTF-8 when both are UTF-8, else both as Latin-1, so bytes that
 *  differ never read as the same text. */
export function fileDiff(before: Buffer | string, after: Buffer | string): Hunk[] {
  const latin = [before, after].some(side => typeof side !== 'string' && !isUtf8Text(side))
  const read = (side: Buffer | string) => typeof side === 'string' ? side : latin ? side.toString('latin1') : exactText(side)
  return diffLines(linesOf(read(before)), linesOf(read(after)))
}
const isUtf8Text = (bytes: Buffer) => { try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return true } catch { return false } }

/** An XML part split for reading only: each piece starts at a "<", so an element's start tag,
 *  its text and its end tag are separate lines. Joining the pieces gives the part back exactly. */
export function xmlPieces(xml: string, { rows = false } = {}): string[] {
  if (!rows) return xml.split(/(?=<)/).filter(piece => piece !== '')
  // A worksheet's rows whole, one piece each, for a change that moves rows.
  return xml.split(/(<row\b[^>]*?(?:\/>|>[\s\S]*?<\/row>))/).flatMap((part, i) => i % 2 ? [part] : xmlPieces(part))
}

/** What changed inside a workbook (or any zip of XML parts). Only the zip container is set
 *  aside: the order of entries, their compression and timestamps, and folder entries, none of
 *  which a spreadsheet app reads as content. Every part's bytes are compared. */
export type PartsDiff = { added: string[]; removed: string[]; changed: Record<string, Hunk[] | XmlHunk[]> }
/** A changed run in an XML part, placed by where it is rather than by piece number: the cell it
 *  starts in or after ("D3"), else the row ("row 10"), else the element ("calcPr"). */
export type XmlHunk = { at: string; removed: string[]; added: string[] }

export function xmlDiff(before: string, after: string, options: { rows?: boolean } = {}): XmlHunk[] {
  const pieces = xmlPieces(before, options)
  return diffLines(pieces, xmlPieces(after, options)).map(hunk => slid(pieces, hunk)).map(({ line, removed, added }) => ({ at: placeOf(pieces, line - 1), removed, added }))
}
// A run that only adds (or only removes) pieces can often sit a few pieces later just as well:
// "</t></si><si><t>New" is "<si><t>New</t></si>" one string on. Move it on until it starts with
// an element of its own, as a person would write it.
const opens = (piece: string) => piece.startsWith('<') && !piece.startsWith('</')
function slid(pieces: string[], hunk: Hunk): Hunk {
  if (hunk.removed.length && hunk.added.length) return hunk
  let at = hunk.line - 1
  let run = hunk.added.length ? [...hunk.added] : [...hunk.removed]
  const next = (i: number) => hunk.added.length ? pieces[i] : pieces[i + run.length]
  while (!opens(run[0]) && next(at) === run[0]) { run = [...run.slice(1), run[0]]; at++ }
  return hunk.added.length ? { line: at + 1, removed: [], added: run } : { line: at + 1, removed: run, added: [] }
}
function placeOf(pieces: string[], index: number) {
  for (let i = Math.min(index, pieces.length - 1); i >= 0; i--) {
    const cell = /^<c\s[^>]*?\br="([A-Z]+\d+)"/.exec(pieces[i])
    if (cell) return cell[1]
    const row = /^<row\s[^>]*?\br="(\d+)"/.exec(pieces[i])
    if (row) return `row ${row[1]}`
    const element = /^<([\w:]+)/.exec(pieces[i])
    if (element && element[1] !== 'v' && element[1] !== 'f' && element[1] !== 't' && element[1] !== 'si') return element[1]
  }
  return 'start'
}

export async function partsDiff(before: Buffer, after: Buffer, options: { rows?: boolean } = {}): Promise<PartsDiff> {
  const [was, now] = await Promise.all([partsOf(before), partsOf(after)])
  const changed: PartsDiff["changed"] = {}
  for (const [name, text] of now) {
    const old = was.get(name)
    if (old === undefined || old === text) continue
    changed[name] = isXml(name) ? xmlDiff(old, text, /worksheets\/[^/]+\.xml$/.test(name) ? options : {}) : diffLines(linesOf(old), linesOf(text))
  }
  return {
    added: [...now.keys()].filter(name => !was.has(name)).sort(),
    removed: [...was.keys()].filter(name => !now.has(name)).sort(),
    changed,
  }
}

const isXml = (name: string) => /\.(xml|rels|vml)$/i.test(name)

/** Each part's exact text (binary parts as Latin-1), by name. */
export async function partsOf(bytes: Buffer): Promise<Map<string, string>> {
  const zip = await JSZip.loadAsync(bytes)
  const parts = new Map<string, string>()
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue
    parts.set(entry.name, exactText(Buffer.from(await entry.async('uint8array'))))
  }
  return parts
}
