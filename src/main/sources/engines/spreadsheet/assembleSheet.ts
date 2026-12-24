import { englishT } from '../../../../shared/i18n'
import { colNum } from './references'
import { decodeXml } from './xmlText'

/** The rows a write changes: rows it rewrites whole (an added row, the rows a removal moves up, a
 *  Total Row moved down), and rows where it sets only some cells, by column number. Every other
 *  row is the producer's own text. When a write moves rows, the engine first gives every cell of a
 *  shared formula its own (spreadsheetConnector.ts), so those cells are the library's too. `from`
 *  says which original cell a moved one holds (keepResults.ts): its content is the file's own. */
export type TouchedRows = { whole: Set<number>; cells: Map<number, Set<number>>; sharedFormulasUnshared?: boolean; from?: ReadonlyMap<string, string | null> }

const sheetDataPattern = /<sheetData\b[^>]*?(?:\/>|>[\s\S]*?<\/sheetData>)/
const rowPattern = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g
const cellPattern = /<c\b([^>]*?)(?:\/>|>[\s\S]*?<\/c>)/g
const rowNumber = (attrs: string) => Number(/\br="(\d+)"/.exec(attrs)?.[1] ?? NaN)
const cellColumn = (attrs: string) => { const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1]; return ref ? colNum(ref) : NaN }
// A cell with nothing in it and no look of its own: the library writes one for every cell it was
// asked about, even when the file had none there.
const bare = (cell: string) => /^<c\s+r="[A-Z]+\d+"\s*\/>$/.test(cell)
type Row = { xml: string; attrs: string; cells: string[] }
function rowsOf(sheetData: string) {
  const rows = new Map<number, Row>()
  for (const m of sheetData.matchAll(rowPattern)) {
    rows.set(rowNumber(m[1]), { xml: m[0], attrs: m[1], cells: [...(m[2] ?? '').matchAll(cellPattern)].map(c => c[0]) })
  }
  return rows
}
// A moved cell's content, in the file's own text: where it is and its look are the library's. A
// formula is the library's too, as its text may have moved with it.
const wholeCell = /<c\b([^>]*?)(?:\/>|>([\s\S]*)<\/c>)/
const refOf = (cell: string) => /\br="([A-Z]+\d+)"/.exec(wholeCell.exec(cell)![1])?.[1]
const kindIn = /\s+t="[^"]*"/
function movedCell(out: string, original: string | undefined) {
  if (original === undefined || /<f\b/.test(original + out)) return out
  const now = wholeCell.exec(out)!, was = wholeCell.exec(original)!
  const kind = kindIn.exec(was[1])?.[0] ?? ''
  const attrs = kindIn.test(now[1]) ? now[1].replace(kindIn, () => kind) : now[1] + kind
  return `<c${attrs}` + (was[2] ? `>${was[2]}</c>` : '/>')
}
const spansCover = (attrs: string, columns: Set<number>) => {
  const spans = /\bspans="(\d+):(\d+)"/.exec(attrs)
  return !spans || [...columns].every(c => c >= Number(spans[1]) && c <= Number(spans[2]))
}

// The rows of the list as written: a row the write didn't touch is the producer's text, byte for
// byte, so its numbers, empty texts and attribute order stay as they were; a row where the write
// set some cells keeps its own text except those cells; a row the write rewrote whole is the
// library's, without the empty cells it adds. A row the file didn't have and the write didn't
// touch is left out: the library writes one for every row looked at, each cell in its column's
// look, and anything else on it would be a change the write never meant (its check says so).
function writtenRows(source: string, output: string, headerRow: number, touched: TouchedRows) {
  const was = rowsOf(source), now = rowsOf(output)
  const originals = new Map<string, string>()
  for (const { cells } of was.values()) for (const cell of cells) {
    const ref = refOf(cell)
    if (ref) originals.set(ref, cell)
  }
  // A cell the write gave new content, or emptied, holds no original one; one it left has its own.
  const contentOf = (cell: string) => {
    const ref = refOf(cell)
    const from = ref && touched.from!.has(ref) ? touched.from!.get(ref) : ref
    return from ? movedCell(cell, originals.get(from)) : cell
  }
  const numbers = [...new Set([...was.keys(), ...now.keys()])].filter(n => !Number.isNaN(n)).sort((a, b) => a - b)
  return numbers.map(n => {
    const old = was.get(n), out = now.get(n)
    if (n > headerRow && touched.whole.has(n)) {
      // An emptied cell with no look of its own is no cell at all.
      if (!out) return ''
      const body = out.cells.map(cell => touched.from ? contentOf(cell) : cell).filter(cell => !bare(cell)).join('')
      return body ? `<row${out.attrs}>${body}</row>` : old ? `<row${out.attrs}/>` : ''
    }
    // A cell of a shared formula the engine made ordinary comes from the library too; the
    // row's other cells stay its own.
    const shared = touched.sharedFormulasUnshared ? (old?.cells ?? []).filter(cell => /<f\b[^>]*\bt="shared"/.test(cell)).map(cellColumn) : []
    const set = n > headerRow && (touched.cells.has(n) || shared.length) ? new Set([...(touched.cells.get(n) ?? []), ...shared]) : undefined
    if (!set || !out) return old?.xml ?? ''
    // Only the set cells come from the library, in column order among the row's own cells.
    const cells = new Map<number, string>()
    for (const cell of old?.cells ?? []) cells.set(cellColumn(cell), cell)
    for (const cell of out.cells) {
      const c = cellColumn(cell)
      if (set.has(c)) { if (bare(cell) && !cells.has(c)) continue; cells.set(c, cell) }
    }
    const attrs = old && spansCover(old.attrs, set) ? old.attrs : out.attrs
    const body = [...cells].sort(([a], [b]) => a - b).map(([, cell]) => cell).join('')
    return body ? `<row${attrs}>${body}</row>` : `<row${attrs}/>`
  }).join('')
}

// Keep producer-specific worksheet settings and the untouched rows verbatim. Without `touched`,
// only the header rows are kept and every row below comes from the library.
export function assembleSheet(original: string, output: string, headerRow: number, touched?: TouchedRows): string {
  const sheetData = sheetDataPattern
  const row = /<row\b([^>]*?)(?:\/>|>[\s\S]*?<\/row>)/g
  const oldRows = new Map<string, string>()
  const sourceCells = original.match(sheetData)?.[0]
  const cells = output.match(sheetData)?.[0]
  if (!sourceCells || !cells) throw new Error(englishT('officeFiles:spreadsheet.contract.sheetDataMissing'))
  for (const match of sourceCells.matchAll(row)) {
    const number = /\br="(\d+)"/.exec(match[1])?.[1]
    if (number && Number(number) <= headerRow) oldRows.set(number, match[0])
  }
  const updated = touched
    ? `${/^<sheetData\b[^>]*?(?=\/?>)/.exec(sourceCells)![0]}>${writtenRows(sourceCells, cells, headerRow, touched)}</sheetData>`
    : cells.replace(row, (whole, attrs: string) => {
      const number = /\br="(\d+)"/.exec(attrs)?.[1]
      return (number && oldRows.get(number)) || whole
    })
  let xml = original.replace(sheetData, () => updated)
  const dimension = /<dimension\b[^>]*\/>/
  const newDimension = output.match(dimension)?.[0]
  // An omitted dimension lets readers derive the used range from the new cells.
  // Retaining a stale dimension would hide newly appended rows from those readers.
  xml = xml.replace(dimension, () => newDimension ?? '')
  const links = /<hyperlinks\b[^>]*?(?:\/>|>[\s\S]*?<\/hyperlinks>)/
  const newLinks = output.match(links)?.[0] ?? ''
  if (links.test(xml)) return xml.replace(links, () => newLinks)
  // Insert at the worksheet schema's hyperlink position, before printing and drawing settings.
  return newLinks ? xml.replace(/<(?:printOptions|pageMargins|pageSetup|headerFooter|rowBreaks|colBreaks|customProperties|cellWatches|ignoredErrors|smartTags|drawing|legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b|<\/worksheet>/, tag => newLinks + tag) : xml
}

const stringItems = (sst: string) => [...sst.matchAll(/<si\b[^>]*?(?:\/>|>[\s\S]*?<\/si>)/g)].map(m => m[0])
const shownText = (item: string) => decodeXml([...item.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)].filter(m => !/<rPh\b/.test(item.slice(0, m.index))).map(m => m[1] ?? '').join(''))
// The library writes each string as text it read: characters for numeric references, and nothing
// for text of whitespace alone. The file's own string is the same string.
const sameString = (file: string, library: string) => file === library || (library === '' && !/\S/.test(file))

/** The workbook's string table as written: the file's own, byte for byte, when the library kept
 *  every string at its place and added none; with the new strings appended when it added some.
 *  Null when the library renumbered the strings: then the rows can't keep their own text, which
 *  points at strings by number. */
export function keptStrings(original: string | null, output: string): string | null {
  if (original === null) return output
  const was = stringItems(original), now = stringItems(output)
  if (now.length < was.length || was.some((item, i) => !sameString(shownText(item), shownText(now[i])))) return null
  if (now.length === was.length) return original
  const end = original.lastIndexOf('</sst>')
  if (end < 0) return null
  const counts = (tag: string) => tag.replace(/\s+(?:count|uniqueCount)="\d*"/g, '')
  const opening = /<sst\b[^>]*>/.exec(original)
  if (!opening) return null
  const text = original.slice(0, opening.index) + counts(opening[0]) + original.slice(opening.index + opening[0].length, end)
  return text + now.slice(was.length).join('') + original.slice(end)
}
