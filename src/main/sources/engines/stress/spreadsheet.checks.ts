// The spreadsheet stress harness's checks of a write's result, independent of the engine: cells as
// SheetJS reads them, a formula as ExcelJS reads it, and the sheet's ranges read straight from the
// file's XML. spreadsheet.worker.ts runs them after every write; spreadsheet.harness.stress.test.ts
// proves each one fails on the faults it is there to catch.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import * as XLSX from 'xlsx'
import { sheetPart, type ListInfo, type TotalsRow } from './spreadsheet.variants'

/** Every cell of every sheet as SheetJS reads it: [value, formula, link]. SheetJS never calculates, so
 * a formula without its last result has no value. */
export function sheetjsCells(file: string) {
  const book = XLSX.read(readFileSync(file), { type: 'buffer', cellFormula: true, cellText: false })
  const cells: Record<string, string> = {}
  for (const name of book.SheetNames) {
    for (const [address, cell] of Object.entries(book.Sheets[name])) {
      if (address.startsWith('!') || (cell.v === undefined && !cell.f)) continue
      cells[name + '!' + address] = JSON.stringify([cell.v, cell.f, cell.l?.Target])
    }
  }
  return cells
}
/** An add (or a change of the row it added) as meant: the new identifier and label on one new row of
 * the list's sheet, and the rest of the file as movedDown says. Returns the new row's number. */
export function addedAsMeant(baseline: Record<string, string>, actual: Record<string, string>, sheet: string, id: string, label: string, totals: Map<string, TotalsRow[]>) {
  const additions = Object.keys(actual).filter(k => actual[k] !== baseline[k])
  const idAt = additions.find(k => actual[k] === JSON.stringify([id, null, null]))
  const labelAt = additions.find(k => actual[k] === JSON.stringify([label, null, null]))
  assert.ok(idAt && labelAt && idAt.startsWith(sheet + '!') && labelAt.startsWith(sheet + '!'), 'new row appeared outside the mapped list')
  const rest = { ...actual }
  delete rest[idAt]
  delete rest[labelAt]
  const { want } = movedDown(baseline, rest, idAt, totals)
  assert.deepEqual(rest, want)
  return XLSX.utils.decode_cell(idAt.slice(idAt.lastIndexOf('!') + 1)).r + 1
}

/** The baseline as an add should leave it. Only an Excel table's Total Row, which sat on the row the
 * add used, moves, and it moves down exactly one row, onto a row that was empty, with every one of its
 * cells (value, formula and cached result) as they were. Any other cell on that row is not the add's
 * to touch, so it stays and the comparison fails if it changed. A formula the add filled down from the
 * row above into the new row (same formula, shifted) is also an intended change, and is left out. */
export function movedDown(baseline: Record<string, string>, actual: Record<string, string>, newCell: string, totals: Map<string, TotalsRow[]>) {
  const shifted = (formula: string) => formula.replace(/(\$?[A-Z]{1,3})(\$?)(\d+)/g, (m, column: string, dollar: string, row: string) => dollar ? m : column + (Number(row) + 1))
  const dot = newCell.lastIndexOf('!') + 1
  const sheet = newCell.slice(0, dot)
  const at = XLSX.utils.decode_cell(newCell.slice(dot))
  const want = { ...baseline }
  const filledDown: string[] = []
  for (const key of Object.keys(actual)) {
    if (!key.startsWith(sheet)) continue
    const cell = XLSX.utils.decode_cell(key.slice(dot))
    const above = baseline[sheet + XLSX.utils.encode_cell({ r: cell.r - 1, c: cell.c })]
    if (cell.r !== at.r || !above || actual[key] === baseline[key]) continue
    const [, f] = JSON.parse(actual[key]) as [unknown, string | null]
    const [, aboveF] = JSON.parse(above) as [unknown, string | null]
    // Only the formula of the row above, as it stands or with its own row references one row down.
    if (f && aboveF && (f === aboveF || f === shifted(aboveF))) { delete actual[key]; delete want[key]; filledDown.push(key) }
  }
  const total = (totals.get(sheet.slice(0, -1)) ?? []).find(t => t.r === at.r)
  if (!total) return { want, filledDown }
  for (const key of Object.keys(baseline)) {
    if (!key.startsWith(sheet)) continue
    const cell = XLSX.utils.decode_cell(key.slice(dot))
    if (cell.r !== at.r || cell.c < total.c1 || cell.c > total.c2) continue
    assert.notEqual(actual[key], baseline[key], 'an add left the Total Row cell ' + key + ' where it was, under the new row')
    const below = sheet + XLSX.utils.encode_cell({ r: cell.r + 1, c: cell.c })
    assert.ok(!(below in baseline), 'an add moved ' + key + ' onto ' + below + ', which was in use')
    want[below] = baseline[key]
    delete want[key]
  }
  return { want, filledDown }
}

/** A table's filled-down formula column carried into the new row, as ExcelJS reads it: SheetJS drops a
 * formula that has no result yet. */
export async function filledFormula(file: string, sheet: string, row: number, column: number, formula: string) {
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(file)
  const value = book.getWorksheet(sheet)!.getCell(row, column).value as { formula?: string } | null
  assert.equal(value?.formula, formula, 'the add did not carry the table\'s formula column into the new row')
}

/** The baseline as a removal should leave it: the row goes, the rows under it up to the list's end
 * (and its Total Row) move up one. A moved cell keeps its value; a formula cell is only checked for
 * still being a formula, since its text and its result follow the rows it adds up. */
export function movedUp(baseline: Record<string, string>, actual: Record<string, string>, sheetName: string, removed: number, info: Omit<ListInfo, 'part'>, totals: Map<string, TotalsRow[]>) {
  const prefix = sheetName + '!'
  const only = info.ids.size === 1
  const hasTotal = (totals.get(sheetName) ?? []).some(t => t.r === info.bottom)
  const bottom = info.bottom - 1 + (hasTotal ? 1 : 0)
  // A moved cell keeps its value and its link; a formula cell keeps its formula, and its result too
  // on a data row (a Total Row's result follows the rows it adds up, so only its formula is checked).
  const totalWas = hasTotal ? info.bottom : -1
  const totalNow = hasTotal ? (only ? info.bottom : info.bottom - 1) : -1
  const norm = (text: string, ignoreResult: boolean) => { const [v, f, link] = JSON.parse(text) as [unknown, string | null, unknown]; return f ? JSON.stringify([ignoreResult ? null : v, true, link]) : JSON.stringify([v, false, link]) }
  const spanned = (c: number) => c >= info.firstCol && c <= info.lastCol
  const got = Object.fromEntries(Object.entries(actual).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => {
    const at = XLSX.utils.decode_cell(k.slice(prefix.length))
    return [k, norm(v, at.r === totalNow && spanned(at.c))]
  }))
  const want: Record<string, string> = {}
  for (const [key, text] of Object.entries(baseline)) {
    if (!key.startsWith(prefix)) continue
    const cell = XLSX.utils.decode_cell(key.slice(prefix.length))
    // Only the list's span moves; a list or a note beside it keeps its own rows (rowMoves.ts).
    const inList = cell.c >= info.firstCol && cell.c <= info.lastCol
    const moved = inList && !only && cell.r > removed && cell.r <= bottom
    if (cell.r === removed && inList) continue
    want[moved ? prefix + XLSX.utils.encode_cell({ r: cell.r - 1, c: cell.c }) : key] = norm(text, cell.r === totalWas && inList)
  }
  return { got, want }
}
/** Compares two cell tables and names the first cells that differ, so a failure says what moved. */
export function sameCells(got: Record<string, string>, want: Record<string, string>) {
  const keys = [...new Set([...Object.keys(got), ...Object.keys(want)])].filter(k => got[k] !== want[k]).sort()
  assert.equal(keys.length, 0, keys.length + ' cells differ: ' + keys.slice(0, 8).map(k => k + ' is ' + (got[k] ?? 'empty') + ', expected ' + (want[k] ?? 'empty')).join('; '))
}

// ---- Ranges ----------------------------------------------------------------------------------------
// A range is compared as the cells it covers. A write moves cells; each range must then cover the
// cells it covered, where they now are (M), and may also cover the cells the write left empty or made
// new (X): a range over the whole list keeps covering the row a removal emptied, and one ending on the
// list's last row may grow into the row an add filled. Nothing else: a range left on cells that moved
// away, or moved where its cells did not go, fails.

/** 1-based, inclusive. */
export type Rect = { r1: number; c1: number; r2: number; c2: number }
/** What a write did to the rows, in the list's columns c1..c2 (1-based): a removal of row r, with
 * rows r+1..B moving up one; an add filling row n, with a Total Row on n moving to n+1; or neither
 * (a change, or the removal of the list's only row, which empties it in place). */
export type RowChange = { c1: number; c2: number } & ({ kind: 'remove'; r: number; B: number } | { kind: 'add'; n: number; total: boolean } | { kind: 'none' })

const MAX_ROW = 1048576, MAX_COL = 16384
const colNum = (s: string) => [...s].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0)
/** A1, A1:B2, A:A or 2:3, with or without dollars; undefined for anything else. */
export function parseRect(text: string): Rect | undefined {
  const t = text.replace(/\$/g, '')
  let m = /^([A-Z]{1,3})(\d+)(?::([A-Z]{1,3})(\d+))?$/.exec(t)
  if (m) { const c1 = colNum(m[1]), r1 = +m[2], c2 = m[3] ? colNum(m[3]) : c1, r2 = m[4] ? +m[4] : r1; return { r1: Math.min(r1, r2), r2: Math.max(r1, r2), c1: Math.min(c1, c2), c2: Math.max(c1, c2) } }
  m = /^([A-Z]{1,3}):([A-Z]{1,3})$/.exec(t)
  if (m) return { r1: 1, r2: MAX_ROW, c1: Math.min(colNum(m[1]), colNum(m[2])), c2: Math.max(colNum(m[1]), colNum(m[2])) }
  m = /^(\d+):(\d+)$/.exec(t)
  if (m) return { r1: Math.min(+m[1], +m[2]), r2: Math.max(+m[1], +m[2]), c1: 1, c2: MAX_COL }
}
const rectsOf = (sqref: string) => sqref.split(/\s+/).filter(Boolean).map(part => { const r = parseRect(part); if (!r) throw new Error('unreadable range ' + part); return r })

/** Cells as column bands, each with its sorted, merged row runs: two sets of cells are equal when
 * their canonical forms are. */
type Runs = Array<[number, number]>
function bands(rects: Rect[], cuts: number[]) {
  const out: Array<{ c1: number; c2: number; runs: Runs }> = []
  for (let i = 0; i + 1 < cuts.length; i++) {
    const c1 = cuts[i], c2 = cuts[i + 1] - 1
    const runs = rects.filter(r => r.c1 <= c1 && r.c2 >= c2).map(r => [r.r1, r.r2] as [number, number]).sort((a, b) => a[0] - b[0])
    const merged: Runs = []
    for (const [a, b] of runs) { const last = merged.at(-1); if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b); else merged.push([a, b]) }
    out.push({ c1, c2, runs: merged })
  }
  return out
}
const cutsOf = (...sets: Rect[][]) => [...new Set(sets.flat().flatMap(r => [r.c1, r.c2 + 1]))].sort((a, b) => a - b)
function minus(a: Runs, b: Runs): Runs {
  let out = a.map(x => [...x] as [number, number])
  for (const [b1, b2] of b) out = out.flatMap(([a1, a2]): Runs => b2 < a1 || b1 > a2 ? [[a1, a2]] : [...(a1 < b1 ? [[a1, b1 - 1]] as Runs : []), ...(a2 > b2 ? [[b2 + 1, a2]] as Runs : [])])
  return out
}
/** The cells of a that are not in b, as rectangles. */
export function difference(a: Rect[], b: Rect[]): Rect[] {
  const cuts = cutsOf(a, b), A = bands(a, cuts), B = bands(b, cuts)
  return A.flatMap((band, i) => minus(band.runs, B[i].runs).map(([r1, r2]) => ({ r1, r2, c1: band.c1, c2: band.c2 })))
}
const text = (rects: Rect[]) => rects.map(r => XLSX.utils.encode_range({ s: { r: r.r1 - 1, c: r.c1 - 1 }, e: { r: r.r2 - 1, c: r.c2 - 1 } })).join(' ')

/** Cells that make one rectangle (a merge across the list's edge that did not move, its parts in and
 * beside the list), as that rectangle; anything else as it is, which no merge can match. */
function asBlock(rects: Rect[]): Rect[] {
  const box = { r1: Math.min(...rects.map(r => r.r1)), r2: Math.max(...rects.map(r => r.r2)), c1: Math.min(...rects.map(r => r.c1)), c2: Math.max(...rects.map(r => r.c2)) }
  return difference([box], rects).length ? rects : [box]
}
/** Where a rectangle's cells are after the change (M), and the cells it may also cover (X). */
export function moveRect(p: Rect, change: RowChange): { moved: Rect[]; may: Rect[] } {
  if (change.kind === 'none') return { moved: [p], may: [] }
  const inside = { c1: Math.max(p.c1, change.c1), c2: Math.min(p.c2, change.c2) }
  const outside: Rect[] = [...(p.c1 < change.c1 ? [{ ...p, c2: Math.min(p.c2, change.c1 - 1) }] : []), ...(p.c2 > change.c2 ? [{ ...p, c1: Math.max(p.c1, change.c2 + 1) }] : [])]
  if (inside.c1 > inside.c2) return { moved: [p], may: [] }
  const seg = (r1: number, r2: number, d = 0): Rect[] => r1 <= r2 ? [{ r1: r1 + d, r2: r2 + d, ...inside }] : []
  const { r1, r2 } = p
  if (change.kind === 'remove') {
    const { r, B } = change
    const moved = [...seg(r1, Math.min(r2, r - 1)), ...seg(Math.max(r1, r + 1), Math.min(r2, B), -1), ...seg(Math.max(r1, B + 1), r2)]
    const may = r1 <= B && r2 >= B ? seg(B, B) : []
    return { moved: [...outside, ...moved], may }
  }
  const { n, total } = change
  const moved = total ? [...seg(r1, Math.min(r2, n - 1)), ...seg(Math.max(r1, n), Math.min(r2, n), 1), ...seg(Math.max(r1, n + 1), r2)] : [p].flatMap(x => seg(x.r1, x.r2))
  // A range ending on the row above the new one may take it in; with a Total Row moved down, so may
  // one over the Total Row's old place, which the new row now fills.
  const may = (r2 === n - 1) || (total && r1 <= n && r2 >= n) ? seg(n, n) : []
  return { moved: [...outside, ...moved], may }
}
/** Checks one range after the change. `exact`: it may not take in any new or emptied cells (a merge,
 * a link). Returns what it should cover, for the message. */
export function checkRange(what: string, before: Rect[], after: Rect[], change: RowChange, exact = false) {
  const parts = before.map(p => moveRect(p, change))
  const moved = parts.flatMap(x => x.moved), may = exact ? [] : parts.flatMap(x => x.may)
  const missing = difference(moved, after), extra = difference(difference(after, moved), may)
  assert.ok(!missing.length && !extra.length, `${what} is ${text(after) || 'gone'}, expected ${text(moved) || 'gone'}${may.length ? ' (and may take in ' + text(may) + ')' : ''}: ${missing.length ? 'it lost ' + text(missing) : ''}${missing.length && extra.length ? '; ' : ''}${extra.length ? 'it took in ' + text(extra) : ''}`)
}

/** The ranges of one sheet, read from its XML and its tables' and the workbook's: merges, dropdowns,
 * colour rules (Excel's own and the x14 ones), links, tables with their filters, the sheet's filter,
 * and the workbook's names that point at the sheet. */
export type SheetRanges = { merges: string[]; validations: string[]; formats: string[]; links: string[]; tables: Record<string, { ref: string; filter: string | null }>; filter: string | null; names: string[] }
const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
const attrOf = (tag: string, name: string) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag); return m ? unescape(m[1]) : undefined }
// A start tag whose attributes may hold ">" (a dropdown's error message).
const startTags = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}(?=[\\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>`, 'g'))].map(m => m[0])
export async function sheetRanges(bytes: Buffer, sheet: string): Promise<SheetRanges> {
  const zip = await JSZip.loadAsync(bytes)
  const part = await sheetPart(zip, sheet)
  if (!part) throw new Error('no sheet ' + sheet)
  const xml = await zip.file(part)!.async('string')
  const x14 = (tag: string) => [...xml.matchAll(new RegExp(`<x14:${tag}[ >][\\s\\S]*?<xm:sqref>([^<]+)</xm:sqref>`, 'g'))].map(m => m[1])
  const tables: SheetRanges['tables'] = {}
  const rels = zip.file(part.replace(/([^/]+)$/, '_rels/$1.rels'))
  for (const rel of rels ? (await rels.async('string')).matchAll(/<Relationship\b[^>]*>/g) : []) {
    if (!/\/table"/.test(rel[0])) continue
    const target = attrOf(rel[0], 'Target')!
    const path = target.startsWith('/') ? target.slice(1) : join(dirname(part), target)
    const t = zip.file(path) ? await zip.file(path)!.async('string') : ''
    const head = startTags(t, 'table')[0] ?? ''
    tables[attrOf(head, 'name') ?? path] = { ref: attrOf(head, 'ref') ?? '', filter: attrOf(startTags(t, 'autoFilter')[0] ?? '', 'ref') ?? null }
  }
  const book = await zip.file('xl/workbook.xml')!.async('string')
  const names = [...book.matchAll(/<definedName\b([^>]*)>([^<]*)<\/definedName>/g)].map(m => `${attrOf(m[1], 'name')}${attrOf(m[1], 'localSheetId') !== undefined ? '@' + attrOf(m[1], 'localSheetId') : ''}=${unescape(m[2])}`)
  return {
    merges: startTags(xml, 'mergeCell').map(t => attrOf(t, 'ref') ?? ''),
    validations: [...startTags(xml, 'dataValidation').map(t => attrOf(t, 'sqref') ?? ''), ...x14('dataValidation')],
    formats: [...startTags(xml, 'conditionalFormatting').map(t => attrOf(t, 'sqref') ?? ''), ...x14('conditionalFormatting')],
    links: startTags(xml, 'hyperlink').map(t => attrOf(t, 'ref') ?? ''),
    tables, filter: attrOf(startTags(xml, 'autoFilter')[0] ?? '', 'ref') ?? null, names,
  }
}
// A reference in a name's formula to a cell or block of the sheet: Sheet!$A$1 or 'My sheet'!A1:B2.
const NAME_REF = /(?:'((?:[^']|'')+)'|([A-Za-z_][\w.]*))!(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?)/g
/** Checks every range of the sheet after a write, against the same ranges before it. */
export function sameRanges(before: SheetRanges, after: SheetRanges, sheet: string, change: RowChange) {
  // Lists of ranges (one per merge, dropdown, colour rule) keep their order; one whose cells all went
  // goes with them.
  const list = (what: string, a: string[], b: string[]) => {
    const kept = a.filter(s => rectsOf(s).some(p => moveRect(p, change).moved.length))
    assert.equal(b.length, kept.length, `${what}: ${b.length} after the write, expected ${kept.length} (${b.join(', ')} from ${a.join(', ')})`)
    kept.forEach((s, i) => checkRange(`${what} ${s}`, rectsOf(s), rectsOf(b[i]), change))
  }
  // A merge is one block: it moves whole or stays. Merges are matched by where they should be.
  const merges = (a: string[], b: string[]) => {
    const want = a.map(s => { const m = moveRect(rectsOf(s)[0], change).moved; return m.length ? text(asBlock(m)) : '' }).filter(Boolean).sort()
    assert.deepEqual([...b].sort(), want, 'the merged cells are ' + b.join(' ') + ', expected ' + want.join(' '))
  }
  merges(before.merges, after.merges)
  list('the dropdown on', before.validations, after.validations)
  list('the colour rule on', before.formats, after.formats)
  checkRange('the links', before.links.flatMap(rectsOf), after.links.flatMap(rectsOf), change, true)
  assert.deepEqual(Object.keys(after.tables).sort(), Object.keys(before.tables).sort(), 'the tables changed')
  for (const [name, t] of Object.entries(before.tables)) {
    checkRange(`the table ${name}`, rectsOf(t.ref), rectsOf(after.tables[name].ref), change)
    if (t.filter) checkRange(`the filter of table ${name}`, rectsOf(t.filter), after.tables[name].filter ? rectsOf(after.tables[name].filter!) : [], change)
  }
  if (before.filter) checkRange('the sheet\'s filter', rectsOf(before.filter), after.filter ? rectsOf(after.filter) : [], change)
  // A name is its formula: the text around its references stays, and each reference to this sheet is
  // checked as a range; one to another sheet stays as it was.
  assert.equal(after.names.length, before.names.length, 'the names changed: ' + after.names.join(', '))
  const own = (s: string | undefined, quoted: string | undefined) => (quoted !== undefined ? quoted.replace(/''/g, "'") : s ?? '').toLowerCase() === sheet.toLowerCase()
  before.names.forEach((name, i) => {
    const was = [...name.matchAll(NAME_REF)], now = [...after.names[i].matchAll(NAME_REF)]
    assert.equal(after.names[i].replace(NAME_REF, '#'), name.replace(NAME_REF, '#'), 'the name ' + name + ' became ' + after.names[i])
    was.forEach((m, j) => {
      if (!own(m[2], m[1])) assert.equal(now[j][0], m[0], 'the name ' + name + ' became ' + after.names[i])
      else checkRange(`the name ${name}`, [parseRect(m[3])!], [parseRect(now[j][3])!], change)
    })
  })
}
