// The write-diff helper the engine tests compare files with: it must see every change a write
// could sneak in (a line ending, a byte-order mark, a neighbouring cell) and nothing the zip
// container alone changes. NO-TRACE: a test helper's own check, run with the engine suites.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import JSZip from 'jszip'
import { expect, it } from 'vitest'
import { exactText, fileDiff, linesOf, partsDiff, xmlPieces } from './fileDiff'

const stock = readFileSync(join(import.meta.dirname, '../main/sources/engines/fixtures/samples/inventory/stock.xlsx'))

it('keeps every line ending on its line, so a CRLF turned into LF is a change', () => {
  expect(linesOf('a\r\nb\nc\rd')).toEqual(['a\r\n', 'b\n', 'c\r', 'd'])
  expect(fileDiff('id;name\r\n1;One\r\n2;Two\r\n', 'id;name\r\n1;One\n2;Two\r\n')).toEqual([
    { line: 2, removed: ['1;One\r\n'], added: ['1;One\n'] },
  ])
  expect(fileDiff('a\n', 'a')).toEqual([{ line: 1, removed: ['a\n'], added: ['a'] }])
})

it('sees a lost byte-order mark, and bytes that are not UTF-8 one by one', () => {
  const withMark = Buffer.from('﻿id,name\n1,One\n', 'utf8')
  expect(fileDiff(withMark, Buffer.from('id,name\n1,One\n'))).toEqual([{ line: 1, removed: ['﻿id,name\n'], added: ['id,name\n'] }])
  // Windows-1252 "é" is one byte, not UTF-8: read as Latin-1, it is still the one character.
  expect(exactText(Buffer.from([0x63, 0x61, 0x66, 0xe9]))).toBe('café')
  expect(fileDiff(Buffer.from([0x63, 0xe9, 0x0a]), Buffer.from('cé\n', 'utf8'))).toEqual([{ line: 1, removed: ['cé\n'], added: ['cÃ©\n'] }])
})

it('gives each changed run once, where it starts, with what went and what came', () => {
  const before = 'a\nb\nc\nd\ne\n', after = 'a\nB\nc\nd\ne\nf\n'
  expect(fileDiff(before, after)).toEqual([
    { line: 2, removed: ['b\n'], added: ['B\n'] },
    { line: 6, removed: [], added: ['f\n'] },
  ])
  expect(fileDiff('a\nb\nc\n', 'a\nc\n')).toEqual([{ line: 2, removed: ['b\n'], added: [] }])
  expect(fileDiff('same\n', 'same\n')).toEqual([])
})

it('splits XML into pieces that join back into the part exactly', () => {
  const xml = '<row r="3"><c r="A3" t="s"><v>4</v></c></row>'
  expect(xmlPieces(xml)).toEqual(['<row r="3">', '<c r="A3" t="s">', '<v>4', '</v>', '</c>', '</row>'])
  expect(xmlPieces(xml).join('')).toBe(xml)
})

it('a workbook zipped again, in another order and compression, has no changes', async () => {
  const zip = await JSZip.loadAsync(stock)
  const again = new JSZip()
  for (const name of Object.keys(zip.files).reverse()) {
    const entry = zip.files[name]
    if (!entry.dir) again.file(name, await entry.async('uint8array'), { date: new Date('2001-01-01T00:00:00Z') })
  }
  const rezipped = await again.generateAsync({ type: 'nodebuffer', compression: 'STORE' })
  expect(rezipped.equals(stock)).toBe(false)
  expect(await partsDiff(stock, rezipped)).toEqual({ added: [], removed: [], changed: {} })
})

it('a changed neighbouring cell, a dropped part and an added part all show', async () => {
  const zip = await JSZip.loadAsync(stock)
  const sheet = await zip.file('xl/worksheets/sheet1.xml')!.async('string')
  // D3 is the first quantity of the stock list (12 sheets of A4 paper).
  const at = sheet.indexOf('<c r="D3"')
  const cell = sheet.slice(at, sheet.indexOf('</c>', at) + 4)
  expect(cell).toBe('<c r="D3"><v>12</v></c>')
  zip.file('xl/worksheets/sheet1.xml', sheet.replace(cell, '<c r="D3"><v>13</v></c>'))
  zip.remove('xl/calcChain.xml')
  zip.file('customXml/item1.xml', '<a/>')
  expect(await partsDiff(stock, await zip.generateAsync({ type: 'nodebuffer' }))).toEqual({
    added: ['customXml/item1.xml'],
    removed: ['xl/calcChain.xml'],
    changed: { 'xl/worksheets/sheet1.xml': [{ at: 'D3', removed: ['<v>12'], added: ['<v>13'] }] },
  })
})
