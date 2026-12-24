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
//      of the file is the original, byte for byte;
//   5. put back formula results and flag Excel to recalculate (keep-results.mjs);
//   6. check the copy: every cell of the list is what the plan says it should be, nothing else in
//      the file changed, part by part, and every row still passes the contract;
//   7. let CoOperate verify the copy's records, then (commit) swap it in, if the file is still
//      what was read.
import XlsxPopulate from 'xlsx-populate'
import JSZip from 'jszip'
import { writeFileSync, rmSync, existsSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { inspect, diff, moveFormula, changedParts, sheetRest } from './inspect.mjs'
import { keepResults } from './keep-results.mjs'
import { SourceError, readOnce, canWrite, tempBeside, swapper, target, placeNew } from '../file-safety.mjs'

export { SourceError }

const MAX_ROW = 1048576, MAX_COL = 16384, MAX_TEXT = 32767, DAY = 86400000
const colLetter = (n) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26) } return s }
const colNum = (l) => [...l].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0)
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const lc = (v) => String(v ?? '').trim().toLowerCase()
const isBlank = (v) => v === undefined || v === null || String(v).trim() === ''
const attr = (xml, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(xml)?.[1]
const decodeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
const encodeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
// Characters XML can't hold, so neither can a workbook. Tab, line feed and carriage return can.
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

const parseRef = (ref) => {
  const m = /^\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/.exec(ref)
  return m ? { c1: colNum(m[1]), r1: +m[2], c2: colNum(m[3] ?? m[1]), r2: +(m[4] ?? m[2]) } : null
}
const refText = (p) => p.c1 === p.c2 && p.r1 === p.r2 ? `${colLetter(p.c1)}${p.r1}` : `${colLetter(p.c1)}${p.r1}:${colLetter(p.c2)}${p.r2}`

// ---- Dates ------------------------------------------------------------------------------------
// A day as an Excel day number, in the workbook's date system. The 1900 system counts from
// 1900-01-01 = 1 and has a 29 February 1900 that never was (day 60), so days before 1 March 1900
// are off by one in Excel itself: they are never written. The 1904 system counts from
// 1904-01-01 = 0.
const isRealDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v
function dateSystem(is1904) {
  const base = is1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)
  const dayOf = (d) => {
    if (is1904) return d >= 0 ? new Date(base + d * DAY) : null
    if (d >= 61) return new Date(base + d * DAY)
    if (d >= 1 && d <= 59) return new Date(base + (d + 1) * DAY)
    return null
  }
  const whole = (n) => Math.floor(Math.round(n * DAY) / DAY)
  return {
    is1904,
    earliest: is1904 ? '1904-01-01' : '1900-03-01',
    toSerial: (iso) => (Date.parse(`${iso}T00:00:00Z`) - base) / DAY,
    // A day number to YYYY-MM-DD, ignoring any time of day; null for a number that's no day.
    fromSerial: (n) => { if (!Number.isFinite(n)) return null; const d = dayOf(whole(n)); return d ? d.toISOString().slice(0, 10) : null },
    // The date and time a number shows, for headers.
    parts: (n) => {
      const d = dayOf(whole(n)); if (!d) return null
      const secs = Math.round((n - whole(n)) * 86400)
      return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay(), H: Math.floor(secs / 3600) % 24, M: Math.floor(secs / 60) % 60, S: secs % 60 }
    },
  }
}

// ---- The text Excel shows for a cell --------------------------------------------------------
// Used for headers: a header that's a number or a date is matched by the text it shows, such as
// "2026" or "Jan-2026". Covers General, numbers (0, #, thousands, %, literal text, currency) and
// dates and times (English month and day names).
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const general = (n) => Number.isInteger(n) && Math.abs(n) < 1e11 ? String(n) : String(Number(n.toPrecision(10)))
function formatNumber(n, code, sys) {
  if (!code || /^general$/i.test(code)) return general(n)
  const sections = code.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/)
  let section = sections[0]; let sign = n < 0 ? '-' : ''
  if (n < 0 && sections.length > 1) { section = sections[1]; sign = '' }
  section = section.replace(/\[\$([^\]-]*)(?:-[^\]]*)?\]|\[[^\]]*\]/g, (m, cur) => cur ? `"${cur}"` : '')
  const tokens = [...section.matchAll(/"([^"]*)"|\\(.)|_.|\*.|(yyyy|yy|mmmmm|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|am\/pm|a\/p)|([0#?.,]+)|(%)|(.)/gi)]
  const isDate = tokens.some(t => t[3])
  if (isDate) {
    const p = sys.parts(n); if (!p) return general(n)
    const pad = (v) => String(v).padStart(2, '0')
    const ampm = tokens.some(t => /^a/i.test(t[3] ?? ''))
    const hour = ampm ? ((p.H + 11) % 12) + 1 : p.H
    let out = ''
    tokens.forEach((t, i) => {
      if (t[1] !== undefined) { out += t[1]; return }
      if (t[2] !== undefined) { out += t[2]; return }
      const k = t[3]?.toLowerCase()
      if (!k) { if (t[4]) out += t[4]; else if (t[5]) out += '%'; else if (t[6]) out += t[6]; return }
      const near = (dir) => { for (let j = i + dir; j >= 0 && j < tokens.length; j += dir) { const x = tokens[j][3]?.toLowerCase(); if (x) return x } return '' }
      const minute = (k === 'm' || k === 'mm') && (/^h/.test(near(-1)) || /^s/.test(near(1)))
      out += {
        yyyy: String(p.y), yy: pad(p.y % 100), mmmmm: MONTHS[p.mo - 1][0], mmmm: MONTHS[p.mo - 1], mmm: MONTHS[p.mo - 1].slice(0, 3),
        mm: minute ? pad(p.M) : pad(p.mo), m: minute ? String(p.M) : String(p.mo), dddd: DAYS[p.wd], ddd: DAYS[p.wd].slice(0, 3), dd: pad(p.d), d: String(p.d),
        hh: pad(hour), h: String(hour), ss: pad(p.S), s: String(p.S), 'am/pm': p.H < 12 ? 'AM' : 'PM', 'a/p': p.H < 12 ? 'A' : 'P',
      }[k]
    })
    return out
  }
  const numeric = tokens.filter(t => t[4]).map(t => t[4]).join('')
  if (!numeric) return tokens.map(t => t[1] ?? t[2] ?? t[6] ?? (t[5] ? '%' : '')).join('')
  const percent = tokens.filter(t => t[5]).length
  const [intPart, decPart = ''] = numeric.split('.')
  const decimals = (decPart.match(/[0#?]/g) ?? []).length
  const optional = (decPart.match(/#+$/)?.[0] ?? '').length
  const minInt = (intPart.match(/0/g) ?? []).length
  const grouped = /[0#?],[0#?]/.test(intPart)
  let [i, f = ''] = (Math.abs(n) * 100 ** percent).toFixed(decimals).split('.')
  for (let k = 0; k < optional && f.endsWith('0'); k++) f = f.slice(0, -1)
  if (minInt === 0 && i === '0') i = ''
  i = i.padStart(minInt, '0')
  if (grouped) i = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const number = `${i}${f || numeric.includes('.') && decimals - optional > 0 ? `.${f}` : ''}`
  let out = ''; let placed = false
  for (const t of tokens) {
    if (t[4]) { if (!placed) { out += number; placed = true } continue }
    out += t[1] ?? t[2] ?? t[6] ?? (t[5] ? '%' : '')
  }
  return sign + out
}
// A cell's value as plain data: rich text as its text, an error as its text (#DIV/0!).
const plainValue = (v) => {
  if (v instanceof XlsxPopulate.RichText) return v.text()
  if (v instanceof XlsxPopulate.FormulaError) return v.error()
  if (Array.isArray(v)) return JSON.stringify(v).match(/"t","attributes":[^\]]*?"children":\["([^"]*)"\]|"children":\["([^"]*)"\]/g)?.map(x => JSON.parse(`"${/"([^"]*)"\]$/.exec(x)[1]}"`)).join('') ?? ''
  return v
}
const shownText = (cell, sys) => {
  const v = plainValue(cell.value())
  if (v === undefined || v === null) return ''
  if (typeof v === 'number') return formatNumber(v, cell.style('numberFormat'), sys)
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  return String(v)
}

// ---- References in formulas ------------------------------------------------------------------
// Every cell, range, column or row reference in a formula, with the sheet it names (null when it
// names none). Text in quotes is skipped, and so are names and structured references (Items[Qty]).
const SHEET = String.raw`(?:'((?:[^']|'')+)'|([A-Za-z_\u00C0-\uFFFF][\w.\u00C0-\uFFFF]*))!`
const CELLS = new RegExp(String.raw`(?<![\w.$\]'"!])(?:${SHEET})?(\$?)([A-Z]{1,3})(\$?)(\d+)(?::(\$?)([A-Z]{1,3})(\$?)(\d+))?(?![\w(!\[])`, 'g')
const COLS = new RegExp(String.raw`(?<![\w.$\]'"!])(?:${SHEET})?\$?([A-Z]{1,3}):\$?([A-Z]{1,3})(?![\w(!\[])`, 'g')
const ROWS = new RegExp(String.raw`(?<![\w.$\]'"!:])(?:${SHEET})?\$?(\d+):\$?(\d+)(?![\w(!\[:])`, 'g')
export function refsIn(formula) {
  const out = []
  const sheetOf = (q, u) => q !== undefined ? q.replace(/''/g, "'") : u ?? null
  for (const part of String(formula).split(/("(?:[^"]|"")*")/).filter((_, i) => i % 2 === 0)) {
    for (const m of part.matchAll(CELLS)) {
      const c1 = colNum(m[4]), r1 = +m[6], c2 = m[8] ? colNum(m[8]) : c1, r2 = m[10] ? +m[10] : r1
      if (c1 > MAX_COL || c2 > MAX_COL || r1 > MAX_ROW || r2 > MAX_ROW || r1 < 1) continue
      out.push({ sheet: sheetOf(m[1], m[2]), c1: Math.min(c1, c2), c2: Math.max(c1, c2), r1: Math.min(r1, r2), r2: Math.max(r1, r2), fixed: m[5] === '$' && (m[10] ? m[9] === '$' : true), text: m[0] })
    }
    for (const m of part.matchAll(COLS)) out.push({ sheet: sheetOf(m[1], m[2]), c1: colNum(m[3]), c2: colNum(m[4]), r1: 1, r2: MAX_ROW, fixed: true, text: m[0] })
    for (const m of part.matchAll(ROWS)) out.push({ sheet: sheetOf(m[1], m[2]), c1: 1, c2: MAX_COL, r1: +m[3], r2: +m[4], fixed: /\$\d/.test(m[0]), text: m[0] })
  }
  return out
}

// ---- The workbook's parts ----------------------------------------------------------------------
const resolvePart = (from, t) => {
  if (t.startsWith('/')) return t.slice(1)
  const parts = from.split('/').slice(0, -1)
  for (const seg of t.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg) }
  return parts.join('/')
}
const relsPathOf = (p) => p.replace(/([^/]+)$/, '_rels/$1.rels')
const relsIn = (xml, from) => [...(xml ?? '').matchAll(/<Relationship\b[^>]*\/?>/g)].map(m => ({ id: attr(m[0], 'Id'), type: attr(m[0], 'Type') ?? '', target: attr(m[0], 'TargetMode') === 'External' ? null : resolvePart(from, decodeXml(attr(m[0], 'Target') ?? '')), raw: m[0] }))
const textOf = async (zip, p) => (zip.file(p) ? zip.file(p).async('string') : null)
async function bookOf(zip) {
  const wbXml = await textOf(zip, 'xl/workbook.xml') ?? ''
  const rels = relsIn(await textOf(zip, 'xl/_rels/workbook.xml.rels'), 'xl/workbook.xml')
  const sheets = {}
  ;[...wbXml.matchAll(/<sheet\b[^>]*\/?>/g)].forEach((m, index) => {
    const rel = rels.find(r => r.id === attr(m[0], 'r:id'))
    if (rel?.target) sheets[decodeXml(attr(m[0], 'name'))] = { index, path: rel.target, rels: relsPathOf(rel.target) }
  })
  return { wbXml, rels, sheets, date1904: /<workbookPr\b[^>]*\bdate1904="(?:1|true)"/.test(wbXml) }
}
async function tablesOf(zip, sheetRels) {
  const out = []
  for (const r of sheetRels.filter(r => r.type.endsWith('/table') && r.target)) {
    const xml = await textOf(zip, r.target); if (!xml) continue
    const head = /<table\b[^>]*>/.exec(xml)?.[0] ?? ''
    out.push({ path: r.target, name: attr(head, 'name'), displayName: attr(head, 'displayName'), ref: parseRef(attr(head, 'ref') ?? ''), totals: +(attr(head, 'totalsRowCount') ?? 0) > 0 ? 1 : 0, headerRows: +(attr(head, 'headerRowCount') ?? 1) })
  }
  return out
}

// ---- How rows move -----------------------------------------------------------------------------
// The plan's steps, as moves of rows. `grow`: a row is added after the list's last row D, and its
// Total Row (t rows) moves down one. `remove`: row r goes, and rows r+1 to B move up one.
// `clear`: the list's only row is emptied but stays, as the list's empty row.
const mapRow = (op, y) => {
  if (op.kind === 'remove') return y === op.r ? null : (y > op.r && y <= op.B ? y - 1 : y)
  if (op.kind === 'grow') return y > op.D && y <= op.D + op.t ? y + 1 : y
  return y
}
// What belongs to a cell (a note, a link) goes with a removed or emptied row.
const mapCellRow = (op, y) => op.kind === 'clear' ? (y === op.r ? null : y) : mapRow(op, y)
// A range in the list's columns after a move: a range running to the list's end grows or shrinks
// with it, one inside the moving rows moves with them, and one partly over them keeps what it had.
function fitPart(op, p) {
  if (op.kind === 'grow') return [{ ...p, r1: mapRow(op, p.r1), r2: p.r2 >= op.D && p.r2 <= op.D + op.t ? p.r2 + 1 : p.r2 }]
  if (op.kind !== 'remove') return [p]
  const { r, B } = op
  if (p.r2 < r || p.r1 > B) return [p]
  if (p.r1 <= r && p.r2 >= B) return p.r2 > B ? [p] : (p.r1 <= B - 1 ? [{ ...p, r2: B - 1 }] : [])
  const runs = [[p.r1, Math.min(p.r2, r - 1)], [Math.max(p.r1, r + 1) - 1, Math.min(p.r2, B) - 1], [Math.max(p.r1, B + 1), p.r2]].filter(([a, b]) => a <= b)
  const merged = []
  for (const [a, b] of runs) { const last = merged.at(-1); if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b); else merged.push([a, b]) }
  return merged.map(([a, b]) => ({ ...p, r1: a, r2: b }))
}
// A range list, such as a dropdown's sqref, after all the moves. Only parts inside the list's
// columns move: a list beside it keeps its own.
function fitText(text, moves, span) {
  return text.split(' ').filter(Boolean).flatMap(part => {
    const r = parseRef(part)
    if (!r || r.c1 < span.from || r.c2 > span.to) return part
    let ps = [r]; for (const op of moves) ps = ps.flatMap(x => fitPart(op, x))
    return ps.map(refText)
  }).join(' ')
}
// Formulas in a dropdown or colour rule are written for the first cell it applies to; when that
// cell moves, they move with it.
const anchorOf = (sqref) => { const m = /^\$?([A-Z]+)\$?(\d+)/.exec(sqref.trim()); return m ? `${m[1]}${m[2]}` : null }
const moveRuleFormulas = (body, from, to) => {
  const a = anchorOf(from), b = anchorOf(to)
  if (!a || !b || a === b) return body
  return body.replace(/(<(formula|formula1|formula2|xm:f)>)([\s\S]*?)(<\/\2>)/g, (m, o, tag, f, c) => o + encodeXml(moveFormula(decodeXml(f), a, b)) + c)
}
function fitRules(xml, moves, span) {
  xml = xml.replace(/<(conditionalFormatting|dataValidation)\b([^>]*?)\bsqref="([^"]*)"([^>]*?)(\/>|>([\s\S]*?)<\/\1>)/g, (m, tag, a, sq, b, close, body) => {
    const n = fitText(sq, moves, span); if (n === sq) return m
    if (!n) return ''
    return `<${tag}${a}sqref="${n}"${b}${body === undefined ? '/>' : `>${moveRuleFormulas(body, sq, n)}</${tag}>`}`
  })
  xml = xml.replace(/<(x14:conditionalFormatting|x14:dataValidation)\b([^>]*)>([\s\S]*?)<\/\1>/g, (m, tag, a, body) => {
    const sq = /<xm:sqref>([^<]*)<\/xm:sqref>/.exec(body)?.[1]; if (sq === undefined) return m
    const n = fitText(sq, moves, span); if (n === sq) return m
    if (!n) return ''
    return `<${tag}${a}>${moveRuleFormulas(body, sq, n).replace(/<xm:sqref>[^<]*<\/xm:sqref>/, `<xm:sqref>${n}</xm:sqref>`)}</${tag}>`
  })
  // A dropdown list that lost its last dropdown goes, and so does an extension left empty.
  for (const [list, item] of [['dataValidations', 'dataValidation'], ['x14:dataValidations', 'x14:dataValidation']]) {
    xml = xml.replace(new RegExp(`<${list}\\b([^>]*)>([\\s\\S]*?)</${list}>`), (m, a, body) => {
      const n = [...body.matchAll(new RegExp(`<${item}[\\s/>]`, 'g'))].length
      return n ? `<${list}${a.replace(/\bcount="\d+"/, `count="${n}"`)}>${body}</${list}>` : ''
    })
  }
  xml = xml.replace(/<ext\b[^>]*>\s*<\/ext>/g, '').replace(/<extLst>\s*<\/extLst>/, '')
  return xml
}
// Notes on the list's cells move with their row; a removed row's notes go with it.
function fitNotes(comments, vml, moves, span) {
  const inSpan = (c) => c >= span.from && c <= span.to
  const follow = (y) => { for (const op of moves) { if (y === null) return null; y = mapCellRow(op, y) } return y }
  const c2 = comments?.replace(/<comment\b([^>]*)>[\s\S]*?<\/comment>|<comment\b([^>]*)\/>/g, (m, a1, a2) => {
    const a = a1 ?? a2; const r = parseRef(attr(a, 'ref') ?? ''); if (!r || !inSpan(r.c1)) return m
    const y = follow(r.r1); if (y === null) return ''
    return m.replace(/\bref="[^"]*"/, `ref="${colLetter(r.c1)}${y}"`)
  })
  const v2 = vml?.replace(/<v:shape\b[\s\S]*?<\/v:shape>/g, (m) => {
    const cd = /<x:ClientData ObjectType="Note"[\s\S]*?<\/x:ClientData>/.exec(m)?.[0]; if (!cd) return m
    const row = +/<x:Row>\s*(\d+)\s*<\/x:Row>/.exec(cd)?.[1], col = +/<x:Column>\s*(\d+)\s*<\/x:Column>/.exec(cd)?.[1]
    if (!Number.isFinite(row) || !inSpan(col + 1)) return m
    const y = follow(row + 1); if (y === null) return ''
    const d = y - (row + 1); if (!d) return m
    return m.replace(/(<x:Row>\s*)\d+(\s*<\/x:Row>)/, `$1${row + d}$2`).replace(/(<x:Anchor>)([^<]*)(<\/x:Anchor>)/, (x, o, a, c) => o + a.split(',').map((v, i) => i === 2 || i === 6 ? ` ${Math.max(0, +v + d)}` : v).join(',').replace(/^ /, '') + c)
  })
  return { comments: c2, vml: v2 }
}

// Every connector open on each file. A write through one moves the others' last read on too,
// when they were up to date, so two sources on one workbook don't take each other's writes for
// outside edits. A change from anywhere else still counts.
const onFile = new Map()

export function spreadsheetConnector(path, contract) {
  const { sheet: sheetName, identifier, fields } = contract
  const key = resolve(target(path))
  let lastRead = null // the fingerprint at this connector's last read or write
  const self = { follow: (was, now) => { if (lastRead === was) lastRead = now } }
  if (!onFile.has(key)) onFile.set(key, new Set())
  onFile.get(key).add(self)
  const moveOn = (was, now) => { for (const c of onFile.get(key)) c.follow(was, now); lastRead = now }

  // Problems a row can have besides the contract's own.
  const DUPLICATE = 'used by more than one row', HIDDEN = 'rows below a blank row aren\'t read', BELOW_TOTAL = 'rows below the total aren\'t read'
  const notRead = (p) => p.problem === HIDDEN || p.problem === BELOW_TOTAL
  // The workbook, from bytes read once: the sheet, the list's columns and span, its rows.
  async function open(bytes) {
    const zip = await JSZip.loadAsync(bytes)
    const wb = await XlsxPopulate.fromDataAsync(bytes)
    const sheet = wb.sheet(sheetName)
    if (!sheet) throw new SourceError('contract', `The sheet "${sheetName}" isn't there.`)
    if (!fields[identifier]) throw new SourceError('contract', `The identifier ${identifier} isn't one of the fields.`)
    const book = await bookOf(zip)
    const sys = dateSystem(book.date1904)
    const part = book.sheets[sheetName]
    const sheetRels = relsIn(await textOf(zip, part.rels), part.path)
    const tables = await tablesOf(zip, sheetRels)
    const width = sheet.usedRange()?.endCell().columnNumber() ?? 0
    // Which columns the list may use: an Excel table's, a range of columns, or the whole row.
    let headerRow = contract.headerRow ?? 1, scope = null, table = null
    if (contract.table) {
      table = tables.find(t => t.name === contract.table || t.displayName === contract.table)
      if (!table) throw new SourceError('contract', `The table "${contract.table}" isn't on the sheet "${sheetName}".`)
      if (table.headerRows === 0) throw new SourceError('contract', `The table "${contract.table}" has no header row, so its columns can't be found. Turn its header row on in Excel.`)
      headerRow = table.ref.r1; scope = { from: table.ref.c1, to: table.ref.c2, kind: 'table' }
    } else if (contract.columns) {
      const [a, b] = contract.columns.split(':'); scope = { from: colNum(a), to: colNum(b ?? a), kind: 'columns' }
    }
    // A list that is an Excel table, though the contract doesn't name it, is read as the table:
    // its end and its Total Row are the table's.
    // Only when each header is there once: a header repeated across two lists is never guessed.
    const once = () => { const seen = {}; for (let c = 1; c <= width; c++) { const v = shownText(sheet.row(headerRow).cell(c), sys).trim(); if (v) seen[v] = (seen[v] ?? 0) + 1 } return Object.values(fields).every(f => seen[f.column] === 1) }
    if (!scope && tables.length && once()) {
      const heads = new Set(Object.values(fields).map(f => f.column))
      table = tables.find(t => t.ref && t.headerRows !== 0 && t.ref.r1 === headerRow && [...heads].every(name => { for (let c = t.ref.c1; c <= t.ref.c2; c++) if (shownText(sheet.row(headerRow).cell(c), sys).trim() === name) return true; return false })) ?? null
      if (table) scope = { from: table.ref.c1, to: table.ref.c2, kind: 'table' }
    }
    const h = headerRow
    const headed = (c) => shownText(sheet.row(h).cell(c), sys).trim()
    const at = {}
    for (let c = scope?.from ?? 1; c <= (scope?.to ?? width); c++) { const v = headed(c); if (v) (at[v] ??= []).push(c) }
    const missing = Object.values(fields).filter(f => !at[f.column]).map(f => f.column)
    if (missing.length) throw new SourceError('contract', `Columns missing: ${missing.join(', ')}.`, { missing })
    // A header that appears twice, such as "Due" over two lists side by side, is never guessed.
    const twice = Object.values(fields).filter(f => at[f.column].length > 1).map(f => `"${f.column}" (${at[f.column].map(c => colLetter(c) + h).join(', ')})`)
    if (twice.length) throw new SourceError('contract', `More than one column is headed ${twice.join(' and ')}. The contract must say which list it means, with "table" or "columns".`, { twice })
    const col = Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, at[f.column][0]]))
    let span = scope
    if (!span) {
      const cs = Object.values(col); let from = Math.min(...cs), to = Math.max(...cs)
      while (from > 1 && headed(from - 1)) from--
      while (to < width && headed(to + 1)) to++
      span = { from, to, kind: 'inferred' }
    }
    const cols = []; for (let c = span.from; c <= span.to; c++) cols.push(c)
    // A choice can take its allowed values from a list in the workbook, such as a "Locations"
    // sheet, so a value the user adds there is allowed at once: "allowedFrom": { sheet, range }.
    const allowed = {}
    for (const [k, f] of Object.entries(fields)) {
      if (f.type !== 'choice') continue
      if (!f.allowedFrom) { allowed[k] = f.allowed; continue }
      const s = wb.sheet(f.allowedFrom.sheet)
      if (!s) throw new SourceError('contract', `The sheet "${f.allowedFrom.sheet}" with the ${f.column} list isn't there.`)
      allowed[k] = s.range(f.allowedFrom.range).value().flat().map(plainValue).filter(v => v !== undefined && v !== null && v !== '').map(v => String(v).trim())
    }
    // Where the data ends (see the top of the file).
    const value = (y, c) => plainValue(sheet.row(y).cell(c).value())
    const has = (y, c) => !isBlank(value(y, c))
    const formulaAt = (y, c) => !!sheet.row(y).cell(c).formula()
    const fieldCols = Object.values(col)
    const filled = (y) => fieldCols.some(c => has(y, c))
    // A total: no identifier, and a formula in a contract column, or in a column that has no
    // formulas in the rows around it (so not a column of formulas carried down every row).
    const isTotal = (y) => isBlank(value(y, col[identifier])) && cols.some(c => formulaAt(y, c) && (fieldCols.includes(c) || !((y - 1 > h && formulaAt(y - 1, c)) || formulaAt(y + 1, c))))
    const used = sheet.usedRange()?.endCell().rowNumber() ?? h
    const t = table?.totals ?? 0
    const limit = table ? table.ref.r2 - t : used
    // A row holding something typed in the list's columns, not only formulas.
    const typed = (y) => cols.some(c => has(y, c) && !formulaAt(y, c))
    // A summary, such as "Total" or "Left of income" beside its formulas: a formula that works
    // from other rows of the sheet, never one carried down a column, which works from its own.
    const formulaOf = (y, c) => { const f = y > h ? sheet.row(y).cell(c).formula() : null; return f && f !== 'SHARED' ? f : null }
    // Carried: the column's nearest formula above or below, moved to this row, is this formula.
    const nearest = (y, c, step) => { for (let z = y + step; z > h && z <= used; z += step) if (formulaOf(z, c)) return z; return null }
    const carried = (y, c, f) => [nearest(y, c, -1), nearest(y, c, 1)].some(z => z && moveFormula(formulaOf(z, c), `${colLetter(c)}${z}`, `${colLetter(c)}${y}`) === f)
    const sums = (y) => cols.some(c => { const f = formulaOf(y, c); return f && !carried(y, c, f) && refsIn(f).some(r => (r.sheet === null || r.sheet === sheetName) && (r.r1 !== y || r.r2 !== y)) })
    const notData = (y) => !typed(y) || isTotal(y) || sums(y)
    // A total ends the data only when nothing but blank rows and other totals follow it. A row
    // like a total with data after it is an ordinary row with a missing identifier.
    const endsHere = (y) => { for (let z = y + 1; z <= limit; z++) if (!notData(z)) return false; return true }
    let last = h, blankAt = null, totalAt = null
    for (let y = h + 1; y <= limit; y++) {
      if (isTotal(y) && endsHere(y)) { totalAt = y; break }
      if (filled(y)) last = y
      else if (contract.end === 'blank-row') { blankAt = y; break }
    }
    // Rows after the end of the data aren't read. One holding anything but a total is reported,
    // so the user sees it, and its identifier still counts as taken.
    const hidden = []
    const endAt = blankAt ?? totalAt
    if (endAt) for (let y = endAt + 1; y <= limit; y++) {
      if (notData(y)) continue
      const id = value(y, col[identifier]); hidden.push({ row: y, id: isBlank(id) ? null : String(id).trim(), problem: blankAt ? HIDDEN : BELOW_TOTAL })
    }
    const records = []; const slots = []
    for (let y = h + 1; y <= last; y++) {
      const record = filled(y); slots.push({ orig: y, record })
      if (record) { const f = readRow(sheet, col, y, allowed, sys); records.push({ row: y, id: f[identifier], fields: f }) }
    }
    // A field over a column of formulas: Excel works its values out, so they can't be written.
    for (const [k, c] of Object.entries(col)) {
      let n = 0, f = 0
      for (const r of records) if (has(r.row, c) || formulaAt(r.row, c)) { n++; if (formulaAt(r.row, c)) f++ }
      if (f && f === n) throw new SourceError('contract', `"${fields[k].column}" is a formula column; leave it out of the contract.`, { column: fields[k].column })
    }
    const D = table ? table.ref.r2 - t : Math.max(last, h + 1)
    return { zip, wb, sheet, sys, book, part, sheetRels, tables, table, col, span, cols, h, last, D, t, records, slots, hidden, allowed }
  }

  const readRow = (sheet, col, r, allowed, sys) => {
    const out = {}
    for (const [k, f] of Object.entries(fields)) {
      let v = plainValue(sheet.row(r).cell(col[k]).value())
      if (v === undefined || v === '') v = null
      if (v !== null && f.type === 'date' && typeof v === 'number') v = sys.fromSerial(v) ?? v
      if (v !== null && f.type === 'list') v = String(v).split(f.separator ?? ',').map(s => s.trim()).filter(Boolean)
      if (v !== null && f.type === 'text' && typeof v !== 'string') v = String(v)
      if (v !== null && f.type === 'number' && typeof v === 'number' && f.decimals !== undefined) v = Math.round(v * 10 ** f.decimals) / 10 ** f.decimals
      // A choice typed in another case, such as "shelf a", is the allowed value "Shelf A".
      if (v !== null && f.type === 'choice') { const m = (allowed[k] ?? []).find(a => a.toLowerCase() === String(v).trim().toLowerCase()); if (m !== undefined) v = m }
      out[k] = v
    }
    return out
  }

  // xlsx-populate's cell.hyperlink(undefined) throws, so links are cleared through the sheet.
  // Each link set adds a relationship to the file that's never removed, so a link is only set
  // when it actually changes.
  const setLink = (sheet, cell, target) => {
    if ((cell.hyperlink() ?? null) === (target ?? null)) return
    sheet.hyperlink(cell.address(), target ?? undefined)
  }
  // A link moves as it is, with its tooltip and relationship, so nothing new is added to the file.
  const moveLink = (sheet, from, to) => {
    const node = sheet._hyperlinks[from]
    delete sheet._hyperlinks[from]
    if (node) { node.attributes.ref = to; sheet._hyperlinks[to] = node } else delete sheet._hyperlinks[to]
  }
  const writeCell = (sheet, col, r, k, v, sys) => {
    const f = fields[k]; const cell = sheet.row(r).cell(col[k]); const toSerial = sys.toSerial
    if (v === null || v === undefined) { cell.value(undefined); if (f.link) setLink(sheet, cell, null); return }
    if (f.type === 'date') v = toSerial(v)
    if (f.type === 'list') v = v.join(f.separator ?? ', ')
    // Text always goes in as text: "=SUM(A1)" typed by a user stays text, never a formula.
    cell.value(v)
    if (f.link) setLink(sheet, cell, `${f.link}:${v}`)
  }

  function problemsOf(fieldsIn, allowedNow = {}) {
    const p = []
    for (const [k, f] of Object.entries(fields)) {
      const v = fieldsIn[k]
      if (v === null || v === undefined) { if (f.required) p.push({ field: k, problem: 'required' }); continue }
      const allowed = allowedNow[k] ?? f.allowed
      if (f.type === 'choice' && !allowed.includes(v)) p.push({ field: k, problem: `not one of ${allowed.join(', ')}` })
      if (f.type === 'number' && (typeof v !== 'number' || (f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max) || (f.whole && !Number.isInteger(v)))) p.push({ field: k, problem: 'not a valid number' })
      if (f.type === 'date' && !isRealDate(v)) p.push({ field: k, problem: 'not a date' })
      if (f.format === 'email' && !EMAIL.test(v)) p.push({ field: k, problem: 'not an email address' })
    }
    return p
  }
  // Every row's problems, with its row number: the contract's, and an identifier that's missing
  // or used by more than one row. Then each row after the end of the data, which isn't read.

  function problemsIn(m) {
    const count = new Map()
    for (const r of m.records) if (!isBlank(r.id)) count.set(lc(r.id), (count.get(lc(r.id)) ?? 0) + 1)
    const out = m.records.flatMap(r => {
      const ps = problemsOf(r.fields, m.allowed)
      if (isBlank(r.id) && !ps.some(p => p.field === identifier)) ps.push({ field: identifier, problem: 'required' })
      if (count.get(lc(r.id)) > 1) ps.push({ field: identifier, problem: DUPLICATE })
      return ps.map(p => ({ id: r.id, row: r.row, ...p }))
    })
    return [...out, ...m.hidden.map(x => ({ id: x.id, row: x.row, problem: x.problem }))]
  }
  // The rows a step may name by number: those whose identifier is missing or used twice.
  const fixableRows = (m) => new Set(problemsIn(m).filter(p => p.field === identifier && (p.problem === 'required' || p.problem === DUPLICATE)).map(p => p.row))
  // The snapshot's key for each record: its identifier, or, for rows that share one or have
  // none, the identifier and which of them it is ("A1 #2", "#1"), which a removal above doesn't
  // change.
  const keysOf = (records) => {
    const count = new Map(); for (const r of records) count.set(lc(r.id), (count.get(lc(r.id)) ?? 0) + 1)
    const seen = new Map()
    return records.map(r => {
      const g = lc(r.id); const n = (seen.get(g) ?? 0) + 1; seen.set(g, n)
      return isBlank(r.id) ? `#${n}` : count.get(g) > 1 ? `${String(r.id).trim()} #${n}` : String(r.id)
    })
  }
  const snapshotOf = (records) => { const k = keysOf(records); return Object.fromEntries(records.map((r, i) => [k[i], JSON.stringify(r.fields)])) }

  // ---- The plan ---------------------------------------------------------------------------
  // plan: [{ op: 'add', fields } | { op: 'set', id | row, fields } | { op: 'remove', id | row }]
  const badPlan = (msg, details) => new SourceError('invalid-plan', msg, details)
  const badValue = (msg, details) => new SourceError('invalid-value', msg, details)
  function checkText(k, s) {
    const name = fields[k].column
    if (NOT_XML.test(s)) throw badValue(`${name}: the text has a character a workbook can't hold (a control character, such as one pasted from another app). Take it out and try again.`, { field: k })
    if (s.length > MAX_TEXT) throw badValue(`${name}: the text is ${s.length} characters long; a cell holds at most ${MAX_TEXT}.`, { field: k })
  }
  function checkValue(k, v, sys) {
    const f = fields[k]; const name = f.column
    if (v === null || v === undefined) return
    if (typeof v === 'number' && !Number.isFinite(v)) throw badValue(`${name}: ${v} isn't a number a workbook can hold.`, { field: k })
    if (f.type === 'date') {
      if (!isRealDate(v)) throw badValue(`${name}: ${JSON.stringify(v)} isn't a date. A date is written like 2026-12-01, and must be a day that exists.`, { field: k })
      if (v < sys.earliest) throw badValue(`${name}: ${v} is before ${sys.earliest}, the first day this workbook can hold reliably.`, { field: k })
      return
    }
    if (f.type === 'list') {
      if (!Array.isArray(v) || v.some(x => typeof x !== 'string' && !(typeof x === 'number' && Number.isFinite(x)))) throw badValue(`${name}: must be a list of values.`, { field: k })
      checkText(k, v.join(f.separator ?? ', ')); return
    }
    if (typeof v === 'object' || typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') throw badValue(`${name}: ${typeof v === 'object' ? 'a list or object' : 'this'} isn't a value a cell can hold.`, { field: k })
    if (typeof v === 'string') checkText(k, v)
  }
  function checkPlan(plan, sys) {
    if (!Array.isArray(plan)) throw badPlan('A plan is a list of steps.')
    plan.forEach((s, i) => {
      const at = `Step ${i + 1}`
      if (!s || typeof s !== 'object' || Array.isArray(s)) throw badPlan(`${at} isn't a step.`)
      if (!['add', 'set', 'remove'].includes(s.op)) throw badPlan(`${at}: "${s.op}" isn't a step. A step is add, set or remove.`, { step: i })
      const allowedKeys = { add: ['op', 'fields'], set: ['op', 'id', 'row', 'fields'], remove: ['op', 'id', 'row'] }[s.op]
      const extra = Object.keys(s).filter(k => !allowedKeys.includes(k))
      if (extra.length) throw badPlan(`${at}: ${extra.join(', ')} ${extra.length > 1 ? 'aren\'t parts' : 'isn\'t part'} of ${s.op === 'add' ? 'an' : 'a'} ${s.op} step.`, { step: i })
      if (s.op !== 'remove') {
        if (!s.fields || typeof s.fields !== 'object' || Array.isArray(s.fields)) throw badPlan(`${at}: ${s.op === 'add' ? 'an' : 'a'} ${s.op} step needs its fields.`, { step: i })
        const unknown = Object.keys(s.fields).filter(k => !fields[k])
        if (unknown.length) throw badPlan(`${at}: ${unknown.join(', ')} ${unknown.length > 1 ? 'aren\'t fields' : 'isn\'t a field'} of this list. Its fields are ${Object.keys(fields).join(', ')}.`, { step: i, unknown })
      }
      if (s.op === 'add' && isBlank(s.fields[identifier])) throw badPlan(`${at}: an add needs its ${identifier}.`, { step: i })
      if (s.op !== 'add') {
        const byId = s.id !== undefined && s.id !== null, byRow = s.row !== undefined && s.row !== null
        if (byId === byRow) throw badPlan(`${at}: name the row by its ${identifier} (id) or by its row number (row), one of them.`, { step: i })
        if (byId && ((typeof s.id !== 'string' && typeof s.id !== 'number') || isBlank(s.id))) throw badPlan(`${at}: the id must be text or a number.`, { step: i })
        if (byRow && !(Number.isInteger(s.row) && s.row >= 1)) throw badPlan(`${at}: the row must be a row number.`, { step: i })
      }
      if (s.fields) for (const [k, v] of Object.entries(s.fields)) checkValue(k, v, sys)
    })
  }
  // The plan's steps as positions in the sheet, worked out from the rows as read: which row each
  // step changes, where an add goes, and how the list's end and Total Row move.
  function resolvePlan(plan, m) {
    const ids = new Map(m.records.map(r => [r.row, r.id]))
    const slots = m.slots.map(s => ({ ...s, id: s.record ? ids.get(s.orig) : null }))
    const fixable = fixableRows(m)
    const hiddenIds = new Set(m.hidden.map(x => lc(x.id)).filter(Boolean))
    const pos = (i) => m.h + 1 + i
    const taken = (id, except) => slots.some((s, i) => i !== except && s.record && lc(s.id) === lc(id)) || hiddenIds.has(lc(id))
    let D = m.D; const ops = []
    plan.forEach((step, n) => {
      const at = `Step ${n + 1}`
      if (step.op === 'add') {
        const id = step.fields[identifier]
        if (taken(id)) throw new SourceError('duplicate', `${id} is already there.`)
        const row = pos(slots.length); const grow = row > D
        ops.push({ op: 'add', row, fields: step.fields, grow, D, t: m.t, ids: [id] })
        if (grow) D++
        slots.push({ orig: null, record: true, id })
        return
      }
      let i
      if (step.row !== undefined && step.row !== null) {
        if (!fixable.has(step.row)) throw badPlan(`${at}: row ${step.row} isn't a row with a missing or repeated ${identifier}. Name other rows by their ${identifier}.`, { step: n })
        i = slots.findIndex(s => s.orig === step.row)
        if (i < 0) throw badPlan(`${at}: row ${step.row} was removed by an earlier step.`, { step: n })
      } else {
        const hits = slots.map((s, j) => [s, j]).filter(([s]) => s.record && lc(s.id) === lc(step.id))
        if (!hits.length) throw new SourceError('not-found', `No row for ${step.id}.`)
        if (hits.length > 1) throw badPlan(`${at}: ${step.id} is the ${identifier} of more than one row (rows ${hits.map(([s]) => s.orig).join(', ')}). Name the row by its number instead.`, { step: n, rows: hits.map(([s]) => s.orig) })
        i = hits[0][1]
      }
      const s = slots[i]; const row = pos(i); const byRow = step.row !== undefined && step.row !== null
      if (step.op === 'set') {
        const was = s.id
        if (identifier in step.fields) {
          const id = step.fields[identifier]
          if (isBlank(id)) throw badPlan(`${at}: the ${identifier} can't be cleared.`, { step: n })
          if (taken(id, i)) throw new SourceError('duplicate', `${id} is already there.`)
          s.id = id
        }
        // A cell holding a formula is never written over: the user's formula would be lost. A
        // field set to the value the formula already shows is left out, so the formula stays.
        let keep = step.fields
        if (s.orig !== null) {
          const shown = readRow(m.sheet, m.col, s.orig, m.allowed, m.sys)
          for (const k of Object.keys(step.fields)) {
            if (!(k in m.col) || !m.sheet.row(s.orig).cell(m.col[k]).formula()) continue
            if (JSON.stringify(shown[k] ?? null) === JSON.stringify(step.fields[k] ?? null)) { const { [k]: _, ...rest } = keep; keep = rest; continue }
            const ref = `${colLetter(m.col[k])}${s.orig}`
            throw new SourceError('formula-cell', `${ref} holds a formula, so its ${fields[k]?.column ?? k} can't be changed here; the formula would be lost. Change the cells the formula uses, or change ${ref} in Excel.`, { ref, field: k })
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
    const moves = ops.map(op => op.op === 'remove' ? (op.clear ? { kind: 'clear', r: op.row } : { kind: 'remove', r: op.row, B: op.B, t: op.t }) : op.op === 'add' && op.grow ? { kind: 'grow', D: op.D, t: op.t } : null).filter(Boolean)
    return { ops, slots, moves, D }
  }

  // ---- What can't move --------------------------------------------------------------------
  // Rows that move: a removal moves every row from the removed one to the list's end (with its
  // Total Row); an add to a table with a Total Row moves the Total Row. Anything that would be
  // left pointing at or sitting beside the wrong row refuses the step, with what it is.
  async function guardMoves(ops, m, before) {
    const spans = ops.map(op => op.op === 'remove' && !op.clear ? { lo: op.row, hi: op.B, op } : op.op === 'add' && op.grow && op.t ? { lo: op.D + 1, hi: op.D + 1, op } : null).filter(Boolean)
    if (!spans.length) return
    const S = sheetName, { span, h } = m
    const refuse = (o, msg, details) => { throw new SourceError('cant-move', `${o.op === 'remove' ? 'The row can\'t be removed' : 'The row can\'t be added'}: ${msg}`, details) }
    const inCols = (p) => p.c2 >= span.from && p.c1 <= span.to
    const crosses = (p) => inCols(p) && (p.c1 < span.from || p.c2 > span.to)
    const touches = (p, s) => p.r2 >= s.lo && p.r1 <= s.hi
    // A range over the moving rows is fine when it takes in all of them, and runs past the end
    // when there's a Total Row or a row is added.
    const covers = (p, s) => p.r1 <= s.lo && (s.op.op === 'remove' ? (p.r2 > s.hi || (p.r2 === s.hi && !s.op.t)) : p.r2 > s.hi)
    const sameSheet = (a) => a !== null && a.toLowerCase() === S.toLowerCase()
    const block = { c1: span.from, c2: span.to, r1: h + 1, r2: m.D + m.t }
    const inBlock = (sheet, p) => sameSheet(sheet) && p.c1 >= block.c1 && p.c2 <= block.c2 && p.r1 >= block.r1 && p.r2 <= block.r2
    const sources = []
    for (const [k, c] of Object.entries(before.cells)) {
      if (!c.formula) continue
      const [sheet, ref] = [k.slice(0, k.lastIndexOf('!')), k.slice(k.lastIndexOf('!') + 1)]
      const here = parseRef(ref)
      // The list's own formulas move with their rows; only fixed references in them are checked.
      sources.push({ what: `The formula in ${k}`, home: sheet, text: c.formula, fixedOnly: inBlock(sheet, here) })
    }
    for (const m2 of m.book.wbXml.matchAll(/<definedName\b([^>]*)>([^<]*)<\/definedName>/g)) {
      const name = decodeXml(attr(m2[1], 'name') ?? '')
      if (name === '_xlnm._FilterDatabase') continue // the list's own filter: it's fitted to the list
      sources.push({ what: `The name "${name}"`, home: null, text: decodeXml(m2[2]) })
    }
    for (const [name, sp] of Object.entries(m.book.sheets)) {
      const xml = await textOf(m.zip, sp.path) ?? ''
      for (const r of xml.matchAll(/<(conditionalFormatting|dataValidation)\b[^>]*\bsqref="([^"]*)"[^>]*>([\s\S]*?)<\/\1>|<(x14:conditionalFormatting|x14:dataValidation)\b[^>]*>([\s\S]*?)<\/\4>/g)) {
        const body = r[3] ?? r[5]; const sq = r[2] ?? /<xm:sqref>([^<]*)<\/xm:sqref>/.exec(body)?.[1] ?? ''
        const what = /conditional/i.test(r[1] ?? r[4]) ? `The colour rule on ${name}!${sq}` : `The dropdown on ${name}!${sq}`
        const own = sq.split(' ').filter(Boolean).every(x => { const p = parseRef(x); return p && inBlock(name, p) })
        for (const f of body.matchAll(/<(formula|formula1|formula2|xm:f)>([\s\S]*?)<\/\1>/g)) sources.push({ what, home: name, text: decodeXml(f[2]), fixedOnly: own })
        if (name === S) for (const x of sq.split(' ')) { const p = parseRef(x); if (p) for (const s of spans) if (crosses(p) && touches(p, s)) refuse(s.op, `${what} reaches outside the list's columns, so it can't move with the rows. Change it to cover only the list's columns, or the whole of them.`, { what: 'rule', ref: `${name}!${sq}` }) }
      }
    }
    for (const p of Object.keys(m.zip.files).filter(f => /^xl\/charts\/chart\d+\.xml$/.test(f))) for (const f of (await textOf(m.zip, p)).matchAll(/<c:f>([^<]*)<\/c:f>/g)) sources.push({ what: 'A chart', home: null, text: decodeXml(f[1]) })
    for (const p of Object.keys(m.zip.files).filter(f => /^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/.test(f))) for (const f of (await textOf(m.zip, p)).matchAll(/<worksheetSource\b([^>]*)\/?>/g)) if (attr(f[1], 'ref') && attr(f[1], 'sheet')) sources.push({ what: 'A pivot table', home: decodeXml(attr(f[1], 'sheet')), text: attr(f[1], 'ref') })
    for (const src of sources) for (const ref of refsIn(src.text)) {
      if (src.fixedOnly && !ref.fixed) continue
      if (!sameSheet(ref.sheet ?? src.home)) continue
      if (!inCols(ref)) continue
      for (const s of spans) if (touches(ref, s) && !covers(ref, s)) refuse(s.op, `${src.what} uses ${ref.text}, which is in a row that would move, so it would then point at the wrong row. Remove or add the row in Excel instead, which updates it, or make it cover the whole column.`, { what: 'reference', ref: ref.text, from: src.what })
    }
    // Merged cells, other tables over the list's columns, comment threads.
    for (const ref of (before.features[`${S}:merges`] ?? '').split(' ').filter(Boolean)) {
      const p = parseRef(ref); if (p && inCols(p)) for (const s of spans) if (touches(p, s)) refuse(s.op, `cells ${ref} are merged across rows that would move. Unmerge them first.`, { what: 'merge', ref })
    }
    for (const t of m.tables) if (t !== m.table && t.ref && crosses(t.ref)) for (const s of spans) if (touches(t.ref, s)) refuse(s.op, `the table "${t.name}" is over rows that would move.`, { what: 'table', ref: t.name })
    for (const ref of (before.features[`${S}:threads`] ?? '').split(' ').filter(Boolean)) {
      const p = parseRef(ref); if (p && inCols(p)) for (const s of spans) if (touches(p, s)) refuse(s.op, `${ref} has a comment thread, which can't move with its row. Remove or add the row in Excel instead.`, { what: 'thread', ref })
    }
    // A Total Row's formulas move as they are: they must name the table's columns, not cells.
    if (m.t) for (const c of m.cols) {
      const f = before.cells[`${S}!${colLetter(c)}${m.D + 1}`]?.formula
      if (f && refsIn(f).length) refuse(spans[0].op, `the table's Total Row has a formula in ${colLetter(c)}${m.D + 1} that points at cells, not at the table's columns, so it can't move. Pick its total from the Total Row's menu in Excel instead.`, { what: 'total', ref: `${colLetter(c)}${m.D + 1}` })
    }
    // Beside a list whose columns were worked out from its headers: values, notes and links on
    // the moving rows would stay where they are and end up beside another row.
    if (span.kind === 'inferred') {
      for (const [k, c] of Object.entries(before.cells)) {
        if (!k.startsWith(`${S}!`)) continue
        const p = parseRef(k.slice(S.length + 1)); if (!p || inCols(p)) continue
        const beside = (c.value !== null && c.value !== '' && !c.formula) || c.link
        if (beside) for (const s of spans) if (touches(p, s)) refuse(s.op, `${k.slice(S.length + 1)} holds ${c.link && !c.value ? 'a link' : `"${String(c.value).slice(0, 40)}"`} beside the list on a row that would move; it would stay put and end up beside another row. Give its column a header next to the list's, so it's part of the list, or move it away from the list's rows.`, { what: 'beside', ref: k })
      }
      for (const ref of Object.keys(before.features[`${S}:notes`] ?? {})) {
        const p = parseRef(ref); if (p && !inCols(p)) for (const s of spans) if (touches(p, s)) refuse(s.op, `the note on ${ref}, beside the list on a row that would move, would end up beside another row. Move the note into the list's columns.`, { what: 'note', ref })
      }
    }
  }

  // ---- The check's own model --------------------------------------------------------------
  // What every cell of the list should be after the plan, worked out from the file as it was
  // read: the same steps the write makes, on a model of the cells.
  const repr = (k, v, sys) => {
    if (v === null || v === undefined) return null
    const f = fields[k]
    if (f.type === 'date') return String(sys.toSerial(v))
    if (f.type === 'list') return v.join(f.separator ?? ', ')
    return String(v)
  }
  const cellRef = (c, r) => `${sheetName}!${colLetter(c)}${r}`
  function expectedCells(before, m, ops) {
    const { col, cols, h, sys } = m
    const fieldAt = Object.fromEntries(Object.entries(col).map(([k, c]) => [c, k]))
    const grid = {}
    const get = (c, r) => grid[`${c}|${r}`] ?? (() => { const x = before.cells[cellRef(c, r)]; return { value: x?.value ?? null, formula: x?.formula ?? null, style: before.styleOf(cellRef(c, r)), link: x?.link ?? null, rich: x?.rich ?? null } })()
    const put = (c, r, cell) => { grid[`${c}|${r}`] = cell }
    const vacate = (c, r) => put(c, r, { ...get(c, r), value: null, formula: null, link: null, rich: null })
    let peak = m.D + m.t
    for (const op of ops) {
      const r = op.row
      if (op.op === 'add') {
        if (op.grow && op.t) for (const c of cols) { put(c, op.D + 2, { ...get(c, op.D + 1) }); vacate(c, op.D + 1) }
        if (op.grow) peak = Math.max(peak, op.D + 1 + op.t)
        for (const c of cols) {
          const k = fieldAt[c]; const above = r - 1 > h ? get(c, r - 1) : null
          const style = above ? above.style : get(c, r).style
          if (k) { const v = repr(k, op.fields[k], sys); put(c, r, { value: v, formula: null, style, link: fields[k].link && v !== null ? `${fields[k].link}:${v}` : null, rich: null }) }
          else put(c, r, { value: null, formula: above?.formula ? moveFormula(above.formula, `${colLetter(c)}${r - 1}`, `${colLetter(c)}${r}`) : null, style, link: null, rich: null })
        }
      } else if (op.op === 'set') {
        for (const [k, v0] of Object.entries(op.fields)) {
          const v = repr(k, v0, sys); const c = get(col[k], r)
          put(col[k], r, { ...c, value: v, formula: null, rich: null, link: fields[k].link ? (v !== null ? `${fields[k].link}:${v}` : null) : c.link })
        }
      } else if (op.clear) {
        for (const c of cols) vacate(c, r)
      } else {
        for (let y = r; y < op.B; y++) for (const c of cols) {
          const src = get(c, y + 1); const total = op.t && y + 1 === op.B
          put(c, y, { ...src, formula: src.formula ? (total ? src.formula : moveFormula(src.formula, `${colLetter(c)}${y + 1}`, `${colLetter(c)}${y}`)) : null })
        }
        for (const c of cols) vacate(c, op.B)
      }
    }
    const out = {}
    for (let r = h + 1; r <= peak; r++) for (const c of cols) out[cellRef(c, r)] = get(c, r)
    return out
  }
  // The file's features after the moves, from before: ranges fitted, notes and row looks moved.
  function expectedFeatures(before, m, moves, sheetXml) {
    const S = sheetName, want = structuredClone(before.features)
    // The sheet's own settings, with its rules moved: a rule whose last cell went is gone.
    if (moves.length) want[`${S}:rest`] = sheetRest(fitRules(sheetXml, moves, m.span))
    const follow = (y, cellBound) => { for (const op of moves) { if (y === null) return null; y = cellBound ? mapCellRow(op, y) : mapRow(op, y) } return y }
    for (const k of [`${S}:dataValidations`, `${S}:conditionalFormats`]) want[k] = fitText(want[k] ?? '', moves, m.span)
    for (const t of m.tables) if (want[`table:${t.name}`]) want[`table:${t.name}`] = fitText(want[`table:${t.name}`], moves, m.span)
    const inSpan = (c) => c >= m.span.from && c <= m.span.to
    const notes = {}
    for (const [ref, text] of Object.entries(want[`${S}:notes`] ?? {})) {
      const p = parseRef(ref); const y = p && inSpan(p.c1) ? follow(p.r1, true) : p?.r1
      if (y !== null) notes[p && inSpan(p.c1) ? `${colLetter(p.c1)}${y}` : ref] = text
    }
    want[`${S}:notes`] = notes
    want[`${S}:noteShapes`] = (want[`${S}:noteShapes`] ?? '').split(' ').filter(Boolean).flatMap(s => {
      const [, c, r, a] = /^(\d*),(\d*)@(.*)$/.exec(s) ?? []
      if (!inSpan(+c + 1)) return [s]
      const y = follow(+r + 1, true); if (y === null) return []
      const d = y - (+r + 1)
      return [`${c},${+r + d}@${a.split(',').map((v, i) => i === 2 || i === 6 ? String(Math.max(0, +v + d)) : v).join(',')}`]
    }).sort().join(' ')
    // Row looks move with the rows of a removal or a Total Row; the row left empty has none.
    let rows = { ...(want[`${S}:rows`] ?? {}) }
    for (const op of moves) {
      if (op.kind === 'clear') continue
      const next = {}
      for (const [y, look] of Object.entries(rows)) { const n = mapRow(op, +y); if (n !== null) next[n] = look }
      if (op.kind === 'remove') delete next[op.B]
      if (op.kind === 'grow' && op.t) delete next[op.D + 1]
      rows = next
    }
    want[`${S}:rows`] = Object.fromEntries(Object.entries(rows).sort((a, b) => a[0] - b[0]))
    want.definedNames = (want.definedNames ?? []).map(d => {
      const mm = /^_xlnm\._FilterDatabase=(.*!)(\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+)$/.exec(d)
      if (!mm || mm[1].replace(/^'|'?!$/g, '').replace(/''/g, "'").toLowerCase() !== S.toLowerCase()) return d
      return `_xlnm._FilterDatabase=${mm[1]}${fitFilterRef(mm[2], moves, m.span)}`
    })
    return want
  }
  const fitFilterRef = (ref, moves, span) => { const n = fitText(ref.replace(/\$/g, ''), moves, span); const p = parseRef(n.split(' ')[0] ?? ''); return p ? `$${colLetter(p.c1)}$${p.r1}:$${colLetter(p.c2)}$${p.r2}` : ref }
  const norm = (c) => ({ value: (c?.value ?? null) || null, formula: c?.formula ?? null, style: c?.style ?? null, link: c?.link ?? null, rich: c?.rich ?? null })
  // A formula's result goes stale after a write, so a formula cell is compared by its formula.
  const sameCell = (want, got) => { const a = norm(want), b = norm(got); return a.formula === b.formula && a.link === b.link && a.style === b.style && a.rich === b.rich && (a.formula !== null || a.value === b.value) }
  const brief = (c) => { const n = norm(c); return { value: n.value, formula: n.formula, link: n.link, style: n.style ? 'styled' : null, rich: n.rich ? 'rich' : null } }

  async function readAll(bytes) { const m = await open(bytes); m.records.allowed = m.allowed; return m }

  // ---- The copy ---------------------------------------------------------------------------
  // The file as written: the original, with only the parts this write changes taken from the
  // library's output, and the list's ranges and notes fitted to the moves.
  async function assemble(bytes, outBytes, m, moves) {
    const out = await JSZip.loadAsync(outBytes)
    const zip = await JSZip.loadAsync(bytes)
    const outBook = await bookOf(out)
    const from = outBook.sheets[sheetName]
    const sheetPath = m.part.path, relsPath = m.part.rels
    let sheetXml = await textOf(out, from.path)
    const outRels = await textOf(out, from.rels)
    if (outRels) zip.file(relsPath, outRels); else zip.remove(relsPath)
    for (const p of ['xl/sharedStrings.xml', 'xl/styles.xml']) if (out.file(p)) zip.file(p, await out.file(p).async('nodebuffer'))
    // The workbook's string table, if it had none before.
    let wbRels = await textOf(zip, 'xl/_rels/workbook.xml.rels'), types = await textOf(zip, '[Content_Types].xml')
    if (out.file('xl/sharedStrings.xml') && !m.book.rels.some(r => r.type.endsWith('/sharedStrings'))) {
      let id = 1; while (wbRels.includes(`Id="rIdS${id}"`)) id++
      wbRels = wbRels.replace('</Relationships>', `<Relationship Id="rIdS${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`)
      if (!/PartName="\/xl\/sharedStrings\.xml"/.test(types)) types = types.replace('</Types>', '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>')
    }
    // Excel's calculation chain is dropped: it rebuilds it, and a stale one is a repair.
    const chain = m.book.rels.find(r => r.type.endsWith('/calcChain'))
    if (chain) {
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
        const xml = await textOf(zip, t.path); let x = xml
        x = x.replace(/(<table\b[^>]*\bref=")([^"]+)(")/, (y, a, ref, b) => a + fitText(ref, moves, m.span) + b)
        x = x.replace(/(<autoFilter\b[^>]*\bref=")([^"]+)(")/, (y, a, ref, b) => a + fitText(ref, moves, m.span) + b)
        if (x !== xml) { zip.file(t.path, x); fitted.push(t.path) }
      }
      const rels = relsIn(outRels, sheetPath)
      const cPath = rels.find(r => r.type.endsWith('/comments'))?.target, vPath = rels.find(r => r.type.endsWith('/vmlDrawing'))?.target
      if (cPath || vPath) {
        const c = cPath ? await textOf(zip, cPath) : null, v = vPath ? await textOf(zip, vPath) : null
        const n = fitNotes(c, v, moves, m.span)
        if (cPath && n.comments !== c) zip.file(cPath, n.comments)
        if (vPath && n.vml !== v) zip.file(vPath, n.vml)
      }
      // The list's filter, kept as a hidden name in the workbook, follows the list too.
      const wbXml = m.book.wbXml.replace(/(<definedName\b[^>]*\bname="_xlnm\._FilterDatabase"[^>]*\blocalSheetId="(\d+)"[^>]*>)([^<]*)(<\/definedName>)/, (x, o, idx, ref, c) => +idx !== m.part.index ? x : o + ref.replace(/(\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+)$/, (r) => fitFilterRef(r, moves, m.span)) + c)
      if (wbXml !== m.book.wbXml) zip.file('xl/workbook.xml', wbXml)
    }
    zip.file(sheetPath, sheetXml)
    return { buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), fitted }
  }

  // Exactly the parts this write may change, and how: everything else is byte-identical.
  async function wrongParts(bytes, tmp, m) {
    const p = await changedParts(bytes, tmp)
    const rels = relsIn((p.after[m.part.rels] ?? '').toString(), m.part.path)
    const may = new Set([m.part.path, m.part.rels, 'xl/sharedStrings.xml', 'xl/styles.xml', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', '[Content_Types].xml', ...m.tables.map(t => t.path), ...rels.filter(r => /\/(comments|vmlDrawing)$/.test(r.type)).map(r => r.target)])
    const chain = m.book.rels.find(r => r.type.endsWith('/calcChain'))?.target
    const wrong = [...p.changed.filter(k => !may.has(k)), ...p.added.filter(k => k !== 'xl/sharedStrings.xml' && k !== m.part.rels).map(k => `${k} (added)`), ...p.removed.filter(k => k !== chain).map(k => `${k} (removed)`)]
    const s = (side, k) => (p[side][k] ?? Buffer.alloc(0)).toString()
    // The workbook: only its recalculation flag and the list's filter name may change.
    const book = (x) => x.replace(/<calcPr\b[^>]*\/>|<calcPr\b[^>]*>[\s\S]*?<\/calcPr>/, '').replace(/<definedNames>[\s\S]*?<\/definedNames>/, '')
    if (book(s('before', 'xl/workbook.xml')) !== book(s('after', 'xl/workbook.xml'))) wrong.push('xl/workbook.xml (beyond its recalculation flag)')
    const strip = (x) => x.replace(/<(?:Relationship|Override)\b[^>]*(?:sharedStrings|calcChain)[^>]*\/>/g, '')
    for (const k of ['xl/_rels/workbook.xml.rels', '[Content_Types].xml']) if (strip(s('before', k)) !== strip(s('after', k))) wrong.push(k)
    // The list sheet's relationships: only links may be added.
    const keep = (x) => relsIn(x, m.part.path).filter(r => !r.type.endsWith('/hyperlink')).map(r => r.raw).sort().join('')
    if (keep(s('before', m.part.rels)) !== keep(s('after', m.part.rels))) wrong.push(`${m.part.rels} (beyond links)`)
    // A table: only its range and its filter's.
    const table = (x) => x.replace(/(<table\b[^>]*?)\s*\bref="[^"]*"/, '$1').replace(/(<autoFilter\b[^>]*?)\s*\bref="[^"]*"/, '$1')
    for (const t of m.tables) if (table(s('before', t.path)) !== table(s('after', t.path))) wrong.push(`${t.path} (beyond its range)`)
    return wrong
  }

  async function prepare(plan, { verify, tamper } = {}) {
    canWrite(path)
    const read = readOnce(path); const bytes = read.bytes
    const startedFrom = lastRead ?? read.fp
    if (read.fp !== startedFrom) throw new SourceError('changed-since', 'The file changed since it was read. Read it again and retry.')
    const tmp = tempBeside(path, '.tmp.xlsx')
    try {
      const before = await inspect(bytes)
      const m = await open(bytes)
      const { wb, sheet, col, cols, sys } = m
      const headerRow = m.h
      checkPlan(plan, sys)
      const { ops, slots, moves } = resolvePlan(plan, m)
      await guardMoves(ops, m, before)
      const fieldAt = Object.fromEntries(Object.entries(col).map(([k, c]) => [c, k]))
      // Each formula in the list, as text, from the file's XML: the formulas to move or carry down.
      const fm = {}
      for (const [k, c] of Object.entries(before.cells)) {
        if (!c.formula || !k.startsWith(`${sheetName}!`)) continue
        const p = parseRef(k.slice(sheetName.length + 1)); if (p && p.r1 > headerRow && p.c1 >= m.span.from && p.c1 <= m.span.to) fm[`${p.c1}|${p.r1}`] = c.formula
      }
      // Shared formulas become ordinary ones before anything moves. xlsx-populate clearing the
      // first cell of a shared formula would delete the formula from every cell that shares it.
      if (plan.some(s => s.op !== 'set')) for (const [k, c] of Object.entries(before.cells)) {
        if (!c.formula || !k.startsWith(`${sheetName}!`)) continue
        const cell = sheet.cell(k.slice(sheetName.length + 1))
        if (cell._formulaType === 'shared') { cell._formulaType = 'normal'; cell._formula = c.formula; delete cell._sharedFormulaId; delete cell._formulaRef }
      }
      const addr = (c, y) => `${colLetter(c)}${y}`
      const usedIn = (y) => cols.some(c => { const v = sheet.row(y).cell(c); return (v.value() ?? '') !== '' || v.formula() })
      const merged = (y) => (before.features[`${sheetName}:merges`] ?? '').split(' ').filter(Boolean).map(parseRef).find(p => p && p.r1 <= y && p.r2 >= y && p.c2 >= m.span.from && p.c1 <= m.span.to)
      const noRoom = (y, why) => new SourceError('no-room', `There's no room under the data: row ${y} is in use${why ? ` (${why})` : ''}. A new row needs a free row${contract.end === 'blank-row' ? ', with a blank row still under it' : ''}. Move what's under the data beside or above it, or onto another sheet.`, { row: y })
      // A row's cells, look and row settings to another row, in the list's columns.
      const moveRow = (from, to, asIs) => {
        for (const c of cols) {
          const a = sheet.row(from).cell(c), b = sheet.row(to).cell(c); const f = fm[`${c}|${from}`]
          if (f) { const t = asIs ? f : moveFormula(f, addr(c, from), addr(c, to)); b.formula(t); fm[`${c}|${to}`] = t } else { b.value(a.value()); delete fm[`${c}|${to}`] }
          b._styleId = a._styleId
          moveLink(sheet, addr(c, from), addr(c, to))
        }
        sheet.row(to).hidden(sheet.row(from).hidden()); sheet.row(to).height(sheet.row(from).height())
      }
      const emptyRow = (y) => {
        for (const c of cols) { sheet.row(y).cell(c).value(undefined); delete fm[`${c}|${y}`]; delete sheet._hyperlinks[addr(c, y)] }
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
            const below = sheet.usedRange()?.endCell().rowNumber() ?? 0
            for (let y = r; y <= Math.min(below, r + 1); y++) if (usedIn(y)) throw noRoom(y)
          }
          if (op.grow && op.t) {
            const to = op.D + 2
            if (usedIn(to) || merged(to)) throw noRoom(to, 'under the table\'s Total Row')
            moveRow(op.D + 1, to, true); emptyRow(op.D + 1)
            sheet.row(op.D + 1).hidden(false); sheet.row(op.D + 1).height(undefined)
          } else {
            // Formulas carried down every row, already in the row, are fine; anything else is in use.
            const carried = (c) => r - 1 > headerRow && fm[`${c}|${r - 1}`] && fm[`${c}|${r}`] === moveFormula(fm[`${c}|${r - 1}`], addr(c, r - 1), addr(c, r))
            const busy = cols.find(c => { const v = sheet.row(r).cell(c); return ((v.value() ?? '') !== '' || v.formula()) && !carried(c) })
            if (busy) throw noRoom(r, `${addr(busy, r)}`)
            if (merged(r)) throw noRoom(r, `${merged(r) && refText(merged(r))} is merged`)
          }
          // A new row looks like the last data row, and carries its formulas down. With no data
          // yet, it keeps the empty template row's own look, never the header's.
          for (const c of cols) {
            const cell = sheet.row(r).cell(c); const k = fieldAt[c]
            if (k) writeCell(sheet, col, r, k, op.fields[k] ?? null, sys)
            else if (r - 1 > headerRow && fm[`${c}|${r - 1}`]) { const t = moveFormula(fm[`${c}|${r - 1}`], `${colLetter(c)}${r - 1}`, `${colLetter(c)}${r}`); cell.formula(t); fm[`${c}|${r}`] = t }
            if (r - 1 > headerRow) cell._styleId = sheet.row(r - 1).cell(c)._styleId
          }
        } else if (op.op === 'set') {
          for (const [k, v] of Object.entries(op.fields)) writeCell(sheet, col, r, k, v, sys)
        } else if (op.clear) {
          emptyRow(r)
        } else {
          // Move every row below up by one, across the whole list: values, formulas, styles,
          // links and row settings. A Total Row's formulas move as they are. Then empty the
          // list's old last row.
          for (const c of cols) delete sheet._hyperlinks[addr(c, r)]
          for (let y = r; y < op.B; y++) {
            for (const c of cols) {
              const from = sheet.row(y + 1).cell(c); const to = sheet.row(y).cell(c)
              const f = fm[`${c}|${y + 1}`]
              if (f) { const t = op.t && y + 1 === op.B ? f : moveFormula(f, `${colLetter(c)}${y + 1}`, `${colLetter(c)}${y}`); to.formula(t); fm[`${c}|${y}`] = t }
              else { to.value(from.value()); delete fm[`${c}|${y}`] }
              moveLink(sheet, addr(c, y + 1), addr(c, y))
              to._styleId = from._styleId
            }
            sheet.row(y).hidden(sheet.row(y + 1).hidden()); sheet.row(y).height(sheet.row(y + 1).height())
          }
          emptyRow(op.B); sheet.row(op.B).hidden(false); sheet.row(op.B).height(undefined)
        }
      }
      const { buffer, fitted } = await assemble(bytes, await wb.outputAsync({ type: 'nodebuffer' }), m, moves)
      writeFileSync(tmp, buffer)
      await keepResults(bytes, tmp)
      // Tests only: change the copy before it's checked, to prove the check refuses it.
      if (tamper) await tamper(tmp)

      // The check on the copy: exactly the intended change. Every cell of the list must be what
      // the plan says it should be (value, formula, style, link and rich text alike); nothing
      // else in the file may change, cell by cell and part by part; and the list's ranges, notes
      // and row settings must have moved exactly as the rows did. Every row the plan reached is
      // checked, including one an add used and a later remove emptied again.
      const written = readOnce(tmp).bytes
      const after = await inspect(written)
      const expected = expectedCells(before, m, ops)
      const listCells = Object.keys(expected)
      const got = (k) => ({ ...(after.cells[k] ?? { value: null, formula: null, link: null, rich: null }), style: after.styleOf(k) })
      const wrongCells = listCells.filter(k => !sameCell(expected[k], got(k))).map(k => `${k}: expected ${JSON.stringify(brief(expected[k]))}, got ${JSON.stringify(brief(after.cells[k]))}`)
      const d = diff(before, after, listCells)
      const want = expectedFeatures(before, m, moves, await textOf(m.zip, m.part.path))
      const wrongFeatures = Object.keys({ ...want, ...after.features })
        .filter(k => !/:hyperlinks$/.test(k) && k !== 'notes')
        .filter(k => JSON.stringify(want[k]) !== JSON.stringify(after.features[k]))
        .map(k => `${k}: ${JSON.stringify(after.features[k])}`)
      const parts = await wrongParts(bytes, written, m)
      if (wrongCells.length || d.unintended.length || wrongFeatures.length) throw new SourceError('check-failed', 'The write didn\'t do exactly what it meant to.', { cells: wrongCells, elsewhere: d.unintended, features: wrongFeatures, parts })
      if (parts.length) throw new SourceError('check-failed', 'The write changed parts of the file it didn\'t mean to.', { parts })
      // The contract check on the copy: every row the write touched must pass, and no row that
      // passed before may fail now. Rows that already broke the rules are left as they were
      // (§3.4: the extension keeps working, and shows them as rows with problems).
      const now = await readAll(written)
      const originOf = new Map(slots.map((s, i) => [m.h + 1 + i, s.orig]))
      const problemsBefore = new Map(); for (const p of problemsIn(m)) if (!notRead(p)) problemsBefore.set(p.row, (problemsBefore.get(p.row) ?? 0) + 1)
      // Each row an add or set wrote, where it ends up once the later steps' removals are done.
      const touched = new Set()
      ops.forEach((op, i) => {
        if (op.op === 'remove') return
        let y = op.row
        for (const later of ops.slice(i + 1)) if (y !== null && later.op === 'remove') y = later.clear ? (y === later.row ? null : y) : mapRow({ kind: 'remove', r: later.row, B: later.B }, y)
        if (y !== null) touched.add(y)
      })
      const broken = problemsIn(now).filter(p => !notRead(p)).filter(p => { const o = originOf.get(p.row); return touched.has(p.row) || o === null || o === undefined || !problemsBefore.get(o) })
      if (broken.length) throw new SourceError('contract', 'The write would break the sheet\'s rules.', broken)
      // What changed, by the snapshot's keys: each step's row, and for a row named by number,
      // every row of its identifier whose key or values changed.
      const was = snapshotOf(m.records), is = snapshotOf(now.records)
      const changed = []
      const groups = new Set()
      for (const op of ops) {
        if (op.byRow) { for (const id of op.ids) groups.add(lc(id)); continue }
        for (const id of op.ids) if (!changed.some(x => lc(x) === lc(id))) changed.push(op.op === 'add' ? id : String(id))
      }
      const groupOf = (k) => lc(k.replace(/ #\d+$|^#\d+$/, ''))
      for (const k of new Set([...Object.keys(was), ...Object.keys(is)])) if (groups.has(groupOf(k)) && was[k] !== is[k] && !changed.includes(k)) changed.push(k)
      // verify also gets the copy's rows as a read would give them, with each one's row number, so
      // rows sharing an identifier or missing one are judged one by one, never grouped.
      if (verify) await verify(is, changed, { rows: now.records.map(({ id, row, fields: f }) => ({ id, row, fields: f })) })
      const sw = swapper(path, tmp, startedFrom)
      return {
        changed, fitted,
        commit() {
          // A refused swap (the file open in Excel, read-only, or changed) leaves no copy behind.
          let done
          try { done = sw.commit() } catch (e) { rmSync(tmp, { force: true }); throw e }
          moveOn(startedFrom, done.fp)
          return { changed, fitted, restore() { done.restore(); moveOn(done.fp, startedFrom) } }
        },
        discard() { sw.discard() },
      }
    } catch (e) { rmSync(tmp, { force: true }); throw e }
  }

  return {
    spec: () => ({ kind: 'spreadsheet', file: basename(path), sheet: sheetName, identifier, target: resolve(target(path)) }),
    discover: async () => { const { col, span } = await open(readOnce(path).bytes); return { columns: Object.fromEntries(Object.entries(col).map(([k, c]) => [fields[k].column, colLetter(c)])), list: `${colLetter(span.from)}:${colLetter(span.to)}` } },
    async read() { const { bytes, fp } = readOnce(path); const m = await open(bytes); lastRead = fp; return m.records.map(({ id, fields }) => ({ id, fields })) },
    async check() { return problemsIn(await open(readOnce(path).bytes)) },
    async snapshot() { return snapshotOf((await open(readOnce(path).bytes)).records) },
    // The values a choice allows now, including any read from a list in the workbook.
    async allowed() { return (await open(readOnce(path).bytes)).allowed },
    // Single values the contract names outside the list, such as a monthly income on a settings
    // sheet: "values": { "income": { "name": "Income" } } or { "sheet": "Settings", "cell": "B1" }.
    // Read only.
    async values() {
      const { wb, sys } = await open(readOnce(path).bytes)
      const out = {}
      for (const [k, d] of Object.entries(contract.values ?? {})) {
        let cell = d.name ? wb.definedName(d.name) : wb.sheet(d.sheet ?? sheetName)?.cell(d.cell)
        if (cell && typeof cell.startCell === 'function') cell = cell.startCell()
        if (!cell || typeof cell.value !== 'function') throw new SourceError('contract', `The value "${k}" (${d.name ?? `${d.sheet ?? sheetName}!${d.cell}`}) isn't there.`)
        let v = plainValue(cell.value()) ?? null
        if (v !== null && d.type === 'date' && typeof v === 'number') v = sys.fromSerial(v) ?? v
        out[k] = v
      }
      return out
    },

    // Creates the file from the contract when the user starts without one (§3.15.2): the title,
    // the headers, and one empty row carrying each field's format, so the first row added looks
    // right. Never replaces a file.
    async create({ title } = {}) {
      if (existsSync(path)) throw new SourceError('exists', `${basename(path)} is already there. A file is never replaced.`)
      const headerRow = contract.headerRow ?? 1
      const wb = await XlsxPopulate.fromBlankAsync()
      const sheet = wb.sheet(0).name(sheetName)
      if (title && headerRow > 1) sheet.cell('A1').value(title).style({ bold: true, fontSize: 14 })
      Object.values(fields).forEach((f, i) => {
        sheet.row(headerRow).cell(i + 1).value(f.column).style('bold', true)
        sheet.column(i + 1).width(f.width ?? Math.max(12, f.column.length + 4))
        const fmt = f.numberFormat ?? (f.type === 'date' ? 'd mmm yyyy' : f.type === 'number' && f.decimals !== undefined ? `0.${'0'.repeat(f.decimals)}` : null)
        if (fmt) sheet.row(headerRow + 1).cell(i + 1).style('numberFormat', fmt)
      })
      // The headers stay in view as the list grows, unless the contract says otherwise.
      if (contract.freezeHeader !== false) sheet.freezePanes(0, headerRow)
      const tmp = tempBeside(path, '.tmp.xlsx')
      try {
        await wb.toFileAsync(tmp)
        const made = readOnce(tmp)
        if ((await open(made.bytes)).records.length) throw new SourceError('check-failed', 'The new file has rows in it.')
        // A link fails if a file appeared meanwhile, so one is never replaced.
        try { placeNew(tmp, path) } catch (e) { if (e.code === 'EEXIST') throw new SourceError('exists', `${basename(path)} is already there. A file is never replaced.`); throw e }
        lastRead = made.fp
        return { created: basename(path) }
      } finally { rmSync(tmp, { force: true }) }
    },

    // The copy written and checked, verify called, not swapped in: commit() swaps it in.
    prepare,
    // verify(snapshot, changed, { rows }), from CoOperate, sees the copy's records before the swap
    // and can refuse it.
    async write(plan, opts = {}) {
      const p = await prepare(plan, opts)
      const { changed, fitted } = p.commit()
      return { changed, fitted }
    },
  }
}
