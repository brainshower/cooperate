const DAY = 86400000
export const isRealDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v
export function dateSystem(is1904: boolean) {
  const base = is1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)
  const dayOf = (d: number) => {
    if (is1904) return d >= 0 ? new Date(base + d * DAY) : null
    if (d >= 61) return new Date(base + d * DAY)
    if (d >= 1 && d <= 59) return new Date(base + (d + 1) * DAY)
    return null
  }
  const whole = (n: number) => Math.floor(Math.round(n * DAY) / DAY)
  return {
    is1904,
    earliest: is1904 ? '1904-01-01' : '1900-03-01',
    toSerial: (iso: string) => (Date.parse(`${iso}T00:00:00Z`) - base) / DAY,
    // A day number to YYYY-MM-DD, ignoring any time of day; null for a number that's no day.
    fromSerial: (n: number) => { if (!Number.isFinite(n)) return null; const d = dayOf(whole(n)); return d ? d.toISOString().slice(0, 10) : null },
    // The date and time a number shows, for headers.
    parts: (n: number) => {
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
const general = (n: number) => Number.isInteger(n) && Math.abs(n) < 1e11 ? String(n) : String(Number(n.toPrecision(10)))
export function formatNumber(n: number, code: string, sys: ReturnType<typeof dateSystem>) {
  if (!code || /^general$/i.test(code)) return general(n)
  const sections = code.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/)
  let section = sections[0]; let sign = n < 0 ? '-' : ''
  if (n < 0 && sections.length > 1) { section = sections[1]; sign = '' }
  section = section.replace(/\[\$([^\]-]*)(?:-[^\]]*)?\]|\[[^\]]*\]/g, (m, cur) => cur ? `"${cur}"` : '')
  const tokens = [...section.matchAll(/"([^"]*)"|\\(.)|_.|\*.|(yyyy|yy|mmmmm|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|am\/pm|a\/p)|([0#?.,]+)|(%)|(.)/gi)]
  const isDate = tokens.some(t => t[3])
  if (isDate) {
    const p = sys.parts(n); if (!p) return general(n)
    const pad = (v: number) => String(v).padStart(2, '0')
    const ampm = tokens.some(t => /^a/i.test(t[3] ?? ''))
    const hour = ampm ? ((p.H + 11) % 12) + 1 : p.H
    let out = ''
    tokens.forEach((t, i) => {
      if (t[1] !== undefined) { out += t[1]; return }
      if (t[2] !== undefined) { out += t[2]; return }
      const k = t[3]?.toLowerCase()
      if (!k) { if (t[4]) out += t[4]; else if (t[5]) out += '%'; else if (t[6]) out += t[6]; return }
      const near = (dir: number) => { for (let j = i + dir; j >= 0 && j < tokens.length; j += dir) { const x = tokens[j][3]?.toLowerCase(); if (x) return x } return '' }
      const minute = (k === 'm' || k === 'mm') && (/^h/.test(near(-1)) || /^s/.test(near(1)))
      const formats: Record<string, string> = {
        yyyy: String(p.y), yy: pad(p.y % 100), mmmmm: MONTHS[p.mo - 1][0], mmmm: MONTHS[p.mo - 1], mmm: MONTHS[p.mo - 1].slice(0, 3),
        mm: minute ? pad(p.M) : pad(p.mo), m: minute ? String(p.M) : String(p.mo), dddd: DAYS[p.wd], ddd: DAYS[p.wd].slice(0, 3), dd: pad(p.d), d: String(p.d),
        hh: pad(hour), h: String(hour), ss: pad(p.S), s: String(p.S), 'am/pm': p.H < 12 ? 'AM' : 'PM', 'a/p': p.H < 12 ? 'A' : 'P',
      }
      out += formats[k]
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
  const magnitude = Math.abs(n) * 100 ** percent
  // Does not switch to scientific notation at 1e21, and rounds decimal half ties
  // to the displayed digit the same way as Excel (for example, 1.005 to 1.01).
  const fixed = magnitude.toLocaleString('en-US', {
    useGrouping: false, minimumFractionDigits: decimals, maximumFractionDigits: decimals,
  })
  let [i, f = ''] = fixed.split('.')
  for (let k = 0; k < optional && f.endsWith('0'); k++) f = f.slice(0, -1)
  if (minInt === 0 && i === '0') i = ''
  i = i.padStart(minInt, '0')
  if (grouped) i = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const number = f ? `${i}.${f}` : i
  let out = ''; let placed = false
  for (const t of tokens) {
    if (t[4]) { if (!placed) { out += number; placed = true } continue }
    out += t[1] ?? t[2] ?? t[6] ?? (t[5] ? '%' : '')
  }
  return sign + out
}

// ---- Whether a number format shows a date or time -------------------------------------------
// Quoted text, escaped and padding characters, and bracketed colours, conditions and locales
// can't make a date; elapsed time ([h], [mm], [ss]) does. "General" and an exponent's E don't
// count. Any date or time code left (d, m, y, h, s, e, g, b, AM/PM, A/P) makes a date.
export function isDateFormat(code: string): boolean {
  const plain = code
    .replace(/"[^"]*"?|\\.|[_*]./g, '')
    .replace(/\[(?:h+|m+|s+)\]/gi, 'h')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/general/gi, '')
    .replace(/[0#?.,]e[+-]/gi, '0')
  return /[dmyhsegb]|a\/p|am\/pm/i.test(plain)
}
