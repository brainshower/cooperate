import { describe, expect, it } from 'vitest'
import { dateSystem, formatNumber, isDateFormat, isRealDate } from './numberFormat'

const excel = dateSystem(false)
const mac = dateSystem(true)

describe('workbook calendars', () => {
  it('recognises valid Gregorian dates and refuses impossible or partially specified days', () => {
    for (const value of ['0001-01-01', '2000-02-29', '2024-02-29', '9999-12-31']) expect(isRealDate(value)).toBe(true)
    for (const value of ['1900-02-29', '2025-02-29', '2026-00-00', '2026-04-31', '2026-01-02Z', '26-01-01', '2/3/2000', '2026-1-02', '', 12, null]) expect(isRealDate(value)).toBe(false)
  })
  it('uses the actual boundaries of both date systems and skips the fictitious leap day', () => {
    expect([excel.is1904, excel.earliest, mac.is1904, mac.earliest]).toEqual([false, '1900-03-01', true, '1904-01-01'])
    expect([-1, 0, 1, 59, 60, 61, 61.999, NaN, Infinity].map(excel.fromSerial)).toEqual([null, null, '1900-01-01', '1900-02-28', null, '1900-03-01', '1900-03-01', null, null])
    expect([-1, 0, 1, 59, 60].map(mac.fromSerial)).toEqual([null, '1904-01-01', '1904-01-02', '1904-02-29', '1904-03-01'])
    expect(excel.toSerial('1900-03-01')).toBe(61)
    expect(mac.toSerial('1904-01-01')).toBe(0)
    expect(excel.parts(60)).toBe(null)
    expect(excel.parts(61 + 45296 / 86400)).toEqual({y: 1900, mo: 3, d: 1, wd: 4, H: 12, M: 34, S: 56})
  })
})

describe('displayed workbook headers', () => {
  it.each([
    [12345678901, 'General', '12345678901'], [123456789011, 'gEnErAl', '123456789000'],
    [1.123456789012, '', '1.123456789'], [1234.05, '#,##0.00#', '1,234.05'],
    [1.23, '00000.00', '00001.23'], [-12.345, '0.0', '-12.3'], [-12, '0.0;[Red](0.00)', '(12.00)'],
    [0.23, '#.##', '.23'], [0.1, '0.000##', '0.100'], [0.0015, '0.0%%', '15.0%%'],
    [125.5, '[$€-407]#,##0.00', '€125.50'], [12, '"a;b"0\\!', 'a;b12!'],
    [9, '"Total"\\!%_-*x', 'Total!%'], [1, '0_)*x', '1'], [60, 'dddd', '60'],
  ] as const)('shows %s with %s', (value, format, shown) => {
    expect(formatNumber(value, format, excel)).toBe(shown)
  })
  it('interprets months and minutes from their neighbours and respects literals', () => {
    const morning = 61 + (9 * 3600 + 4 * 60 + 6) / 86400
    const afternoon = morning + 0.5
    expect(formatNumber(morning, 'yyyy yy mmmmm mmmm mmm mm m dddd ddd dd d', excel)).toBe('1900 00 M March Mar 03 3 Thursday Thu 01 1')
    expect(formatNumber(morning, 'hh:mm:ss h:m:s AM/PM A/P', excel)).toBe('09:04:06 9:4:6 AM A')
    expect(formatNumber(afternoon, 'hh:mm:ss h:m:s AM/PM A/P', excel)).toBe('09:04:06 9:4:6 PM P')
    expect(formatNumber(afternoon, 'h:m:s', excel)).toBe('21:4:6')
    expect(formatNumber(morning, 'mm:ss" on "mmmm\\!0%', excel)).toBe('04:06 on March!0%')
  })
})

it('refuses non-text cell values without coercing them to strings',()=>{
  expect(isRealDate(Symbol('date'))).toBe(false)
  expect(isRealDate({toString(){throw Error('not a cell date')}})).toBe(false)
})

it('honours positive and negative sections, multi-character currency and optional decimal digits',()=>{
  const cases: Array<[number,string,string]> = [
    [12,'xGeneral','xGeneral'], [12,'GeneralX','GeneralX'],
    [0,'0;"negative"0','0'], [1,'0;"negative"0','1'],
    [-2,'"pos"0;"loss;"0" end"', 'loss;2 end'],
    [12,'[$USD]0','USD12'], [12,'[$USD-409]0','USD12'],
    [12,'##','12'], [0,'0','0'], [0,'#.##',''], [2,'0.##','2'], [2,'0.0#','2.0'], [2,'0.','2'],
    [1234567890,'#,##0','1,234,567,890'], [2,'00" kg"0','002 kg'],
    [2,'0" with "0" cells"','02 with  cells'],
  ]
  for(const [value,format,shown] of cases) expect(formatNumber(value,format,excel),format).toBe(shown)
})

it('places literal, padding and skipped tokens correctly while using adjacent hour/second date tokens',()=>{
  const afternoon=61.5+4/1440
  expect(formatNumber(afternoon,'h mm AM/PM a/p',excel)).toBe('12 04 PM P')
  expect(formatNumber(afternoon,'mmmm mmmmm',excel)).toBe('March M')
  expect(formatNumber(afternoon,'mm',excel)).toBe('03')
  expect(formatNumber(afternoon,'m:s',excel)).toBe('4:0')
  expect(formatNumber(afternoon,'h_-mm*x',excel)).toBe('1204')
  expect(formatNumber(afternoon,'h" AM" m',excel)).toBe('12 AM 4')
  expect(formatNumber(afternoon,'h m d',excel)).toBe('12 4 1')
})

it('retains every place in fixed-point labels too large for toFixed and rounds time from the fractional day',()=>{
  expect(formatNumber(1.005,'0.00',excel)).toBe('1.01')
  expect(formatNumber(1e21,'#,##0.00',excel)).toBe('1,000,000,000,000,000,000,000.00')
  expect(formatNumber(-1e21,'0.0##',excel)).toBe('-1000000000000000000000.0')
  expect(formatNumber(2958464.0000405093,'hh:mm:ss',excel)).toBe('00:00:04')
})

it('renders each Excel month and weekday label, including distinct narrow month initials',()=>{
  const months=['January','February','March','April','May','June','July','August','September','October','November','December']
  for(const [i,month] of months.entries()){
    const day=excel.toSerial('2026-'+String(i+1).padStart(2,'0')+'-01')
    expect(formatNumber(day,'mmmm mmm mmmmm',excel)).toBe(month+' '+month.slice(0,3)+' '+month[0])
  }
  const sunday=excel.toSerial('2026-11-01')
  for(const [i,weekday] of ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'].entries()) {
    expect(formatNumber(sunday+i,'dddd ddd',excel)).toBe(weekday+' '+weekday.slice(0,3))
  }
})

it('uses the negative section after quote-protected separators and preserves mandatory trailing digits',()=>{
  expect(formatNumber(-4,'0;00" debit"0',excel)).toBe('004 debit')
  expect(formatNumber(-4,'"overdue"',excel)).toBe('overdue')
  expect(formatNumber(2.1,'0.#0',excel)).toBe('2.10')
  expect(formatNumber(1234,'#,"x"##0',excel)).toBe('1,234x')
})

// xlsx-populate gives a cell's format as its code, the built-in ids mapped to Excel's codes.
const BUILT_IN_DATES: Record<number, string> = { 14: 'mm-dd-yy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'm/d/yy h:mm', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mmss.0' }
const BUILT_IN_OTHERS: Record<number, string> = { 0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??', 37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)', 48: '##0.0E+0', 49: '@' }
describe('T-U-163 which number formats show a date, without SheetJS (REQ-017 c3)', () => {
  it.each(Object.entries(BUILT_IN_DATES))('built-in format %s (%s) is a date or time', (_id, code) => expect(isDateFormat(code)).toBe(true))
  it.each(Object.entries(BUILT_IN_OTHERS))('built-in format %s (%s) is not', (_id, code) => expect(isDateFormat(code)).toBe(false))
  it.each(['yyyy-mm-dd', 'd/m/yy h:mm', 'dd.mm.yyyy', '[$-409]d-mmm-yyyy', '[h]:mm', '[mm]:ss', '[hh]', '[mm]', '[ss]', 'h AM/PM', 'h:mm a/p', 'dddd', '"Due "yyyy-mm-dd', '[Red]yyyy-mm-dd', 'e', 'B2yyyy', 'bbbb'])('custom code %s is a date or time', code => expect(isDateFormat(code)).toBe(true))
  it.each(['', '0 "days"', '"Total" 0', '0.00\\d', '\\h0', '_d0', '*m0', '[Red]0.00', '[Blue]General', '[$€-407]#,##0.00', '[>=100]0;0', '[DBNum1]0', '0;-0;;@', '#,##0_);[Red](#,##0)', '0.0E+0', 'a0E+/p', '"yyyy"0', '0 "days'])('custom code %s is not', code => expect(isDateFormat(code)).toBe(false))
})
