// A cell whose row moves up keeps its content in the file's own words: a carriage return written as a
// reference, rich text and phonetic guides (REQ-015 c3, T-U-040). The engine's own check reads the copy
// as every XML reader does, so it sees a carriage return lost. And a moved or new row's cells keep the
// look they are shown in when that look is the row's. Every workbook is made up.
import { Buffer } from 'node:buffer'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inspect } from './inspect'
import { assembleSheet } from './assembleSheet'
import { spreadsheetConnector } from './spreadsheetConnector'

let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'moved-cells-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006', TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml'
const xml = text => `<?xml version="1.0" encoding="UTF-8"?>${text}`
async function bytesOf(rows, strings = '', table) {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', xml(`<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${TYPE}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="${TYPE}.sharedStrings+xml"/></Types>`))
  zip.file('_rels/.rels', xml(`<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`))
  zip.file('xl/workbook.xml', xml(`<workbook xmlns="${MAIN}" xmlns:r="${RELS}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`))
  zip.file('xl/_rels/workbook.xml.rels', xml(`<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELS}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${RELS}/styles" Target="styles.xml"/><Relationship Id="rId3" Type="${RELS}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`))
  const fill = rgb => `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/></patternFill></fill>`
  zip.file('xl/styles.xml', xml(`<styleSheet xmlns="${MAIN}"><fonts count="1"><font><sz val="11"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fill('FFFF0000')}${fill('FF00FF00')}</fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf xfId="0"/><xf fillId="2" applyFill="1" xfId="0"/><xf fillId="3" applyFill="1" xfId="0"/></cellXfs></styleSheet>`))
  zip.file('xl/worksheets/sheet1.xml', xml(`<worksheet xmlns="${MAIN}" xmlns:r="${RELS}"><sheetData><row r="1">${t('A1', 'id')}${t('B1', 'other')}${t('C1', 'n')}</row>${rows}</sheetData>${table ? '<tableParts count="1"><tablePart r:id="rId1"/></tableParts>' : ''}</worksheet>`))
  if (table) {
    zip.file('xl/worksheets/_rels/sheet1.xml.rels', xml(`<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELS}/table" Target="../tables/table1.xml"/></Relationships>`))
    zip.file('xl/tables/table1.xml', xml(`<table xmlns="${MAIN}" id="1" name="T" displayName="T" ref="${table}" totalsRowCount="1"><tableColumns count="3"><tableColumn id="1" name="id"/><tableColumn id="2" name="other"/><tableColumn id="3" name="n"/></tableColumns></table>`))
    const types = await zip.file('[Content_Types].xml').async('string')
    zip.file('[Content_Types].xml', types.replace('</Types>', `<Override PartName="/xl/tables/table1.xml" ContentType="${TYPE}.table+xml"/></Types>`))
  }
  zip.file('xl/sharedStrings.xml', xml(`<sst xmlns="${MAIN}">${strings}</sst>`))
  return zip.generateAsync({ type: 'nodebuffer' })
}
const t = (ref, text, more = '') => `<c r="${ref}"${more} t="inlineStr"><is><t>${text}</t></is></c>`
async function open(rows, strings, table) {
  const path = join(dir, 'a.xlsx'), bytes = await bytesOf(rows, strings, table)
  writeFileSync(path, bytes)
  const c = spreadsheetConnector(path, { sheet: 'S', headerRow: 1, ...(table && { table: 'T' }), identifier: 'id', fields: { id: { column: 'id', type: 'text', required: true }, n: { column: 'n', type: 'text' } } })
  await c.read()
  const part = async name => (await JSZip.loadAsync(readFileSync(path))).file(name).async('string')
  return { c, path, bytes, sheet: () => part('xl/worksheets/sheet1.xml'), strings: () => part('xl/sharedStrings.xml') }
}
const GUIDES = '<rPh sb="0" eb="1"><t>ph</t></rPh><phoneticPr fontId="1"/>'
const RICH = '<r><t>one&#13;&#10;two</t></r><r><rPr><b/></rPr><t>x</t></r>'

describe('T-U-040 a moved cell', () => {
  it.each([
    ['inline text with a carriage return', ' t="inlineStr"', '<is><t>one&#13;two</t></is>'],
    ['inline text with a carriage return in hexadecimal', ' t="inlineStr"', '<is><t xml:space="preserve"> one&#xD;&#xA;two</t></is>'],
    ['inline rich text', ' t="inlineStr"', `<is>${RICH}</is>`],
    ['shared rich text', ' t="s"', '<v>1</v>', `<si><t>zero</t></si><si>${RICH}</si>`],
    ['shared text', ' t="s"', '<v>0</v>', '<si><t>one&#13;two</t></si>'],
    ['shared text with phonetic guides, beside the same text without', ' t="s"', '<v>1</v>', `<si><t>one</t></si><si><t>one</t>${GUIDES}</si>`],
    ['inline text with phonetic guides', ' t="inlineStr"', `<is><t>one</t>${GUIDES}</is>`],
    ['a number as the file spells it', '', '<v>1.50E1</v>'],
    ['a yes, with settings of its own', ' cm="1" t="b"', '<v>1</v>'],
    ['Excel\'s own escape', ' t="inlineStr"', '<is><t>one_x000D_two</t></is>'],
    ['an empty text', ' t="inlineStr"', '<is><t></t></is>'],
  ])('keeps %s exactly, and Undo gives the file back', async (_name, attrs, inner, strings) => {
    const { c, path, bytes, sheet } = await open(`<row r="2">${t('A2', 'r0')}</row><row r="3">${t('A3', 'r1')}<c r="B3" s="1"${attrs}>${inner}</c></row><row r="4">${t('A4', 'r2')}</row>`, strings)
    const was = (await inspect(bytes)).cells['S!B3']
    const done = await (await c.prepare([{ op: 'remove', id: 'r0' }])).commit()
    const cell = /<c [^>]*r="B2"[\s\S]*?<\/c>/.exec(await sheet())[0]
    expect(cell).toContain(inner.trim() === '' ? '' : `>${inner}</c>`)
    expect((await inspect(path)).cells['S!B2']).toEqual(was)
    done.restore()
    expect(readFileSync(path).equals(bytes)).toBe(true)
  })
  it('moved and then set in the same write has the new value; one emptied has none', async () => {
    const { c, sheet } = await open(`<row r="2">${t('A2', 'r0')}</row><row r="3">${t('A3', 'r1')}${t('B3', 'kept&#13;')}${t('C3', 'old&#13;')}</row>`)
    await c.write([{ op: 'remove', id: 'r0' }, { op: 'set', id: 'r1', fields: { n: 'new' } }])
    expect((await c.read()).map(r => r.fields)).toEqual([{ id: 'r1', n: 'new' }])
    expect(await sheet()).toContain('kept&#13;')
    expect(await sheet()).not.toContain('old')
    await c.write([{ op: 'remove', id: 'r1' }])
    expect(await sheet()).not.toContain('kept')
  })
  it.each([
    ['text of digits', ' t="inlineStr"', '<is><t>00123</t></is>'],
    ['an error', ' t="e"', '<v>#N/A</v>'],
    ['a date value', ' t="d"', '<v>2026-01-02</v>'],
    ['rich text of its own', ' t="inlineStr"', '<is><r><t>one</t></r><r><rPr><b/></rPr><t>x</t></r></is>'],
    ['a number', '', '<v>1.5</v>'],
    ['a yes', ' t="b"', '<v>1</v>'],
  ])('where the library numbers the strings anew, so every row is its own: keeps %s what it is', async (_name, attrs, inner) => {
    // A string the library reads but writes another way.
    const { c, path, bytes } = await open(`<row r="2">${t('A2', 'r0')}</row><row r="3">${t('A3', 'r1')}<c r="B3"${attrs}>${inner}</c></row>`, '<si><t><![CDATA[a & b]]></t></si>')
    const was = (await inspect(bytes)).cells['S!B3']
    await c.write([{ op: 'remove', id: 'r0' }])
    expect((await inspect(path)).cells['S!B2']).toEqual(was)
  })
  it('that holds a formula is written by the formula\'s own rules', async () => {
    const { c, sheet } = await open(`<row r="2">${t('A2', 'r0')}</row><row r="3">${t('A3', 'r1')}<c r="B3" t="str"><f>A3&amp;"x"</f><v>r1x</v></c></row>`)
    await c.write([{ op: 'remove', id: 'r0' }])
    expect(await sheet()).toContain('<f>A2&amp;"x"</f>')
  })
})

describe('T-U-040 the engine\'s own check', () => {
  it('reads a bare carriage return as a line feed, in a cell and in a shared string, and one written as a reference as itself', async () => {
    const value = async (cell, strings) => (await inspect(await bytesOf(`<row r="2">${t('A2', 'a')}${cell}</row>`, strings))).cells['S!B2'].value
    for (const [text, is] of [['one\rtwo', 'one\ntwo'], ['one\r\ntwo', 'one\ntwo'], ['one&#13;two', 'one\rtwo'], ['one&#xD;&#10;two', 'one\r\ntwo']]) {
      expect(await value(t('B2', text))).toBe(is)
      expect(await value('<c r="B2" t="s"><v>0</v></c>', `<si><t>${text}</t></si>`)).toBe(is)
    }
  })
  it('sees phonetic guides changed or lost, with rich text and without', async () => {
    const rich = async inner => (await inspect(await bytesOf(`<row r="2">${t('A2', 'a')}<c r="B2" t="inlineStr"><is>${inner}</is></c></row>`))).cells['S!B2'].rich
    const plain = '<t>one</t>'
    expect(await rich(plain)).toBe(null)
    const seen = [await rich(plain + GUIDES), await rich(plain + GUIDES.replace('ph<', 'other<')), await rich(plain + '<phoneticPr fontId="1"/>'), await rich(RICH), await rich(RICH + GUIDES)]
    expect(new Set(seen).size).toBe(5)
    expect(seen).not.toContain(null)
    expect(await rich(RICH + GUIDES.replace('/><', '/>\n<'))).toBe(seen[4])
  })
  it('refuses a copy that lost one', async () => {
    const { c, path, bytes } = await open(`<row r="2">${t('A2', 'r0')}${t('B2', 'one&#13;two')}</row>`)
    const tamper = async copy => { const zip = await JSZip.loadAsync(readFileSync(copy)); const name = 'xl/worksheets/sheet1.xml'; zip.file(name, (await zip.file(name).async('string')).replace('&#13;', '\r')); writeFileSync(copy, await zip.generateAsync({ type: 'nodebuffer' })) }
    await expect(c.prepare([{ op: 'set', id: 'r0', fields: { n: 'x' } }], { tamper })).rejects.toMatchObject({ code: 'check-failed', details: { cells: [expect.stringContaining('B2')] } })
    expect(readFileSync(path).equals(Buffer.from(bytes))).toBe(true)
  })
})

describe('T-U-040 a row the write only passes by', () => {
  it('two under the list, beside a new record, keeps its own text', async () => {
    const under = '<row r="4"  ht="20" customHeight="1"><c  r="E4" s="1"   t="inlineStr"><is><t>note</t></is></c></row>'
    const { c, sheet } = await open(`<row r="2">${t('A2', 'r0')}</row>${under}`)
    await c.write([{ op: 'add', fields: { id: 'r1' } }])
    expect(await sheet()).toContain(under)
  })
  it('a table\'s Total Row keeps its own text when the only record is cleared', async () => {
    const total = '<row r="3"  ht="20" customHeight="1"><c  r="A3" s="1"   t="inlineStr"><is><t>Total</t></is></c></row>'
    const { c, sheet } = await open(`<row r="2">${t('A2', 'r0')}${t('C2', 'x')}</row>${total}`, '', 'A1:C3')
    await c.write([{ op: 'remove', id: 'r0' }])
    expect(await sheet()).toContain(total)
    expect(await c.read()).toEqual([])
  })
})

describe('T-U-040 the content of moved cells, as the sheet is put together', () => {
  const sheetOf = rows => `<worksheet><sheetData><row r="1"><c r="A1"/></row>${rows}</sheetData></worksheet>`
  const put = (was, now, from, whole = [2]) => /<row r="2"[^>]*?(?:\/>|>[^]*?<\/row>)/.exec(assembleSheet(sheetOf(was), sheetOf(now), 1, { whole: new Set(whole), cells: new Map(), from: from && new Map(from) }))?.[0]
  it.each([
    ['a cell from the row below: the library\'s place and look, the file\'s kind and content', '<row r="3"><c r="B3" s="9" t="str" ><v>a&#13;</v></c></row>', '<row r="2"><c r="B2" s="4" t="s"><v>7</v></c></row>', [['B2', 'B3']], '<row r="2"><c r="B2" s="4" t="str"><v>a&#13;</v></c></row>'],
    ['a cell with no kind', '<row r="3"><c r="B3"><v>1.50</v></c></row>', '<row r="2"><c r="B2" t="n" cm="1"><v>1.5</v></c></row>', [['B2', 'B3']], '<row r="2"><c r="B2" cm="1"><v>1.50</v></c></row>'],
    ['a cell that held nothing, with a look', '<row r="3"><c r="B3" s="1"/></row>', '<row r="2"><c r="B2" s="1"></c></row>', [['B2', 'B3']], '<row r="2"><c r="B2" s="1"/></row>'],
    ['new content', '<row r="2"><c r="B2"><v>old</v></c></row>', '<row r="2"><c r="B2"><v>new</v></c></row>', [['B2', null]], '<row r="2"><c r="B2"><v>new</v></c></row>'],
    ['a cell the write left', '<row r="2"><c r="B2"><v>1.0</v></c></row>', '<row r="2"><c r="B2"><v>1</v></c></row>', [], '<row r="2"><c r="B2"><v>1.0</v></c></row>'],
    ['a cell from one the file doesn\'t have', '<row r="3"/>', '<row r="2"><c r="B2"><v>1</v></c></row>', [['B2', 'B3']], '<row r="2"><c r="B2"><v>1</v></c></row>'],
    ['a formula in the file', '<row r="3"><c r="B3"><f>1</f><v>1</v></c></row>', '<row r="2"><c r="B2"><v>7</v></c></row>', [['B2', 'B3']], '<row r="2"><c r="B2"><v>7</v></c></row>'],
    ['a formula put in', '<row r="3"><c r="B3"><v>1</v></c></row>', '<row r="2"><c r="B2"><f>1</f></c></row>', [['B2', 'B3']], '<row r="2"><c r="B2"><f>1</f></c></row>'],
    ['with nothing said of where cells came from', '<row r="2"><c r="B2"><v>1.0</v></c></row>', '<row r="2"><c r="B2"><v>1</v></c></row>', undefined, '<row r="2"><c r="B2"><v>1</v></c></row>'],
    ['a cell in a column and row of more letters and digits', '<row r="12"><c r="AB12"  t="str"><v>1.0</v></c></row>', '<row r="2"><c r="AB2"  t="n"  cm="1"><v>1</v></c></row>', [['AB2', 'AB12']], '<row r="2"><c r="AB2"  t="str"  cm="1"><v>1.0</v></c></row>'],
    ['a cell with no place', '<row r="3"><c><v>3</v></c></row>', '<row r="2"><c><v>1</v></c></row>', [['B2', 'B3']], '<row r="2"><c><v>1</v></c></row>'],
  ])('%s', (_name, was, now, from, expected) => expect(put(was, now, from)).toBe(expected))
})

describe('T-U-040 a look that is the row\'s', () => {
  const look = async path => { const { cells } = await inspect(path); return Object.fromEntries(Object.entries(cells).map(([k, c]) => [k.slice(2), /rgb=\\?"FF(\w{6})/.exec(c.style ?? '')?.[1] ?? null])) }
  const plain = n => `<row r="${n}">${t('A' + n, 'r' + n)}${t('B' + n, 'x')}</row>`
  const styled = (n, s, own = '1') => `<row r="${n}" s="${s}" customFormat="${own}">${t('A' + n, 'r' + n)}${t('B' + n, 'x')}</row>`
  it.each([
    ['moves with its cells to a row with none', plain(2) + styled(3, 1, 'true'), [{ op: 'remove', id: 'r2' }], { A2: 'FF0000', B2: 'FF0000' }],
    ['moves with its cells to a row with another', styled(2, 2) + styled(3, 1), [{ op: 'remove', id: 'r2' }], { A2: 'FF0000', B2: 'FF0000' }],
    ['that isn\'t said to be the row\'s own doesn\'t go with its cells', plain(2) + `<row r="3" s="1">${t('A3', 'r3')}${t('B3', 'x')}${t('C3', 'z')}</row>`, [{ op: 'remove', id: 'r2' }], { A2: null, B2: null }],
    ['that is none is none in another row', plain(2) + `<row r="3" customFormat="1">${t('A3', 'r3')}${t('B3', 'x')}</row>`, [{ op: 'remove', id: 'r2' }], { A2: null, B2: null }],
    ['never comes to cells that had none', styled(2, 1) + plain(3), [{ op: 'remove', id: 'r2' }], { A2: null, B2: null }],
    ['is a new row\'s too', plain(2) + styled(3, 1), [{ op: 'add', fields: { id: 'r4', n: 'n' } }], { A3: 'FF0000', A4: 'FF0000', C4: 'FF0000' }],
    ['is a new row\'s from the row above, whatever its own', plain(2) + styled(3, 1) + '<row r="4" s="2" customFormat="1"/>', [{ op: 'add', fields: { id: 'r4' } }], { A4: 'FF0000', B4: 'FF0000' }],
    ['of an empty row under the list never comes to a new row', plain(2) + '<row r="3" s="2" customFormat="1"/>', [{ op: 'add', fields: { id: 'r3' } }], { A3: null }],
  ])('%s', async (_name, rows, plan, expected) => {
    const { c, path, bytes } = await open(rows)
    const done = await (await c.prepare(plan)).commit()
    expect(await look(path)).toMatchObject(expected)
    done.restore()
    expect(readFileSync(path).equals(bytes)).toBe(true)
  })
  it('that the row doesn\'t say is its own is refused where it can\'t be kept, and the file stays', async () => {
    const { c, path, bytes } = await open(`<row r="2" s="2">${t('A2', 'r2')}${t('B2', 'x')}</row><row r="3" s="1" customFormat="0">${t('A3', 'r3')}</row>`)
    await expect(c.write([{ op: 'remove', id: 'r2' }])).rejects.toMatchObject({ code: 'check-failed' })
    expect(readFileSync(path).equals(bytes)).toBe(true)
  })
})
