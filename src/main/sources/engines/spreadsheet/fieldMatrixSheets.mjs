// The spreadsheets the field matrix (../fieldMatrix.mjs) runs over. The independent reader is SheetJS;
// the expected cells are written out by hand. All data is made up.
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { CHOICES, START, refused } from '../fieldMatrix.mjs'
import { spreadsheetConnector } from './spreadsheetConnector'

const DAY = 86400000
export const START_ADDRESS = 'ann@example.com'
// A cell as SheetJS gives it: its kind (n, s, b) and its value.
const cell = since => (type, value) => type === 'date' ? ['n', (Date.parse(value) - Date.parse(since)) / DAY]
  : type === 'list' ? ['s', value.join(', ')] : [typeof value === 'number' ? 'n' : typeof value === 'boolean' ? 'b' : 's', value]

// SheetJS gives a link's address as bytes.
const link = c => c.l && Buffer.from(c.l.Target, 'latin1').toString('utf8')

const outcomes = {
  text: {
    // SheetJS shows every CRLF as a line feed; the file holds both (xmlText.test.ts).
    CRLF: { disk: ['s', 'one\ntwo'] },
    'longer than a cell holds': refused('invalid-value'), 'control character': refused('invalid-value'), 'zero character': refused('invalid-value'), 'half a character': refused('invalid-value'),
    'a number': { disk: ['n', 5], read: '5', back: ['s', '5'] }, 'a no': { disk: ['b', false], read: 'false', back: ['s', 'false'] }, 'a list': refused('invalid-value'),
  },
  number: { 'minus zero': { disk: ['n', 0], read: 0 }, 'not a number': refused('invalid-value'), infinite: refused('invalid-value'), text: refused('contract'), 'a yes': refused('contract'), 'a list': refused('invalid-value') },
  date: {
    'before it': refused('invalid-value'), 'two-digit year': refused('invalid-value'), 'no such day': refused('invalid-value'), 'no such month': refused('invalid-value'), 'date and time': refused('invalid-value'), 'local date and time': refused('invalid-value'),
    unpadded: refused('invalid-value'), 'another format': refused('invalid-value'), 'not a date': refused('invalid-value'), 'a number': refused('invalid-value'), 'a yes': refused('invalid-value'), 'a list': refused('invalid-value'),
  },
  choice: { 'another case': { disk: ['s', 'Red'], read: 'Red' }, 'not allowed': refused('contract'), 'a number': refused('contract'), 'a yes': refused('contract'), 'a list': refused('invalid-value') },
  list: {
    'item with the separator': refused('invalid-value'), 'item with a comma': refused('invalid-value'), 'empty item': refused('invalid-value'), 'padded item': refused('invalid-value'),
    numbers: { disk: ['s', '1, 2.5, -3'], read: ['1', '2.5', '-3'] }, 'yes and no': refused('invalid-value'), 'nothing in it': refused('invalid-value'), 'list in it': refused('invalid-value'), 'not a list': refused('invalid-value'), 'not finite': refused('invalid-value'),
  },
  yesno: { word: refused('contract'), 'other word': refused('contract'), 'true as text': refused('contract'), one: refused('contract'), zero: refused('contract'), 'a list': refused('invalid-value') },
}

export function sheetEngine({ name, types, since = '1899-12-30', build = () => {}, contract = {}, changes = {}, field = {}, values, start, shared, required, emptyRefused, linked, disk = cell(since) }) {
  const path = dir => join(dir, 'book.xlsx')
  const book = dir => XLSX.read(readFileSync(path(dir)), { cellStyles: true })
  return {
    name, types, values, start, shared, required, emptyRefused, disk,
    empty: value => value === '' || (Array.isArray(value) && !value.length),
    outcomes: Object.fromEntries(Object.entries(outcomes).map(([type, own]) => [type, { ...(shared !== false && own), ...changes[type] }])),
    async make(dir, type) {
      const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('List')
      wb.properties.date1904 = since !== '1899-12-30'
      ws.addRow(['ID', 'Kept', 'Value', 'Left'])
      for (const id of ['a', 'b', 'c']) ws.addRow([id, 'Kept ' + id, null, { formula: `LEN(B${ws.rowCount + 1})`, result: 6 }])
      const [kind, value] = disk(type, start?.[type] ?? START[type])
      for (const r of required ? [2, 3, 4] : [3]) ws.getCell('C' + r).value = kind === 'n' && type === 'date' ? new Date(Date.parse(start?.[type] ?? START[type])) : value
      for (let r = 2; r < 5; r++) ws.getCell('C' + r).numFmt = type === 'date' ? 'yyyy-mm-dd' : 'General'
      ws.getCell('B2').font = { bold: true }
      const notes = wb.addWorksheet('Notes')
      notes.addRow(['Made up', 1, true, '007'])
      build(ws, wb)
      await wb.xlsx.writeFile(path(dir))
    },
    open: (dir, type) => spreadsheetConnector(path(dir), { sheet: 'List', identifier: 'id', ...contract, fields: { id: { column: 'ID', type: 'text', required: true }, kept: { column: 'Kept', type: 'text' }, value: { column: 'Value', type, ...(type === 'choice' && { allowed: CHOICES }), ...field[type] } } }),
    rows: dir => {
      const ws = book(dir).Sheets.List, out = []
      for (let r = 2; r < 40; r++) {
        const id = ws['A' + r]?.v; if (id === undefined) continue
        const c = ws['C' + r]
        out.push({ id, kept: ws['B' + r]?.v, value: c && c.t !== 'z' && c.v !== '' ? [c.t, c.v, ...(linked ? [link(c)] : [])] : linked && c?.l ? ['link', link(c)] : null })
      }
      return out
    },
    // The other sheet and the headings, the formula beside each row, and how many columns there are.
    rest: dir => {
      const { Sheets: { List, Notes }, SheetNames } = book(dir)
      const shown = ws => Object.fromEntries(Object.entries(ws).filter(([k]) => /^[A-Z]+\d+$/.test(k)).map(([k, c]) => [k, [c.t, c.v, c.f, c.z]]))
      const rows = []
      for (let r = 2; r < 40; r++) if (List['A' + r]) rows.push(List['D' + r]?.f === `LEN(B${r})`)
      return { SheetNames, notes: shown(Notes), head: ['A1', 'B1', 'C1', 'D1', 'E1'].map(k => List[k]?.v), carried: rows.every(Boolean) }
    },
  }
}
