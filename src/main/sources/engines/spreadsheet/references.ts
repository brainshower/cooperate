export interface CellRange { c1: number; c2: number; r1: number; r2: number }
const MAX_ROW = 1048576, MAX_COL = 16384
export const colLetter = (n: number) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26) } return s }
export const colNum = (l: string) => [...l].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0)
export const parseRef = (ref: string) => {
  const m = /^\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/.exec(ref)
  return m ? { c1: colNum(m[1]), r1: +m[2], c2: colNum(m[3] ?? m[1]), r2: +(m[4] ?? m[2]) } : null
}
export const refText = (p: CellRange) => p.c1 === p.c2 && p.r1 === p.r2 ? `${colLetter(p.c1)}${p.r1}` : `${colLetter(p.c1)}${p.r1}:${colLetter(p.c2)}${p.r2}`

const SHEET = String.raw`(?:'((?:[^']|'')+)'|([A-Za-z_\u00C0-\uFFFF][\w.\u00C0-\uFFFF]*))!`
const CELLS = new RegExp(String.raw`(?<![\w.$\]'"!])(?:${SHEET})?(\$?)([A-Z]{1,3})(\$?)(\d+)(?::(\$?)([A-Z]{1,3})(\$?)(\d+))?(?![\w(!\[])`, 'g')
const COLS = new RegExp(String.raw`(?<![\w.$\]'"!])(?:${SHEET})?\$?([A-Z]{1,3}):\$?([A-Z]{1,3})(?![\w(!\[])`, 'g')
const ROWS = new RegExp(String.raw`(?<![\w.$\]'"!:])(?:${SHEET})?\$?(\d+):\$?(\d+)(?![\w(!\[:])`, 'g')
export function refsIn(formula: string) {
  const out = []
  const sheetOf = (q: string | undefined, u: string | undefined) => q !== undefined ? q.replace(/''/g, "'") : u ?? null
  for (const text of String(formula).split(/("(?:[^"]|"")*")/).filter((_, i) => i % 2 === 0)) {
    // Table column titles can themselves look like addresses, e.g. Sales[[#Data],[Q1]].
    const part = text.replace(/\[(?:'[^]|[^[\]'])*\]/g, '[]')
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
