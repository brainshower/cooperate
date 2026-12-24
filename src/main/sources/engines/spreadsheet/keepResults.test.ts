import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { expect, it } from 'vitest'
import { keepResults } from './keepResults'

const sheetPath = 'xl/worksheets/items.xml'
const workbookPath = 'xl/workbook.xml'

async function workbook(rows: string, calc: string) {
  const zip = new JSZip()
  zip.file(sheetPath, `<worksheet><sheetData><row>${rows}</row></sheetData></worksheet>`)
  zip.file(workbookPath, `<workbook><sheets><sheet name="Items" r:id="rId1"/></sheets>${calc}</workbook>`)
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/items.xml"/></Relationships>')
  return zip.generateAsync({ type: 'nodebuffer' })
}

it.each(['', '<calcPr calcId="1" fullCalcOnLoad="0"/>'])('preserves unchanged formula results and requests recalculation (%s)', async calc => {
  const before = await workbook(
    '<c r="A1" t="str"><f>IF(B1,"x","y")</f><v>x</v></c>' +
    '<c r="B1"><f>1+1</f><v>2</v></c>' +
    '<c r="C1"><f t="shared" si="2">A1+B1</f><v>3</v></c>' +
    '<c r="D1"><f t="shared" si="2"/><v>4</v></c>' +
    '<c r="F1"><f t="shared" si="3">B1+2</f><v>4</v></c>' +
    '<c r="G1"><f t="shared" si="3"/><v>5</v></c>', calc)
  const after = await workbook(
    '<c r="A1"><f>IF(B1,"x","y")</f><v/></c>' +
    '<c r="B1"><f>1+2</f></c><c r="C1"><f>A1+B1</f></c>' +
    '<c r="D1"><f>B1+C1</f></c><c r="E1"><f>C1+D1</f></c>' +
    '<c r="F1"><f t="shared" si="3">B1+3</f></c>' +
    '<c r="G1"><f t="shared" si="3"/></c>', calc)
  const dir = mkdtempSync(join(tmpdir(), 'source-formulas-'))
  try {
    const copy = join(dir, 'copy.xlsx')
    writeFileSync(copy, after)
    expect(await keepResults(before, copy)).toEqual(['A1', 'C1', 'D1'].map(ref => sheetPath + '!' + ref))
    const zip = await JSZip.loadAsync(readFileSync(copy))
    const xml = await zip.file(sheetPath)!.async('string')
    expect(xml).toContain('<c r="A1" t="str"><f>IF(B1,"x","y")</f><v>x</v></c>')
    expect(xml).toContain('<c r="B1"><f>1+2</f></c>')
    expect(xml).toContain('<c r="D1"><f>B1+C1</f><v>4</v></c>')
    expect(xml).toContain('<c r="G1"><f t="shared" si="3"/></c>')
    expect(xml).toContain('<c r="E1"><f>C1+D1</f></c>')
    expect(await zip.file(workbookPath)!.async('string')).toContain('fullCalcOnLoad="1"')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('T-U-036 reports stored formula values as stale only while the registry identifies these exact bytes as an app write', async () => {
  const { formulaResults } = await import('./formulaResults')
  const { fingerprintOf } = await import('../../fileSafety')
  const fixture = join(__dirname, '../fixtures/samples/inventory/stock.xlsx')
  const fp = fingerprintOf(readFileSync(fixture))
  const stale = await formulaResults(fixture, fp)
  expect(stale).toEqual({ 'Stock!D11': { value: '46', current: false } })
  expect(Object.values(stale).every(result => !result.current)).toBe(true)
  const current = await formulaResults(fixture)
  expect(Object.keys(current)).toEqual(Object.keys(stale))
  for (const [cell, result] of Object.entries(current)) {
    expect(result).toEqual({value: stale[cell]!.value, current:true})
  }
  expect(await formulaResults(fixture, 'a different saved file')).toEqual(current)
})

it('retains populated caches and resolves a later shared master by ID when the worksheet part was renamed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'source-formula-parts-'))
  try {
    const source = join(dir, 'source.xlsx'), copy = join(dir, 'copy.xlsx')
    const cells = '<c r="A1" t="str"><f si="25" t="shared"/><v>a b</v></c>' +
      '<c r="B1"><f si="25" t="shared">IF(C1&gt;0,\n1,2)</f><v>1</v></c>' +
      '<c r="C1"><f>SUM(1, 2)</f><v>3</v></c><c r="D1"><f>1</f></c>' +
      '<c r="E1"><f t="shared"/><v>0</v></c><c r="F1"><f t="shared" si="33"/><v>0</v></c>'
    writeFileSync(source, await workbook(cells,''))
    const proposed = '<c other="x"/><c r="A1" t="str"><f>IF(B1&gt;0,\n1,2)</f><v /></c>' +
      '<c r="B1"><f>IF(C1&gt;0,\n1,2)</f><v>2</v></c>' +
      '<c r="C1"><f>SUM(1, 2)</f><v></v></c><c r="D1"><f>1</f></c>' +
      '<c r="E1"><f t="shared"/></c><c r="F1"><f t="shared" si="33"/></c>'
    const zip = await JSZip.loadAsync(await workbook(proposed,'<calcPr calcId="99" fullCalcOnLoad="0"></calcPr>'))
    const renamed = 'xl/worksheets/sheet9.xml'
    zip.file(renamed,await zip.file(sheetPath)!.async('string'))
    zip.remove(sheetPath)
    zip.file('xl/_rels/workbook.xml.rels','<Relationships><Relationship Id="rId1" Target="worksheets/sheet9.xml"/></Relationships>')
    writeFileSync(copy,await zip.generateAsync({type:'nodebuffer'}))
    expect(await keepResults(source, copy)).toEqual([renamed+'!A1',renamed+'!C1'])
    const result = await JSZip.loadAsync(readFileSync(copy))
    expect(await result.file(renamed)!.async('string')).toContain(proposed.replace('<v />','<v>a b</v>').replace('<v></v>','<v>3</v>'))
    expect(await result.file(workbookPath)!.async('string')).toContain('<calcPr calcId="99" fullCalcOnLoad="1"></calcPr>')
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

it('keeps unrelated, missing, unaddressed and already calculated cells intact and adds one recalc instruction', async () => {
  const original = await workbook('<c r="A1"><f>2</f><v>2</v></c><c r="B1"><f si="9">A1</f><v>2</v></c>' +
    '<c r="C1"><f t="shared" si="9"/><v>2</v></c><c r="D1"><f>8</f><v>8</v></c><c bad="1"><f>4</f><v>4</v></c>', '')
  const rows = '<c r="A1"><f>2</f><v>new value</v></c><c r="B1"/><c r="C1"><f>B1</f></c><c r="D1"/><c bad="1"><f>4</f></c>'
  const dir = mkdtempSync(join(tmpdir(), 'cache-preservation-'))
  try {
    const path = join(dir, 'output.xlsx')
    const input = await JSZip.loadAsync(await workbook(rows, ''))
    const relationships = 'xl/_rels/workbook.xml.rels'
    input.file(workbookPath, '<workbook><sheets><sheet name="Items" r:id="rId1"/><sheet name="New" r:id="rId2"/><sheet name="Unavailable" r:id="rId3"/></sheets></workbook>')
    input.file(relationships, '<Relationships><Relationship Id="rId1" Target="worksheets/items.xml"/><Relationship Id="rId2" Target="worksheets/other.xml"/><Relationship Id="rId3" Target="worksheets/gone.xml"/></Relationships>')
    input.file('xl/worksheets/other.xml', '<worksheet/>')
    writeFileSync(path, await input.generateAsync({ type: 'nodebuffer' }))
    expect(await keepResults(original, path)).toEqual([])
    const kept = await JSZip.loadAsync(readFileSync(path))
    expect(await kept.file(sheetPath)!.async('string')).toContain(rows)
    expect(await kept.file(workbookPath)!.async('string')).toMatch(/<calcPr fullCalcOnLoad="1"\/><\/workbook>$/)
    kept.file(workbookPath, (await kept.file(workbookPath)!.async('string')).replace('fullCalcOnLoad="1"', 'fullCalcOnLoad="false"'))
    writeFileSync(path, await kept.generateAsync({ type: 'nodebuffer' }))
    await keepResults(original, path)
    const updated = await JSZip.loadAsync(readFileSync(path))
    expect(await updated.file(workbookPath)!.async('string')).toMatch(/<calcPr fullCalcOnLoad="1"\/><\/workbook>$/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('finds the address after a style attribute and ignores an unaddressed shared master', async () => {
  const before = await workbook('<c s="5" r="A1"><f>2</f><v>2</v></c>' +
    '<c s="3"><f t="shared" si="1">B1</f><v>9</v></c><c r="D1"><f t="shared" si="1"/><v>9</v></c>', '')
  const after = await workbook('<c s="5" r="A1"><f>2</f></c><c r="D1"><f>C1</f></c>', '')
  const dir = mkdtempSync(join(tmpdir(), 'styled-formula-'))
  try {
    const file = join(dir, 'copy.xlsx')
    writeFileSync(file, after)
    expect(await keepResults(before, file)).toEqual([sheetPath + '!A1'])
    const result = await JSZip.loadAsync(readFileSync(file))
    expect(await result.file(sheetPath)!.async('string')).toContain('<c s="5" r="A1"><f>2</f><v>2</v></c><c r="D1"><f>C1</f></c>')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('T-U-042 a moved formula keeps the result it had, as it is or moved with its row, and a new one gets none', async () => {
  const before = await workbook('<c r="A1"><f>SUM(T[x])</f><v>10</v></c><c r="A2"><f>B2+1</f><v>4</v></c>' +
    '<c r="A3"><f>B3+1</f><v>6</v></c><c r="A4"><f>B4+1</f><v>8</v></c><c r="A5"><f>C5</f><v>1</v></c>', '')
  // A1 moved to A6 as it is, A3 moved up to A2 with its row, A4 holds a new formula, A5 is not
  // named and keeps its own, and A7 names a source whose formula is not the one moved to it.
  const after = await workbook('<c r="A6"><f>SUM(T[x])</f></c><c r="A2"><f>B2+1</f></c><c r="A4"><f>B4+1</f></c>' +
    '<c r="A5"><f>C5</f></c><c r="A7"><f>B7+2</f></c><c r="A8"><f>C8</f></c>', '')
  const from = new Map<string, string | null>([['A6', 'A1'], ['A2', 'A3'], ['A4', null], ['A7', 'A2'], ['A8', 'A9']])
  const dir = mkdtempSync(join(tmpdir(), 'moved-formula-'))
  try {
    const file = join(dir, 'copy.xlsx')
    writeFileSync(file, after)
    expect(await keepResults(before, file, { sheet: 'Items', from })).toEqual(['A6', 'A2', 'A5'].map(ref => sheetPath + '!' + ref))
    const xml = await (await JSZip.loadAsync(readFileSync(file))).file(sheetPath)!.async('string')
    expect(xml).toContain('<c r="A6"><f>SUM(T[x])</f><v>10</v></c><c r="A2"><f>B2+1</f><v>6</v></c><c r="A4"><f>B4+1</f></c>' +
      '<c r="A5"><f>C5</f><v>1</v></c><c r="A7"><f>B7+2</f></c><c r="A8"><f>C8</f></c>')
    // Moves on another sheet say nothing about this one.
    writeFileSync(file, after)
    expect(await keepResults(before, file, { sheet: 'Other', from })).toEqual(['A2', 'A4', 'A5'].map(ref => sheetPath + '!' + ref))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it.each([
  ['<calcPr calcId="144525" />', '<calcPr calcId="144525" fullCalcOnLoad="1" />'],
  ['<calcPr calcId="1"\n  concurrentCalc="0" />', '<calcPr calcId="1"\n  concurrentCalc="0" fullCalcOnLoad="1" />'],
  ['<calcPr calcId="1"></calcPr>', '<calcPr calcId="1" fullCalcOnLoad="1"></calcPr>'],
  ['<calcPr/>', '<calcPr fullCalcOnLoad="1"/>'],
])('T-U-042 asks for recalculation by adding one attribute and leaving the rest of %s as the producer wrote it', async (calc, wanted) => {
  const before = await workbook('<c r="A1"><v>1</v></c>', calc)
  const dir = mkdtempSync(join(tmpdir(), 'recalc-flag-'))
  try {
    const file = join(dir, 'copy.xlsx')
    writeFileSync(file, before)
    await keepResults(before, file)
    const xml = await (await JSZip.loadAsync(readFileSync(file))).file(workbookPath)!.async('string')
    expect(xml).toBe(`<workbook><sheets><sheet name="Items" r:id="rId1"/></sheets>${wanted}</workbook>`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('T-U-042 a shared formula\'s cell written as an empty element keeps its result like a self-closed one', async () => {
  const before = await workbook('<c r="A1"><f t="shared" ref="A1:B1" si="4">C1*2</f><v>2</v></c><c r="B1"><f t="shared" si="4"></f><v>6</v></c>', '')
  const after = await workbook('<c r="A1"><f>C1*2</f></c><c r="B1"><f>D1*2</f></c>', '')
  const dir = mkdtempSync(join(tmpdir(), 'empty-shared-'))
  try {
    const file = join(dir, 'copy.xlsx')
    writeFileSync(file, after)
    expect(await keepResults(before, file)).toEqual([sheetPath + '!A1', sheetPath + '!B1'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('T-U-042 a formula moved as it is keeps its result even when it names cells, and so does an ordinary formula of spaces', async () => {
  const before = await workbook('<c r="A1"><f>B1+1</f><v>2</v></c><c r="C1"><f> </f><v>5</v></c>', '')
  const after = await workbook('<c r="A9"><f>B1+1</f></c><c r="C1"><f> </f></c>', '')
  const dir = mkdtempSync(join(tmpdir(), 'moved-as-is-'))
  try {
    const file = join(dir, 'copy.xlsx')
    writeFileSync(file, after)
    expect(await keepResults(before, file, { sheet: 'Items', from: new Map([['A9', 'A1']]) })).toEqual([sheetPath + '!A9', sheetPath + '!C1'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
