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
//   dateFormat  e.g. "DD.MM.YYYY", "MM/DD/YYYY", "D.M.YYYY". Left out: ISO dates only. Date
//               fields read as "YYYY-MM-DD" and are written back in the file's format.
//   encoding    "utf-8", "utf-16le", "utf-16be" or "windows-1252": forces one, instead of detecting.
// Field settings this engine adds: `decimals: n` on a number (read rounded to n places, written
// with exactly n), and the `yesno` type with `values: [yes word, no word]`.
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
import { readFileSync, writeFileSync, rmSync } from 'node:fs'
import { basename } from 'node:path'
import { isUtf8 } from 'node:buffer'
import { SourceError, readOnce, canWrite, tempBeside, swapper, target } from '../file-safety.mjs'

export { SourceError }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DELIMITERS = [',', ';', '\t', '|']
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})(T|$)/
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})?$/
const SEP_LINE = /^sep=([^\r\n])(\r\n|\n|\r|$)/i

// ---- Encodings -------------------------------------------------------------------------------
// Windows-1252's characters for bytes 0x80-0x9F. The five unused bytes (null) map to the control
// character with the same number, as browsers do, so every byte reads and writes back the same.
const W1252 = [0x20AC, null, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, null, 0x017D, null,
  null, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, null, 0x017E, 0x0178]
const W1252_UNUSED = new Set(W1252.map((c, i) => (c === null ? 0x80 + i : -1)).filter(b => b >= 0))
const W1252_BACK = new Map(W1252.map((c, i) => [c ?? 0x80 + i, 0x80 + i]))
const swapped = (buf) => { const b = Buffer.from(buf.subarray(0, buf.length - (buf.length % 2))); b.swap16(); return b }

// Each encoding: its BOM, and text to and from bytes. encode() returns null when the text has a
// character the encoding can't hold.
const ENCODINGS = {
  'utf-8': { label: 'UTF-8', bom: Buffer.from([0xEF, 0xBB, 0xBF]),
    decode: (b) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(b),
    encode: (s) => (s.isWellFormed() ? Buffer.from(s, 'utf8') : null) },
  'utf-16le': { label: 'UTF-16', bom: Buffer.from([0xFF, 0xFE]),
    decode: (b) => b.toString('utf16le'), encode: (s) => Buffer.from(s, 'utf16le') },
  'utf-16be': { label: 'UTF-16', bom: Buffer.from([0xFE, 0xFF]),
    decode: (b) => swapped(b).toString('utf16le'), encode: (s) => swapped(Buffer.from(s, 'utf16le')) },
  'windows-1252': { label: 'Windows-1252', bom: Buffer.alloc(0),
    decode: (b) => { let s = ''; for (const x of b) s += String.fromCharCode(x >= 0x80 && x < 0xA0 ? W1252[x - 0x80] ?? x : x); return s },
    encode: (s) => {
      const out = Buffer.alloc(s.length)
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i)
        const b = (c < 0x80 || (c >= 0xA0 && c <= 0xFF)) ? c : W1252_BACK.get(c)
        if (b === undefined) return null
        out[i] = b
      }
      return out
    } },
}
const ENCODING_NAMES = { 'utf-8': 'utf-8', utf8: 'utf-8', 'utf-16le': 'utf-16le', 'utf-16be': 'utf-16be', 'windows-1252': 'windows-1252', cp1252: 'windows-1252' }

// The file's encoding and text. `sure` is false when the encoding is a guess; `faithful` is false
// when the text doesn't turn back into exactly the same bytes. Either way the file isn't written.
function decodeFile(bytes, forced) {
  const startsWith = (bom) => bom.length > 0 && bytes.subarray(0, bom.length).equals(bom)
  let name; let sure = true
  if (forced) name = forced
  else if (startsWith(ENCODINGS['utf-8'].bom)) name = 'utf-8'
  else if (startsWith(ENCODINGS['utf-16le'].bom)) name = 'utf-16le'
  else if (startsWith(ENCODINGS['utf-16be'].bom)) name = 'utf-16be'
  else if (bytes.includes(0)) {
    // Most likely UTF-16 without its BOM: read it as that, but don't write it.
    let even = 0; let odd = 0
    for (let i = 0; i < bytes.length; i++) if (bytes[i] === 0) { if (i % 2) odd++; else even++ }
    name = odd >= even ? 'utf-16le' : 'utf-16be'; sure = false
  } else if (isUtf8(bytes)) name = 'utf-8'
  else { name = 'windows-1252'; sure = !bytes.some(b => W1252_UNUSED.has(b)) }
  const codec = ENCODINGS[name]
  const bom = startsWith(codec.bom) ? codec.bom : Buffer.alloc(0)
  const body = bytes.subarray(bom.length)
  const text = codec.decode(body)
  const back = codec.encode(text)
  return { name, codec, bom, text, sure, faithful: back !== null && back.equals(body) }
}

// ---- Records and cells ------------------------------------------------------------------------
// The records of `text` from `from`, as Excel reads them: a quote opens a quoted field only at the
// start of a field, a doubled quote inside one is a quote, and a line ends at CRLF, LF or CR
// outside quotes. Each cell keeps its text as written (`raw`) and its value without the quoting.
function records(text, d, from = 0, limit = Infinity, file = 'The file') {
  const recs = []; let i = from
  while (i < text.length && recs.length < limit) {
    const start = i; const cells = []
    let cellStart = i; let value = ''; let atStart = true; let quoted = false; let eol = ''
    for (;;) {
      if (i >= text.length) {
        if (quoted) throw new SourceError('contract', `${file} has a quote that is never closed, in row ${recs.length + 1}. Add the closing quote, then try again.`, { row: recs.length + 1 })
        break
      }
      const ch = text[i]
      if (quoted) {
        if (ch === '"') { if (text[i + 1] === '"') { value += '"'; i += 2 } else { quoted = false; i++ } continue }
        value += ch; i++; continue
      }
      if (atStart && ch === '"') { quoted = true; atStart = false; i++; continue }
      if (ch === d) { cells.push({ value, raw: text.slice(cellStart, i) }); i++; cellStart = i; value = ''; atStart = true; continue }
      if (ch === '\r' || ch === '\n') { eol = ch === '\r' && text[i + 1] === '\n' ? '\r\n' : ch; break }
      value += ch; atStart = false; i++
    }
    cells.push({ value, raw: text.slice(cellStart, i) })
    recs.push({ text: text.slice(start, i), eol, cells })
    i += eol.length
  }
  return recs
}
const cellCount = (line, d) => { try { return records(line, d, 0, 1)[0]?.cells.length ?? 1 } catch { return 0 } }
// The delimiter that splits the header into the most fields; a comma when none does better.
export function detectDelimiter(headerLine) {
  let best = ','; let most = 1
  for (const d of DELIMITERS) { const n = cellCount(headerLine, d); if (n > most) { best = d; most = n } }
  return best
}
// A line with nothing on it but delimiters and spaces, such as the ",,," Excel writes for an empty
// row it has formatted: it isn't a record. It's kept as it is, and adds go before trailing ones.
const blank = (rec, d) => rec.text.split(d).join('').trim() === ''
const colLetter = (n) => { let s = ''; for (n++; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s }

// A cell as the file writes it: quoted only when it has to be.
const quoteCell = (s, d) => (s.includes(d) || /["\r\n]/.test(s) || /^[ \t]|[ \t]$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
// Text a spreadsheet would run as a formula gets a leading ', and loses it again on read. A
// leading ' before one of those characters gets one more, so the round trip is always exact.
const FORMULA_START = /^'*[=+\-@\t\r]/
const escapeFormula = (s) => (FORMULA_START.test(s) ? `'${s}` : s)
const unescapeFormula = (s) => (/^'+[=+\-@\t\r]/.test(s) ? s.slice(1) : s)
const textual = (f) => !['number', 'date', 'yesno'].includes(f.type)

const norm = (v) => (v === null || v === undefined ? '' : String(v).trim().toLowerCase())
const idForm = (v) => (v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v)) ? null : String(v).trim())
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// ---- Numbers and dates ------------------------------------------------------------------------
// Numbers in the file's decimal mark, in any valid form (1e-7, 1E21, -0, .5). Thousands separators
// only count where they group digits in threes, so "4.80" in a decimal-comma file is a problem.
function numberReader(decimal) {
  const g = escapeRe(decimal === ',' ? '.' : ','); const d = escapeRe(decimal)
  const grouped = new RegExp(`^[+-]?\\d{1,3}(${g}\\d{3})+(${d}\\d+)?$`)
  const plain = new RegExp(`^[+-]?(\\d+(${d}\\d*)?|${d}\\d+)([eE][+-]?\\d+)?$`)
  return (text) => {
    let s = String(text).trim()
    if (grouped.test(s)) s = s.split(decimal === ',' ? '.' : ',').join('')
    if (!plain.test(s)) return NaN
    return Number(decimal === ',' ? s.replace(',', '.') : s)
  }
}
// A number's shortest form, written out without an exponent: 1e21 as 1000000000000000000000.
function plainNumber(v) {
  const s = String(v); const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s)
  if (!m) return s
  const [, sign, int, frac = '', e] = m; const digits = int + frac; const exp = Number(e)
  if (exp < 0) return `${sign}0.${'0'.repeat(-exp - 1)}${digits}`
  return exp >= frac.length ? sign + digits + '0'.repeat(exp - frac.length) : `${sign}${digits.slice(0, exp + 1)}.${digits.slice(exp + 1)}`
}
const round = (v, n) => Number(`${plainNumber(Math.round(Number(`${plainNumber(v)}e${n}`)))}e-${n}`)
const fixed = (v, n) => (Math.abs(v) < 1e21 ? v.toFixed(n) : plainNumber(v) + (n ? `.${'0'.repeat(n)}` : ''))

function validDay(y, m, d) {
  if (m < 1 || m > 12 || d < 1) return false
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}
// Dates in the file's format (DD, D, MM, M, YYYY), read as and written from "YYYY-MM-DD".
function dateCodec(format) {
  if (!format) return {
    read: (s) => ((ISO.test(s) && validDay(...s.split('-').map(Number))) || (ISO_TIME.test(s) && !Number.isNaN(Date.parse(s))) ? s : undefined),
    write: (v) => String(v),
  }
  const tokens = format.match(/YYYY|DD|D|MM|M|[^YDM]+|./g)
  const order = []
  const re = new RegExp('^' + tokens.map(t => {
    if (t === 'YYYY') { order.push('y'); return '(\\d{4})' }
    if (t === 'DD' || t === 'MM') { order.push(t[0].toLowerCase()); return '(\\d{2})' }
    if (t === 'D' || t === 'M') { order.push(t.toLowerCase()); return '(\\d{1,2})' }
    return escapeRe(t)
  }).join('') + '$')
  if (!['y', 'm', 'd'].every(k => order.filter(o => o === k).length === 1)) throw new SourceError('contract', `The date format ${format} needs one day (DD or D), one month (MM or M) and one year (YYYY).`)
  const pad = (n, w) => String(n).padStart(w, '0')
  return {
    read(s) {
      const m = re.exec(s); if (!m) return undefined
      const p = {}; order.forEach((k, i) => { p[k] = Number(m[i + 1]) })
      if (!validDay(p.y, p.m, p.d)) return undefined
      return `${pad(p.y, 4)}-${pad(p.m, 2)}-${pad(p.d, 2)}`
    },
    write(v) {
      const m = ISO.exec(String(v)); if (!m) return String(v)
      const [y, mo, d] = m.slice(1).map(Number)
      return tokens.map(t => ({ YYYY: pad(y, 4), DD: pad(d, 2), D: String(d), MM: pad(mo, 2), M: String(mo) })[t] ?? t).join('')
    },
  }
}

// ---- The connector ----------------------------------------------------------------------------
export function csvConnector(path, contract) {
  const { headerRow = 1, identifier, fields } = contract
  const decimal = contract.decimal ?? contract.decimalSeparator ?? '.'
  const file = basename(path)
  let lastRead = null

  // Settings a CSV file can't honour are a contract error, not a crash.
  function checkContract() {
    if (contract.delimiter !== undefined && (typeof contract.delimiter !== 'string' || contract.delimiter.length !== 1 || /["\r\n]/.test(contract.delimiter))) throw new SourceError('contract', `The delimiter must be one character, such as ";" or a tab.`)
    if (decimal !== '.' && decimal !== ',') throw new SourceError('contract', `The decimal mark must be "." or ",".`)
    if (contract.encoding !== undefined && !ENCODING_NAMES[String(contract.encoding).toLowerCase()]) throw new SourceError('contract', `The encoding must be "utf-8", "utf-16le", "utf-16be" or "windows-1252".`)
    if (!fields[identifier]) throw new SourceError('contract', `The identifier ${identifier} isn't one of the fields.`)
    for (const f of Object.values(fields)) {
      if (f.allowedFrom) throw new SourceError('contract', `The ${f.column} column takes its choices from another sheet, and a CSV file has no other sheets. List the choices in "allowed" instead.`)
      if (f.type === 'choice' && !Array.isArray(f.allowed)) throw new SourceError('contract', `The ${f.column} column is a choice but has no "allowed" list.`)
      if (f.type === 'yesno' && f.values !== undefined && !(Array.isArray(f.values) && f.values.length === 2)) throw new SourceError('contract', `The ${f.column} column needs two "values": the word for yes, then the word for no.`)
    }
  }
  const forcedEncoding = () => (contract.encoding === undefined ? undefined : ENCODING_NAMES[String(contract.encoding).toLowerCase()])
  const readNumber = numberReader(decimal)
  const yesno = (f) => f.values ?? ['yes', 'no']

  // One cell as the contract reads it, and the problem if it doesn't parse.
  function readCell(f, cellText, codec) {
    if (cellText === undefined || cellText === '') return { v: null }
    const text = textual(f) ? unescapeFormula(cellText) : cellText
    switch (f.type) {
      case 'number': {
        let v = readNumber(text); if (!Number.isFinite(v)) v = NaN
        if (!Number.isNaN(v) && f.decimals !== undefined) v = round(v, f.decimals)
        return { v }
      }
      case 'list': return { v: text.split(f.separator ?? ',').map(s => s.trim()).filter(Boolean) }
      // A choice typed in another case reads as the allowed value.
      case 'choice': { const m = f.allowed.find(a => a.toLowerCase() === text.trim().toLowerCase()); return { v: m ?? text } }
      case 'date': { const v = codec.read(text.trim()); return v === undefined ? { v: text, bad: 'not a date' } : { v } }
      case 'yesno': {
        const i = yesno(f).findIndex(w => w.toLowerCase() === text.trim().toLowerCase())
        return i < 0 ? { v: text, bad: `not ${yesno(f).join(' or ')}` } : { v: i === 0 }
      }
      default: return { v: text }
    }
  }
  // One value as the file writes it, before quoting. `was` is the cell's text before the change.
  function writeCell(f, v, codec, was = '') {
    if (v === null || v === undefined) return ''
    if (f.type === 'number' && typeof v === 'number') {
      // Never an exponent, unless the cell already had one.
      let s
      if (f.decimals !== undefined) s = fixed(round(v, f.decimals), f.decimals)
      else if (/^[^eE]*\d[eE][+-]?\d/.test(was.trim())) { s = v.toExponential(); if (/E/.test(was)) s = s.toUpperCase() }
      else s = plainNumber(v)
      return decimal === ',' ? s.replace('.', ',') : s
    }
    if (f.type === 'date') return codec.write(v)
    if (f.type === 'yesno' && typeof v === 'boolean') return yesno(f)[v ? 0 : 1]
    const s = f.type === 'list' && Array.isArray(v) ? v.join(f.separator ?? ', ') : String(v)
    return textual(f) ? escapeFormula(s) : s
  }

  // The file, parsed from exactly these bytes.
  function load(bytes) {
    checkContract()
    const codec = dateCodec(contract.dateFormat)
    const enc = decodeFile(bytes, forcedEncoding())
    const { text } = enc
    const sepMatch = SEP_LINE.exec(text)
    const sep = sepMatch ? { raw: sepMatch[0], delimiter: sepMatch[1] } : null
    if (sep && contract.delimiter !== undefined && contract.delimiter !== sep.delimiter) throw new SourceError('contract', `${file} says its delimiter is "${sep.delimiter}", but the contract says "${contract.delimiter}".`)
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
    if (header === undefined) throw new SourceError('contract', `${file} has no header line.`)
    const names = header.cells.map(c => c.value.trim())
    const col = {}
    for (const [k, f] of Object.entries(fields)) { const i = names.indexOf(f.column); if (i < 0) throw new SourceError('contract', `Column missing: ${f.column}.`); col[k] = i }
    // A header the contract uses that's there twice, such as two Phone columns, is never guessed.
    const at = (c) => names.flatMap((x, i) => (x === c ? [i] : []))
    const twice = [...new Set(Object.values(fields).map(f => f.column))].filter(c => at(c).length > 1).map(c => `"${c}" (${at(c).map(i => colLetter(i) + headerRow).join(', ')})`)
    if (twice.length) throw new SourceError('contract', `More than one column is headed ${twice.join(' and ')}. Rename one of them in ${file}, so it's clear which one the contract means.`, { twice })
    const idOf = (cells) => idForm(readCell(fields[identifier], cells[col[identifier]]?.value, codec).v)
    const rows = []
    recs.forEach((rec, i) => {
      if (i < headerRow || blank(rec, delimiter)) return
      const out = {}; const bad = {}
      for (const [k, f] of Object.entries(fields)) { const c = readCell(f, rec.cells[col[k]]?.value, codec); out[k] = c.v; if (c.bad) bad[k] = c.bad }
      rows.push({ id: idForm(out[identifier]), index: i, row: i + 1, fields: out, bad })
    })
    const common = (() => {
      const n = new Map(); for (const e of [sep && sepMatch[2], ...recs.map(r => r.eol)]) if (e) n.set(e, (n.get(e) ?? 0) + 1)
      let best = '\n'; let most = 0; for (const e of ['\r\n', '\n', '\r']) if ((n.get(e) ?? 0) > most) { best = e; most = n.get(e) }
      return best
    })()
    const finalEol = recs.length ? recs[recs.length - 1].eol !== '' : Boolean(sep && sepMatch[2])
    return { enc, sep, delimiter, recs, width: names.length, col, rows, idOf, codec, common, finalEol }
  }
  // Each record's own bytes (its text and its line ending), sliced from the file's raw bytes.
  function slices(f, bytes) {
    const len = (s) => f.enc.codec.encode(s).length
    let at = f.enc.bom.length + (f.sep ? len(f.sep.raw) : 0)
    const out = f.recs.map(r => { const t = len(r.text); const e = len(r.eol); const s = { text: bytes.subarray(at, at + t), eol: bytes.subarray(at + t, at + t + e) }; at += t + e; return s })
    return at === bytes.length ? out : null
  }

  const problemsOf = ({ fields: f0, bad = {} }) => {
    const p = []
    for (const [k, f] of Object.entries(fields)) {
      const v = f0[k]
      if (v === null || v === undefined) { if (f.required || k === identifier) p.push({ field: k, problem: 'required' }); continue }
      if (bad[k]) { p.push({ field: k, problem: bad[k] }); continue }
      if (f.type === 'choice' && !f.allowed.includes(v)) p.push({ field: k, problem: `not one of ${f.allowed.join(', ')}` })
      if (f.type === 'number' && (typeof v !== 'number' || Number.isNaN(v) || (f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max) || (f.whole && !Number.isInteger(v)))) p.push({ field: k, problem: 'not a valid number' })
      if (f.format === 'email' && !EMAIL.test(v)) p.push({ field: k, problem: 'not an email address' })
    }
    return p
  }
  // Identifiers that more than one record has (ignoring case and spaces).
  const duplicates = (rows) => {
    const seen = new Map()
    for (const r of rows) if (r.id !== null) seen.set(norm(r.id), (seen.get(norm(r.id)) ?? 0) + 1)
    return new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k))
  }
  const problems = (rows) => {
    const dup = duplicates(rows)
    return rows.flatMap(r => [...problemsOf(r), ...(dup.has(norm(r.id)) ? [{ field: identifier, problem: 'used by more than one record' }] : [])].map(p => ({ id: r.id, row: r.row, ...p })))
  }
  // Records keyed by identifier. Records that share one (or have none, key "") are one entry, a
  // list of their fields in file order, so a change to any of them shows under that key.
  const snapshotOf = (rows) => {
    const groups = new Map()
    for (const r of rows) { const n = norm(r.id); if (!groups.has(n)) groups.set(n, { key: r.id ?? '', list: [] }); groups.get(n).list.push(r.fields) }
    return Object.fromEntries([...groups.values()].map(g => [g.key, JSON.stringify(g.list.length === 1 ? g.list[0] : g.list)]))
  }

  // The plan's own mistakes, before the file is touched.
  const planError = (n, why) => new SourceError('invalid-plan', `Step ${n + 1} of the plan for ${file}: ${why}`)
  function checkPlan(plan) {
    if (!Array.isArray(plan)) throw new SourceError('invalid-plan', `The plan for ${file} must be a list of steps.`)
    plan.forEach((s, n) => {
      if (!s || typeof s !== 'object') throw planError(n, 'it isn\'t a step.')
      if (!['add', 'set', 'remove'].includes(s.op)) throw planError(n, `"${s.op}" isn't add, set or remove.`)
      if (s.op !== 'add') {
        const byId = s.id !== undefined && s.id !== null; const byRow = s.row !== undefined && s.row !== null
        if (byId === byRow) throw planError(n, 'name the record by its id or by its row, not both.')
        if (byRow && !Number.isInteger(s.row)) throw planError(n, `the row ${JSON.stringify(s.row)} isn't a row number.`)
      }
      if (s.op === 'remove') return
      if (!s.fields || typeof s.fields !== 'object' || Array.isArray(s.fields)) throw planError(n, 'it has no fields.')
      if (s.op === 'set' && !Object.keys(s.fields).length) throw planError(n, 'it changes no fields.')
      for (const [k, v] of Object.entries(s.fields)) {
        const f = fields[k]
        if (!f) throw planError(n, `${k} isn't a field of ${file}.`)
        checkValue(f, v)
      }
      if (s.op === 'add' && !idForm(s.fields[identifier])) throw planError(n, `a new record needs its ${identifier}.`)
    })
  }
  // Values the file can't hold faithfully.
  function checkValue(f, v) {
    const no = (why) => { throw new SourceError('invalid-value', `${f.column}: ${why}`) }
    if (v === null || v === undefined) return
    if (typeof v === 'number' && !Number.isFinite(v)) no(`${v} can't be written to a CSV file.`)
    if (typeof v === 'object' && !(f.type === 'list' && Array.isArray(v))) no('a value must be text, a number or yes/no.')
    if (Array.isArray(v)) for (const x of v) if (!['string', 'number'].includes(typeof x) || (typeof x === 'number' && !Number.isFinite(x))) no('each item of a list must be text or a number.')
    if (f.type === 'date' && typeof v === 'string') { const m = ISO_DAY.exec(v); if (m && !validDay(Number(m[1]), Number(m[2]), Number(m[3]))) no(`${v} isn't a day that exists.`) }
  }

  async function prepare(plan, { verify, tamper } = {}) {
    checkPlan(plan)
    const { bytes, fp } = readOnce(path)
    const startedFrom = lastRead ?? fp
    if (fp !== startedFrom) throw new SourceError('changed-since', 'The file changed since it was read. Read it again and retry.')
    canWrite(path)
    const f = load(bytes)
    if (!f.enc.sure) throw new SourceError('unknown-encoding', `${file}'s text encoding can't be told for sure, so it isn't changed. Save it as CSV UTF-8, then try again.`)
    if (!f.enc.faithful) throw new SourceError('unknown-encoding', `${file} isn't ${f.enc.codec.label} text all through, so it isn't changed. Save it as CSV UTF-8, then try again.`)
    const { recs, col, width, delimiter, codec } = f

    // The plan, step by step, over the file's records. Each entry keeps its cells as written.
    const entries = recs.map((r, i) => ({ i, cells: r.cells.map(c => ({ ...c })), text: r.text, eol: r.eol, data: i >= headerRow && !blank(r, delimiter) }))
    const added = []
    const idNow = (e) => f.idOf(e.cells)
    const live = () => [...entries, ...added].filter(e => e.data && !e.removed)
    const dupNow = duplicates(f.rows)
    const fixable = new Set(f.rows.filter(r => r.id === null || dupNow.has(norm(r.id))).map(r => r.row))
    const touchedIds = []; const touch = (e) => touchedIds.push(norm(idNow(e)))
    const setCells = (e, values) => {
      while (e.cells.length < width) e.cells.push({ value: '', raw: '' })
      for (const [k, v] of Object.entries(values)) {
        const s = writeCell(fields[k], v, codec, e.cells[col[k]].value)
        if (f.enc.codec.encode(s) === null) throw new SourceError('invalid-value', `${fields[k].column}: "${v}" has characters ${file} can't hold in its text encoding (${f.enc.codec.label}).`)
        e.cells[col[k]] = { value: s, raw: quoteCell(s, delimiter) }
      }
      e.text = e.cells.map(c => c.raw).join(delimiter); e.touched = true
    }
    const find = (s, n) => {
      if (s.row !== undefined && s.row !== null) {
        const e = entries[s.row - 1]
        if (!e || !e.data) throw planError(n, `row ${s.row} isn't a record of ${file}.`)
        if (!fixable.has(s.row)) throw planError(n, `row ${s.row} has its own ${identifier}, so name it by that instead.`)
        if (e.removed) throw planError(n, `row ${s.row} is removed by an earlier step.`)
        return e
      }
      const m = norm(s.id) === '' ? [] : live().filter(e => norm(idNow(e)) === norm(s.id))
      if (!m.length) throw new SourceError('not-found', `No row for ${s.id}.`)
      if (m.length > 1) throw planError(n, `${s.id} is used by more than one record (rows ${m.map(e => e.i + 1).join(', ')}), so name the row instead.`)
      return m[0]
    }
    plan.forEach((s, n) => {
      if (s.op === 'add') {
        const id = idForm(s.fields[identifier])
        if (live().some(e => norm(idNow(e)) === norm(id))) throw new SourceError('duplicate', `${s.fields[identifier]} is already there.`)
        const e = { cells: [], data: true, added: true }; setCells(e, s.fields); added.push(e); touch(e)
        return
      }
      const e = find(s, n); touch(e)
      if (s.op === 'set') { setCells(e, s.fields); touch(e) }
      if (s.op === 'remove') e.removed = true
    })

    // The new file: new records go after the last record that isn't blank; every line keeps its
    // own ending, new lines get the most common one, and the final newline stays as it was.
    const kept = entries.filter(e => !e.removed)
    let at = kept.length; while (at > 0 && blank(kept[at - 1], delimiter)) at--
    const out = [...kept.slice(0, at), ...added, ...kept.slice(at)]
    const ending = (e, j) => (j === out.length - 1 ? (f.finalEol ? e.eol || f.common : '') : e.eol || f.common)
    const newText = (f.sep?.raw ?? '') + out.map((e, j) => e.text + ending(e, j)).join('')
    const newBytes = Buffer.concat([f.enc.bom, f.enc.codec.encode(newText)])

    const tmp = tempBeside(path)
    const swap = swapper(path, tmp, startedFrom)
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
      if (now.enc.name !== f.enc.name || !now.enc.bom.equals(f.enc.bom) || !now.enc.faithful) wrong.push('the file\'s text encoding')
      if ((now.sep?.raw ?? null) !== (f.sep?.raw ?? null) || now.delimiter !== delimiter) wrong.push('the sep= line or delimiter')
      if (now.finalEol !== f.finalEol) wrong.push('the final newline')
      const was = slices(f, bytes); const is = slices(now, copyBytes)
      const stays = entries.filter(e => !e.removed).map(e => e.i)
      let keep = stays.length; while (keep > 0 && blank(recs[stays[keep - 1]], delimiter)) keep--
      const copyIndex = (j) => (j < keep ? j : j + added.length)
      if (!is || now.recs.length !== stays.length + added.length) wrong.push('the number of records')
      else {
        stays.forEach((oi, j) => {
          if (entries[oi].touched) return
          const ci = copyIndex(j); const lastNow = ci === now.recs.length - 1
          const sameEol = was[oi].eol.equals(is[ci].eol) || was[oi].eol.length === 0 || (lastNow && !f.finalEol)
          if (!was[oi].text.equals(is[ci].text) || !sameEol) wrong.push(oi < headerRow ? 'the header' : (f.rows.find(r => r.index === oi)?.id ?? `row ${oi + 1}`))
        })
      }
      if (wrong.length) throw new SourceError('check-failed', 'The write changed records it didn\'t mean to.', wrong)
      const touchedNow = new Set([...stays.flatMap((oi, j) => (entries[oi].touched ? [copyIndex(j)] : [])), ...added.map((_, k) => keep + k)])
      const broken = now.rows.filter(r => touchedNow.has(r.index)).flatMap(r => problemsOf(r).map(p => ({ id: r.id, row: r.row, ...p })))
      // A set that empties every cell would leave a blank line, which is no record at all.
      for (const ci of touchedNow) if (blank(now.recs[ci], delimiter)) broken.push({ id: null, row: ci + 1, field: identifier, problem: 'required' })
      const dupBefore = duplicates(f.rows)
      for (const d of duplicates(now.rows)) if (!dupBefore.has(d)) broken.push({ id: d, field: identifier, problem: 'used by more than one record' })
      if (broken.length) throw new SourceError('contract', 'The write would break the file\'s rules.', broken)
      // What changed: every snapshot key, before or after, of the records the plan touched.
      const beforeSnap = snapshotOf(f.rows); const afterSnap = snapshotOf(now.rows)
      const changed = []
      for (const n of touchedIds) for (const k of [...Object.keys(beforeSnap), ...Object.keys(afterSnap)]) if (norm(k) === n && !changed.includes(k)) changed.push(k)
      // verify also gets the copy's rows as read() gives them, each with its row as check()
      // gives it, so rows that share an identifier or have none are each their own.
      if (verify) await verify(afterSnap, changed, { rows: now.rows.map(({ id, row, fields }) => ({ id, row, fields })) })
      return {
        changed,
        commit() {
          let done
          try { done = swap.commit() } catch (e) { swap.discard(); throw e }
          lastRead = done.fp
          return { changed, restore() { done.restore(); lastRead = fp } }
        },
        discard: () => swap.discard(),
      }
    } catch (e) { rmSync(tmp, { force: true }); throw e }
  }

  return {
    spec: () => ({ kind: 'spreadsheet', format: 'csv', file, identifier, target: target(path) }),
    discover: () => ({ columns: Object.fromEntries(Object.values(fields).map(f => [f.column, f.type])) }),
    read() { const { bytes, fp } = readOnce(path); const { rows } = load(bytes); lastRead = fp; return rows.map(({ id, fields }) => ({ id, fields })) },
    check() { return problems(load(readOnce(path).bytes).rows) },
    snapshot() { return snapshotOf(load(readOnce(path).bytes).rows) },
    allowed() { return Object.fromEntries(Object.entries(fields).filter(([, f]) => f.type === 'choice').map(([k, f]) => [k, f.allowed])) },
    // verify, from CoOperate, sees the copy's records before the swap and can refuse it.
    prepare,
    async write(plan, opts = {}) { const p = await prepare(plan, opts); return { changed: p.commit().changed } },
  }
}
