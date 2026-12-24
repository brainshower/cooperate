// What each CSV write does to a file as spreadsheet apps and editors leave them (Test Plan
// T-U-044): the whole file is compared before and after, line by line with each line's ending,
// and the expected change is written out by hand. A change to any other line, a line ending, the
// byte-order mark or the final newline fails the test. All data is made up.
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Buffer } from 'node:buffer'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { csvConnector } from './csvConnector'
import { fileDiff } from '../../../../test/fileDiff'

let work
beforeEach(() => { work = mkdtempSync(join(tmpdir(), 'csv-write-diffs-')) })
afterEach(() => rmSync(work, { recursive: true, force: true }))
const file = (bytes, name = 'list.csv') => { const p = join(work, name); writeFileSync(p, bytes); return p }
async function written(bytes, contract, plan, name) {
  const p = file(bytes, name), engine = csvConnector(p, contract)
  engine.read()
  await engine.write(plan)
  return readFileSync(p)
}

// ---- Excel, "CSV UTF-8" in a German locale: byte-order mark, CRLF, semicolons, decimal commas --
const excel = '﻿Nr;Datum;Beschreibung;Betrag;Kategorie;Beleg\r\n' +
  '101;03.11.2026;Bäckerei Krume;4,80;Essen;nein\r\n' +
  '102;05.11.2026;"Bahn; Monatskarte";89,00;Reise;ja\r\n' +
  '103;12.11.2026;Bürobedarf Klammer;23,45;Büro;ja\r\n'
const expenses = {
  format: 'csv', delimiter: ';', decimal: ',', dateFormat: 'DD.MM.YYYY', headerRow: 1, identifier: 'nr',
  fields: {
    nr: { column: 'Nr', type: 'number', whole: true, required: true },
    date: { column: 'Datum', type: 'date', required: true },
    description: { column: 'Beschreibung', type: 'text', required: true },
    amount: { column: 'Betrag', type: 'number', min: 0, decimals: 2, required: true },
    category: { column: 'Kategorie', type: 'choice', allowed: ['Büro', 'Essen', 'Reise'], required: true },
    receipt: { column: 'Beleg', type: 'yesno', values: ['ja', 'nein'], required: true },
  },
}

it('T-U-044 Excel: a set rewrites only its record, in the file\'s own number, date and yes/no words', async () => {
  const after = await written(excel, expenses, [{ op: 'set', id: 102, fields: { amount: 1234.5, date: '2026-12-01', receipt: false } }])
  expect(fileDiff(excel, after)).toEqual([{ line: 3,
    removed: ['102;05.11.2026;"Bahn; Monatskarte";89,00;Reise;ja\r\n'],
    added: ['102;01.12.2026;"Bahn; Monatskarte";1234,50;Reise;nein\r\n'] }])
})

it('T-U-044 Excel: an add appends one record with a CRLF, quoting only what needs it', async () => {
  const after = await written(excel, expenses, [{ op: 'add', fields: { nr: 104, date: '2026-11-24', description: 'Taxi; Flughafen', amount: 38.5, category: 'Reise', receipt: true } }])
  expect(fileDiff(excel, after)).toEqual([{ line: 5, removed: [], added: ['104;24.11.2026;"Taxi; Flughafen";38,50;Reise;ja\r\n'] }])
})

it('T-U-044 Excel: a remove takes out its record, the first one, and the byte-order mark stays', async () => {
  const after = await written(excel, expenses, [{ op: 'remove', id: 101 }])
  expect(fileDiff(excel, after)).toEqual([{ line: 2, removed: ['101;03.11.2026;Bäckerei Krume;4,80;Essen;nein\r\n'], added: [] }])
  expect([...after.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
})

it('T-U-044 Excel: nothing to change leaves the file byte for byte, and an undo puts it back byte for byte', async () => {
  const p = file(excel), engine = csvConnector(p, expenses), original = readFileSync(p)
  engine.read()
  await engine.write([])
  expect(readFileSync(p).equals(original)).toBe(true)
  const done = (await engine.prepare([{ op: 'set', id: 103, fields: { amount: 1 } }, { op: 'remove', id: 101 }, { op: 'add', fields: { nr: 104, date: '2026-11-24', description: 'Taxi', amount: 2, category: 'Reise', receipt: true } }])).commit()
  expect(fileDiff(original, readFileSync(p))).toEqual([
    { line: 2, removed: ['101;03.11.2026;Bäckerei Krume;4,80;Essen;nein\r\n'], added: [] },
    { line: 4, removed: ['103;12.11.2026;Bürobedarf Klammer;23,45;Büro;ja\r\n'], added: ['103;12.11.2026;Bürobedarf Klammer;1,00;Büro;ja\r\n', '104;24.11.2026;Taxi;2,00;Reise;ja\r\n'] },
  ])
  done.restore()
  expect(readFileSync(p).equals(original)).toBe(true)
  expect(readdirSync(work)).toEqual(['list.csv'])
})

// ---- LibreOffice Calc, with "Quote all text cells": LF, every text cell in quotes -------------
const calc = '"Code","Client","City","Since","Active"\n' +
  '"C-01","Ostrom & Daughters","Leeds","2021-04-01","yes"\n' +
  '"C-02","Vale, Hart and Co","York","2019-11-15","no"\n' +
  '"C-03","Pemberly ""North""","Hull","2023-01-09","yes"\n'
const clients = { format: 'csv', delimiter: ',', headerRow: 1, identifier: 'code', fields: {
  code: { column: 'Code', type: 'text', required: true }, client: { column: 'Client', type: 'text' }, city: { column: 'City', type: 'text' },
  since: { column: 'Since', type: 'date' }, active: { column: 'Active', type: 'yesno', values: ['yes', 'no'] } } }

it('T-U-044 LibreOffice: a changed cell stays quoted as the file quotes it, and the other cells keep their text', async () => {
  const after = await written(calc, clients, [{ op: 'set', id: 'C-02', fields: { city: 'Whitby' } }])
  expect(fileDiff(calc, after)).toEqual([{ line: 3,
    removed: ['"C-02","Vale, Hart and Co","York","2019-11-15","no"\n'],
    added: ['"C-02","Vale, Hart and Co","Whitby","2019-11-15","no"\n'] }])
})

it('T-U-044 LibreOffice: a new record is quoted like the records above it, its own quotes doubled', async () => {
  const after = await written(calc, clients, [{ op: 'add', fields: { code: 'C-04', client: 'Nine "Elms"', city: 'Ripon', since: '2026-11-27', active: true } }])
  expect(fileDiff(calc, after)).toEqual([{ line: 5, removed: [], added: ['"C-04","Nine ""Elms""","Ripon","2026-11-27","yes"\n'] }])
})

it('T-U-044 LibreOffice: a remove of the last record leaves the one before it, and its final newline, as they were', async () => {
  const after = await written(calc, clients, [{ op: 'remove', id: 'C-03' }])
  expect(fileDiff(calc, after)).toEqual([{ line: 4, removed: ['"C-03","Pemberly ""North""","Hull","2023-01-09","yes"\n'], added: [] }])
})

// ---- A download with CRLF and no newline after the last record, quotes only where needed ------
const download = 'Code,Client,City,Since,Active\r\n' +
  'C-01,Ostrom & Daughters,Leeds,2021-04-01,yes\r\n' +
  'C-02,"Vale, Hart and Co",York,2019-11-15,no\r\n' +
  'C-03,"Pemberly ""North""",Hull,2023-01-09,yes'

it('T-U-044 no final newline: an add ends the old last record with the file\'s CRLF, and the new one has none', async () => {
  const after = await written(download, clients, [{ op: 'add', fields: { code: 'C-04', client: 'Nine "Elms"', city: 'Ripon', since: '2026-11-27', active: true } }])
  expect(fileDiff(download, after)).toEqual([{ line: 4,
    removed: ['C-03,"Pemberly ""North""",Hull,2023-01-09,yes'],
    added: ['C-03,"Pemberly ""North""",Hull,2023-01-09,yes\r\n', 'C-04,"Nine ""Elms""",Ripon,2026-11-27,yes'] }])
})

it('T-U-044 no final newline: removing the last record leaves the new last one without a newline too', async () => {
  const after = await written(download, clients, [{ op: 'remove', id: 'C-03' }])
  expect(fileDiff(download, after)).toEqual([{ line: 3,
    removed: ['C-02,"Vale, Hart and Co",York,2019-11-15,no\r\n', 'C-03,"Pemberly ""North""",Hull,2023-01-09,yes'],
    added: ['C-02,"Vale, Hart and Co",York,2019-11-15,no'] }])
})

it('T-U-044 a record whose note runs over two lines is kept whole when the record after it changes', async () => {
  const notes = 'Code,Client,City,Since,Active,Note\n' +
    'C-01,Ostrom & Daughters,Leeds,2021-04-01,yes,"Call before noon.\nAsk for Jo."\n' +
    'C-02,"Vale, Hart and Co",York,2019-11-15,no,\n'
  const after = await written(notes, clients, [{ op: 'set', id: 'C-02', fields: { active: true } }])
  expect(fileDiff(notes, after)).toEqual([{ line: 4, removed: ['C-02,"Vale, Hart and Co",York,2019-11-15,no,\n'], added: ['C-02,"Vale, Hart and Co",York,2019-11-15,yes,\n'] }])
})

// ---- Windows-1252, as older Excel saves "CSV (Comma delimited)" on Windows --------------------
it('T-U-044 Windows-1252: a set writes its new text in the file\'s encoding, and every other byte stays', async () => {
  const corpus = readFileSync(resolve(import.meta.dirname, '../stress/corpus/csv/windows-1252.csv'))
  // "Café €" and "Façade": é is E9, € is 80 and ç is E7, one byte each.
  expect(corpus.equals(Buffer.from('ID;Name\r\n1;Caf\u00e9 \u0080\r\n2;Fa\u00e7ade\r\n', 'latin1'))).toBe(true)
  const after = await written(corpus, { format: 'csv', delimiter: ';', headerRow: 1, identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, name: { column: 'Name', type: 'text' } } },
    [{ op: 'set', id: '1', fields: { name: 'Crème brûlée €' } }])
  // The file isn't UTF-8, so the diff shows its bytes one character each.
  expect(fileDiff(corpus, after)).toEqual([{ line: 2, removed: ['1;Caf\u00e9 \u0080\r\n'], added: ['1;Cr\u00e8me br\u00fbl\u00e9e \u0080\r\n'] }])
})
