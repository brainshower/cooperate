// A CSV connector driven by the same contract format as the spreadsheet engine (format "csv").
// Writes are surgical (POC 1): every record the plan doesn't touch is kept byte for byte, so
// quoting, spacing, each line's own ending, the BOM, the encoding and the final newline never
// change. A set rewrites only the cells it names. Then the safe-write steps (kit/file-safety.mjs):
// change a copy, check it, check the original hasn't changed since it was read, and swap it in.
//
// The file is read the way Excel reads it:
//   - encoding: UTF-8 (with or without a BOM), UTF-16 LE or BE (with a BOM), or Windows-1252 (bytes
//     that aren't UTF-8). Records are written back in the file's own encoding. When the encoding
//     can't be told for sure, the file is read but never written (unknown-encoding).
//   - a quote is special only at the start of a field (RFC 4180), so 55" TV is just text;
//   - a line ends at CRLF, LF or CR. A new line gets the file's most common ending;
//   - Excel's "sep=;" first line sets the delimiter and comes before the header; it's kept.
//   - a line of only delimiters (",,,", Excel's empty rows) isn't a record; it's kept as it is;
//   - a header the contract uses that's there twice is a contract error, never a guess.
//
// The file's dialect comes from the contract, and every setting is optional:
//   delimiter   one character, such as ",", ";", "\t" or "|". Left out: the "sep=" line, or else
//               detected from the header line (the one that splits it into the most fields; a
//               comma when none does better).
//   decimal     "." (the default) or ",": the decimal mark of number fields. The other mark is
//               read as a thousands separator, only where it groups digits in threes.
//   dateFormat  e.g. "DD.MM.YYYY", "MM/DD/YYYY", "D.M.YYYY". Left out: "YYYY-MM-DD". Date
//               fields read as "YYYY-MM-DD" and are written back in the file's format. A cell
//               with a time of day, or in any other form, is a problem.
//   yesno       [yes word, no word] for every `yesno` field without `values` of its own. Left
//               out: "yes" and "no".
//   encoding    "utf-8", "utf-16le", "utf-16be" or "windows-1252": forces one, instead of detecting.
// Field settings this engine adds: `decimals: n` on a number (read rounded to n places, written
// with exactly n), and the `yesno` type with `values: [yes word, no word]` of its own.
//
// Identifiers are compared as trimmed text, ignoring case. A record's id (in read, check and
// `changed`) is String(value) of its identifier, trimmed, as the file has it. check() also gives
// each problem's `row`: the record's position in the file, as Excel numbers it (the header is row
// 1 when it's the first line; a "sep=" line isn't counted). A set or remove may name a `row`
// instead of an id, but only a row check() reports with a duplicate or missing identifier.
//
// Text that starts with =, +, -, @, a tab or a CR is written with a leading ' so a spreadsheet
// never runs it as a formula, and that mark is taken off again on read: the round trip is exact.
//
// Writes: prepare(plan, opts) -> { changed, commit, discard }; commit() -> { changed, restore };
// write(plan, opts) = prepare, then commit, and returns { changed }.
import { isDeepStrictEqual } from 'node:util'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { englishT } from '../../../../shared/i18n'
import { discoverColumns } from '../discovery'
import { decodeFile, ENCODING_NAMES } from './encoding'
import { allowedChoice } from '../../../../shared/choices'
import { records, blank, colLetter, quoteCell, escapeFormula, unescapeFormula } from './records'
export { detectDelimiter } from './records'
import { dateCodec, fixed, ISO_DAY, numberReader, plainNumber, round, validDay } from './values'
import { SourceError, readOnce, canWrite, discardSourceCopy, tempBeside, swapper, target, type BeforeSourceSwap } from '../../safeWrite'
import { fingerprintOf } from '../../fileSafety'
import { keepParsed, parsedSource } from '../../parsedSources'

export { SourceError }


interface CsvField {
  column: string
  type: string
  format?: string
  required?: boolean
  allowed?: string[]
  allowedFrom?: string
  values?: string[]
  separator?: string
  whole?: boolean
  decimals?: number
  min?: number
  max?: number
}

export interface CsvContract {
  format?: 'csv' | 'tsv'
  identifier: string
  fields: Record<string, CsvField>
  delimiter?: string
  decimal?: string
  decimalSeparator?: string
  encoding?: string
  dateFormat?: string
  yesno?: string[]
  headerRow?: number
}

type CsvValue = string | number | boolean | null | string[]
type CsvFields = Record<string, CsvValue>
interface CsvRow {
  id: string | null
  row: number
  fields: CsvFields
}
interface ParsedRow extends CsvRow {
  index: number
  bad: Record<string, string>
}

type CsvStep =
  | { op: 'add'; fields: Record<string, unknown>; row?: never }
  | { op: 'set'; id?: string | number; row?: number; fields: Record<string, unknown> }
  | { op: 'remove'; id?: string | number; row?: number }

type ParsedRecord = ReturnType<typeof records>[number]
interface PlannedRecord extends ParsedRecord {
  i: number
  data: boolean
  touched?: boolean
  removed?: boolean
}

interface PrepareOptions {
  tamper?: (copyPath: string) => void | Promise<void>
  verify?: (snapshot: Record<string, string>, changed: string[], extra: { rows: CsvRow[] }) => void | Promise<void>
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DELIMITERS = [',', ';', '\t', '|']
const SEP_LINE = /^sep=([^\r\n])(\r\n|\n|\r|$)/i

const textual = (f: CsvField) => !['number', 'date', 'yesno'].includes(f.type)

const norm = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim().toLowerCase())
const idForm = (v: unknown) => (v === null || v === undefined || Number.isNaN(v) ? null : String(v).trim())
// ---- The connector ----------------------------------------------------------------------------
export function csvConnector(path: string, contract: CsvContract) {
  const { headerRow = 1, identifier, fields } = contract
  const decimal = contract.decimal ?? contract.decimalSeparator ?? '.'
  const file = basename(path)
  let checkedFingerprint: string | null = null
  let lastRead: string | null = null

  // Settings a CSV file can't honour are a contract error, not a crash.
  function checkContract() {
    if (contract.delimiter !== undefined && (typeof contract.delimiter !== 'string' || contract.delimiter.length !== 1 || /["\r\n]/.test(contract.delimiter))) throw new SourceError('contract', { key: 'engines:csv.delimiterOneChar' })
    if (decimal !== '.' && decimal !== ',') throw new SourceError('contract', { key: 'engines:csv.decimalMark' })
    if (contract.encoding !== undefined && !Object.hasOwn(ENCODING_NAMES, String(contract.encoding).toLowerCase())) throw new SourceError('contract', { key: 'engines:csv.encodingNames' })
    if (!fields[identifier]) throw new SourceError('contract', { key: 'engines:shared.identifierNotField', params: { identifier } })
    if (contract.yesno !== undefined && !(Array.isArray(contract.yesno) && contract.yesno.length === 2)) throw new SourceError('contract', { key: 'engines:csv.yesnoWords' })
    for (const f of Object.values(fields)) {
      if (f.allowedFrom) throw new SourceError('contract', { key: 'engines:csv.choicesFromSheet', params: { column: f.column } })
      if (f.type === 'choice' && !Array.isArray(f.allowed)) throw new SourceError('contract', { key: 'engines:csv.choiceNoAllowed', params: { column: f.column } })
      if (f.type === 'yesno' && f.values !== undefined && !(Array.isArray(f.values) && f.values.length === 2)) throw new SourceError('contract', { key: 'engines:csv.yesnoValues', params: { column: f.column } })
    }
  }
  const forcedEncoding = () => (contract.encoding === undefined ? undefined : ENCODING_NAMES[String(contract.encoding).toLowerCase()])
  const readNumber = numberReader(decimal)
  const yesno = (f: CsvField) => f.values ?? contract.yesno ?? ['yes', 'no']
  const itemsIn = (f: CsvField, text: string) => text.split(f.separator ?? ',').map(s => s.trim()).filter(Boolean)
  const itemsText = (f: CsvField, items: readonly unknown[]) => items.join(f.separator ?? ', ')

  // One cell as the contract reads it, and the problem if it doesn't parse.
  function readCell(f: CsvField, cellText: string | undefined, codec: ReturnType<typeof dateCodec>): { v: CsvValue; bad?: string } {
    if (cellText === undefined || cellText === '') return { v: null }
    const text = textual(f) ? unescapeFormula(cellText) : cellText
    switch (f.type) {
      case 'number': {
        let v = readNumber(text); if (!Number.isFinite(v)) v = NaN
        if (!Number.isNaN(v) && f.decimals !== undefined) v = round(v, f.decimals)
        return { v }
      }
      case 'list': return { v: itemsIn(f, text) }
      // A choice typed in another case reads as the allowed value.
      case 'choice': return { v: allowedChoice(f.allowed!, text) ?? text }
      case 'date': { const v = codec.read(text.trim()); return v === undefined ? { v: text, bad: englishT('engines:csv.notADate') } : { v } }
      case 'yesno': {
        const i = yesno(f).findIndex(w => w.toLowerCase() === text.trim().toLowerCase())
        return i < 0 ? { v: text, bad: englishT('engines:csv.notWords', { words: yesno(f) }) } : { v: i === 0 }
      }
      default: return { v: text }
    }
  }
  // One value as the file writes it, before quoting. `was` is the cell's text before the change.
  function writeCell(f: CsvField, v: unknown, codec: ReturnType<typeof dateCodec>, was: string) {
    if (v === null || v === undefined) return ''
    if (f.type === 'number' && typeof v === 'number') {
      // Never an exponent, unless the cell already had one.
      let s
      if (f.decimals !== undefined) s = fixed(round(v, f.decimals), f.decimals)
      else if (/^[^eE]*\d[eE][+-]?\d/.test(was.trim())) { s = v.toExponential(); if (/E/.test(was)) s = s.toUpperCase() }
      else s = plainNumber(v)
      return decimal === ',' ? s.replace('.', ',') : s
    }
    if (f.type === 'date') return codec.write(String(v))
    if (f.type === 'yesno' && typeof v === 'boolean') return yesno(f)[v ? 0 : 1]
    const s = f.type === 'list' && Array.isArray(v) ? itemsText(f, v) : String(v)
    return textual(f) ? escapeFormula(s) : s
  }

  // The file, parsed from exactly these bytes.
  function load(bytes: Buffer) {
    checkContract()
    const codec = dateCodec(contract.dateFormat)
    const enc = decodeFile(bytes, forcedEncoding())
    const { text } = enc
    const sepMatch = SEP_LINE.exec(text)
    const sep = sepMatch ? { raw: sepMatch[0], delimiter: sepMatch[1] } : null
    if (sep && contract.delimiter !== undefined && contract.delimiter !== sep.delimiter) throw new SourceError('contract', { key: 'engines:csv.delimiterMismatch', params: { file, found: sep.delimiter, declared: contract.delimiter } })
    const from = sep ? sep.raw.length : 0
    let delimiter = contract.delimiter ?? sep?.delimiter
    if (!delimiter) {
      // The delimiter that splits the header record into the most fields.
      delimiter = ','; let most = 1
      for (const d of DELIMITERS) {
        let n = 0; try { n = records(text, d, from, headerRow)[headerRow - 1]?.cells.length ?? 0 } catch { n = 0 }
        if (n > most) { delimiter = d; most = n }
      }
    }
    const recs = records(text, delimiter, from, Infinity, file)
    const header = recs[headerRow - 1]
    if (header === undefined) throw new SourceError('contract', { key: 'engines:csv.noHeader', params: { file } })
    const names = header.cells.map(c => c.value.trim())
    const col: Record<string, number> = Object.create(null)
    for (const [k, f] of Object.entries(fields)) { const i = names.indexOf(f.column); if (i < 0) throw new SourceError('contract', { key: 'engines:csv.columnMissing', params: { column: f.column } }); col[k] = i }
    // A header the contract uses that's there twice, such as two Phone columns, is never guessed.
    const at = (c: string) => names.flatMap((x, i) => (x === c ? [i] : []))
    const twice = [...new Set(Object.values(fields).map(f => f.column))].filter(c => at(c).length > 1).map(c => `"${c}" (${at(c).map(i => colLetter(i) + headerRow).join(', ')})`)
    if (twice.length) throw new SourceError('contract', { key: 'engines:csv.headedTwice', params: { columns: twice, file } }, { twice })
    const idOf = (cells: ParsedRecord['cells']) => idForm(readCell(fields[identifier], cells[col[identifier]]?.value, codec).v)
    const rows: ParsedRow[] = []
    recs.forEach((rec, i) => {
      if (i < headerRow || blank(rec, delimiter)) return
      const out: CsvFields = {}; const bad: Record<string, string> = Object.create(null)
      for (const [k, f] of Object.entries(fields)) { const c = readCell(f, rec.cells[col[k]]?.value, codec); out[k] = c.v; if (c.bad) bad[k] = c.bad }
      rows.push({ id: idForm(out[identifier]), index: i, row: i + 1, fields: out, bad })
    })
    const common = (() => {
      const n = new Map(); for (const e of [sepMatch?.[2], ...recs.map(r => r.eol)]) if (e) n.set(e, (n.get(e) ?? 0) + 1)
      let best = '\n'; let most = 0; for (const e of ['\r\n', '\n', '\r']) if ((n.get(e) ?? 0) > most) { best = e; most = n.get(e) }
      return best
    })()
    const finalEol = recs[recs.length - 1].eol !== ''
    return { enc, sep, delimiter, recs, width: names.length, col, rows, idOf, codec, common, finalEol }
  }
  // Each record's own bytes (its text and its line ending), sliced from the file's raw bytes.
  function slices(f: ReturnType<typeof load>, bytes: Buffer) {
    const len = (s: string) => f.enc.codec.encode(s)?.length ?? NaN
    let at = f.enc.bom.length + (f.sep ? len(f.sep.raw) : 0)
    const out = f.recs.map(r => { const t = len(r.text); const e = len(r.eol); const s = { text: bytes.subarray(at, at + t), eol: bytes.subarray(at + t, at + t + e) }; at += t + e; return s })
    return at === bytes.length ? out : null
  }

  const problemsOf = ({ fields: f0, bad }: ParsedRow) => {
    const p = []
    for (const [k, f] of Object.entries(fields)) {
      const v = f0[k]
      if (v === null || v === undefined) { if (f.required || k === identifier) p.push({ field: k, problem: englishT('engines:shared.required') }); continue }
      if (bad[k]) { p.push({ field: k, problem: bad[k] }); continue }
      if (f.type === 'choice' && !f.allowed?.some(option => option === v)) p.push({ field: k, problem: englishT('engines:csv.notOneOf', { allowed: f.allowed!.join(', ') }) })
      if (f.type === 'number' && (typeof v !== 'number' || Number.isNaN(v) || (f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max) || (f.whole && !Number.isInteger(v)))) p.push({ field: k, problem: englishT('engines:csv.notValidNumber') })
      if (f.format === 'email' && !EMAIL.test(String(v))) p.push({ field: k, problem: englishT('engines:csv.notEmail') })
    }
    return p
  }
  // Identifiers that more than one record has (ignoring case and spaces).
  const duplicates = (rows: ParsedRow[]) => {
    const seen = new Map<string, number>()
    for (const r of rows) if (r.id !== null) seen.set(norm(r.id), (seen.get(norm(r.id)) ?? 0) + 1)
    return new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k))
  }
  const problems = (rows: ParsedRow[]) => {
    const dup = duplicates(rows)
    return rows.flatMap(r => [...problemsOf(r), ...(dup.has(norm(r.id)) ? [{ field: identifier, problem: englishT('engines:shared.usedTwice') }] : [])].map(p => ({ id: r.id, row: r.row, ...p })))
  }
  // Records keyed by identifier. Records that share one (or have none, key "") are one entry, a
  // list of their fields in file order, so a change to any of them shows under that key.
  const snapshotOf = (rows: ParsedRow[]) => {
    const groups = new Map<string, { key: string; list: CsvFields[] }>()
    for (const r of rows) { const n = norm(r.id); if (!groups.has(n)) groups.set(n, { key: r.id ?? '', list: [] }); groups.get(n)!.list.push(r.fields) }
    return Object.fromEntries([...groups.values()].map(g => [g.key, JSON.stringify(g.list.length === 1 ? g.list[0] : g.list)]))
  }

  // The plan's own mistakes, before the file is touched.
  const planError = (n: number, why: string) => new SourceError('invalid-plan', { key: 'engines:csv.planStep', params: { step: n + 1, file, why } })
  function checkPlan(plan: unknown): asserts plan is CsvStep[] {
    if (!Array.isArray(plan)) throw new SourceError('invalid-plan', { key: 'engines:csv.planList', params: { file } })
    plan.forEach((s, n) => {
      if (!s || typeof s !== 'object') throw planError(n, englishT('engines:csv.plan.notStep'))
      if (!['add', 'set', 'remove'].includes(s.op)) throw planError(n, englishT('engines:csv.plan.badOp', { op: String(s.op) }))
      if (s.op !== 'add') {
        const byId = s.id !== undefined && s.id !== null; const byRow = s.row !== undefined && s.row !== null
        if (byId === byRow) throw planError(n, englishT('engines:csv.plan.idOrRow'))
        if (byRow && !Number.isInteger(s.row)) throw planError(n, englishT('engines:csv.plan.notRowNumber', { row: String(JSON.stringify(s.row)) }))
      }
      if (s.op === 'remove') return
      if (!s.fields || typeof s.fields !== 'object' || Array.isArray(s.fields)) throw planError(n, englishT('engines:csv.plan.noFields'))
      if (s.op === 'set' && !Object.keys(s.fields).length) throw planError(n, englishT('engines:csv.plan.noChange'))
      for (const [k, v] of Object.entries(s.fields)) {
        const f = fields[k]
        if (!f) throw planError(n, englishT('engines:csv.plan.notField', { field: k, file }))
        checkValue(f, v)
      }
      if (s.op === 'add' && !idForm(s.fields[identifier])) throw planError(n, englishT('engines:csv.plan.newNeedsId', { identifier }))
    })
  }
  // Values the file can't hold faithfully.
  function checkValue(f: CsvField, v: unknown) {
    const no = (why: string) => { throw new SourceError('invalid-value', { key: 'engines:csv.cellProblem', params: { column: f.column, why } }) }
    if (v === null || v === undefined) return
    if (typeof v === 'number' && !Number.isFinite(v)) no(englishT('engines:csv.value.notFinite', { value: String(v) }))
    if (Array.isArray(v) && f.type === 'list') {
      for (const x of v) if (!['string', 'number'].includes(typeof x) || (typeof x === 'number' && !Number.isFinite(x))) no(englishT('engines:csv.value.listItem'))
      // Items are read back by splitting at the separator: one that would come back as others, or
      // changed, or not at all, can't be held.
      if (JSON.stringify(itemsIn(f, itemsText(f, v))) !== JSON.stringify(v.map(String))) no(englishT('engines:csv.value.listItemChanged', { separator: f.separator ?? ',' }))
      return
    }
    if (!['string', 'number', 'boolean'].includes(typeof v)) no(englishT('engines:csv.value.kind'))
    if (f.type === 'date' && typeof v === 'string') { const m = ISO_DAY.exec(v); if (m && !validDay(Number(m[1]), Number(m[2]), Number(m[3]))) no(englishT('engines:csv.value.noSuchDay', { value: v })) }
  }

  async function prepare(plan: unknown, { verify, tamper }: PrepareOptions = {}) {
    checkPlan(plan)
    const { bytes, fp } = readOnce(path)
    if (checkedFingerprint && Array.isArray(plan) && plan.some(step => step?.row != null) && checkedFingerprint !== fp) {
      throw new SourceError('changed-since', { key: 'engines:shared.changedSinceChecked' })
    }
    const startedFrom = lastRead ?? fp
    if (fp !== startedFrom) throw new SourceError('changed-since', { key: 'engines:shared.changedSinceRead' })
    canWrite(path)
    const f = load(bytes)
    if (!f.enc.sure) throw new SourceError('unknown-encoding', { key: 'engines:csv.encodingUnsure', params: { file } })
    if (!f.enc.faithful) throw new SourceError('unknown-encoding', { key: 'engines:csv.encodingUnfaithful', params: { file, encoding: f.enc.codec.label } })
    const { recs, col, width, delimiter, codec } = f

    // The plan, step by step, over the file's records. Each entry keeps its cells as written.
    const entries: PlannedRecord[] = recs.map((r, i) => ({ i, cells: r.cells.map(c => ({ ...c })), text: r.text, eol: r.eol, data: i >= headerRow && !blank(r, delimiter) }))
    const added: PlannedRecord[] = []
    const idNow = (e: PlannedRecord) => f.idOf(e.cells)
    const live = () => [...entries, ...added].filter(e => e.data && !e.removed)
    const dupNow = duplicates(f.rows)
    const fixable = new Set(f.rows.filter(r => r.id === null || dupNow.has(norm(r.id))).map(r => r.row))
    const touchedIds: string[] = []; const touch = (e: PlannedRecord) => touchedIds.push(norm(idNow(e)))
    // A choice is written in its allowed spelling, unless its cell already says it.
    const newValues = (e: PlannedRecord, given: Record<string, unknown>) => Object.fromEntries(Object.entries(given).flatMap(([k, v]) => {
      const f = fields[k]
      const m = f.type === 'choice' && typeof v === 'string' ? allowedChoice(f.allowed!, v) : undefined
      if (m === undefined) return [[k, v]]
      return readCell(f, e.cells[col[k]]?.value, codec).v === m ? [] : [[k, m]]
    }))
    // A new value is quoted when the file quotes that cell without needing to (LibreOffice can
    // quote every text cell): a changed cell as it was, a new record's cell as the file's last
    // record has it.
    const quotedIn = (cell?: { value: string; raw: string }) => Boolean(cell?.raw.startsWith('"') && cell.raw !== quoteCell(cell.value, delimiter))
    const setCells = (e: PlannedRecord, given: Record<string, unknown>, above?: PlannedRecord) => {
      const values = newValues(e, given)
      if (!Object.keys(values).length) return
      while (e.cells.length < width) e.cells.push({ value: '', raw: '' })
      for (const [k, v] of Object.entries(values)) {
        const s = writeCell(fields[k], v, codec, e.cells[col[k]].value)
        // A file with no byte-order mark that holds a zero character would be read as UTF-16.
        const unreadable = s.includes('\0') && !f.enc.bom.length && forcedEncoding() === undefined
        if (unreadable || f.enc.codec.encode(s) === null) throw new SourceError('invalid-value', { key: 'engines:csv.cantHoldCharacters', params: { column: fields[k].column, value: String(v), file, encoding: f.enc.codec.label } })
        e.cells[col[k]] = { value: s, raw: quoteCell(s, delimiter, quotedIn(above ? above.cells[col[k]] : e.cells[col[k]])) }
      }
      e.text = e.cells.map(c => c.raw).join(delimiter); e.touched = true
    }
    const find = (s: Exclude<CsvStep, { op: 'add' }>, n: number) => {
      if (s.row !== undefined && s.row !== null) {
        const e = entries[s.row - 1]
        if (!e || !e.data) throw planError(n, englishT('engines:csv.plan.rowNotRecord', { row: s.row, file }))
        if (!fixable.has(s.row)) throw planError(n, englishT('engines:csv.plan.rowHasId', { row: s.row, identifier }))
        if (e.removed) throw planError(n, englishT('engines:csv.plan.rowRemoved', { row: s.row }))
        return e
      }
      const m = norm(s.id) === '' ? [] : live().filter(e => norm(idNow(e)) === norm(s.id))
      if (!m.length) throw new SourceError('not-found', { key: 'engines:shared.noRowFor', params: { id: String(s.id) } })
      if (m.length > 1) throw planError(n, englishT('engines:csv.plan.idTwice', { id: String(s.id), rows: m.map(e => e.i + 1).join(', ') }))
      return m[0]
    }
    plan.forEach((s, n) => {
      if (s.op === 'add') {
        const id = idForm(s.fields[identifier])
        if (live().some(e => norm(idNow(e)) === norm(id))) throw new SourceError('duplicate', { key: 'engines:shared.alreadyThere', params: { id: String(s.fields[identifier]) } })
        const e: PlannedRecord = { cells: [], data: true, text: '', eol: '', i: recs.length + added.length }; setCells(e, s.fields, live().filter(r => r.i < recs.length).at(-1)); added.push(e); touch(e)
        return
      }
      const e = find(s, n); touch(e)
      if (s.op === 'set') { setCells(e, s.fields); touch(e) }
      if (s.op === 'remove') e.removed = true
    })

    // The new file: new records go after the last record that isn't blank; every line keeps its
    // own ending, new lines get the most common one, and the final newline stays as it was.
    // The empty lines above a removed last record go with it when the file has no final newline:
    // the last of them would have no line of its own.
    if (!f.finalEol && entries.at(-1)!.removed) for (const e of [...entries].reverse()) {
      if (e.removed) continue
      if (e.text !== '') break
      e.removed = true
    }
    const kept = entries.filter(e => !e.removed)
    let at = kept.length; while (at > 0 && blank(kept[at - 1], delimiter)) at--
    const addedKept = added.filter(entry => !entry.removed)
    const out = [...kept.slice(0, at), ...addedKept, ...kept.slice(at)]
    const ending = (e: PlannedRecord, j: number) => (j === out.length - 1 ? (f.finalEol ? e.eol || f.common : '') : e.eol || f.common)
    const newText = (f.sep?.raw ?? '') + out.map((e, j) => e.text + ending(e, j)).join('')
    const encoded = f.enc.codec.encode(newText)
    if (!encoded) throw new SourceError('invalid-value', { key: 'engines:csv.cantHoldPlanned', params: { file, encoding: f.enc.codec.label } })
    const newBytes = Buffer.concat([f.enc.bom, encoded])

    const tmp = tempBeside(path)
    try {
      writeFileSync(tmp, newBytes)
      // Tests only: change the copy before it's checked, to prove the check refuses it.
      if (tamper) await tamper(tmp)
      // The check on the copy, from its own bytes: the encoding, BOM, "sep=" line, delimiter,
      // header and final newline are the same, and every record the plan didn't touch is the same
      // bytes, line ending included, in the same order. Then touched records pass the contract,
      // and no identifier is used twice that wasn't before.
      const copyBytes = readFileSync(tmp)
      const now = load(copyBytes)
      const wrong = []
      if (now.enc.name !== f.enc.name || !now.enc.bom.equals(f.enc.bom) || !now.enc.faithful) wrong.push(englishT('engines:csv.differs.encoding'))
      if ((now.sep?.raw ?? null) !== (f.sep?.raw ?? null) || now.delimiter !== delimiter) wrong.push(englishT('engines:csv.differs.delimiter'))
      if (now.finalEol !== f.finalEol) wrong.push(englishT('engines:csv.differs.finalNewline'))
      const was = slices(f, bytes); const is = slices(now, copyBytes)
      const stays = entries.filter(e => !e.removed).map(e => e.i)
      let keep = stays.length; while (keep > 0 && blank(recs[stays[keep - 1]], delimiter)) keep--
      const copyIndex = (j: number) => (j < keep ? j : j + addedKept.length)
      if (!was || !is || now.recs.length !== stays.length + addedKept.length) wrong.push(englishT('engines:csv.differs.recordCount'))
      else {
        stays.forEach((oi, j) => {
          if (entries[oi].touched) return
          const ci = copyIndex(j); const lastNow = ci === now.recs.length - 1
          const sameEol = was[oi].eol.equals(is[ci].eol) || was[oi].eol.length === 0 || (lastNow && !f.finalEol)
          if (!was[oi].text.equals(is[ci].text) || !sameEol) wrong.push(oi < headerRow ? englishT('engines:csv.differs.header') : (f.rows.find(r => r.index === oi)?.id ?? englishT('engines:csv.differs.row', { row: oi + 1 })))
        })
      }
      const touchedNow = new Set([...stays.flatMap((oi, j) => (entries[oi].touched ? [copyIndex(j)] : [])), ...addedKept.map((_, k) => keep + k)])
      for (const index of touchedNow) {
        if (now.recs[index]?.text !== out[index].text || now.recs[index].eol !== ending(out[index], index)) {
          wrong.push(englishT('engines:csv.differs.fromPlan', { row: index + 1 }))
        }
      }
      if (wrong.length) throw new SourceError('check-failed', { key: 'engines:csv.wroteUnmeant' }, wrong)
      const originalRows = new Map(f.rows.filter(row => entries[row.index].touched).map(row => [row.index, row]))
      const broken: Array<{ id: string | null; row?: number; field: string; problem: string }> = []
      for (const row of now.rows) {
        if (!touchedNow.has(row.index)) continue
        const oldRow = originalRows.get(out[row.index].i)
        // A new value with a problem is a new problem, whatever the cell held before. A cell that
        // can't be read as a number has no value: its text says whether it is new.
        const textIn = (data: typeof f, r: ParsedRow, k: string) => data.recs[r.index].cells[data.col[k]].value
        const existing = oldRow ? problemsOf(oldRow).filter(({ field: k }) => isDeepStrictEqual(oldRow.fields[k], row.fields[k]) && (!Number.isNaN(row.fields[k]) || textIn(f, oldRow, k) === textIn(now, row, k))) : []
        for (const issue of problemsOf(row)) {
          if (!existing.some(old => old.field === issue.field)) {
            broken.push({ id: row.id, row: row.row, ...issue })
          }
        }
      }
      // A set that empties every cell would leave a blank line, which is no record at all.
      for (const ci of touchedNow) if (blank(now.recs[ci], delimiter)) broken.push({ id: null, row: ci + 1, field: identifier, problem: englishT('engines:shared.required') })
      const dupBefore = duplicates(f.rows)
      for (const d of duplicates(now.rows)) if (!dupBefore.has(d)) broken.push({ id: d, field: identifier, problem: englishT('engines:shared.usedTwice') })
      if (broken.length) throw new SourceError('contract', { key: 'engines:shared.breaksRules' }, broken)
      // What changed: every snapshot key, before or after, of the records the plan touched.
      const beforeSnap = snapshotOf(f.rows); const afterSnap = snapshotOf(now.rows)
      const changed: string[] = []
      for (const n of touchedIds) for (const k of [...Object.keys(beforeSnap), ...Object.keys(afterSnap)]) if (norm(k) === n && !changed.includes(k)) changed.push(k)
      // verify also gets the copy's rows as read() gives them, each with its row as check()
      // gives it, so rows that share an identifier or have none are each their own.
      if (verify) await verify(afterSnap, changed, { rows: now.rows.map(({ id, row, fields }) => ({ id, row, fields })) })
      // The copy, parsed from its bytes as read back: once swapped in, the next read needn't parse it.
      const parsedCopy = summaryOf(now.rows)
      keepParsed(parsedKey(), fingerprintOf(copyBytes), parsedCopy, parsedCopy.rows.length + 1)
      const swap = swapper(path, tmp, startedFrom, copyBytes)
      return {
        changed,
        commit(beforeSwap?: BeforeSourceSwap) {
          let done
          try { done = swap.commit(beforeSwap) } catch (e) { swap.discard(); throw e }
          lastRead = done.fp
          return { changed, restore() { done.restore(); lastRead = fp } }
        },
        discard: () => swap.discard(),
      }
    } catch (e) { discardSourceCopy(tmp); throw e }
  }

  // What a read, a check and a snapshot give, from one parse, kept by the file's fingerprint, so
  // the same bytes are never parsed twice (parsedSources.ts).
  const parsedKey = () => JSON.stringify(['csv', target(path), contract])
  const summaryOf = (rows: ParsedRow[]) => ({ rows: rows.map(({ id, row, fields }) => ({ id, row, fields })), problems: problems(rows), snapshot: snapshotOf(rows) })
  const summary = () => parsedSource(path, parsedKey(), bytes => summaryOf(load(bytes).rows), parsed => parsed.rows.length + 1)

  return {
    /** What a read gives, parsed once per fingerprint (the parse worker sends it back to be kept). */
    summary() { return { key: parsedKey(), ...summary() } },
    parsedKey,
    spec: () => ({ kind: 'spreadsheet', format: 'csv', file, identifier, target: target(path) }),
    discover() {
      const data = load(readOnce(path).bytes)
      const headers = data.recs[headerRow - 1].cells.map(cell => cell.value.trim())
      const keys = new Map(Object.entries(fields).map(([key, field]) => [field.column, key]))
      const samples = data.rows.map(row => headers.map((name, i) => {
        const key = keys.get(name)
        return key === undefined ? data.recs[row.index].cells[i]?.value : row.fields[key]
      }))
      return { sheets: [], tables: [], columns: Object.fromEntries(Object.values(fields).map(f => [f.column, f.type])),
        ...discoverColumns(headers, samples) }
    },
    // Each hands out its own copy, so a caller changing what it got changes nothing kept.
    read() { const { value, fp } = summary(); lastRead = fp; return structuredClone(value.rows.map(({ id, fields }) => ({ id, fields }))) },
    check({ remember = true } = {}) {
      const { value, fp } = summary()
      if (remember) checkedFingerprint = fp
      return structuredClone(value.problems)
    },
    snapshot() { return { ...summary().value.snapshot } },
    allowed() { return Object.fromEntries(Object.entries(fields).filter(([, f]) => f.type === 'choice').map(([k, f]) => [k, f.allowed])) },
    // verify, from CoOperate, sees the copy's records before the swap and can refuse it.
    prepare,
    async write(plan: unknown, opts: PrepareOptions = {}) { const p = await prepare(plan, opts); return { changed: p.commit().changed } },
  }
}
