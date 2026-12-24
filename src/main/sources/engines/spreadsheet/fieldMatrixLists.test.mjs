// T-U-166: the field matrix (../fieldMatrix.mjs) over the other kinds of list a workbook holds, and
// over the rules a field adds to its type.
import { CHOICES, fieldMatrix, refused } from '../fieldMatrix.mjs'
import { START_ADDRESS, sheetEngine } from './fieldMatrixSheets.mjs'

// An Excel table, in a workbook of the 1904 date system (days count from 1904-01-01).
fieldMatrix(sheetEngine({
  name: 'Excel table, 1904 dates', types: ['number', 'date', 'choice', 'yesno'], since: '1904-01-01', contract: { table: 'Things' },
  build(ws) {
    const rows = []
    for (let r = 2; r < 5; r++) rows.push([1, 2, 3].map(c => ws.getCell(r, c).value).concat({ formula: `LEN(B${r})`, result: 6 }))
    ws.addTable({ name: 'Things', ref: 'A1', headerRow: true, columns: ['ID', 'Kept', 'Value', 'Left'].map(name => ({ name })), rows })
  },
  changes: { date: { 'first safe Excel day': refused('invalid-value') } },
}))

// A list that ends at a blank row, with a note below it.
fieldMatrix(sheetEngine({ name: 'Spreadsheet to a blank row', types: ['date', 'list', 'yesno'], contract: { end: 'blank-row' }, build: ws => { ws.getCell('F30').value = 'A note below' } }))

// The choices come from a list on another sheet; a list field has a separator of its own.
fieldMatrix(sheetEngine({
  name: 'Spreadsheet with its choices on a sheet', types: ['choice', 'list'], disk: (type, value) => type === 'list' ? ['s', value.join(' / ')] : ['s', value],
  build: (_, wb) => CHOICES.forEach((choice, i) => { wb.getWorksheet('Notes').getCell(`F${i + 2}`).value = choice }),
  field: { choice: { allowed: undefined, allowedFrom: { sheet: 'Notes', range: 'F2:F20' } }, list: { separator: ' / ' } },
  changes: { list: { 'item with a comma': {}, 'item with the separator': {}, numbers: { disk: ['s', '1 / 2.5 / -3'], read: ['1', '2.5', '-3'] }, 'item with its separator': refused('invalid-value'), 'item ending in half of it': refused('invalid-value') } },
  values: { list: [['item with its separator', ['a / b']], ['item ending in half of it', ['a /', 'b']]] },
}))

// Rules a field adds to its type, each value at and past its edge.
const rules = { required: true, shared: false, emptyRefused: { date: 'invalid-value', list: 'invalid-value' } }
fieldMatrix(sheetEngine({
  name: 'Spreadsheet, required', ...rules,
  field: { number: { required: true, min: 0, max: 10, whole: true }, text: { required: true, format: 'email' }, date: { required: true }, choice: { required: true }, list: { required: true }, yesno: { required: true } },
  start: { text: START_ADDRESS },
  values: {
    number: [['lowest', 0], ['highest', 10], ['below', -1], ['above', 11], ['not whole', 1.5]], text: [['address', 'ben@example.com'], ['no address', 'ben']],
    date: [['day', '2026-03-04']], choice: [['choice', 'Grün']], list: [['item', ['x']]], yesno: [['no', false]],
  },
  changes: { number: { below: refused('contract'), above: refused('contract'), 'not whole': refused('contract') }, text: { 'no address': refused('contract') } },
}))

// A field whose cell holds a link built from its value: the link goes with the value, and an empty
// field has none.
fieldMatrix(sheetEngine({
  name: 'Spreadsheet with links', types: ['text'], shared: false, linked: true, disk: (_, value) => ['s', value, 'mailto:' + value],
  build: ws => { ws.getCell('C3').value = { text: START_ADDRESS, hyperlink: 'mailto:' + START_ADDRESS } }, field: { text: { link: 'mailto' } },
  start: { text: START_ADDRESS }, values: { text: [['address', 'ben@example.com'], ['empty', ''], ['non-Latin', 'jörg@例え.jp']] },
}))
