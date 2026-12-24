// A spreadsheet connector driven entirely by a contract (§3.4): which sheet, which row holds the
// headers, which column is which field, the rules, and the field that identifies a row.
// Columns are found by the header text Excel shows, so a column the user moves still works, and a
// header that is a number or a date (2026, Jan-2026) is matched as it's shown.
//
// A list is more than the contract's columns. Its span is every column that belongs to it: an
// Excel table's columns, the columns the contract names, or else the run of headed columns
// around the contract's. Columns in the span the contract doesn't name, such as a "Left" column
// of formulas or the user's own notes, move with their row and are carried down to a new row,
// as Excel does in a table. Nothing outside the span is touched.
//
// Where the list ends: at an Excel table's end (never its Total Row), at a row with no identifier
// that holds a formula when nothing but blank rows and other totals follow it (a total under the
// data), and with "end": "blank-row" at the first blank row. Fully empty rows in the middle are
// never records. A row holding data after the end is never dropped silently: it's reported as a
// row with a problem, and its identifier counts as taken.
//
// Writes follow the safe-write steps (§3.6) and POC 1's rules for xlsx-populate:
//   1. read the file once, and work only from those bytes (file-safety.mjs);
//   2. check the plan: every step, field and value, before anything is written;
//   3. change a copy: dates go in as day numbers in the workbook's own date system; a new row
//      copies the look of the row above and carries its formulas down; a removed row's rows below
//      move up with everything that belongs to them (notes, links, hidden state, row height,
//      per-cell dropdowns and colour rules), or the removal is refused when something can't move;
//   4. take only the parts the write needs to change from the library's output: every other part
//      of the file is the original, byte for byte; in the sheet, so is every row the write doesn't
//      touch, and in a row it sets, every cell it doesn't set (assembleSheet.ts);
//   5. put back formula results and flag Excel to recalculate (keep-results.mjs);
//   6. check the copy: every cell of the list is what the plan says it should be, nothing else in
//      the file changed, part by part, and every row still passes the contract;
//   7. let CoOperate verify the copy's records, then (commit) swap it in, if the file is still
//      what was read.
import { isDeepStrictEqual } from 'node:util'
import XlsxPopulate, { type Cell, type CellValue, type Sheet } from 'xlsx-populate'
import JSZip from 'jszip'
import { writeFileSync, existsSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { inspect, diff, moveFormula, changedParts, sheetRest } from './inspect'
import { isRealDate, dateSystem, formatNumber, isDateFormat } from './numberFormat'
import { refsIn, colLetter, colNum, parseRef, refText, type CellRange } from './references'
import { attr, cellText, decodeXml, textOfCell } from './xmlText'
import { mapRow, mapCellRow, fitText, fitRules, fitNotes, type RowMove } from './rowMoves'
import { bookOf, relsIn, sameStyleDefinitions, tablesOf, requiredXml, textOf, keptRelationships } from './workbookParts'
import { allowedChoice } from '../../../../shared/choices'
import { discoverColumns } from '../discovery'
import { latestSheet, lookAlikeGroups } from './lookAlike'
import { assembleSheet, keptStrings, type TouchedRows } from './assembleSheet'
import { keepResults } from './keepResults'
import { SourceError, readOnce, canWrite, discardSourceCopy, tempBeside, swapper, target, placeNew, type BeforeSourceSwap } from '../../safeWrite'
import type { SourceMessage } from '../../fileSafety'
import { keepParsed, parsedSourceAsync, plainError, fromPlainError } from '../../parsedSources'
import { formulaCellsOf, formulaKey } from './formulaResults'
import { englishT } from '../../../../shared/i18n'

export { SourceError }

type Scalar = string | number | boolean | null
type Value = Scalar | Array<string | number> | undefined
type Fields = Record<string, Value>
type Allowed = Record<string, string[]>
type Columns = Record<string, number>
type Table = Awaited<ReturnType<typeof tablesOf>>[number]
type TableWithRange = Table & { ref: CellRange }
type DateSystem = ReturnType<typeof dateSystem>
type CheckedBook = Awaited<ReturnType<typeof inspect>>
type CheckedCell = CheckedBook['cells'][string]
type Span = { from: number; to: number }
interface Field {
  column: string; type: string; required?: boolean; separator?: string; decimals?: number; allowed?: string[]
  allowedFrom?: { sheet: string; range: string }; link?: string; min?: number; max?: number; whole?: boolean
  format?: string; numberFormat?: string; width?: number
}
export interface SheetContract extends Record<string, unknown> {
  sheet: string; identifier: string; fields: Record<string, Field>; headerRow?: number; end?: string
  table?: string; columns?: string; freezeHeader?: boolean; format?: string
  values?: Record<string, { name?: string; sheet?: string; cell?: string; type?: string }>
}
interface WorkbookRow { id: string | number | null; fields: Fields; row: number }
interface WorkbookProblem { id: Value; row: number; field?: string; problem: string }
type Step = { op: 'add' | 'set'; fields: Fields; row?: number; id?: string | number } | { op: 'remove'; row?: number; id?: string | number }
type Operation =
  | { op: 'add'; row: number; fields: Fields; grow: boolean; D: number; t: number; ids: Value[]; byRow?: never }
  | { op: 'set'; row: number; fields: Fields; byRow: boolean; ids: Value[] }
  | { op: 'remove'; row: number; B: number; D: number; t: number; clear: boolean; byRow: boolean; ids: Value[] }
type MovingSpan = { lo: number; hi: number; op: Extract<Operation, { op: 'remove' | 'add' }> }
interface PrepareOptions {
  tamper?(path: string): void | Promise<void>
  verify?(snapshot: Record<string, string>, changed: Value[], detail: { rows: WorkbookRow[] }): void | Promise<void>
}

const MAX_TEXT = 32767
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const lc = (v: unknown) => String(v ?? '').trim().toLowerCase()
const isBlank = (v: unknown) => v == null || String(v).trim() === ''
// Characters XML can't hold, so neither can a workbook. Tab, line feed and carriage return can.
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

// ---- Dates ------------------------------------------------------------------------------------
// A day as an Excel day number, in the workbook's date system. The 1900 system counts from
// 1900-01-01 = 1 and has a 29 February 1900 that never was (day 60), so days before 1 March 1900
// are off by one in Excel itself: they are never written. The 1904 system counts from
// 1904-01-01 = 0.
// A cell's value as plain data: rich text as its text, an error as its text (#DIV/0!).
const plainValue = (v: CellValue): Scalar | undefined => {
  if (typeof v === 'string') return textOfCell(v)
  if (v instanceof XlsxPopulate.RichText) return textOfCell(v.text())
  if (v instanceof XlsxPopulate.FormulaError) return v.error()
  // xlsx-populate exposes inline rich text as XML nodes. Preserve the actual text
  // runs, including literal quotes and digits, and ignore pronunciation annotations.
  if (Array.isArray(v)) return textOfCell(v.flatMap(run =>
    typeof run === 'object' && run.name === 'r' ? run.children : [],
  ).flatMap(node =>
    typeof node === 'object' && node.name === 't' ? node.children : [],
  ).join(''))
  return v
}
const shownText = (cell: Cell, sys: DateSystem) => {
  const v = plainValue(cell.value())
  if (v == null) return ''
  if (typeof v === 'number') return formatNumber(v, cell.style('numberFormat'), sys)
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  return String(v)
}

// Every connector open on each file. A write through one moves the others' last read on too,
// when they were up to date, so two sources on one workbook don't take each other's writes for
// outside edits. A change from anywhere else still counts.
// A cell as the file has it, for every row the library writes. xlsx-populate reads a text that
// holds only digits (a barcode) as a number, and would write it back as one; it reads an error or
// a date value but can't write either back. So digit text is made text again, and an error or a
// date value is kept as the file writes it, its kind and its <v> carried through as XML the
// library keeps unread, until the cell is given something else.
const KEPT_KIND: Record<string, string> = { error: 'e', date: 'd' }
const keptValue = (cell: Cell) => cell._remainingAttributes?.t !== undefined
function keepAsWritten(sheet: Sheet, ref: string, { kind, value }: { kind?: string | null; value: string | null }) {
  if (!kind || kind === 'number' || kind === 'bool') return
  const cell = sheet.cell(ref)
  if (kind === 'text') {
    if (typeof cell._value === 'number') cell._value = String(cell._value)
    // Rich text written in the cell itself, which the library reads and can't write.
    if (!Array.isArray(cell._value)) return
    keepXml(cell, 'inlineStr', { name: 'is', attributes: {}, children: cell._value })
    return
  }
  keepXml(cell, KEPT_KIND[kind] ?? kind.replace(/^t=/, ''), { name: 'v', attributes: {}, children: [value!] })
}
function keepXml(cell: Cell, t: string, held: NonNullable<Cell['_remainingChildren']>[number]) {
  delete cell._value
  cell._remainingAttributes = { ...cell._remainingAttributes, t }
  cell._remainingChildren = [held, ...(cell._remainingChildren ?? [])]
}
function dropKept(cell: Cell) {
  if (!keptValue(cell)) return
  delete cell._remainingAttributes!.t
  cell._remainingChildren = cell._remainingChildren!.filter(x => typeof x !== 'object' || (x.name !== 'v' && x.name !== 'is'))
}
const holds = (cell: Cell) => (cell.value() ?? '') !== '' || Boolean(cell.formula()) || keptValue(cell)
// Everything a cell is, from one cell to another: what it holds, its formula with its kind and
// settings, its look, and what the library keeps unread. The cell it came from is always given
// another's content or emptied next, so nothing is held twice.
const CELL_PARTS = ['_value', '_formulaType', '_formula', '_formulaRef', '_sharedFormulaId', '_remainingAttributes', '_remainingFormulaAttributes', '_remainingChildren', '_styleId', '_style'] as const
function carryCell(a: Cell, b: Cell) {
  for (const k of CELL_PARTS) {
    const v = a[k]
    Object.assign(b, { [k]: v instanceof XlsxPopulate.RichText ? v.copy(b) : v })
  }
}
const forgetCell = (cell: Cell) => { delete cell._remainingAttributes; delete cell._remainingFormulaAttributes; delete cell._remainingChildren }

const onFile = new Map<string, Set<{ follow(was: string, now: string): void }>>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertSheetContract(contract: Record<string, unknown>): asserts contract is SheetContract {
  if (typeof contract.sheet !== 'string' || typeof contract.identifier !== 'string' || !isRecord(contract.fields))
    throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.needsSheet' })
  for (const [name, field] of Object.entries(contract.fields)) {
    if (!isRecord(field) || typeof field.column !== 'string' || typeof field.type !== 'string')
      throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.fieldNeedsColumn', params: { name } })
  }
}

export function spreadsheetConnector(path: string, definition: Record<string, unknown>) {
  assertSheetContract(definition)
  const contract: SheetContract = definition
  const { sheet: sheetName, identifier, fields } = contract
  const key = resolve(target(path))
  let checkedFingerprint: string | null = null
  let lastRead: string | null = null // the fingerprint at this connector's last read or write
  const self = { follow: (was: string, now: string) => { if (lastRead === was) lastRead = now } }
  if (!onFile.has(key)) onFile.set(key, new Set())
  onFile.get(key)!.add(self)
  const moveOn = (was: string, now: string) => { for (const c of onFile.get(key)!) c.follow(was, now); lastRead = now }

  // Problems a row can have besides the contract's own.
  const DUPLICATE = englishT('officeFiles:spreadsheet.problems.duplicate'), HIDDEN = englishT('officeFiles:spreadsheet.problems.hidden'), REQUIRED = englishT('officeFiles:spreadsheet.problems.required')
  const notRead = (p: WorkbookProblem) => p.field === undefined
  // The workbook, from bytes read once: the sheet, the list's columns and span, its rows.
  async function open(bytes: Buffer) {
    let zip, wb
    try {
      zip = await JSZip.loadAsync(bytes)
      const types = await textOf(zip, '[Content_Types].xml')
      const workbookOverride = [...(types ?? '').matchAll(/<Override\b[^>]*>/g)]
        .find(([tag]) => /^\/xl\/workbook\.(xml|bin)$/i.test(attr(tag, 'PartName') ?? ''))
      const workbookType = workbookOverride && attr(workbookOverride[0], 'ContentType')
      if (workbookType?.includes('sheet.binary.macroEnabled.main')) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.binaryWorkbook', params: { file: basename(path) } })
      if (workbookType?.includes('sheet.macroEnabled.main')) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.macroWorkbook', params: { file: basename(path) } })
      if (workbookType !== 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml')
        throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.notXlsx', params: { file: basename(path) } })
      wb = await XlsxPopulate.fromDataAsync(bytes)
    } catch (error) {
      if (error instanceof SourceError) throw error
      throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.unreadable', params: { file: basename(path) } })
    }
    const sheet = wb.sheet(sheetName)
    if (!sheet) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.sheetMissing', params: { sheet: sheetName } })
    if (!Object.hasOwn(fields, identifier)) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.identifierNotField', params: { identifier } })
    const book = await bookOf(zip)
    const sys = dateSystem(book.date1904)
    const part = book.sheets[sheetName]
    const sheetRels = relsIn(await textOf(zip, part.rels), part.path)
    const tables = await tablesOf(zip, sheetRels)
    const width = sheet.usedRange()?.endCell().columnNumber() ?? 0
    // Which columns the list may use: an Excel table's, a range of columns, or the whole row.
    let headerRow = contract.headerRow ?? 1
    let scope: Span | null = null
    let table: TableWithRange | null = null
    const ranged = tables.filter((t): t is TableWithRange => t.ref !== null)
    if (contract.table) {
      table = ranged.find(t => t.name === contract.table || t.displayName === contract.table) ?? null
      if (!table) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.tableMissing', params: { table: contract.table, sheet: sheetName } })
      if (table.headerRows === 0) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.tableNoHeader', params: { table: contract.table } })
      headerRow = table.ref.r1; scope = { from: table.ref.c1, to: table.ref.c2 }
    } else if (contract.columns) {
      const [a, b] = contract.columns.split(':'); scope = { from: colNum(a), to: colNum(b ?? a) }
    }
    const h = headerRow
    const headed = (c: number) => shownText(sheet.row(h).cell(c), sys).trim()
    const at: Record<string, number[]> = Object.create(null)
    for (let c = scope?.from ?? 1; c <= (scope?.to ?? width); c++) { const v = headed(c); if (v) (at[v] ??= []).push(c) }
    const missing = Object.values(fields).filter(f => !at[f.column]).map(f => f.column)
    if (missing.length) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.columnsMissing', params: { columns: missing.join(', ') } }, { missing })
    // A header that appears twice, such as "Due" over two lists side by side, is never guessed.
    const twice = Object.values(fields).filter(f => at[f.column].length > 1).map(f => englishT('officeFiles:spreadsheet.contract.columnHeadedAt', { column: f.column, cells: at[f.column].map(c => colLetter(c) + h).join(', ') }))
    if (twice.length) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.columnHeadedTwice', params: { columns: twice.join(' and ') } }, { twice })
    const col = Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, at[f.column][0]]))
    let span = scope
    if (!span) {
      // Every declared header now has one column. An enclosing Excel table supplies the
      // actual list bounds, including its Total Row, even for an unnamed contract.
      const mapped = Object.values(col)
      let from = Math.min(...mapped), to = Math.max(...mapped)
      table = ranged.find(t => t.headerRows !== 0 && t.ref.r1 === h && t.ref.c1 <= from && t.ref.c2 >= to) ?? null
      if (table) {
        span = { from: table.ref.c1, to: table.ref.c2 }
      } else {
        while (from > 1 && headed(from - 1)) from--
        while (to < width && headed(to + 1)) to++
        span = { from, to }
      }
    }
    const firstColumn = span.from
    const cols = Array.from({ length: span.to - firstColumn + 1 }, (_, offset) => firstColumn + offset)
    // A choice can take its allowed values from a list in the workbook, such as a "Locations"
    // sheet, so a value the user adds there is allowed at once: "allowedFrom": { sheet, range }.
    const allowed: Allowed = {}
    for (const [k, f] of Object.entries(fields)) {
      if (f.type !== 'choice') continue
      if (!f.allowedFrom) {
        if (!Array.isArray(f.allowed)) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.choiceNeedsAllowed', params: { column: f.column } })
        allowed[k] = f.allowed
        continue
      }
      const s = wb.sheet(f.allowedFrom.sheet)
      if (!s) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.allowedSheetMissing', params: { sheet: f.allowedFrom.sheet, column: f.column } })
      allowed[k] = s.range(f.allowedFrom.range).value().flat().map(plainValue).filter(v => v != null && v !== '').map(v => String(v).trim())
    }
    // Where the data ends (see the top of the file).
    const value = (y: number, c: number) => plainValue(sheet.row(y).cell(c).value())
    const has = (y: number, c: number) => !isBlank(value(y, c))
    const formulaAt = (y: number, c: number) => !!sheet.row(y).cell(c).formula()
    const fieldCols = Object.values(col)
    const filled = (y: number) => fieldCols.some(c => has(y, c))
    // A total: no identifier, and a formula in a contract column, or in a column that has no
    // formulas in the rows around it (so not a column of formulas carried down every row).
    const isTotal = (y: number) => isBlank(value(y, col[identifier])) && cols.some(c => formulaAt(y, c) && (fieldCols.includes(c) || !((y - 1 > h && formulaAt(y - 1, c)) || formulaAt(y + 1, c))))
    // The last row holding anything in the list's columns, from the cells the file has. A sheet
    // can declare a range far past its content, or keep empty styled rows down to row 1,048,576,
    // and looking at a row through the library adds it to the workbook: so nothing below this row
    // is ever looked at, and the work follows the content, never the declared size.
    let used = h
    sheet._rows.forEach((row, y) => { if (y > used && cols.some(c => row.hasCell(c) && (row.cell(c).value() !== undefined || row.cell(c).formula() !== undefined))) used = y })
    const t = table?.totals ?? 0
    const limit = table ? Math.min(table.ref.r2 - t, used) : used
    // A row holding something typed in the list's columns, not only formulas.
    const typed = (y: number) => cols.some(c => has(y, c) && !formulaAt(y, c))
    // A summary, such as "Total" or "Left of income" beside its formulas: a formula that works
    // from other rows of the sheet, never one carried down a column, which works from its own.
    const formulaOf = (y: number, c: number) => { const f = sheet.row(y).cell(c).formula(); return f === 'SHARED' ? null : f }
    // Carried: the column's nearest formula above or below, moved to this row, is this formula.
    const nearest = (y: number, c: number, step: number) => { for (let z = y + step; z > h && z <= used; z += step) if (formulaOf(z, c)) return z; return null }
    const carried = (y: number, c: number, f: string) => [nearest(y, c, -1), nearest(y, c, 1)].some(z => z && moveFormula(formulaOf(z, c)!, `${colLetter(c)}${z}`, `${colLetter(c)}${y}`) === f)
    const sums = (y: number) => cols.some(c => { const f = formulaOf(y, c); return f && !carried(y, c, f) && refsIn(f).some(r => (r.sheet === null || r.sheet === sheetName) && (r.r1 !== y || r.r2 !== y)) })
    const notData = (y: number) => !typed(y) || isTotal(y) || sums(y)
    // A total ends the data only when nothing but blank rows and other totals follow it. A row
    // like a total with data after it is an ordinary row with a missing identifier.
    const endsHere = (y: number) => { for (let z = y + 1; z <= limit; z++) if (!notData(z)) return false; return true }
    let last = h, blankAt = null
    for (let y = h + 1; y <= limit; y++) {
      if (isTotal(y) && endsHere(y)) break
      if (filled(y)) last = y
      else if (contract.end === 'blank-row') { blankAt = y; break }
    }
    // Rows after the end of the data aren't read. One holding anything but a total is reported,
    // so the user sees it, and its identifier still counts as taken.
    const hidden = []
    // A total ends the list only after endsHere checked that every later row is blank or a summary.
    if (blankAt !== null) for (let y = blankAt + 1; y <= limit; y++) {
      if (notData(y)) continue
      const id = value(y, col[identifier]); hidden.push({ row: y, id: isBlank(id) ? null : String(id).trim(), problem: HIDDEN })
    }
    const records: WorkbookRow[] = []; const slots: Array<{ orig: number; record: boolean }> = []
    for (let y = h + 1; y <= last; y++) {
      const record = filled(y); slots.push({ orig: y, record })
      if (record) {
        const fields = readRow(sheet, col, y, allowed, sys)
        const value = fields[identifier]
        const id = value == null || typeof value === 'number' ? value ?? null : String(value)
        records.push({ row: y, id, fields })
      }
    }
    // A field over a column of formulas: Excel works its values out, so they can't be written.
    for (const [k, c] of Object.entries(col)) {
      let n = 0, f = 0
      for (const r of records) if (has(r.row, c) || formulaAt(r.row, c)) { n++; if (formulaAt(r.row, c)) f++ }
      if (f && f === n) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.formulaColumn', params: { column: fields[k].column } }, { column: fields[k].column })
    }
    const D = table ? table.ref.r2 - t : Math.max(last, h + 1)
    return { zip, wb, sheet, sys, book, part, sheetRels, tables, table, col, span, cols, h, last, D, t, records, slots, hidden, allowed }
  }

  type Model = Awaited<ReturnType<typeof open>>
  const itemsIn = (f: Field, text: string) => text.split(f.separator ?? ',').map(s => s.trim()).filter(Boolean)
  const itemsText = (f: Field, items: readonly unknown[]) => items.join(f.separator ?? ', ')
  const readRow = (sheet: Sheet, col: Columns, r: number, allowed: Allowed, sys: DateSystem): Fields => {
    const out: Fields = {}
    for (const [k, f] of Object.entries(fields)) {
      let v: Value = plainValue(sheet.row(r).cell(col[k]).value())
      if (v == null || v === '') { out[k] = null; continue }
      if (f.type === 'date' && typeof v === 'number') v = sys.fromSerial(v) ?? v
      if (f.type === 'list') v = itemsIn(f, String(v))
      if (f.type === 'text') v = String(v)
      if (f.type === 'number' && typeof v === 'number' && f.decimals !== undefined) v = Math.round(v * 10 ** f.decimals) / 10 ** f.decimals
      // A choice typed in another case, such as "shelf a", is the allowed value "Shelf A".
      if (f.type === 'choice') v = allowedChoice(allowed[k], String(v)) ?? v
      out[k] = v
    }
    return out
  }

  // xlsx-populate's cell.hyperlink(undefined) throws, so links are cleared through the sheet.
  // Each link set adds a relationship to the file that's never removed, so a link is only set
  // when it actually changes.
  const setLink = (sheet: Sheet, cell: Cell, target: string | null) => {
    if ((cell.hyperlink() ?? null) === target) return
    sheet.hyperlink(cell.address(), target ?? undefined)
  }
  // A link moves as it is, with its tooltip and relationship, so nothing new is added to the file.
  const moveLink = (sheet: Sheet, from: string, to: string) => {
    const node = sheet._hyperlinks[from]
    delete sheet._hyperlinks[from]
    if (node) { node.attributes.ref = to; sheet._hyperlinks[to] = node } else delete sheet._hyperlinks[to]
  }
  // Empty text has no link: the cell is empty.
  const linkOf = (f: Field, text: string | null) => text ? `${f.link}:${text}` : null
  const writeCell = (sheet: Sheet, col: Columns, r: number, k: string, v: Value, sys: DateSystem) => {
    const f = fields[k]; const cell = sheet.row(r).cell(col[k]); const toSerial = sys.toSerial
    dropKept(cell)
    if (v == null) { cell.value(undefined); if (f.link) setLink(sheet, cell, null); return }
    if (f.type === 'date') v = toSerial(String(v))
    if (f.type === 'list') v = itemsText(f, v as Array<string | number>)
    // Text always goes in as text: "=SUM(A1)" typed by a user stays text, never a formula.
    cell.value(typeof v === 'string' ? cellText(v) : v)
    if (f.link) setLink(sheet, cell, linkOf(f, String(v)))
  }

  function problemsOf(fieldsIn: Fields, allowedNow: Allowed) {
    const p = []
    for (const [k, f] of Object.entries(fields)) {
      const v = fieldsIn[k]
      if (v == null) { if (f.required) p.push({ field: k, problem: REQUIRED }); continue }
      if (f.type === 'choice' && !allowedNow[k].includes(String(v))) p.push({ field: k, problem: englishT('officeFiles:spreadsheet.problems.notAllowed', { allowed: allowedNow[k].join(', ') }) })
      if (f.type === 'number' && (typeof v !== 'number' || (f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max) || (f.whole && !Number.isInteger(v)))) p.push({ field: k, problem: englishT('officeFiles:spreadsheet.problems.notNumber') })
      if (f.type === 'yesno' && typeof v !== 'boolean') p.push({ field: k, problem: englishT('officeFiles:spreadsheet.problems.notYesNo') })
      if (f.type === 'date' && !isRealDate(v)) p.push({ field: k, problem: englishT('officeFiles:spreadsheet.problems.notDate') })
      if (f.format === 'email' && !EMAIL.test(String(v))) p.push({ field: k, problem: englishT('officeFiles:spreadsheet.problems.notEmail') })
    }
    return p
  }
  // Every row's problems, with its row number: the contract's, and an identifier that's missing
  // or used by more than one row. Then each row after the end of the data, which isn't read.

  function problemsIn(m: Model): WorkbookProblem[] {
    const count = new Map<string, number>()
    for (const r of m.records) if (!isBlank(r.id)) count.set(lc(r.id), (count.get(lc(r.id)) ?? 0) + 1)
    const out = m.records.flatMap(r => {
      const ps = problemsOf(r.fields, m.allowed)
      if (isBlank(r.id) && !ps.some(p => p.field === identifier)) ps.push({ field: identifier, problem: REQUIRED })
      if ((count.get(lc(r.id)) ?? 0) > 1) ps.push({ field: identifier, problem: DUPLICATE })
      return ps.map(p => ({ id: r.id, row: r.row, ...p }))
    })
    return [...out, ...m.hidden.map(x => ({ id: x.id, row: x.row, problem: x.problem }))]
  }
  // The rows a step may name by number: those whose identifier is missing or used twice.
  const fixableRows = (m: Model) => new Set(problemsIn(m).filter(p => p.field === identifier && (p.problem === REQUIRED || p.problem === DUPLICATE)).map(p => p.row))
  // The snapshot's key for each record: its identifier, or, for rows that share one or have
  // none, the identifier and which of them it is ("A1 #2", "#1"), which a removal above doesn't
  // change.
  function snapshotOf(records: WorkbookRow[], owners?: Map<string, string>) {
    const counts = new Map<string, number>()
    for (const record of records) {
      const id = lc(record.id)
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    const numbering = new Map<string, number>()
    const entries = records.map(record => {
      const id = lc(record.id)
      let key = String(record.id)
      if (!id || counts.get(id)! > 1) {
        const prefix = id ? `${String(record.id).trim()} #` : '#'
        let index = numbering.get(id) ?? 0
        // A literal identifier always keeps its own key, even if it looks like a
        // generated duplicate number. Never overwrite it in the snapshot.
        do { key = prefix + ++index } while (counts.has(lc(key)))
        numbering.set(id, index)
      }
      owners?.set(key, id)
      return [key, JSON.stringify(record.fields)] as const
    })
    return Object.fromEntries(entries)
  }

  // ---- The plan ---------------------------------------------------------------------------
  // plan: [{ op: 'add', fields } | { op: 'set', id | row, fields } | { op: 'remove', id | row }]
  const badPlan = (msg: SourceMessage, details?: Record<string, unknown>) => new SourceError('invalid-plan', msg, details)
  const badValue = (msg: SourceMessage, details?: Record<string, unknown>) => new SourceError('invalid-value', msg, details)
  function checkText(k: string, s: string) {
    const name = fields[k].column
    if (NOT_XML.test(s)) throw badValue({ key: 'officeFiles:spreadsheet.values.controlCharacter', params: { column: name } }, { field: k })
    if (s.length > MAX_TEXT) throw badValue({ key: 'officeFiles:spreadsheet.values.tooLong', params: { column: name, length: s.length, max: MAX_TEXT } }, { field: k })
  }
  function checkValue(k: string, v: unknown, sys: DateSystem) {
    const f = fields[k]; const name = f.column
    if (v == null) return
    if (typeof v === 'number' && !Number.isFinite(v)) throw badValue({ key: 'officeFiles:spreadsheet.values.notFinite', params: { column: name, value: String(v) } }, { field: k })
    if (f.type === 'date') {
      if (!isRealDate(v)) throw badValue({ key: 'officeFiles:spreadsheet.values.notDate', params: { column: name, value: String(JSON.stringify(v)) } }, { field: k })
      if (v < sys.earliest) throw badValue({ key: 'officeFiles:spreadsheet.values.tooEarly', params: { column: name, value: String(v), earliest: sys.earliest } }, { field: k })
      return
    }
    if (f.type === 'list') {
      if (!Array.isArray(v) || v.some(x => typeof x !== 'string' && !(typeof x === 'number' && Number.isFinite(x)))) throw badValue({ key: 'officeFiles:spreadsheet.values.notList', params: { column: name } }, { field: k })
      // Items are read back by splitting at the separator: one that would come back as others, or
      // changed, or not at all, can't be held.
      if (JSON.stringify(itemsIn(f, itemsText(f, v))) !== JSON.stringify(v.map(String))) throw badValue({ key: 'officeFiles:spreadsheet.values.listItem', params: { column: name, separator: f.separator ?? ',' } }, { field: k })
      checkText(k, itemsText(f, v)); return
    }
    if (typeof v === 'object' || typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') throw badValue({ key: typeof v === 'object' ? 'officeFiles:spreadsheet.values.listOrObject' : 'officeFiles:spreadsheet.values.notCellValue', params: { column: name } }, { field: k })
    if (typeof v === 'string') checkText(k, v)
  }
  function checkPlan(plan: unknown, sys: DateSystem): asserts plan is Step[] {
    if (!Array.isArray(plan)) throw badPlan({ key: 'officeFiles:spreadsheet.plan.notList' })
    const steps: unknown[] = plan
    steps.forEach((s, i) => {
      const at = englishT('officeFiles:spreadsheet.plan.step', { number: i + 1 })
      if (!isRecord(s)) throw badPlan({ key: 'officeFiles:spreadsheet.plan.notStep', params: { step: at } })
      if (s.op !== 'add' && s.op !== 'set' && s.op !== 'remove') throw badPlan({ key: 'officeFiles:spreadsheet.plan.unknownOp', params: { step: at, op: String(s.op) } }, { step: i })
      const allowedKeys = { add: ['op', 'fields'], set: ['op', 'id', 'row', 'fields'], remove: ['op', 'id', 'row'] }[s.op]
      const extra = Object.keys(s).filter(k => !allowedKeys.includes(k))
      if (extra.length) throw badPlan({ key: s.op === 'add' ? 'officeFiles:spreadsheet.plan.extraPartAdd' : 'officeFiles:spreadsheet.plan.extraPart', params: { step: at, parts: extra.join(', '), op: s.op, count: extra.length } }, { step: i })
      if (s.op !== 'remove') {
        if (!isRecord(s.fields)) throw badPlan({ key: s.op === 'add' ? 'officeFiles:spreadsheet.plan.needsFieldsAdd' : 'officeFiles:spreadsheet.plan.needsFields', params: { step: at, op: s.op } }, { step: i })
        const unknown = Object.keys(s.fields).filter(k => !Object.hasOwn(fields, k))
        if (unknown.length) throw badPlan({ key: 'officeFiles:spreadsheet.plan.unknownField', params: { step: at, names: unknown.join(', '), fields: Object.keys(fields).join(', '), count: unknown.length } }, { step: i, unknown })
        if (s.op === 'add' && isBlank(s.fields[identifier])) throw badPlan({ key: 'officeFiles:spreadsheet.plan.addNeedsIdentifier', params: { step: at, identifier } }, { step: i })
      }
      if (s.op !== 'add') {
        const byId = s.id != null, byRow = s.row != null
        if (byId === byRow) throw badPlan({ key: 'officeFiles:spreadsheet.plan.idOrRow', params: { step: at, identifier } }, { step: i })
        if (byId && ((typeof s.id !== 'string' && typeof s.id !== 'number') || isBlank(s.id))) throw badPlan({ key: 'officeFiles:spreadsheet.plan.idType', params: { step: at } }, { step: i })
        if (byRow && !(typeof s.row === 'number' && Number.isInteger(s.row) && s.row >= 1)) throw badPlan({ key: 'officeFiles:spreadsheet.plan.rowType', params: { step: at } }, { step: i })
      }
      if (isRecord(s.fields)) for (const [k, v] of Object.entries(s.fields)) checkValue(k, v, sys)
    })
  }
  // The plan's steps as positions in the sheet, worked out from the rows as read: which row each
  // step changes, where an add goes, and how the list's end and Total Row move.
  function resolvePlan(plan: Step[], m: Model) {
    const ids = new Map(m.records.map(r => [r.row, r.id]))
    const slots: Array<{orig: number | null; record: boolean; id: Value}> = m.slots.map(s => ({ ...s, id: s.record ? ids.get(s.orig) : null }))
    const fixable = fixableRows(m)
    const hiddenIds = new Set(m.hidden.map(x => lc(x.id)).filter(Boolean))
    const pos = (i: number) => m.h + 1 + i
    const taken = (id: Value, except?: number) => slots.some((s, i) => i !== except && s.record && lc(s.id) === lc(id)) || hiddenIds.has(lc(id))
    let D = m.D; const ops: Operation[] = []
    // A choice is written in its allowed spelling, unless its cell already says it.
    const spelled = (given: Fields) => Object.fromEntries(Object.entries(given).map(([k, v]) => [k, fields[k].type === 'choice' && typeof v === 'string' ? allowedChoice(m.allowed[k], v) ?? v : v]))
    const written = new Map<object, Set<string>>()
    plan.forEach((step, n) => {
      const at = englishT('officeFiles:spreadsheet.plan.step', { number: n + 1 })
      if (step.op === 'add') {
        const id = step.fields[identifier]
        if (taken(id)) throw new SourceError('duplicate', { key: 'officeFiles:spreadsheet.plan.alreadyThere', params: { id: String(id) } })
        const row = pos(slots.length); const grow = row > D
        ops.push({ op: 'add', row, fields: spelled(step.fields), grow, D, t: m.t, ids: [id] })
        if (grow) D++
        slots.push({ orig: null, record: true, id })
        return
      }
      let i
      if (step.row != null) {
        if (!fixable.has(step.row)) throw badPlan({ key: 'officeFiles:spreadsheet.plan.rowNotFixable', params: { step: at, row: step.row, identifier } }, { step: n })
        i = slots.findIndex(s => s.orig === step.row)
        if (i < 0) throw badPlan({ key: 'officeFiles:spreadsheet.plan.rowRemoved', params: { step: at, row: step.row } }, { step: n })
      } else {
        const hits = slots.map((s, j) => [s, j] as const).filter(([s]) => s.record && lc(s.id) === lc(step.id))
        if (!hits.length) throw new SourceError('not-found', { key: 'officeFiles:spreadsheet.plan.noRow', params: { id: String(step.id) } })
        if (hits.length > 1) throw badPlan({ key: 'officeFiles:spreadsheet.plan.idOnManyRows', params: { step: at, id: String(step.id), identifier, rows: hits.map(([s]) => s.orig).join(', ') } }, { step: n, rows: hits.map(([s]) => s.orig) })
        i = hits[0][1]
      }
      const s = slots[i]; const row = pos(i); const byRow = step.row != null
      if (step.op === 'set') {
        const was = s.id
        if (identifier in step.fields) {
          const id = step.fields[identifier]
          if (isBlank(id)) throw badPlan({ key: 'officeFiles:spreadsheet.plan.identifierCleared', params: { step: at, identifier } }, { step: n })
          if (taken(id, i)) throw new SourceError('duplicate', { key: 'officeFiles:spreadsheet.plan.alreadyThere', params: { id: String(id) } })
          s.id = id
        }
        // A cell holding a formula is never written over: the user's formula would be lost. A
        // field set to the value the formula already shows is left out, so the formula stays.
        const given = spelled(step.fields)
        const before = written.get(s) ?? new Set(); written.set(s, before)
        let keep = given
        if (s.orig !== null) {
          const shown = readRow(m.sheet, m.col, s.orig, m.allowed, m.sys)
          for (const k of Object.keys(given)) {
            const formula = m.sheet.row(s.orig).cell(m.col[k]).formula()
            if (!formula && (fields[k].type !== 'choice' || before.has(k))) continue
            if (JSON.stringify(shown[k] ?? null) === JSON.stringify(given[k] ?? null)) { const { [k]: _, ...rest } = keep; keep = rest; continue }
            before.add(k)
            if (!formula) continue
            const ref = `${colLetter(m.col[k])}${s.orig}`
            throw new SourceError('formula-cell', { key: 'officeFiles:spreadsheet.plan.formulaCell', params: { ref, column: fields[k].column } }, { ref, field: k })
          }
        }
        ops.push({ op: 'set', row, fields: keep, byRow, ids: [was, s.id] })
      } else {
        // The list's only row is emptied and kept, as the list's empty row.
        const clear = D === m.h + 1
        ops.push({ op: 'remove', row, B: D + m.t, clear, D, t: m.t, byRow, ids: [s.id] })
        if (!clear) D--
        slots.splice(i, 1)
      }
    })
    const moves = ops.map((op): RowMove | null => op.op === 'remove' ? (op.clear ? { kind: 'clear', r: op.row } : { kind: 'remove', r: op.row, B: op.B }) : op.op === 'add' && op.grow ? { kind: 'grow', D: op.D, t: op.t } : null).filter((op): op is RowMove => op !== null)
    return { ops, slots, moves, D }
  }

  // ---- What can't move --------------------------------------------------------------------
  // Rows that move: a removal moves every row from the removed one to the list's end (with its
  // Total Row); an add to a table with a Total Row moves the Total Row. Anything that would be
  // left pointing at or sitting beside the wrong row refuses the step, with what it is.
  async function guardMoves(ops: Operation[], m: Model, before: CheckedBook) {
    const spans = ops.map((op): MovingSpan | null => op.op === 'remove' && !op.clear ? { lo: op.row, hi: op.B, op } : op.op === 'add' && op.grow && op.t ? { lo: op.D + 1, hi: op.D + 1, op } : null).filter((span): span is MovingSpan => span !== null)
    if (!spans.length) return
    const S = sheetName, { span, h } = m
    const refuse = (o: Operation, msg: string, details: Record<string, unknown>) => { throw new SourceError('cant-move', { key: o.op === 'remove' ? 'officeFiles:spreadsheet.moves.cantRemove' : 'officeFiles:spreadsheet.moves.cantAdd', params: { reason: msg } }, details) }
    const inCols = (p: CellRange) => p.c2 >= span.from && p.c1 <= span.to
    const crosses = (p: CellRange) => inCols(p) && (p.c1 < span.from || p.c2 > span.to)
    const touches = (p: CellRange, s: MovingSpan) => p.r2 >= s.lo && p.r1 <= s.hi
    // A range over the moving rows is fine when it takes in all of them, and runs past the end
    // when there's a Total Row or a row is added.
    const covers = (p: CellRange, s: MovingSpan) => p.r1 <= s.lo && (s.op.op === 'remove' ? (p.r2 > s.hi || (p.r2 === s.hi && !s.op.t)) : p.r2 > s.hi)
    const sameSheet = (a: string | null) => a !== null && a.toLowerCase() === S.toLowerCase()
    const block = { c1: span.from, c2: span.to, r1: h + 1, r2: m.D + m.t }
    const inBlock = (sheet: string, p: CellRange) => sameSheet(sheet) && p.c1 >= block.c1 && p.c2 <= block.c2 && p.r1 >= block.r1 && p.r2 <= block.r2
    const sources: Array<{ what: string; home: string | null; text: string; fixedOnly?: boolean }> = []
    for (const [k, c] of Object.entries(before.cells)) {
      if (!c.formula) continue
      const [sheet, ref] = [k.slice(0, k.lastIndexOf('!')), k.slice(k.lastIndexOf('!') + 1)]
      const here = parseRef(ref)
      // The list's own formulas move with their rows; only fixed references in them are checked.
      sources.push({ what: englishT('officeFiles:spreadsheet.moves.formulaIn', { cell: k }), home: sheet, text: c.formula, fixedOnly: here !== null && inBlock(sheet, here) })
    }
    for (const m2 of m.book.wbXml.matchAll(/<definedName\b([^>]*)>([^<]*)<\/definedName>/g)) {
      const declaredName = attr(m2[1], 'name')
      if (!declaredName) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.definedNameUnnamed' })
      const name = decodeXml(declaredName)
      if (name === '_xlnm._FilterDatabase') continue // the list's own filter: it's fitted to the list
      sources.push({ what: englishT('officeFiles:spreadsheet.moves.name', { name }), home: null, text: decodeXml(m2[2]) })
    }
    for (const [name, sp] of Object.entries(m.book.sheets)) {
      const xml = await requiredXml(m.zip, sp.path)
      for (const r of xml.matchAll(/<(conditionalFormatting|dataValidation)\b[^>]*\bsqref="([^"]*)"[^>]*>([\s\S]*?)<\/\1>|<(x14:conditionalFormatting|x14:dataValidation)\b[^>]*>([\s\S]*?)<\/\4>/g)) {
        const body = r[3] ?? r[5]; const sq = r[2] ?? /<xm:sqref>([^<]*)<\/xm:sqref>/.exec(body)?.[1]
        if (!sq) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.ruleMissingRange', params: { sheet: name } })
        const what = englishT(/conditional/i.test(r[1] ?? r[4]) ? 'officeFiles:spreadsheet.moves.colourRule' : 'officeFiles:spreadsheet.moves.dropdown', { range: `${name}!${sq}` })
        const own = sq.split(' ').filter(Boolean).every(x => { const p = parseRef(x); return p && inBlock(name, p) })
        for (const f of body.matchAll(/<(formula|formula1|formula2|xm:f)>([\s\S]*?)<\/\1>/g)) sources.push({ what, home: name, text: decodeXml(f[2]), fixedOnly: own })
        if (name === S) for (const x of sq.split(' ')) { const p = parseRef(x); if (p) for (const s of spans) if (crosses(p) && touches(p, s)) refuse(s.op, englishT('officeFiles:spreadsheet.moves.ruleOutsideColumns', { what }), { what: 'rule', ref: `${name}!${sq}` }) }
      }
    }
    // OPC declares each producer's part names in its content-type overrides. Also
    // inspect the conventional chart and pivot parts in older producer packages.
    const filenames = Object.keys(m.zip.files)
    const chartParts = new Set(filenames.filter(path => /^xl\/charts\/chart\d+\.xml$/.test(path)))
    const pivotParts = new Set(filenames.filter(path => /^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/.test(path)))
    const manifest = await requiredXml(m.zip, '[Content_Types].xml')
    for (const [tag] of manifest.matchAll(/<Override\b[^>]*>/g)) {
      const path = attr(tag, 'PartName'), type = attr(tag, 'ContentType')
      if (!path) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.overrideMissingPart' })
      if (type === 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml') chartParts.add(decodeXml(path.slice(1)))
      if (type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml') pivotParts.add(decodeXml(path.slice(1)))
    }
    for (const path of chartParts) {
      const xml = await requiredXml(m.zip, path)
      for (const formula of xml.matchAll(/<((?:[\w.-]+:)?f)>([^<]*)<\/\1>/g)) sources.push({ what: englishT('officeFiles:spreadsheet.moves.chart'), home: null, text: decodeXml(formula[2]) })
    }
    for (const path of pivotParts) {
      const xml = await requiredXml(m.zip, path)
      for (const [tag] of xml.matchAll(/<(?:[\w.-]+:)?worksheetSource\b[^>]*>/g)) {
        const range = attr(tag, 'ref'), sheet = attr(tag, 'sheet')
        if (range && sheet) sources.push({ what: englishT('officeFiles:spreadsheet.moves.pivotTable'), home: decodeXml(sheet), text: range })
      }
    }
    for (const src of sources) for (const ref of refsIn(src.text)) {
      if (src.fixedOnly && !ref.fixed) continue
      if (!sameSheet(ref.sheet ?? src.home)) continue
      if (!inCols(ref)) continue
      for (const s of spans) if (touches(ref, s) && !covers(ref, s)) refuse(s.op, englishT('officeFiles:spreadsheet.moves.reference', { what: src.what, ref: ref.text }), { what: 'reference', ref: ref.text, from: src.what })
    }
    // Merged cells, other tables over the list's columns, comment threads.
    for (const ref of before.features[`${S}:merges`].split(' ').filter(Boolean)) {
      const p = parseRef(ref); if (p && inCols(p)) for (const s of spans) if (touches(p, s)) refuse(s.op, englishT('officeFiles:spreadsheet.moves.merged', { ref }), { what: 'merge', ref })
    }
    for (const table of m.tables) {
      if (!table.ref) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.tableMissingRange', params: { path: table.path } })
      if (!crosses(table.ref)) continue
      for (const moving of spans) if (touches(table.ref, moving)) refuse(moving.op, englishT('officeFiles:spreadsheet.moves.table', { table: table.name }), { what: 'table', ref: table.name })
    }
    for (const ref of before.features[`${S}:threads`].split(' ').filter(Boolean)) {
      const p = parseRef(ref); if (p && inCols(p)) for (const s of spans) if (touches(p, s)) refuse(s.op, englishT('officeFiles:spreadsheet.moves.thread', { ref }), { what: 'thread', ref })
    }
    // A formula that fills several cells at once (an array formula over a range, or a what-if data
    // table) is one thing over all its cells: the engine can't move part of it, so it moves none.
    for (const [k, c] of Object.entries(before.cells)) {
      if (!k.startsWith(`${S}!`) || !c.extra) continue
      const at = parseRef(k.slice(S.length + 1)); if (!at || !inCols(at)) continue
      const kind = /(?:^| )f\.t=(\S+)/.exec(c.extra)?.[1], size = /(?:^| )f\.ref=(-?\d+),(-?\d+):(-?\d+),(-?\d+)/.exec(c.extra)
      const rows = size ? { ...at, r1: at.r1 + Math.min(+size[2], +size[4]), r2: at.r1 + Math.max(+size[2], +size[4]) } : at
      const many = kind === 'dataTable' || (kind === 'array' && size !== null && (size[1] !== size[3] || size[2] !== size[4]))
      if (many) for (const s of spans) if (touches(rows, s)) refuse(s.op, englishT('officeFiles:spreadsheet.moves.manyCellFormula', { cell: k }), { what: 'formula', ref: k })
    }
    // A Total Row's formulas move as they are: they must name the table's columns, not cells.
    if (m.t) for (const c of m.cols) {
      const f = before.cells[`${S}!${colLetter(c)}${m.D + 1}`]?.formula
      if (f && refsIn(f).length) refuse(spans[0].op, englishT('officeFiles:spreadsheet.moves.totalFormula', { cell: `${colLetter(c)}${m.D + 1}` }), { what: 'total', ref: `${colLetter(c)}${m.D + 1}` })
    }
    // Beside a list whose columns were worked out from its headers: values, notes and links on
    // the moving rows would stay where they are and end up beside another row.
    if (!m.table && !contract.columns) {
      for (const [k, c] of Object.entries(before.cells)) {
        if (!k.startsWith(`${S}!`)) continue
        const p = parseRef(k.slice(S.length + 1)); if (!p || inCols(p)) continue
        const beside = (c.value !== null && c.value !== '' && !c.formula) || c.link
        if (beside) for (const s of spans) if (touches(p, s)) refuse(s.op, englishT('officeFiles:spreadsheet.moves.beside', { cell: k.slice(S.length + 1), what: c.link && !c.value ? englishT('officeFiles:spreadsheet.moves.besideLink') : englishT('officeFiles:spreadsheet.moves.besideValue', { value: String(c.value).slice(0, 40) }) }), { what: 'beside', ref: k })
      }
      for (const ref of Object.keys(before.features[`${S}:notes`])) {
        const p = parseRef(ref); if (p && !inCols(p)) for (const s of spans) if (touches(p, s)) refuse(s.op, englishT('officeFiles:spreadsheet.moves.note', { ref }), { what: 'note', ref })
      }
    }
  }

  // ---- The check's own model --------------------------------------------------------------
  // What every cell of the list should be after the plan, worked out from the file as it was
  // read: the same steps the write makes, on a model of the cells.
  const repr = (k: string, v: Value, sys: DateSystem) => {
    if (v == null) return null
    const f = fields[k]
    if (f.type === 'date') return String(sys.toSerial(String(v)))
    if (f.type === 'list') return itemsText(f, v as Array<string | number>)
    // A yes/no is written as a true or false: the file holds 1 or 0.
    if (typeof v === 'boolean') return v ? '1' : '0'
    return String(v)
  }
  const cellRef = (c: number, r: number) => `${sheetName}!${colLetter(c)}${r}`
  // The kind of value a field's new value is written as (writeCell): a date as its day number.
  // An emptied cell's kind isn't compared (norm).
  const kindOfNew = (k: string, v: Value) => fields[k].type === 'date' || typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'bool' : 'text'
  // rows: every row the file has, and every row with a cell of its own. Any other row is empty, in
  // its column's look, as is the row under it, so moving one onto another changes nothing: the
  // work follows the rows there are, never a table's declared size.
  function expectedCells(before: CheckedBook, m: Model, ops: Operation[], rows: Set<number>) {
    const { col, cols, h, sys } = m
    const fieldAt = Object.fromEntries(Object.entries(col).map(([k, c]) => [c, k]))
    const grid: Record<string, CheckedCell> = {}
    const get = (c: number, r: number) => grid[`${c}|${r}`] ?? (() => { const x = before.cells[cellRef(c, r)]; return { value: x?.value ?? null, formula: x?.formula ?? null, style: before.styleOf(cellRef(c, r)), link: x?.link ?? null, rich: x?.rich ?? null, kind: x?.kind ?? null, extra: x?.extra ?? null } })()
    const held = new Set(rows)
    const put = (c: number, r: number, cell: CheckedCell) => { grid[`${c}|${r}`] = cell; held.add(r) }
    const vacate = (c: number, r: number) => put(c, r, { ...get(c, r), value: null, formula: null, link: null, rich: null, kind: null, extra: null })
    let peak = m.D + m.t
    for (const op of ops) {
      const r = op.row
      if (op.op === 'add') {
        if (op.grow && op.t) for (const c of cols) { put(c, op.D + 2, { ...get(c, op.D + 1) }); vacate(c, op.D + 1) }
        if (op.grow) peak = Math.max(peak, op.D + 1 + op.t)
        for (const c of cols) {
          const k = fieldAt[c]; const above = r - 1 > h ? get(c, r - 1) : null
          const style = above ? above.style : get(c, r).style
          if (k) { const v = repr(k, op.fields[k], sys); put(c, r, { value: v && cellText(v), formula: null, style, link: fields[k].link ? linkOf(fields[k], v) : null, rich: null, kind: kindOfNew(k, op.fields[k]), extra: null }) }
          else {
            // A formula already filled down to this row, the one carried here, keeps its result.
            const formula = above?.formula ? moveFormula(above.formula, `${colLetter(c)}${r - 1}`, `${colLetter(c)}${r}`) : null, here = get(c, r)
            const kept = formula !== null && here.formula === formula
            put(c, r, { value: kept ? here.value : null, formula, style, link: null, rich: null, kind: kept ? here.kind : null, extra: kept ? here.extra : null })
          }
        }
      } else if (op.op === 'set') {
        for (const [k, v0] of Object.entries(op.fields)) {
          const v = repr(k, v0, sys); const c = get(col[k], r)
          put(col[k], r, { ...c, value: v && cellText(v), formula: null, rich: null, kind: kindOfNew(k, v0), link: fields[k].link ? linkOf(fields[k], v) : c.link })
        }
      } else if (op.clear) {
        for (const c of cols) vacate(c, r)
      } else {
        for (let y = r; y < op.B; y++) if (held.has(y) || held.has(y + 1)) for (const c of cols) {
          const src = get(c, y + 1); const total = op.t && y + 1 === op.B
          put(c, y, { ...src, formula: src.formula ? (total ? src.formula : moveFormula(src.formula, `${colLetter(c)}${y + 1}`, `${colLetter(c)}${y}`)) : null })
        }
        for (const c of cols) vacate(c, op.B)
      }
    }
    const out: Record<string, CheckedCell> = {}
    for (const r of [...held].filter(y => y > h && y <= peak)) for (const c of cols) out[cellRef(c, r)] = get(c, r)
    return out
  }
  // The file's features after the moves, from before: ranges fitted, notes and row looks moved.
  function expectedFeatures(before: CheckedBook, m: Model, moves: RowMove[], sheetXml: string) {
    const S = sheetName, want = structuredClone(before.features)
    // The sheet's own settings, with its rules moved: a rule whose last cell went is gone.
    if (moves.length) want[`${S}:rest`] = sheetRest(fitRules(sheetXml, moves, m.span))
    const followCell = (row: number) => {
      let y: number | null = row
      for (const op of moves) {
        if (y === null) break
        y = mapCellRow(op, y)
      }
      return y
    }
    for (const k of [`${S}:dataValidations`, `${S}:conditionalFormats`] as const) want[k] = fitText(want[k], moves, m.span)
    for (const t of m.tables) {
      const key = `table:${t.name ?? t.displayName}` as const
      const original = want[key]
      if (original !== undefined) want[key] = fitText(original, moves, m.span)
    }
    const inSpan = (c: number) => c >= m.span.from && c <= m.span.to
    const notes: Record<string, string> = {}
    for (const [ref, text] of Object.entries(want[`${S}:notes`])) {
      const p = parseRef(ref)
      if (!p || !inSpan(p.c1)) {
        notes[ref] = text
        continue
      }
      const row = followCell(p.r1)
      if (row !== null) notes[colLetter(p.c1) + row] = text
    }
    want[`${S}:notes`] = notes
    want[`${S}:noteShapes`] = want[`${S}:noteShapes`].split(' ').filter(Boolean).flatMap(s => {
      const [, c, r, a] = /^(\d*),(\d*)@(.*)$/.exec(s) ?? []
      if (!inSpan(+c + 1)) return [s]
      const y = followCell(+r + 1); if (y === null) return []
      const d = y - (+r + 1)
      return [`${c},${+r + d}@${a.split(',').map((v, i) => i === 2 || i === 6 ? String(Math.max(0, +v + d)) : v).join(',')}`]
    }).sort().join(' ')
    // mapRow drops a removed row and shifts each surviving row's own settings.
    // The row left vacant therefore has no entry in the new map.
    let rows = want[`${S}:rows`]
    for (const op of moves) {
      if (op.kind === 'clear') continue
      const shifted: Record<string, string> = {}
      for (const [y, look] of Object.entries(rows)) {
        const row = mapRow(op, Number(y))
        if (row !== null) shifted[row] = look
      }
      rows = shifted
    }
    want[`${S}:rows`] = rows
    want.definedNames = want.definedNames.map(d => {
      const mm = /^_xlnm\._FilterDatabase=(.*!)(\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+)$/.exec(d)
      if (!mm || mm[1].replace(/^'|'?!$/g, '').replace(/''/g, "'").toLowerCase() !== S.toLowerCase()) return d
      return `_xlnm._FilterDatabase=${mm[1]}${fitFilterRef(mm[2], moves, m.span)}`
    })
    return want
  }
  const fitFilterRef = (ref: string, moves: RowMove[], span: Span) => { const n = fitText(ref.replace(/\$/g, ''), moves, span); const p = parseRef(n.split(' ')[0]); return p ? `$${colLetter(p.c1)}$${p.r1}:$${colLetter(p.c2)}$${p.r2}` : ref }
  const norm = (c?: CheckedCell) => { const value = c?.value === '' ? null : c?.value ?? null; return { value, formula: c?.formula ?? null, style: c?.style ?? null, link: c?.link ?? null, rich: c?.rich ?? null, kind: value === null ? null : c?.kind ?? null, extra: c?.extra ?? null } }
  // A formula keeps its last result through a write, moved with its row (keepResults.ts), and a
  // new one has none yet: so a formula cell is compared by its result too.
  // A cell's kind of value counts too: digit text moved as a number is a change (inspect.ts).
  const sameCell = (want: CheckedCell, got: CheckedCell) => { const a = norm(want), b = norm(got); return a.formula === b.formula && a.link === b.link && a.style === b.style && a.rich === b.rich && a.value === b.value && a.kind === b.kind && a.extra === b.extra }
  const brief = (c?: CheckedCell) => { const n = norm(c); return { value: n.value, kind: n.kind, formula: n.formula, link: n.link, style: n.style ? 'styled' : null, rich: n.rich ? 'rich' : null, extra: n.extra } }



  // ---- The copy ---------------------------------------------------------------------------
  // The file as written: the original, with only the parts this write changes taken from the
  // library's output, and the list's ranges and notes fitted to the moves.
  async function assemble(bytes: Buffer, outBytes: Buffer, m: Model, moves: RowMove[], touched: TouchedRows) {
    const out = await JSZip.loadAsync(outBytes)
    const zip = await JSZip.loadAsync(bytes)
    const outBook = await bookOf(out)
    const from = outBook.sheets[sheetName]
    const sheetPath = m.part.path, relsPath = m.part.rels
    const updatedSheet = await requiredXml(out, from.path)
    const originalSheet = await requiredXml(zip, sheetPath)
    // xlsx-populate always emits the string table. Keep the producer's, with any new strings
    // appended, when the library kept each string's number; otherwise the rows can't keep their
    // own text either, and every row below the headers comes from the library.
    const outStrings = await requiredXml(out, 'xl/sharedStrings.xml')
    const strings = keptStrings(await textOf(zip, 'xl/sharedStrings.xml'), outStrings)
    zip.file('xl/sharedStrings.xml', strings ?? outStrings)
    let sheetXml = assembleSheet(originalSheet, updatedSheet, m.h, strings === null ? undefined : touched)
    const outRels = keptRelationships(await textOf(zip, relsPath), await textOf(out, from.rels))
    if (outRels) zip.file(relsPath, outRels); else zip.remove(relsPath)
    // xlsx-populate always emits both parts. Keep the producer's style XML if
    // the generated cell style IDs address the same ordered definitions.
    const stylesPath = 'xl/styles.xml'
    const styles = await requiredXml(out, stylesPath)
    const originalStyles = await textOf(zip, stylesPath)
    if (originalStyles === null || !sameStyleDefinitions(originalStyles, styles)) zip.file(stylesPath, styles)
    // The workbook's string table, if it had none before.
    let wbRels = await requiredXml(zip, 'xl/_rels/workbook.xml.rels'), types = await requiredXml(zip, '[Content_Types].xml')
    if (out.file('xl/sharedStrings.xml') && !m.book.rels.some(r => r.type.endsWith('/sharedStrings'))) {
      let id = 1; while (wbRels.includes(`Id="rIdS${id}"`)) id++
      wbRels = wbRels.replace('</Relationships>', `<Relationship Id="rIdS${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`)
      if (!/PartName="\/xl\/sharedStrings\.xml"/.test(types)) types = types.replace('</Types>', '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>')
    }
    // Excel's calculation chain is dropped: it rebuilds it, and a stale one is a repair.
    const chain = m.book.rels.find(r => r.type.endsWith('/calcChain'))
    if (chain?.target) {
      zip.remove(chain.target); wbRels = wbRels.replace(chain.raw, '')
      types = types.replace(new RegExp(`<Override PartName="/${chain.target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*/>`), '')
    }
    zip.file('xl/_rels/workbook.xml.rels', wbRels); zip.file('[Content_Types].xml', types)
    const fitted = []
    if (moves.length) {
      const was = sheetXml
      sheetXml = fitRules(sheetXml, moves, m.span)
      sheetXml = sheetXml.replace(/(<autoFilter\b[^>]*\bref=")([^"]+)(")/, (x, a, ref, b) => a + fitText(ref, moves, m.span) + b)
      if (sheetXml !== was) fitted.push(sheetPath)
      for (const t of m.tables) {
        const xml = await requiredXml(zip, t.path); let x = xml
        x = x.replace(/(<table\b[^>]*\bref=")([^"]+)(")/, (y, a, ref, b) => a + fitText(ref, moves, m.span) + b)
        x = x.replace(/(<autoFilter\b[^>]*\bref=")([^"]+)(")/, (y, a, ref, b) => a + fitText(ref, moves, m.span) + b)
        if (x !== xml) { zip.file(t.path, x); fitted.push(t.path) }
      }
      const rels = relsIn(outRels, sheetPath)
      const cPath = rels.find(r => r.type.endsWith('/comments'))?.target, vPath = rels.find(r => r.type.endsWith('/vmlDrawing'))?.target
      if (cPath || vPath) {
        const c = cPath ? await textOf(zip, cPath) : null, v = vPath ? await textOf(zip, vPath) : null
        const n = fitNotes(c, v, moves, m.span)
        if (cPath && n.comments !== undefined && n.comments !== c) zip.file(cPath, n.comments)
        if (vPath && n.vml !== undefined && n.vml !== v) zip.file(vPath, n.vml)
      }
      // The list's filter, kept as a hidden name in the workbook, follows the list too.
      const wbXml = m.book.wbXml.replace(/(<definedName\b([^>]*)>)([^<]*)(<\/definedName>)/g, (whole, open, attrs, formula, close) => {
        if (attr(attrs, 'name') !== '_xlnm._FilterDatabase' || attr(attrs, 'localSheetId') !== String(m.part.index)) return whole
        return open + formula.replace(/(\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+)$/, (ref: string) => fitFilterRef(ref, moves, m.span)) + close
      })
      if (wbXml !== m.book.wbXml) zip.file('xl/workbook.xml', wbXml)
    }
    zip.file(sheetPath, sheetXml)
    return { buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), fitted }
  }

  // Exactly the parts this write may change, and how: everything else is byte-identical.
  async function wrongParts(bytes: Buffer, tmp: Buffer, m: Model) {
    const p = await changedParts(bytes, tmp)
    const rels = relsIn((p.after[m.part.rels] ?? '').toString(), m.part.path)
    const may = new Set([m.part.path, m.part.rels, 'xl/sharedStrings.xml', 'xl/styles.xml', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', '[Content_Types].xml', ...m.tables.map(t => t.path), ...rels.filter(r => /\/(comments|vmlDrawing)$/.test(r.type)).map(r => r.target)])
    const chain = m.book.rels.find(r => r.type.endsWith('/calcChain'))?.target
    const wrong = [...p.changed.filter(k => !may.has(k)), ...p.added.filter(k => k !== 'xl/sharedStrings.xml' && k !== m.part.rels).map(k => englishT('officeFiles:spreadsheet.write.partAdded', { part: k })), ...p.removed.filter(k => k !== chain).map(k => englishT('officeFiles:spreadsheet.write.partRemoved', { part: k }))]
    const s = (side: 'before' | 'after', k: string) => (p[side][k] ?? Buffer.alloc(0)).toString()
    // The workbook: only its recalculation flag and the list's filter name may change.
    const book = (xml: string) => xml
      .replace(/(<calcPr\b[^>]*?)\s+fullCalcOnLoad\s*=\s*(?:"[^"]*"|'[^']*')/, '$1')
      .replace(/<calcPr\s*\/>|<calcPr\s*>\s*<\/calcPr>/, '')
      .replace(/(<definedName\b([^>]*)>)([^<]*)(<\/definedName>)/g, (whole, open, attrs, value, close) => {
        if (attr(attrs, 'name') !== '_xlnm._FilterDatabase' || attr(attrs, 'localSheetId') !== String(m.part.index)) return whole
        // The independent feature model checks the fitted range. Every other name and attribute stays verbatim.
        const [prefix] = value.split(/\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+$/)
        return open + prefix + close
      })
    const writtenBook = s('after', 'xl/workbook.xml')
    if (!/<calcPr\b[^>]*?\sfullCalcOnLoad\s*=\s*(["'])(?:1|true)\1/.test(writtenBook)) wrong.push(englishT('officeFiles:spreadsheet.write.partRecalculationMissing', { part: 'xl/workbook.xml' }))
    if (book(s('before', 'xl/workbook.xml')) !== book(writtenBook)) wrong.push(englishT('officeFiles:spreadsheet.write.partBeyondRecalculation', { part: 'xl/workbook.xml' }))
    const strip = (x: string) => x.replace(/<(?:Relationship|Override)\b[^>]*(?:sharedStrings|calcChain)[^>]*\/>/g, '')
    for (const k of ['xl/_rels/workbook.xml.rels', '[Content_Types].xml']) if (strip(s('before', k)) !== strip(s('after', k))) wrong.push(k)
    // The list sheet's relationships: only links may be added.
    const keep = (x: string) => relsIn(x, m.part.path).filter(r => !r.type.endsWith('/hyperlink')).map(r => r.raw).sort().join('')
    if (keep(s('before', m.part.rels)) !== keep(s('after', m.part.rels))) wrong.push(englishT('officeFiles:spreadsheet.write.partBeyondLinks', { part: m.part.rels }))
    // A table: only its range and its filter's.
    const table = (x: string) => x.replace(/(<table\b[^>]*?)\s*\bref="[^"]*"/, '$1').replace(/(<autoFilter\b[^>]*?)\s*\bref="[^"]*"/, '$1')
    for (const t of m.tables) if (table(s('before', t.path)) !== table(s('after', t.path))) wrong.push(englishT('officeFiles:spreadsheet.write.partBeyondRange', { part: t.path }))
    return wrong
  }

  async function prepare(plan: unknown, { verify, tamper }: PrepareOptions = {}) {
    canWrite(path)
    const read = readOnce(path); const bytes = read.bytes
    if (checkedFingerprint && Array.isArray(plan) && plan.some(step => step?.row != null) && checkedFingerprint !== read.fp) {
      throw new SourceError('changed-since', { key: 'officeFiles:spreadsheet.write.changedSinceCheck' })
    }
    const startedFrom = lastRead ?? read.fp
    if (read.fp !== startedFrom) throw new SourceError('changed-since', { key: 'officeFiles:spreadsheet.write.changedSinceRead' })
    const tmp = tempBeside(path, '.tmp.xlsx')
    try {
      const m = await open(bytes)
      // A plan with nothing to write preserves the exact package, including unknown parts from the producer.
      const asItIs = async (changed: Value[], asked: boolean) => {
        writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 })
        if (tamper) await tamper(tmp)
        if (readOnce(tmp).fp !== read.fp) throw new SourceError('check-failed', { key: 'officeFiles:spreadsheet.write.emptyPlanChanged' })
        if (verify) await verify(snapshotOf(m.records), changed, { rows: m.records.map(({ id, row, fields }) => ({ id, row, fields })) })
        return { changed, fitted: [], discard: () => discardSourceCopy(tmp), commit(beforeSwap?: BeforeSourceSwap) {
          try {
            canWrite(path)
            if (readOnce(tmp).fp !== read.fp) throw new SourceError('check-failed', { key: 'officeFiles:spreadsheet.write.copyChanged' })
            if (readOnce(path).fp !== read.fp) throw new SourceError('changed-since', { key: 'officeFiles:spreadsheet.write.changedSinceReadShort' })
            lastRead = read.fp
            // A change that was asked for is kept for Undo as any write is, though the bytes are the same.
            const swapped = asked ? swapper(path, tmp, read.fp, bytes).commit(beforeSwap) : undefined
            return { changed, fitted: [], restore() { swapped?.restore() } }
          } finally { discardSourceCopy(tmp) }
        } }
      }
      const { wb, sheet, col, cols, sys } = m
      const headerRow = m.h
      checkPlan(plan, sys)
      const { ops, slots, moves } = resolvePlan(plan, m)
      // No steps, or steps that only say what their cells already say.
      if (ops.every(op => op.op === 'set' && !Object.keys(op.fields).length)) {
        return await asItIs([...new Map(ops.filter(op => !op.byRow).flatMap(op => op.ids).map(id => [lc(id), String(id)])).values()], ops.length > 0)
      }
      const before = await inspect(bytes)
      await guardMoves(ops, m, before)
      const fieldAt = Object.fromEntries(Object.entries(col).map(([k, c]) => [c, k]))
      const addr = (c: number, y: number) => `${colLetter(c)}${y}`
      // Row moves and copies look up the original text by cell address. Convert shared
      // formulas before moving their master so xlsx-populate doesn't erase its followers.
      const fm: Record<string, string> = {}
      const movesRows = plan.some(step => step.op !== 'set')
      // The rows there are before the write: the sheet's own, and any with a cell of its own (a
      // link can sit on a cell with no element).
      const rowsBefore = new Set<number>()
      sheet._rows.forEach((_, y) => rowsBefore.add(y))
      for (const [key, inspected] of Object.entries(before.cells)) {
        const separator = key.lastIndexOf('!')
        if (key.slice(0, separator) !== sheetName) continue
        const ref = key.slice(separator + 1), at = parseRef(ref)
        if (at) rowsBefore.add(at.r1)
        if (!inspected.formula) { keepAsWritten(sheet, ref, inspected); continue }
        fm[ref] = inspected.formula
        if (movesRows) {
          const cell = sheet.cell(ref)
          if (cell._formulaType === 'shared') {
            cell._formulaType = 'normal'
            cell._formula = inspected.formula
            delete cell._sharedFormulaId
            delete cell._formulaRef
          }
        }
      }
      const usedIn = (y: number) => cols.some(c => holds(sheet.row(y).cell(c)))
      const merged = (y: number) => before.features[`${sheetName}:merges`].split(' ').map(parseRef).find(p => p && p.r1 <= y && p.r2 >= y && p.c2 >= m.span.from && p.c1 <= m.span.to)
      const noRoom = (y: number, why?: string) => new SourceError('no-room', why === undefined
        ? { key: 'officeFiles:spreadsheet.room.noRoomBlank', params: { row: y } }
        : { key: contract.end === 'blank-row' ? 'officeFiles:spreadsheet.room.noRoomWhyBlank' : 'officeFiles:spreadsheet.room.noRoomWhy', params: { row: y, why } }, { row: y })
      // Where each cell's content came from, for its formula's last result (keepResults.ts): a
      // moved cell, the original cell it holds; a new or emptied one, null.
      const cameFrom = new Map<string, string | null>()
      const fresh = (c: number, y: number) => { cameFrom.set(addr(c, y), null) }
      // A cell with no look of its own has its row's: it keeps that in another row, and never
      // takes the one of the row it comes to.
      const lookFrom = (from: number, to: number) => {
        const was = sheet.row(from)._node.attributes
        if (was.s !== undefined && ['1', 'true'].includes(String(was.customFormat))) return Number(was.s)
        return sheet.row(to)._node.attributes.s === undefined ? undefined : 0
      }
      // A row's cells, look and row settings to another row, in the list's columns.
      const moveRow = (from: number, to: number, asIs: boolean) => {
        for (const c of cols) {
          const a = sheet.row(from).cell(c), b = sheet.row(to).cell(c); const f = fm[addr(c, from)]
          const source = cameFrom.has(addr(c, from)) ? cameFrom.get(addr(c, from))! : addr(c, from)
          cameFrom.set(addr(c, to), source)
          carryCell(a, b)
          b._styleId ??= lookFrom(from, to)
          // An array formula's range is where it is: it moves with the cell, whatever its text does.
          if (b._formulaRef !== undefined) b._formulaRef = moveFormula(String(b._formulaRef), addr(c, from), addr(c, to))
          if (f) { const t = asIs ? f : moveFormula(f, addr(c, from), addr(c, to)); b._formula = t; fm[addr(c, to)] = t } else delete fm[addr(c, to)]
          moveLink(sheet, addr(c, from), addr(c, to))
        }
        // The row's height and hidden state go as the file writes them. The library's own
        // accessors read customHeight="false" and hidden="false", as LibreOffice writes every
        // row, as true and false, so a moved row would gain a custom height of its own.
        const look = sheet.row(from)._node.attributes, onto = sheet.row(to)._node.attributes
        for (const k of ['ht', 'customHeight', 'hidden']) { if (k in look) onto[k] = look[k]; else delete onto[k] }
      }
      const emptyRow = (y: number) => {
        for (const c of cols) { const cell = sheet.row(y).cell(c); cell.value(undefined); forgetCell(cell); delete fm[addr(c, y)]; delete sheet._hyperlinks[addr(c, y)]; fresh(c, y) }
      }
      // The rows this write changes; every other row stays the file's own text (assembleSheet).
      const touched: TouchedRows = { whole: new Set(), cells: new Map(), sharedFormulasUnshared: movesRows, from: cameFrom }
      for (const op of ops) {
        const r = op.row
        if (op.op === 'add') touched.whole.add(r)
        if (op.op === 'add' && op.grow && op.t) touched.whole.add(op.D + 2)
        if (op.op === 'set') { const set = touched.cells.get(r) ?? new Set<number>(); for (const k of Object.keys(op.fields)) set.add(col[k]); touched.cells.set(r, set) }
        // A removal's moved rows are added as they move (below).
        if (op.op === 'remove') { touched.whole.add(r); if (!op.clear) touched.whole.add(op.B) }
      }
      for (const op of ops) {
        const r = op.row
        if (op.op === 'add') {
          // Adding fills the row after the data. If anything is below it in the list's columns,
          // such as a total, the row would have to be inserted, which also means moving what's
          // below and updating every formula that refers to it. The engine doesn't do that, except
          // for an Excel table's Total Row, which moves down as it does in Excel.
          // The new row needs a blank row under it too, or what's below would read as data.
          if (contract.end === 'blank-row') {
            for (const y of [r, r + 1]) if (usedIn(y)) throw noRoom(y)
          }
          if (op.grow && op.t) {
            const to = op.D + 2
            if (usedIn(to) || merged(to)) throw noRoom(to, englishT('officeFiles:spreadsheet.room.underTotalRow'))
            // The Total Row takes its own height and hidden state with it; a row under it with its
            // own would lose them, so Excel would have to push that row down, which the engine doesn't.
            const looks = before.features[`${sheetName}:rows`], below = looks[to]
            if (below !== undefined && below !== looks[op.D + 1]) throw noRoom(to, englishT('officeFiles:spreadsheet.room.underTotalRowLook'))
            moveRow(op.D + 1, to, true); emptyRow(op.D + 1)
            sheet.row(op.D + 1).hidden(false); sheet.row(op.D + 1).height(undefined)
          } else {
            // Formulas carried down every row, already in the row, are fine; anything else is in use.
            const carried = (c: number) => r - 1 > headerRow && fm[addr(c, r - 1)] && fm[addr(c, r)] === moveFormula(fm[addr(c, r - 1)], addr(c, r - 1), addr(c, r))
            const busy = cols.find(c => holds(sheet.row(r).cell(c)) && !carried(c))
            if (busy) throw noRoom(r, `${addr(busy, r)}`)
            const mergedRange = merged(r)
            if (mergedRange) throw noRoom(r, englishT('officeFiles:spreadsheet.room.merged', { range: refText(mergedRange) }))
          }
          // A new row looks like the last data row, and carries its formulas down. With no data
          // yet, it keeps the empty template row's own look, never the header's.
          for (const c of cols) {
            const cell = sheet.row(r).cell(c); const k = fieldAt[c]
            // A formula already filled down to this row, the one carried here, stays as it was,
            // with its last result; anything else on the row is new.
            const kept = !k && fm[addr(c, r - 1)] !== undefined && fm[addr(c, r)] === moveFormula(fm[addr(c, r - 1)], addr(c, r - 1), addr(c, r))
            if (!kept) { fresh(c, r); forgetCell(cell) }
            if (k) writeCell(sheet, col, r, k, op.fields[k] ?? null, sys)
            else if (r - 1 > headerRow && fm[addr(c, r - 1)]) { const t = moveFormula(fm[addr(c, r - 1)], `${colLetter(c)}${r - 1}`, `${colLetter(c)}${r}`); cell.formula(t); fm[addr(c, r)] = t }
            if (r - 1 > headerRow) cell._styleId = sheet.row(r - 1).cell(c)._styleId ?? lookFrom(r - 1, r)
          }
        } else if (op.op === 'set') {
          for (const [k, v] of Object.entries(op.fields)) { writeCell(sheet, col, r, k, v, sys); fresh(col[k], r) }
        } else if (op.clear) {
          emptyRow(r)
        } else {
          // Move every row below up by one, across the whole list: values, formulas, styles,
          // links and row settings. A Total Row's formulas move as they are. Then empty the
          // list's old last row.
          for (const c of cols) delete sheet._hyperlinks[addr(c, r)]
          // Two rows the sheet doesn't have, with no link on either, are both empty: moving one onto
          // the other changes nothing, and looking at them would add them to the sheet. Which rows
          // there are is taken before the moves, as moving a row looks at the one below it.
          const present = new Set<number>()
          sheet._rows.forEach((_, y) => present.add(y))
          for (const ref of Object.keys(sheet._hyperlinks)) { const p = parseRef(ref); if (p) present.add(p.r1) }
          for (let y = r; y < op.B; y++) if (present.has(y) || present.has(y + 1)) { moveRow(y + 1, y, Boolean(op.t && y + 1 === op.B)); touched.whole.add(y) }
          emptyRow(op.B); sheet.row(op.B).hidden(false); sheet.row(op.B).height(undefined)
        }
      }
      const { buffer, fitted } = await assemble(bytes, await wb.outputAsync({ type: 'nodebuffer' }), m, moves, touched)
      writeFileSync(tmp, buffer)
      await keepResults(bytes, tmp, { sheet: sheetName, from: cameFrom })
      // Tests only: change the copy before it's checked, to prove the check refuses it.
      if (tamper) await tamper(tmp)

      // The check on the copy: exactly the intended change. Every cell of the list must be what
      // the plan says it should be (value, formula, style, link and rich text alike); nothing
      // else in the file may change, cell by cell and part by part; and the list's ranges, notes
      // and row settings must have moved exactly as the rows did. Every row the plan reached is
      // checked, including one an add used and a later remove emptied again.
      const { bytes: written, fp: writtenFp } = readOnce(tmp)
      const after = await inspect(written)
      const expected = expectedCells(before, m, ops, rowsBefore)
      const listCells = Object.keys(expected)
      const got = (k: string) => ({ ...(after.cells[k] ?? { value: null, formula: null, link: null, rich: null }), style: after.styleOf(k) })
      const wrongCells = listCells.filter(k => !sameCell(expected[k], got(k))).map(k => `${k}: expected ${JSON.stringify(brief(expected[k]))}, got ${JSON.stringify(brief(after.cells[k]))}`)
      const d = diff(before, after, listCells)
      const want = expectedFeatures(before, m, moves, await requiredXml(m.zip, m.part.path))
      const wrongFeatures = Object.keys({ ...want, ...after.features })
        .filter(k => !/:hyperlinks$/.test(k) && k !== 'notes')
        .filter(k => JSON.stringify(want[k]) !== JSON.stringify(after.features[k]))
        .map(k => `${k}: ${JSON.stringify(after.features[k])}`)
      const parts = await wrongParts(bytes, written, m)
      if (wrongCells.length || d.unintended.length || wrongFeatures.length) throw new SourceError('check-failed', { key: 'officeFiles:spreadsheet.write.notExact' }, { cells: wrongCells, elsewhere: d.unintended, features: wrongFeatures, parts })
      if (parts.length) throw new SourceError('check-failed', { key: 'officeFiles:spreadsheet.write.otherParts' }, { parts })
      // Track each row across insertions and removals, so a write can repair one problem
      // while another pre-existing problem remains on that same row (REQ-012).
      const now = await open(written)
      const originOf = new Map(slots.map((slot, index) => [m.h + 1 + index, slot.orig]))
      const existing = new Map<number, WorkbookProblem[]>()
      for (const issue of problemsIn(m)) {
        const prior = existing.get(issue.row)
        if (prior) prior.push(issue)
        else existing.set(issue.row, [issue])
      }
      const nowProblems = problemsIn(now)
      // A new value with a problem is a new problem, whatever the cell held before.
      const valuesAt = (model: Model) => new Map(model.records.map(record => [record.row, record.fields]))
      const wasAt = valuesAt(m), isAt = valuesAt(now)
      const broken = nowProblems.filter(issue => {
        if (notRead(issue)) return false
        const origin = originOf.get(issue.row)
        return origin == null || !existing.get(origin)?.some(prior => prior.field === issue.field && prior.problem === issue.problem
          && isDeepStrictEqual(wasAt.get(origin)![issue.field!], isAt.get(issue.row)![issue.field!]))
      })
      const present = new Set(now.records.map(row => row.row))
      slots.forEach((slot, index) => {
        const row = m.h + 1 + index
        if (slot.record && !present.has(row)) broken.push({ row, id: null, field: identifier, problem: REQUIRED })
      })
      if (broken.length) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.write.breaksRules' }, broken)
      // What changed, by the snapshot's keys: each step's row, and for a row named by number,
      // every row of its identifier whose key or values changed.
      const oldOwners = new Map<string, string>(), newOwners = new Map<string, string>()
      const was = snapshotOf(m.records, oldOwners), is = snapshotOf(now.records, newOwners)
      const changed: Value[] = []
      const groups = new Set<string>()
      for (const op of ops) {
        if (op.byRow) { for (const id of op.ids) groups.add(lc(id)); continue }
        for (const id of op.ids) if (!changed.some(x => lc(x) === lc(id))) changed.push(op.op === 'add' ? id : String(id))
      }
      // Generated labels can move when any literal identifier claims or releases
      // their suffix. Ordinary rows retain their identifier from the plan above.
      for (const [key, owner] of [...oldOwners, ...newOwners]) {
        const generated = lc(key) !== owner
        if ((generated || groups.has(owner)) && was[key] !== is[key] && !changed.includes(key)) changed.push(key)
      }
      // verify also gets the copy's rows as a read would give them, with each one's row number, so
      // rows sharing an identifier or missing one are judged one by one, never grouped.
      if (verify) await verify(is, changed, { rows: now.records.map(({ id, row, fields: f }) => ({ id, row, fields: f })) })
      // The copy, parsed from its bytes as read back: once swapped in, the next read needn't parse it.
      const parsedCopy = summaryOf(now, { problems: structuredClone(nowProblems), snapshot: { ...is } }), copyFormulas = formulaCellsOf(after.cells)
      keepParsed(parsedKey(), writtenFp, parsedCopy, parsedCopy.records.length + 1)
      keepParsed(formulaKey(path), writtenFp, copyFormulas, copyFormulas.length + 1)
      const sw = swapper(path, tmp, startedFrom, written)
      return {
        changed, fitted,
        commit(beforeSwap?: BeforeSourceSwap) {
          // A refused swap (the file open in Excel, read-only, or changed) leaves no copy behind.
          let done
          try { done = sw.commit(beforeSwap) } catch (e) { discardSourceCopy(tmp); throw e }
          moveOn(startedFrom, done.fp)
          return { changed, fitted, restore() { done.restore(); moveOn(done.fp, startedFrom) } }
        },
        discard() { sw.discard() },
      }
    } catch (e) { discardSourceCopy(tmp); throw e }
  }

  async function discovery(m: Model) {
    const headers = m.cols.map(c => shownText(m.sheet.row(m.h).cell(c), m.sys).trim())
    const examples = m.records.map(record => m.cols.map(c => {
      const cell = m.sheet.row(record.row).cell(c)
      const value = plainValue(cell.value())
      return typeof value === 'number' && isDateFormat(cell.style('numberFormat') || 'General')
        ? m.sys.fromSerial(value) ?? value : value
    }))
    const tables = await Promise.all(Object.values(m.book.sheets).map(async part =>
      tablesOf(m.zip, relsIn(await textOf(m.zip, part.rels), part.path))))
    return {
      sheets: Object.keys(m.book.sheets), tables: tables.flat().map(table => table.name ?? table.displayName),
      // Sheets that look alike, such as copies of one list by month, and the one named latest.
      lookAlike: lookAlikeGroups(headingsOf(m)).map(sheets => ({ sheets, latest: latestSheet(sheets) })),
      columns: Object.fromEntries(Object.entries(m.col).map(([key, c]) => [fields[key].column, colLetter(c)])),
      list: `${colLetter(m.span.from)}:${colLetter(m.span.to)}`, ...discoverColumns(headers, examples),
    }
  }
  // Each sheet's headings on the list's header row, left to right, blanks left out: what tells
  // look-alike sheets (lookAlike.ts).
  function headingsOf(m: Model) {
    const out: Record<string, string[]> = {}
    for (const name of Object.keys(m.book.sheets)) {
      const sheet = m.wb.sheet(name)
      if (!sheet) continue
      const width = sheet.usedRange()?.endCell().columnNumber() ?? 0
      const row: string[] = []
      for (let c = 1; c <= width; c++) { const heading = shownText(sheet.row(m.h).cell(c), m.sys).trim(); if (heading) row.push(heading) }
      out[name] = row
    }
    return out
  }

  // Everything a read, a check, a snapshot or the value lists give, from one parse, as plain data:
  // kept by the file's fingerprint, so the same bytes are never parsed twice (parsedSources.ts).
  const parsedKey = () => JSON.stringify(['spreadsheet', resolve(target(path)), contract])
  function summaryOf(m: Model, known: { problems?: WorkbookProblem[]; snapshot?: Record<string, string> } = {}) {
    let values: { ok: Record<string, Scalar> } | { error: ReturnType<typeof plainError> }
    // Only what is wrong with the file is kept as the values' error: anything else is a fault here.
    try { values = { ok: valuesOf(m) } } catch (error) { if (!(error instanceof SourceError)) throw error; values = { error: plainError(error) } }
    return { records: m.records.map(({ id, row, fields }) => ({ id, row, fields })), problems: known.problems ?? problemsIn(m),
      snapshot: known.snapshot ?? snapshotOf(m.records), allowed: m.allowed, values, headings: headingsOf(m) }
  }
  type Summary = ReturnType<typeof summaryOf>
  const summary = () => parsedSourceAsync(path, parsedKey(), async bytes => summaryOf(await open(bytes)), (s: Summary) => s.records.length + 1)
  function valuesOf({ wb, sys }: Model) {
    const out: Record<string, Scalar> = {}
    for (const [k, d] of Object.entries(contract.values ?? {})) {
      let cell
      if (d.name) try { cell = wb.definedName(d.name) } catch { /* A name the library can't follow, such as one of a formula: there's no cell. */ }
      else if (d.cell && /^\$?[A-Z]{1,3}\$?[1-9]\d{0,6}$/.test(d.cell)) cell = wb.sheet(d.sheet ?? sheetName)?.cell(d.cell)
      if (cell && typeof cell === 'object' && 'startCell' in cell) cell = cell.startCell()
      if (!cell || typeof cell !== 'object') throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.valueMissing', params: { name: k, where: d.name ?? `${d.sheet ?? sheetName}!${d.cell}` } })
      let v: Scalar = plainValue(cell.value()) ?? null
      if (d.type === 'date' && typeof v === 'number') v = sys.fromSerial(v) ?? v
      out[k] = v
    }
    return out
  }

  return {
    /** What a read gives, parsed once per fingerprint (the parse worker sends it back to be kept). */
    async summary() { return { key: parsedKey(), ...(await summary()) } },
    parsedKey,
    async discoverBytes(bytes: Buffer) { return discovery(await open(bytes)) },
    async inspectRows(bytes: Buffer) {
      const model = await open(bytes)
      return {
        rows: model.records.map(({ id, fields }) => ({ id, fields })),
        problems: problemsIn(model), snapshot: snapshotOf(model.records), allowed: model.allowed,
        columns: Object.fromEntries(Object.entries(model.col).map(([k, c]) => [fields[k].column, colLetter(c)])),
      }
    },
    spec: () => ({ kind: 'spreadsheet', file: basename(path), sheet: sheetName, identifier, target: resolve(target(path)) }),
    async discover() { return discovery(await open(readOnce(path).bytes)) },
    /** Each sheet's headings on the list's header row, from the parse a read keeps (REQ-031.9). */
    async headings() { return structuredClone((await summary()).value.headings) },
    // Each hands out its own copy, so a caller changing what it got changes nothing kept.
    async read() { const { value, fp } = await summary(); lastRead = fp; return structuredClone(value.records.map(({ id, fields }) => ({ id, fields }))) },
    async check({ remember = true } = {}) {
      const { value, fp } = await summary()
      if (remember) checkedFingerprint = fp
      return structuredClone(value.problems)
    },
    async snapshot() { return { ...(await summary()).value.snapshot } },
    // The values a choice allows now, including any read from a list in the workbook.
    async allowed() { return structuredClone((await summary()).value.allowed) },
    // Single values the contract names outside the list, such as a monthly income on a settings
    // sheet: "values": { "income": { "name": "Income" } } or { "sheet": "Settings", "cell": "B1" }.
    // Read only.
    async values() {
      const { values } = (await summary()).value
      if ('error' in values) throw fromPlainError(values.error)
      return structuredClone(values.ok)
    },

    // Creates the file from the contract when the user starts without one (§3.15.2): the title,
    // the headers, and one empty row carrying each field's format, so the first row added looks
    // right. Never replaces a file.
    async create({ title }: { title?: string } = {}) {
      if (existsSync(path)) throw new SourceError('exists', { key: 'officeFiles:spreadsheet.write.exists', params: { file: basename(path) } })
      const headerRow = contract.headerRow ?? 1
      const wb = await XlsxPopulate.fromBlankAsync()
      const sheet = wb.sheet(0).name(sheetName)
      if (title && headerRow > 1) sheet.cell('A1').value(title).style({ bold: true, fontSize: 14 })
      Object.values(fields).forEach((f, i) => {
        sheet.row(headerRow).cell(i + 1).value(f.column).style('bold', true)
        sheet.column(i + 1).width(f.width ?? Math.max(12, f.column.length + 4))
        const fmt = f.numberFormat ?? (f.type === 'date' ? 'd mmm yyyy' : f.type === 'number' && f.decimals !== undefined ? (f.decimals ? `0.${'0'.repeat(f.decimals)}` : '0') : null)
        if (fmt) sheet.row(headerRow + 1).cell(i + 1).style('numberFormat', fmt)
      })
      // The headers stay in view as the list grows, unless the contract says otherwise.
      if (contract.freezeHeader !== false) sheet.freezePanes(0, headerRow)
      const tmp = tempBeside(path, '.tmp.xlsx')
      try {
        await wb.toFileAsync(tmp)
        const made = readOnce(tmp)
        if ((await open(made.bytes)).records.length) throw new SourceError('check-failed', { key: 'officeFiles:spreadsheet.write.newFileHasRows' })
        // A link fails if a file appeared meanwhile, so one is never replaced.
        try { placeNew(tmp, path) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new SourceError('exists', { key: 'officeFiles:spreadsheet.write.exists', params: { file: basename(path) } }); throw e }
        lastRead = made.fp
        return { created: basename(path) }
      } finally { discardSourceCopy(tmp) }
    },

    // The copy written and checked, verify called, not swapped in: commit() swaps it in.
    prepare,
    // verify(snapshot, changed, { rows }), from CoOperate, sees the copy's records before the swap
    // and can refuse it.
    async write(plan: unknown, opts: PrepareOptions = {}) {
      const p = await prepare(plan, opts)
      const { changed, fitted } = p.commit()
      return { changed, fitted }
    },
  }
}
