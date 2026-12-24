import type { TextItem } from 'pdfjs-dist/types/src/display/api'

// `spaced`: pdf.js reported a word space after this run.
type Run = { text: string; x: number; y: number; width: number; height: number; spaced?: boolean }
type Layout = { runs: Run[][]; columns: boolean }

// Segment before joining baselines: a narrow gutter is still a gutter. Joining
// first loses the distinction between a word space and a neighbouring column.
function layout(runs: Run[], depth = 0): Layout {
  if (runs.length < 2 || depth > 32) return { runs: [runs], columns: false }
  function gaps(axis: 'x' | 'y'): { at: number; size: number }[] {
    const size = axis === 'x' ? 'width' : 'height'
    const sorted = [...runs].sort((a, b) => a[axis] - b[axis])
    let end = sorted[0][axis] + sorted[0][size]
    const found = []
    for (const run of sorted.slice(1)) {
      if (run[axis] > end) found.push({ at: (end + run[axis]) / 2, size: run[axis] - end })
      end = Math.max(end, run[axis] + run[size])
    }
    return found.sort((a, b) => b.size - a.size)
  }
  const height = [...runs].map(r => r.height).sort((a, b) => a - b)[Math.floor(runs.length / 2)]
  // Require substantial wrapped prose beside a gutter. Short table cells and
  // indentation must not turn a table/list into a pair of prose columns.
  // GAP-040: prose is judged by its long lines, not the average line. Figure
  // labels above a column and the short last lines of references are not prose,
  // but the column that holds them still is.
  // Lengths are in characters: a mathematical letter is two UTF-16 units, and a
  // table of formulae is not prose.
  const prose = (rs: Run[]) => {
    const baselines = new Map<number, number>()
    for (const r of rs) {
      const key = Math.round(r.y / Math.max(1, height / 2))
      baselines.set(key, (baselines.get(key) ?? 0) + [...r.text].length)
    }
    const lengths = [...baselines.values()]
    const long = lengths.filter(length => length >= 30)
    return long.length >= 3 && long.reduce((n, length) => n + length, 0) * 2 >= lengths.reduce((n, length) => n + length, 0)
  }
  // GAP-040: a pull quote or figure beside one prose column is a column too.
  // Cells of a table or list share their row's baseline; a block set on its own
  // leading does not.
  const apart = (rs: Run[], from: Run[]) => {
    const own = [...new Set(rs.map(r => r.y))]
    return own.length >= 3 && own.filter(y => from.some(r => Math.abs(r.y - y) <= height * 0.1)).length * 2 < own.length
  }
  const column = gaps('x').find(g => {
    if (g.size < Math.max(6, height * 0.6)) return false
    const left = runs.filter(r => r.x < g.at)
    const right = runs.filter(r => r.x >= g.at)
    return prose(left) ? prose(right) || apart(right, left) : prose(right) && apart(left, right)
  })
  // Full-width headings and footers must be split off before seeking gutters.
  const band = gaps('y').find(g => g.size >= height * 0.7)
  const cut = column ?? band
  if (!cut) return { runs: [runs], columns: false }
  const axis = column ? 'x' : 'y'
  const before = layout(runs.filter(r => r[axis] < cut.at), depth + 1)
  const after = layout(runs.filter(r => r[axis] >= cut.at), depth + 1)
  return { runs: [...before.runs, ...after.runs], columns: !!column || before.columns || after.columns }
}

function render(runs: Run[]): string[] {
  const lines: Run[][] = []
  for (const run of [...runs].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const line = lines.at(-1)
    if (line && Math.abs(run.y - line[0].y) <= Math.max(run.height, line[0].height) * 0.6) line.push(run)
    else lines.push([run])
  }
  return lines.map(line => {
    let text = ''
    let previous: Run | undefined
    for (const run of line.sort((a, b) => a.x - b.x)) {
      const superscript = previous && /^\d+$/.test(previous.text.trim()) && /^\p{L}{3}/u.test(run.text)
        && (previous.height < run.height * 0.9 || previous.y < run.y - 1)
      // GAP-044: the mirror, a citation marker after a word (`Electrum` `20`, `Shi` `1,2`).
      // Raised is required. Digits on the word's baseline are an identifier (`HTML5`),
      // and small lowered ones a subscript (`CO2`).
      const cited = previous && /^\d+(?:[,\u2013]\d+)*\s*$/.test(run.text) && /\p{L}$/u.test(previous.text)
        && run.y < previous.y - 1
      // GAP-042: a reported space counts before a word only. Before punctuation it
      // is the overhang of an italic letter (`𝑇(𝐴)`), not a word space.
      const spaced = previous?.spaced && /^[\p{L}\p{N}]/u.test(run.text)
      if (previous && (superscript || cited || spaced || run.x - previous.x - previous.width > Math.min(run.height, previous.height) * 0.15)
        && !/\s$/.test(text) && !/^\s/.test(run.text)) text += ' '
      text += run.text
      previous = run
    }
    return text
  })
}

// Compounds set whole within a line (`cross-site`), as lowercase adjacent pairs.
// A line-end hyphen between the same two parts is the author's, not the typesetter's.
// GAP-041: the document's words are gathered too, unhyphenated and so distinct
// from the pairs. A line-end `guid-` is a broken word, not evidence of one.
function compoundPairs(lines: string[], pairs = new Set<string>()): Set<string> {
  for (const line of lines) {
    for (const [word] of line.replace(/\p{L}+-$/u, '').matchAll(/\p{L}+/gu)) pairs.add(word.toLowerCase())
    for (const [compound] of line.matchAll(/\p{L}+(?:-\p{L}+)+/gu)) {
      const parts = compound.toLowerCase().split('-')
      for (let index = 1; index < parts.length; index++) pairs.add(`${parts[index - 1]}-${parts[index]}`)
    }
  }
  return pairs
}

// GAP-038: justified text hyphenates words across line breaks, and `col-` /
// `lection` is unfindable as `collection`. Move the next line's first token up
// and drop the hyphen. Only lines of one block are joined: the line after a
// column or page end is not the continuation. The hyphen is kept when the
// source shows it is a real one: the same compound is set whole elsewhere, it
// is an acronym, or the next token is not lowercase (`Anglo-` / `Saxon`,
// `pre-` / `2020`). GAP-041: an already hyphenated token keeps it when its last
// segment is a word of the document (`state-of-the-` / `art`), unless the
// joined form is one (`low-lev-` / `el`). A last segment that is no word is the
// head of a broken one (`counterexample-guid-` / `ed`). The tail is no evidence:
// broken-off suffixes double as abbreviations (`ed.`).
function dehyphenate(lines: string[], compounds: Set<string>): { lines: string[]; joined: boolean } {
  const out = [...lines]
  let joined = false
  for (let index = 0; index + 1 < out.length; index++) {
    const head = /(\p{L}+)-$/u.exec(out[index])
    const tail = /^(\p{Ll}+)(\S*)[^\S\n]*(.*)$/su.exec(out[index + 1])
    if (!head || !tail) continue
    const first = head[1]
    const keep = (out[index].slice(0, -first.length - 1).endsWith('-')
      && compounds.has(first.toLowerCase()) && !compounds.has(first.toLowerCase() + tail[1]))
      || (first.length > 1 && first === first.toUpperCase())
      || compounds.has(`${first.toLowerCase()}-${tail[1]}`)
    out[index] = (keep ? out[index] : out[index].slice(0, -1)) + tail[1] + tail[2]
    if (tail[3]) out[index + 1] = tail[3]
    else out.splice(index-- + 1, 1)
    joined = true
  }
  return { lines: out, joined }
}

// Retain officeparser when it preserves the source text, no geometric prose
// columns need recovery and no line break splits a word. Missing content takes
// precedence over inferred structure. `compounds` is the document's whole-set
// compounds; without it the page's own are used. `found` collects this page's.
export function columnText(items: TextItem[], parsedText?: string, compounds?: Set<string>, found = new Set<string>()): string | null {
  const horizontal: Run[] = []
  const rotated: string[] = []
  let last: Run | undefined
  for (const item of items) {
    // GAP-042: tightly set words can sit closer than the geometric word-space
    // threshold. pdf.js still reports the space as its own item; keep it.
    if (!item.str.trim()) {
      if (last && item.str) last.spaced = true
      continue
    }
    last = undefined
    if (Math.abs(item.transform[1]) > 0.01 || Math.abs(item.transform[2]) > 0.01) {
      rotated.push(item.str)
      continue
    }
    last = { text: item.str, x: item.transform[4], y: -item.transform[5], width: item.width, height: item.height }
    horizontal.push(last)
  }
  const result = layout(horizontal)
  const blocks = result.runs.map(render)
  const known = compounds ?? compoundPairs(blocks.flat())
  compoundPairs(blocks.flat(), found)
  const rejoined = blocks.map(lines => dehyphenate(lines, known))
  // The AST can omit reference-list markers or move running text out of the
  // page. Compare normalized letters/digits, allowing harmless whitespace and
  // dehyphenation changes. Recover the page if any source characters were lost.
  const counts = (text: string) => {
    const values = new Map<string, number>()
    for (const char of text.normalize('NFKC')) {
      if (/[\p{L}\p{N}]/u.test(char)) values.set(char, (values.get(char) ?? 0) + 1)
    }
    return values
  }
  const source = counts(items.map(item => item.str).join(''))
  const parsed = counts(parsedText ?? '')
  const missing = parsedText !== undefined && [...source].some(([char, count]) => count > (parsed.get(char) ?? 0))
  return result.columns || missing || rejoined.some(block => block.joined)
    ? [...rejoined.flatMap(block => block.lines), ...rotated].join('\n') : null
}

export async function recoverPdfColumns(bytes: Buffer, parsedPages: Map<number, string>): Promise<Map<number, string>> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true })
  try {
    const document = await task.promise
    const recovered = new Map<number, string>()
    // A compound can be set whole on one page and broken on another, so the
    // compounds are gathered from every page before any page is assembled.
    const pages: TextItem[][] = []
    const compounds = new Set<string>()
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number)
      const content = await page.getTextContent()
      pages.push(content.items.filter((item): item is TextItem => 'str' in item))
      columnText(pages[number - 1], undefined, new Set(), compounds)
      page.cleanup()
    }
    pages.forEach((items, index) => {
      const text = columnText(items, parsedPages.get(index + 1), compounds)
      if (text !== null) recovered.set(index + 1, text)
    })
    return recovered
  } finally {
    await task.destroy()
  }
}
