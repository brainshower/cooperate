// Sheets of one workbook that look alike: the same column headings, in the same order
// (REQ-007.8 at setup, REQ-031.9 for a sheet added later), and which of them is the latest by
// the date in its name.

/** Groups of two or more sheets whose header rows hold the same headings in the same order, in
 *  workbook order. A sheet with no headings looks like nothing. */
export function lookAlikeGroups(headings: Record<string, string[]>): string[][] {
  const groups = new Map<string, string[]>()
  for (const [sheet, row] of Object.entries(headings)) {
    if (!row.length) continue
    const key = JSON.stringify(row)
    groups.set(key, [...groups.get(key) ?? [], sheet])
  }
  return [...groups.values()].filter(group => group.length > 1)
}

export interface SheetNameDate { year: number; month?: number; day?: number }

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
}
const MONTH = `(${Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|')})\\.?`
const YEAR = '((?:19|20)\\d\\d)'
const SEP = '[-_./]'
const FORMS: Array<[RegExp, (m: RegExpMatchArray) => SheetNameDate]> = [
  // 2026-11-15, 2026-11, 2026_11, 2026.11
  [new RegExp(`(?<!\\d)${YEAR}${SEP}(\\d{1,2})(?:${SEP}(\\d{1,2}))?(?!\\d)`), m => ({ year: +m[1]!, month: +m[2]!, ...(m[3] && { day: +m[3] }) })],
  // 11/2026, 11-2026
  [new RegExp(`(?<!\\d)(\\d{1,2})${SEP}${YEAR}(?!\\d)`), m => ({ year: +m[2]!, month: +m[1]! })],
  // Nov 2026, November 2026, Nov. 2026, Nov-2026
  [new RegExp(`(?<![a-z])${MONTH}[\\s\\-_']*${YEAR}(?!\\d)`), m => ({ year: +m[2]!, month: MONTHS[m[1]!]! })],
  // 2026 Nov, 2026-November
  [new RegExp(`(?<!\\d)${YEAR}[\\s\\-_]*${MONTH}(?![a-z])`), m => ({ year: +m[1]!, month: MONTHS[m[2]!]! })],
  // 2026
  [new RegExp(`(?<!\\d)${YEAR}(?!\\d)`), m => ({ year: +m[1]! })],
]

/** The date a sheet's name carries, such as *Contacts Nov 2026*, or null. Only a month of 1 – 12
 *  and a day of 1 – 31 count; a form that doesn't fit falls through to the next. */
export function sheetNameDate(name: string): SheetNameDate | null {
  const text = name.toLowerCase()
  for (const [form, read] of FORMS) {
    const match = text.match(form)
    if (!match) continue
    const date = read(match)
    if (date.month !== undefined && (date.month < 1 || date.month > 12)) continue
    if (date.day !== undefined && (date.day < 1 || date.day > 31)) continue
    return date
  }
  return null
}

/** 1 when a is later, -1 when earlier, 0 when the same, null when they can't be ordered: one
 *  names a month (or day) the other doesn't, in the same year. */
function compare(a: SheetNameDate, b: SheetNameDate): number | null {
  if (a.year !== b.year) return Math.sign(a.year - b.year)
  for (const part of ['month', 'day'] as const) {
    if ((a[part] === undefined) !== (b[part] === undefined)) return null
    if (a[part] !== undefined && a[part] !== b[part]) return Math.sign(a[part]! - b[part]!)
  }
  return 0
}

/** The sheet whose name carries the latest date, or null when no name has one, or when the
 *  latest is tied or can't be told. A name without a date is never the latest. */
export function latestSheet(sheets: string[]): string | null {
  const dated = sheets.flatMap(sheet => { const date = sheetNameDate(sheet); return date ? [{ sheet, date }] : [] })
  return dated.find(one => dated.every(other => other === one || compare(one.date, other.date) === 1))?.sheet ?? null
}
