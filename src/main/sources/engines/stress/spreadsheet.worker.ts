import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import * as XLSX from 'xlsx'
import fc from 'fast-check'
import { spreadsheetConnector } from '../spreadsheet/spreadsheetConnector'
import { workbookSheets } from '../../workbookSheets'
import type { CaseResult, CorpusEntry } from './shared.corpus'
import { propose, type Proposed } from './propose'
import { listIds, listInfo, makeVariants, totalRows, totalsRows, type ListInfo } from './spreadsheet.variants'
import { addedAsMeant, filledFormula, movedUp, sameCells, sheetjsCells, sameRanges, sheetRanges, type RowChange, type SheetRanges } from './spreadsheet.checks'

type Entry = CorpusEntry & { sheet?: string; header?: number; id?: string; label?: string; table?: string; refusalText?: string; variant?: string; plan?: 'remove-first' | 'remove-last' }
type Input = { entry: Entry; fixture?: string; scratch: string; variants?: boolean
  /** The collections run of this gate found the file working: its base needn't be checked again. */
  baseWorks?: boolean }
const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
function contract(entry: Entry) {
  return {
    sheet: entry.sheet ?? 'List', headerRow: entry.header ?? 1, identifier: 'id', table: entry.table,
    fields: { id: { column: entry.id ?? 'ID', type: 'text' }, label: { column: entry.label ?? 'Name', type: 'text' } },
  }
}

async function generate(file: string, kind: string) {
  if (kind === 'corrupt' || kind === 'truncated') {
    writeFileSync(file, kind === 'corrupt' ? 'this is not a workbook' : Buffer.from('504b0304140000000800', 'hex'))
    return
  }
  const book = new ExcelJS.Workbook()
  book.creator = 'Synthetic spreadsheet fixtures'
  book.properties.date1904 = kind === '1904'
  const sheet = book.addWorksheet('List', { views: [{ state: 'frozen', ySplit: 1 }] })
  sheet.addRow(['ID', 'Name'])
  const count = kind === 'large' ? 100_000 : 3
  for (let i = 1; i <= count; i++) sheet.addRow(['r' + i, 'Synthetic ' + i])
  if (kind === '1904') {
    const calendar = book.addWorksheet('Calendar')
    calendar.getCell('A1').value = new Date('2020-02-29T00:00:00Z')
  }
  if (kind === 'features') {
    const extra = book.addWorksheet('تفاصيل', { views: [{ rightToLeft: true }] })
    extra.state = 'hidden'
    extra.mergeCells('A1:B1')
    extra.getCell('A1').value = '日本語 العربية'
    extra.getCell('B3').value = { richText: [{ font: { bold: true }, text: 'North' }, { text: ' meadow' }] }
    extra.getCell('M15').value = 'inline specimen'
    extra.getCell('M16').value = new Date('2020-02-29T00:00:00Z')
    extra.getCell('B4').note = 'Synthetic note'
    extra.getCell('D4').value = { text: 'Example', hyperlink: 'https://example.invalid/project' }
    extra.getCell('D5').dataValidation = { type: 'list', formulae: ['"North,South"'] }
    extra.getCell('B3').name = 'Meadow'
    extra.addConditionalFormatting({ ref: 'D5:D6', rules: [{ type: 'expression', formulae: ['TRUE'], priority: 1, style: { font: { bold: true } } }] })
    extra.addTable({ name: 'Things', ref: 'G5', headerRow: true, columns: [{ name: 'Thing' }], rows: [['Fern'], ['Ash']] })
    extra.fillFormula('E10:E12', 'ROW()', [10, 11, 12])
    const arrayFormula = { formula: 'ROW()', result: 10, shareType: 'array', ref: 'G10:G12' }
    extra.getCell('G10').value = arrayFormula
    extra.getCell('G11').value = 11
    extra.getCell('G12').value = 12
    await extra.protect('synthetic', { spinCount: 1 })
    extra.addImage(book.addImage({ base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2iSAAAAAASUVORK5CYII=', extension: 'png' }), 'I1:J2')
  }
  await book.xlsx.writeFile(file)
  if (kind === 'features') {
    const zip = await JSZip.loadAsync(readFileSync(file))
    const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships'
    const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
    const thread = 'http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments'
    const person = '{793CE31E-F0D9-4D82-A9A1-429BBE6D190F}'
    async function append(path: string, closingTag: string, content: string) {
      const xml = await zip.file(path)!.async('string')
      assert.ok(xml.includes(closingTag))
      zip.file(path, xml.replace(closingTag, content + closingTag))
    }
    zip.file('xl/threadedComments/threadedComment1.xml', `<ThreadedComments xmlns="${thread}"><threadedComment ref="B4" dT="2026-01-01T12:00:00Z" personId="${person}" id="{5437037A-B089-4CBF-A78C-9511FD7435D5}"><text>Synthetic thread</text></threadedComment></ThreadedComments>`)
    zip.file('xl/persons/person.xml', `<personList xmlns="${thread}"><person displayName="Fixture" id="${person}" userId="fixture" providerId="None"/></personList>`)
    zip.file('xl/externalLinks/externalLink1.xml', `<externalLink xmlns="${main}" xmlns:r="${rel}"><externalBook r:id="rId1"><sheetNames><sheetName val="Other"/></sheetNames></externalBook></externalLink>`)
    zip.file('xl/externalLinks/_rels/externalLink1.xml.rels', `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/externalLinkPath" Target="synthetic-other.xlsx" TargetMode="External"/></Relationships>`)
    await append('xl/worksheets/_rels/sheet2.xml.rels', '</Relationships>', '<Relationship Id="rIdThread" Type="http://schemas.microsoft.com/office/2017/10/relationships/threadedComment" Target="../threadedComments/threadedComment1.xml"/>')
    await append('xl/_rels/workbook.xml.rels', '</Relationships>', `<Relationship Id="rIdExternalFixture" Type="${rel}/externalLink" Target="externalLinks/externalLink1.xml"/><Relationship Id="rIdPeople" Type="http://schemas.microsoft.com/office/2017/10/relationships/person" Target="persons/person.xml"/>`)
    const extraXml = await zip.file('xl/worksheets/sheet2.xml')!.async('string')
    const inlineCell = /<c r="M15"[^>]*>[\s\S]*?<\/c>/
    assert.ok(inlineCell.test(extraXml))
    zip.file('xl/worksheets/sheet2.xml', extraXml.replace(inlineCell, '<c r="M15" t="inlineStr"><is><t>inline specimen</t></is></c>'))
    const bookXml = await zip.file('xl/workbook.xml')!.async('string')
    zip.file('xl/workbook.xml', bookXml.replace('</sheets>', '</sheets><externalReferences><externalReference r:id="rIdExternalFixture"/></externalReferences>'))
    await append('[Content_Types].xml', '</Types>', '<Override PartName="/xl/threadedComments/threadedComment1.xml" ContentType="application/vnd.ms-excel.threadedcomments+xml"/><Override PartName="/xl/persons/person.xml" ContentType="application/vnd.ms-excel.person+xml"/><Override PartName="/xl/externalLinks/externalLink1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.externalLink+xml"/>')
    writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
  }
}

async function excelIds(file: string, info: Pick<ListInfo, 'sheet' | 'header' | 'idCol'>, skip = new Set<number>()) {
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(file)
  const sheet = book.getWorksheet(info.sheet)
  if (!sheet) throw new Error('ExcelJS sees no sheet ' + info.sheet)
  const ids = new Map<number, string>()
  const dates = new Set<number>()
  sheet.eachRow({ includeEmpty: false }, (row, n) => {
    if (n <= info.header || skip.has(n)) return
    const cell = row.getCell(info.idCol + 1)
    // ExcelJS gives every cell of a merged block the first cell's value; SheetJS keeps it only on the first.
    if (cell.isMerged && cell.master.address !== cell.address) return
    let v: unknown = cell.value
    if (v instanceof Date) { dates.add(n); return }
    if (v && typeof v === 'object') v = 'result' in v ? v.result : 'richText' in v ? (v.richText as Array<{ text: string }>).map(t => t.text).join('') : 'text' in v ? v.text : v
    const text = v === null || v === undefined ? '' : String(v).replace(/\r\n/g, '\n').trim()
    if (text) ids.set(n, text)
  })
  return { ids, dates }
}
type Step = { op: 'add' | 'set' | 'remove'; id?: string; fields?: { id?: string; label?: string } }
async function randomized(file: string, entry: Entry): Promise<CaseResult> {
  const seed = Number(process.env.COOPERATE_SPREADSHEET_STRESS_SEED ?? 20261125)
  assert.ok(Number.isInteger(seed) && seed >= -2147483648 && seed <= 2147483647, 'Expected a signed 32-bit stress seed')
  const template = readFileSync(file)
  const label = fc.constantFrom('Moss', '費用', '=not a formula', 'two\nlines', '"A"', 'مرحبا')
  const steps = fc.array(fc.record({ value: label, operation: fc.constantFrom('add', 'set', 'remove'), position: fc.nat() }), { minLength: 12, maxLength: 12 })
  let completed = 0
  await fc.assert(fc.asyncProperty(steps, async operations => {
    writeFileSync(file, template)
    const source = spreadsheetConnector(file, contract(entry))
    const model = new Map<string, string>([['r1', 'Synthetic 1'], ['r2', 'Synthetic 2'], ['r3', 'Synthetic 3']])
    for (const [index, operation] of operations.entries()) {
      const keys = [...model.keys()]
      const id = keys[operation.position % keys.length]
      let step: Step
      if (!id || operation.operation === 'add') {
        const newId = 'new' + index
        step = { op: 'add', fields: { id: newId, label: operation.value } }
        model.set(newId, operation.value)
      } else if (operation.operation === 'set') {
        step = { op: 'set', id, fields: { label: operation.value } }
        model.set(id, operation.value)
      } else {
        step = { op: 'remove', id }
        model.delete(id)
      }
      await source.write([step])
      const sheet = XLSX.read(readFileSync(file)).Sheets.List
      const rows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, blankrows: false })
      assert.deepEqual(rows.slice(1), [...model])
      completed++
    }
  }), { numRuns: 200, seed })
  return { status: 'working', steps: completed, seed }
}

/** The independent reader can't open the file, so there is nothing to compare with. The engine must still not crash or hang: it reads, or refuses with a reason. */
async function unreadable(file: string, why: string): Promise<CaseResult> {
  const before = hash(file)
  try {
    await spreadsheetConnector(file, contract({ name: 'x', producer: '', exercises: [], license: '' } as Entry)).read()
    return { status: 'skipped', reason: 'engine read it, nothing to compare with (' + why + ')', stage: 'proposal' }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (hash(file) !== before) return { status: 'damaged', reason: String(error), stage: 'read' }
    return code ? { status: 'refused', reason: code + ': ' + String(error) + ' (' + why + ')', stage: 'read' } : { status: 'failed', reason: String(error), stage: 'read' }
  }
}

/** The independent reader finds no list to compare with. The engine must still open the file as
 *  CoOperate does before there is a contract (`data sheets`: its sheets, tables and look-alike
 *  sheets, read through the engine's own list reading on a stand-in heading), and never crash or hang. */
async function noList(file: string, why: string): Promise<CaseResult> {
  const before = hash(file)
  try {
    const found = await workbookSheets(file)
    if (hash(file) !== before) return { status: 'damaged', reason: 'opening it changed the file', stage: 'discover' }
    return { status: 'skipped', reason: why + '; the engine opened it (' + found.sheets.length + ' sheets)', stage: 'discover' }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (hash(file) !== before) return { status: 'damaged', reason: String(error), stage: 'discover' }
    return code ? { status: 'refused', reason: code + ': ' + String(error) + ' (' + why + ')', stage: 'discover' } : { status: 'failed', reason: String(error), stage: 'discover' }
  }
}

async function exercise({ entry, fixture, scratch }: Input): Promise<CaseResult> {
  const file = join(scratch, 'source.xlsx')
  if (fixture) copyFileSync(fixture, file)
  else await generate(file, entry.generated!)
  let proposed: Proposed | undefined
  if (entry.auto) {
    const found = propose(file)
    if (typeof found === 'string') return found.startsWith('SheetJS cannot read') ? await unreadable(file, found) : await noList(file, found)
    proposed = found
    Object.assign(entry, { sheet: found.sheet, header: found.header, id: found.id, label: found.label })
  }
  let stage = 'read'
  const initial = hash(file)
  const restores: Array<{ restore: () => void; digest: string }> = []
  try {
    const spec = contract(entry)
    const source = spreadsheetConnector(file, spec)
    if (entry.generated === 'random') return await randomized(file, entry)
    const info = entry.variant ? listInfo(readFileSync(file), spec.sheet, spec.headerRow, spec.fields.id.column, spec.fields.label.column, await totalRows(readFileSync(file), spec.sheet, spec.headerRow)) : undefined
    if (entry.variant && !info) return { status: 'skipped', reason: 'the independent reader finds no list in the variant', stage: 'proposal' }
    const start = performance.now()
    const rows = await source.read()
    if (info) {
      stage = 'compare'
      const got = (rows as Array<{ id: unknown }>).map(r => String(r.id ?? '').replace(/\r\n/g, '\n').trim()).filter(Boolean)
      assert.deepEqual(got, [...info.ids.values()], 'the engine read different identifiers from an independent reader')
    }
    if (proposed) {
      stage = 'compare'
      const got = (rows as Array<{ id: unknown }>).map(r => String(r.id ?? '').replace(/\r\n/g, '\n').trim()).filter(Boolean)
      assert.deepEqual(got, proposed.ids, 'the engine read different identifiers from an independent reader')
    }
    stage = 'write'
    const readMs = Math.round(performance.now() - start)
    const noChange = await source.prepare([])
    noChange.commit()
    assert.equal(hash(file), initial, 'a no-change write altered the workbook')
    const baseline = sheetjsCells(file)
    const totals = await totalsRows(readFileSync(file), spec.headerRow)
    // A second independent reader, ExcelJS, for variants: where it can read the file, it must read the list as SheetJS does, after every write.
    let excelReads = false
    if (info) { try { await excelIds(file, info); excelReads = true } catch { /* ExcelJS cannot read this file at all, so there is nothing to compare */ } }
    const agree = async () => {
      if (!info || !excelReads) return
      const previous = stage
      stage = 'check'
      const skip = await totalRows(readFileSync(file), info.sheet, info.header)
      const mine = listIds(readFileSync(file), info, skip)
      const theirs = await excelIds(file, info, skip)
      for (const [row, id] of mine) if (!theirs.dates.has(row)) assert.equal(theirs.ids.get(row), id, 'SheetJS and ExcelJS read row ' + row + ' differently after the write')
      for (const row of theirs.ids.keys()) assert.ok(mine.has(row), 'ExcelJS sees an identifier on row ' + row + ' that SheetJS does not')
      stage = previous
    }
    // The sheet's ranges, read from its XML, before and after each write of a variant run: each must
    // stay or move exactly as the write moved the cells (spreadsheet.checks.ts).
    let ranges: SheetRanges | undefined
    if (info) { try { ranges = await sheetRanges(readFileSync(file), spec.sheet) } catch { /* the XML has no sheet part to read, so there is nothing to compare */ } }
    const rangesAfter = async (change: { kind: 'remove'; r: number; B: number } | { kind: 'add'; n: number; total: boolean } | { kind: 'none' }) => {
      if (!ranges || !info) return
      const now = await sheetRanges(readFileSync(file), spec.sheet)
      sameRanges(ranges, now, spec.sheet, { ...change, c1: info.firstCol + 1, c2: info.lastCol + 1 } as RowChange)
      ranges = now
    }
    let added: { n: number; total: boolean } | undefined
    const addedId = 'phase22-synthetic'
    const ordered = info ? [...info.ids] : []
    const removal = entry.plan === 'remove-first' ? ordered[0] : ordered[ordered.length - 1]
    const operations: Step[] = entry.plan
      ? [{ op: 'remove', id: removal[1] }]
      : [
        { op: 'add', fields: { id: addedId, label: 'New specimen' } },
        { op: 'set', id: addedId, fields: { label: 'Changed specimen' } },
        { op: 'remove', id: addedId },
      ]
    const writeStart = performance.now()
    for (const [index, step] of operations.entries()) {
      const digest = hash(file)
      const prepared = await source.prepare([step])
      restores.push({ restore: prepared.commit().restore, digest })
      const actual = sheetjsCells(file)
      await agree()
      if (entry.plan) {
        const { got, want } = movedUp(baseline, actual, spec.sheet, removal[0] - 1, info!, totals)
        sameCells(got, want)
        const outside = (table: Record<string, string>) => Object.fromEntries(Object.entries(table).filter(([k]) => !k.startsWith(spec.sheet + '!')))
        assert.deepEqual(outside(actual), outside(baseline), 'a removal changed another sheet')
        assert.deepEqual([...listIds(readFileSync(file), info!, await totalRows(readFileSync(file), info!.sheet, info!.header)).values()], ordered.filter(([row]) => row !== removal[0]).map(([, id]) => id))
        const hasTotal = (totals.get(spec.sheet) ?? []).some(t => t.r === info!.bottom)
        await rangesAfter(info!.ids.size === 1 ? { kind: 'none' } : { kind: 'remove', r: removal[0], B: info!.bottom + (hasTotal ? 1 : 0) })
        continue
      }
      // Cells that are new or now say something else: a Total Row's cell the add moved down is one too.
      if (index < 2) {
        const row = addedAsMeant(baseline, actual, spec.sheet, addedId, step.fields!.label!, totals)
        if (index === 0) added = { n: row, total: (totals.get(spec.sheet) ?? []).some(t => t.r === row - 1) }
        await rangesAfter(index === 0 ? { kind: 'add', n: row, total: added!.total } : { kind: 'none' })
        // A table with a filled-down formula column must carry that formula into the new row. SheetJS
        // drops a formula that has no result yet, so ExcelJS is the reader that can see it.
        if (entry.variant === 'totals-row-table-filled-formula-column' && index === 0 && info && excelReads) await filledFormula(file, spec.sheet, row, info.lastCol + 1, 'ROW()*2')
        continue
      }
      assert.deepEqual(actual, baseline)
      if (added) await rangesAfter({ kind: 'remove', r: added.n, B: added.n + (added.total ? 1 : 0) })
    }
    stage = 'undo'
    const writeMs = Math.round(performance.now() - writeStart)
    const undoStart = performance.now()
    while (restores.length) {
      const saved = restores.pop()!
      saved.restore()
      assert.equal(hash(file), saved.digest, 'undo differed from the original bytes')
    }
    const undoMs = Math.round(performance.now() - undoStart)
    assert.equal(hash(file), initial)
    if (entry.refusal) throw new Error('A required refusal was missing')
    return { status: 'working', steps: entry.plan ? 1 : 3, reason: rows.length + ' rows, read ' + readMs + 'ms, writes ' + writeMs + 'ms', timings: { readMs, writeMs, undoMs } }
  } catch (error) {
    // What a person's Undo would do: put back every write that landed before the one that stopped.
    while (restores.length) { try { restores.pop()!.restore() } catch { /* the hash check below reports it */ } }
    const details = error && typeof error === 'object' && 'details' in error ? (JSON.stringify(error.details) ?? '').slice(0, 1000) : ''
    const reason = String(error) + (details ? ' ' + details : '')
    if (hash(file) !== initial) return { status: 'damaged', reason, stage }
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (entry.refusalText && !new RegExp(entry.refusalText, 'i').test(reason)) return { status: 'failed', reason: 'Wrong refusal: ' + reason }
    if ((entry.refusal ?? ['contract', 'read-only', 'unreadable']).includes(code)) return { status: 'refused', reason: code + ': ' + reason, stage }
    // Any other engine error that left the file as it was is the engine declining the write with a
    // reason (REQ-058 criterion 3.4); only an error that isn't the engine's own is a failure.
    if ((entry.auto || entry.variant) && code && stage === 'write' && error instanceof Error && error.name !== 'AssertionError') return { status: 'refused', reason: code + ': ' + reason, stage }
    return { status: 'failed', reason, stage }
  }
}
/** Every generated variant of a workbook that works, each through the same add, change, remove and undo, plus a removal of the first and of the last row. */
async function exerciseVariants(input: Input): Promise<CaseResult> {
  const { entry, fixture, scratch } = input
  if (entry.table) return { status: 'skipped', reason: 'the list is found through an Excel table, so its header row is the table\'s; not varied', stage: 'proposal' }
  if (!input.baseWorks) {
    mkdirSync(join(scratch, 'base'), { recursive: true })
    const base = await exercise({ entry: { ...entry }, fixture, scratch: join(scratch, 'base') })
    if (base.status !== 'working') return { status: 'skipped', reason: 'the file itself does not work (' + base.status + '), so there is nothing to vary', stage: 'proposal' }
  }
  // The base run settled the contract (it was proposed from the file's first list for a collection file).
  const settled = { ...entry }
  if (entry.auto) {
    const found = propose(fixture!)
    if (typeof found === 'string') return { status: 'skipped', reason: found, stage: 'proposal' }
    Object.assign(settled, { sheet: found.sheet, header: found.header, id: found.id, label: found.label })
  }
  const spec = contract(settled)
  const bytes = readFileSync(fixture!)
  const info = listInfo(bytes, spec.sheet, spec.headerRow, spec.fields.id.column, spec.fields.label.column, await totalRows(bytes, spec.sheet, spec.headerRow))
  if (!info) return { status: 'skipped', reason: 'no list for the independent reader to vary', stage: 'proposal' }
  const cases: Array<[string, Buffer, Entry['plan']]> = [
    ...(info.ids.size > 1 ? [['remove-first-row', bytes, 'remove-first'], ['remove-last-row', bytes, 'remove-last']] as Array<[string, Buffer, Entry['plan']]> : []),
    ...(await makeVariants(bytes, info)).map(([name, file]): [string, Buffer, Entry['plan']] => [name, file, undefined]),
  ]
  const results: NonNullable<CaseResult['variants']> = []
  for (const [name, file, plan] of cases) {
    const dir = join(scratch, 'variant-' + results.length)
    mkdirSync(dir, { recursive: true })
    const path = join(dir, 'variant.xlsx')
    writeFileSync(path, file)
    const result = await exercise({ entry: { ...settled, auto: false, name, variant: name, plan }, fixture: path, scratch: dir })
    results.push({ name, status: result.status, stage: result.stage, reason: result.reason?.slice(0, 2500) })
  }
  const worst = ['damaged', 'failed', 'refused', 'skipped', 'working'].find(status => results.some(r => r.status === status))
  return { status: worst === 'refused' || worst === 'skipped' || !worst ? 'working' : worst as CaseResult['status'], steps: results.length, variants: results, reason: results.length + ' variants' }
}
const run = (input: Input) => input.variants ? exerciseVariants(input) : exercise(input)
run(JSON.parse(readFileSync(0, 'utf8'))).then(result => process.stdout.write(JSON.stringify(result))).catch(error => {
  process.stderr.write(String(error))
  process.exitCode = 1
})
