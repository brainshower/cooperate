// T-U-166: the field matrix (../fieldMatrix.mjs) over the CSV engine: a plain UTF-8 file, one as
// German Excel saves it, and one in Windows-1252. The independent reader is Papa Parse on the
// file's bytes; the expected cells are written out by hand.
import { readFileSync, writeFileSync } from 'node:fs'
import { Buffer } from 'node:buffer'
import { join } from 'node:path'
import Papa from 'papaparse'
import { CHOICES, START, fieldMatrix, refused } from '../fieldMatrix.mjs'
import { csvConnector } from './csvConnector'

// How a number and a date look in the plain file.
const digits = { 1e21: '1000000000000000000000', 1e-7: '0.0000001', 5e-324: '0.' + '0'.repeat(323) + '5', 1.7976931348623157e308: '17976931348623157' + '0'.repeat(292) }
const plainNumber = value => digits[value] ?? String(value)
const plain = (type, value) => type === 'number' ? plainNumber(value) : type === 'list' ? value.join(', ') : type === 'yesno' ? (value ? 'yes' : 'no') : value

const outcomes = {
  text: {
    formula: { disk: "'=SUM(A1)" }, plus: { disk: "'+49 30 1" }, minus: { disk: "'-5" }, at: { disk: "'@name" }, 'apostrophe formula': { disk: "''=x" }, dash: { disk: "'- item" }, fence: { disk: "'---" },
    'half a character': refused('invalid-value'), 'zero character': refused('invalid-value'),
    'a number': { disk: '5', read: '5' }, 'a no': { disk: 'false', read: 'false' }, 'a list': refused('invalid-value'),
  },
  number: {
    'minus zero': { disk: '0', read: 0 }, 'not a number': refused('invalid-value'), infinite: refused('invalid-value'), text: refused('contract'), 'a yes': refused('contract'), 'a list': refused('invalid-value'),
  },
  date: {
    'no such day': refused('invalid-value'), 'no such month': refused('invalid-value'), unpadded: refused('contract'), 'another format': refused('contract'), 'date and time': refused('contract'), 'local date and time': refused('contract'), 'not a date': refused('contract'),
    'a number': refused('contract'), 'a yes': refused('contract'), 'a list': refused('invalid-value'),
  },
  choice: { 'another case': { disk: 'Red', read: 'Red' }, 'not allowed': refused('contract'), 'a number': refused('contract'), 'a yes': refused('contract'), 'a list': refused('invalid-value') },
  list: {
    formula: { disk: "'=x, -y" },
    'item with the separator': refused('invalid-value'), 'item with a comma': refused('invalid-value'), 'empty item': refused('invalid-value'), 'padded item': refused('invalid-value'),
    numbers: { disk: '1, 2.5, -3', read: ['1', '2.5', '-3'] }, 'yes and no': refused('invalid-value'), 'nothing in it': refused('invalid-value'), 'list in it': refused('invalid-value'), 'not a list': { disk: 'a', read: ['a'] }, 'not finite': refused('invalid-value'),
  },
  yesno: { word: { disk: 'yes', read: true }, 'other word': refused('contract'), 'true as text': refused('contract'), one: refused('contract'), zero: refused('contract'), 'a list': refused('invalid-value') },
}

function engine({ name, types, contract = {}, field = {}, disk = plain, delimiter = ',', eol = '\n', bom = '', encoding = 'utf8', changes = {}, values }) {
  const path = dir => join(dir, 'list.csv')
  const decode = dir => readFileSync(path(dir)).toString(encoding)
  const text = dir => { const all = decode(dir); if (!all.startsWith(bom)) throw new Error('the byte-order mark went'); return all.slice(bom.length) }
  return {
    name, types, values, disk, cleared: '',
    empty: value => value === '' || (Array.isArray(value) && !value.length),
    outcomes: Object.fromEntries(Object.entries(outcomes).map(([type, own]) => [type, { ...own, ...changes[type] }])),
    make(dir, type) {
      const start = disk(type, START[type]), cell = start.includes(delimiter) ? `"${start}"` : start
      const lines = [['ID', 'Kept', 'Value', 'Other'], ['a', 'Kept a', '', '"x ""y"""'], ['b', 'Kept b', cell, 'z'], ['c', 'Kept c', '', ' w ']]
      writeFileSync(path(dir), Buffer.from(bom + lines.map(l => l.join(delimiter) + eol).join(''), encoding))
    },
    open: (dir, type) => csvConnector(path(dir), { format: 'csv', identifier: 'id', ...contract, fields: { id: { column: 'ID', type: 'text', required: true }, kept: { column: 'Kept', type: 'text' }, value: { column: 'Value', type, ...(type === 'choice' && { allowed: CHOICES }), ...field[type] } } }),
    rows: dir => Papa.parse(text(dir), { delimiter, skipEmptyLines: false }).data.slice(1).filter(r => r.length > 1).map(([id, kept, value]) => ({ id, kept, value })),
    // The header and the rows nothing changes, as the bytes have them, and the end of the file.
    rest: dir => { const all = text(dir); return { head: all.slice(0, all.indexOf(eol) + eol.length), kept: ['a', 'c'].map(id => new RegExp(`(?:^|${eol})(${id}\\${delimiter}Kept ${id}[^\\r\\n]*${eol})`).exec(all)?.[1]), end: all.endsWith(eol) && !all.endsWith(eol + eol) } },
  }
}

fieldMatrix(engine({ name: 'CSV' }))

const german = (type, value) => type === 'number' ? plainNumber(value).replace('.', ',') : type === 'date' ? value.split('-').reverse().join('.') : type === 'list' ? value.join(', ') : type === 'yesno' ? (value ? 'ja' : 'nein') : value
fieldMatrix(engine({
  name: 'CSV from German Excel', delimiter: ';', eol: '\r\n', bom: '﻿', disk: german,
  contract: { delimiter: ';', decimal: ',', dateFormat: 'DD.MM.YYYY' }, field: { yesno: { values: ['ja', 'nein'] } },
  changes: {
    // With its byte-order mark the file is UTF-8 for sure, whatever it holds.
    text: { 'zero character': {} },
    date: { 'another format': { disk: '02.01.2026', read: '2026-01-02' } },
    yesno: { word: refused('contract') },
  },
}))

// Yes and no words for the whole file, with no words on the field.
fieldMatrix(engine({
  name: "CSV with the contract's own yes and no", types: ['yesno'], contract: { yesno: ['ja', 'nein'] }, disk: german,
  changes: { yesno: { word: refused('contract') } },
}))

// Windows-1252 has no Greek, Hebrew, Japanese or emoji, and no line separator; it has é and NBSP.
fieldMatrix(engine({
  name: 'CSV in Windows-1252', types: ['text', 'list', 'choice'], encoding: 'latin1', contract: { encoding: 'windows-1252' },
  values: { text: [['accents', 'Crème brûlée, señor']] },
  changes: {
    text: { 'non-Latin': refused('invalid-value'), emoji: refused('invalid-value'), combining: refused('invalid-value'), 'line separator': refused('invalid-value'), 'next line': refused('invalid-value'), 'zero character': {}, 'byte-order mark inside': refused('invalid-value') },
    list: { 'non-Latin': refused('invalid-value') },
    choice: { 'choice 日本': refused('invalid-value') },
  },
}))
