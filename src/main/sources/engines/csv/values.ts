import { SourceError } from '../../fileSafety'

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/
export const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})(T|$)/
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// ---- Numbers and dates ------------------------------------------------------------------------
// Numbers in the file's decimal mark, in any valid form (1e-7, 1E21, -0, .5). Thousands separators
// only count where they group digits in threes, so "4.80" in a decimal-comma file is a problem.
export function numberReader(decimal: string) {
  const g = escapeRe(decimal === ',' ? '.' : ','); const d = escapeRe(decimal)
  const grouped = new RegExp(`^[+-]?\\d{1,3}(${g}\\d{3})+(${d}\\d+)?$`)
  const plain = new RegExp(`^[+-]?(\\d+(${d}\\d*)?|${d}\\d+)([eE][+-]?\\d+)?$`)
  return (text: string) => {
    let s = String(text).trim()
    if (grouped.test(s)) s = s.split(decimal === ',' ? '.' : ',').join('')
    if (!plain.test(s)) return NaN
    return Number(decimal === ',' ? s.replace(',', '.') : s)
  }
}
// A number's shortest form, written out without an exponent: 1e21 as 1000000000000000000000.
export function plainNumber(v: number) {
  const s = String(v); const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s)
  if (!m) return s
  const [, sign, int, frac = '', e] = m; const digits = int + frac; const exp = Number(e)
  if (exp < 0) return `${sign}0.${'0'.repeat(-exp - 1)}${digits}`
  // Number.toString uses positive exponents only at 1e21 or above. The
  // significand of an IEEE-754 double has at most 17 decimal digits.
  return sign + digits + '0'.repeat(exp - frac.length)
}
export const round = (v: number, n: number) => Number(`${plainNumber(Math.round(Number(`${plainNumber(v)}e${n}`)))}e-${n}`)
export const fixed = (v: number, n: number) => (Math.abs(v) < 1e21 ? v.toFixed(n) : plainNumber(v) + (n ? `.${'0'.repeat(n)}` : ''))

export function validDay(y: number, m: number, d: number) {
  const dt = new Date(0)
  dt.setUTCFullYear(y, m - 1, d)
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}
// Dates in the file's format (DD, D, MM, M, YYYY; left out, YYYY-MM-DD), read as and written from "YYYY-MM-DD".
export function dateCodec(format?: string) {
  const tokens = (format || 'YYYY-MM-DD').match(/YYYY|DD|D|MM|M|[^YDM]+|./g)!
  const order: string[] = []
  const re = new RegExp('^' + tokens.map(t => {
    if (t === 'YYYY') { order.push('y'); return '(\\d{4})' }
    if (t === 'DD' || t === 'MM') { order.push(t[0].toLowerCase()); return '(\\d{2})' }
    if (t === 'D' || t === 'M') { order.push(t.toLowerCase()); return '(\\d{1,2})' }
    return escapeRe(t)
  }).join('') + '$')
  if (!['y', 'm', 'd'].every(k => order.filter(o => o === k).length === 1)) throw new SourceError('contract', { key: 'engines:csv.dateFormat', params: { format: format! } })
  const pad = (n: number, w: number) => String(n).padStart(w, '0')
  return {
    read(s: string) {
      const m = re.exec(s); if (!m) return undefined
      const p: Record<string, number> = {}; order.forEach((k, i) => { p[k] = Number(m[i + 1]) })
      if (!validDay(p.y, p.m, p.d)) return undefined
      return `${pad(p.y, 4)}-${pad(p.m, 2)}-${pad(p.d, 2)}`
    },
    write(v: string) {
      const m = ISO.exec(String(v)); if (!m) return String(v)
      const [y, mo, d] = m.slice(1).map(Number)
      const values: Record<string, string> = { YYYY: pad(y, 4), DD: pad(d, 2), D: String(d), MM: pad(mo, 2), M: String(mo) }
      return tokens.map(t => values[t] ?? t).join('')
    },
  }
}

