import Papa from 'papaparse'
import { SourceError } from '../../fileSafety'
import { englishT } from '../../../../shared/i18n'

// The records of `text` from `from`, as Excel reads them: a quote opens a quoted field only at the
// start of a field, a doubled quote inside one is a quote, and a line ends at CRLF, LF or CR
// outside quotes. Each cell keeps its text as written (`raw`) and its value without the quoting.
export function records(text: string, d: string, from = 0, limit = Infinity, file = englishT('engines:shared.theFile')) {
  const recs = []; let i = from
  while (i < text.length && recs.length < limit) {
    const start = i; const cells = []
    let cellStart = i; let value = ''; let atStart = true; let quoted = false; let eol = ''
    for (;;) {
      if (i >= text.length) {
        if (quoted) throw new SourceError('contract', { key: 'engines:csv.unclosedQuote', params: { file, row: recs.length + 1 } }, { row: recs.length + 1 })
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
const cellCount = (line: string, d: string) => { try { return records(line, d, 0, 1)[0]?.cells.length ?? 1 } catch { return 0 } }
// The delimiter that splits the header into the most fields; a comma when none does better.
export function detectDelimiter(headerLine: string) {
  let best = ','; let most = 1
  for (const d of [',', ';', '\t', '|']) { const n = cellCount(headerLine, d); if (n > most) { best = d; most = n } }
  return best
}
// A line with nothing on it but delimiters and spaces, such as the ",,," Excel writes for an empty
// row it has formatted: it isn't a record. It's kept as it is, and adds go before trailing ones.
export const blank = (rec: { text: string }, d: string) => rec.text.split(d).join('').trim() === ''
export const colLetter = (n: number) => { let s = ''; for (n++; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s }

// A cell as the file writes it: quoted only when it has to be.
export function quoteCell(value: string, delimiter: string, quoted = false) {
  return Papa.unparse([[value]], { delimiter, quotes: (quoted && value !== '') || /^[ \t]|[ \t]$/.test(value) })
}
// Text a spreadsheet would run as a formula gets a leading ', and loses it again on read. A
// leading ' before one of those characters gets one more, so the round trip is always exact.
const FORMULA_START = /^'*[=+\-@\t\r]/
export const escapeFormula = (s: string) => (FORMULA_START.test(s) ? `'${s}` : s)
export const unescapeFormula = (s: string) => (/^'+[=+\-@\t\r]/.test(s) ? s.slice(1) : s)
