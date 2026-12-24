import { colLetter, parseRef, refText, type CellRange } from './references'
import { moveFormula } from './moveFormula'
import { attr, decodeXml, encodeXml } from './xmlText'

export type RowMove = {kind: 'grow'; D: number; t: number} | {kind: 'remove'; r: number; B: number} | {kind: 'clear'; r: number}
interface ColumnSpan { from: number; to: number }

// ---- How rows move -----------------------------------------------------------------------------
// The plan's steps, as moves of rows. `grow`: a row is added after the list's last row D, and its
// Total Row (t rows) moves down one. `remove`: row r goes, and rows r+1 to B move up one.
// `clear`: the list's only row is emptied but stays, as the list's empty row.
export const mapRow = (op: RowMove, y: number) => {
  if (op.kind === 'remove') return y === op.r ? null : (y > op.r && y <= op.B ? y - 1 : y)
  if (op.kind === 'grow') return y > op.D && y <= op.D + op.t ? y + 1 : y
  return y
}
// What belongs to a cell (a note, a link) goes with a removed or emptied row.
export const mapCellRow = (op: RowMove, y: number) => op.kind === 'clear' ? (y === op.r ? null : y) : mapRow(op, y)
// A range in the list's columns after a move: a range running to the list's end grows or shrinks
// with it, one inside the moving rows moves with them, and one partly over them keeps what it had.
function fitPart(op: RowMove, p: CellRange): CellRange[] {
  if (op.kind === 'grow') return [{ ...p, r1: mapRow(op, p.r1)!, r2: p.r2 >= op.D && p.r2 <= op.D + op.t ? p.r2 + 1 : p.r2 }]
  if (op.kind !== 'remove') return [p]
  const { r, B } = op
  if (p.r2 < r || p.r1 > B) return [p]
  if (p.r1 <= r && p.r2 >= B) return p.r2 > B ? [p] : (p.r1 <= B - 1 ? [{ ...p, r2: B - 1 }] : [])
  const runs = [[p.r1, Math.min(p.r2, r - 1)], [Math.max(p.r1, r + 1) - 1, Math.min(p.r2, B) - 1], [Math.max(p.r1, B + 1), p.r2]].filter(([a, b]) => a <= b)
  const merged: number[][] = []
  for (const [a, b] of runs) { const last = merged.at(-1); if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b); else merged.push([a, b]) }
  return merged.map(([a, b]) => ({ ...p, r1: a, r2: b }))
}
// A range list, such as a dropdown's sqref, after all the moves. Only parts inside the list's
// columns move: a list beside it keeps its own.
export function fitText(text: string, moves: RowMove[], span: ColumnSpan) {
  return text.split(' ').filter(Boolean).flatMap(part => {
    const r = parseRef(part)
    if (!r || r.c1 < span.from || r.c2 > span.to) return part
    let ps = [r]; for (const op of moves) ps = ps.flatMap(x => fitPart(op, x))
    return ps.map(refText)
  }).join(' ')
}
// Formulas in a dropdown or colour rule are written for the first cell it applies to; when that
// cell moves, they move with it.
const anchorOf = (sqref: string) => { const m = /^\$?([A-Z]+)\$?(\d+)/.exec(sqref.trim()); return m ? `${m[1]}${m[2]}` : null }
const moveRuleFormulas = (body: string, from: string, to: string) => {
  const a = anchorOf(from), b = anchorOf(to)
  if (!a || !b || a === b) return body
  return body.replace(/(<(formula|formula1|formula2|xm:f)>)([\s\S]*?)(<\/\2>)/g, (m, o, tag, f, c) => o + encodeXml(moveFormula(decodeXml(f), a, b)) + c)
}
export function fitRules(xml: string, moves: RowMove[], span: ColumnSpan) {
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
export function fitNotes(comments: string | null, vml: string | null, moves: RowMove[], span: ColumnSpan) {
  const inSpan = (c: number) => c >= span.from && c <= span.to
  const follow = (y: number | null) => { for (const op of moves) { if (y === null) return null; y = mapCellRow(op, y) } return y }
  const c2 = comments?.replace(/<comment\b([^>]*)>[\s\S]*?<\/comment>|<comment\b([^>]*)\/>/g, (m, a1, a2) => {
    const a = a1 ?? a2; const r = parseRef(attr(a, 'ref') ?? ''); if (!r || !inSpan(r.c1)) return m
    const y = follow(r.r1); if (y === null) return ''
    return m.replace(/\bref="[^"]*"/, `ref="${colLetter(r.c1)}${y}"`)
  })
  const v2 = vml?.replace(/<v:shape\b[\s\S]*?<\/v:shape>/g, (m) => {
    const cd = /<x:ClientData ObjectType="Note"[\s\S]*?<\/x:ClientData>/.exec(m)?.[0]; if (!cd) return m
    const row = Number(/<x:Row>\s*(\d+)\s*<\/x:Row>/.exec(cd)?.[1]), col = Number(/<x:Column>\s*(\d+)\s*<\/x:Column>/.exec(cd)?.[1])
    if (!Number.isFinite(row) || !inSpan(col + 1)) return m
    const y = follow(row + 1); if (y === null) return ''
    const d = y - (row + 1); if (!d) return m
    return m.replace(/(<x:Row>\s*)\d+(\s*<\/x:Row>)/, `$1${row + d}$2`).replace(/(<x:Anchor>)([^<]*)(<\/x:Anchor>)/, (x: string, o: string, a: string, c: string) => o + a.split(',').map((v: string, i: number) => i === 2 || i === 6 ? ` ${Math.max(0, +v + d)}` : v).join(',').replace(/^ /, '') + c)
  })
  return { comments: c2, vml: v2 }
}
