import { readFileSync } from 'node:fs'
import * as XLSX from 'xlsx'

export type Proposed = { sheet: string; header: number; id: string; label: string; ids: string[] }
/** Proposes a contract for a public-collection file, from its first clean list, read with SheetJS
 * independently of the engine: a header row of at least two distinct names, then rows whose first
 * column of unique non-blank values becomes the identifier. Nothing found is not an engine problem. */
export function propose(file: string): Proposed | string {
  let book
  try { book = XLSX.read(readFileSync(file), { type: 'buffer' }) } catch (error) { return 'SheetJS cannot read it: ' + String(error).slice(0, 120) }
  for (const name of book.SheetNames) {
    if (!book.Sheets[name]) continue // a chart sheet or dialog sheet holds no cells
    // A sheet can declare a range of a million rows around a few cells; only the cells that exist count.
    const used = XLSX.utils.decode_range('A1:A1')
    for (const address of Object.keys(book.Sheets[name])) {
      if (address.startsWith('!')) continue
      const { r, c } = XLSX.utils.decode_cell(address)
      used.e.r = Math.max(used.e.r, r); used.e.c = Math.max(used.e.c, c)
    }
    book.Sheets[name]['!ref'] = XLSX.utils.encode_range(used)
    const grid = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name], { header: 1, raw: false, defval: '', blankrows: true })
    // Values as stored, for the identifiers: the engine hands back what a cell holds, not how it is shown.
    const stored = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name], { header: 1, raw: true, defval: '', blankrows: true })
    const isText = (r: number, c: number) => ['s', 'str'].includes(book.Sheets[name][XLSX.utils.encode_cell({ r, c })]?.t)
    for (let r = 0; r < Math.min(grid.length - 1, 60); r++) {
      const names = grid[r].map(v => String(v).trim())
      const filled = names.filter(Boolean)
      if (filled.length < 2 || new Set(filled).size !== filled.length || names.some((n, c) => n && !isText(r, c))) continue
      const rows = stored.slice(r + 1).filter(row => row.some(v => String(v).trim() !== ''))
      if (!rows.length) continue
      // Columns holding formulas are the engine's to refuse as fields; a person would leave them out.
      const sheet = book.Sheets[name]
      const formulaColumns = new Set<number>()
      for (const [address, cell] of Object.entries(sheet)) {
        if (address.startsWith('!') || !(cell as XLSX.CellObject).f) continue
        const { r: row, c } = XLSX.utils.decode_cell(address)
        if (row > r) formulaColumns.add(c)
      }
      const candidates = names.flatMap((n, c) => n && !formulaColumns.has(c) ? [c] : [])
      for (const c of candidates) {
        // Rows with no identifier are the engine's to report as problems; the list is the rest.
        const ids = rows.map(row => String(row[c] ?? '').replace(/\r\n/g, '\n').trim()).filter(Boolean)
        if (ids.length && new Set(ids).size === ids.length) {
          const other = candidates.find(o => o !== c)
          if (other === undefined) continue
          return { sheet: name, header: r + 1, id: names[c], label: names[other], ids }
        }
      }
    }
  }
  return 'no list with a header row and a unique identifier column'
}
