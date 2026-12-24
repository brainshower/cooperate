import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { SourceDeclaration } from '../../shared/actionSchema'
import { BRAND } from '../../shared/brand'
import { checkSourceFile, openFileSource, openSpreadsheet, spreadsheetFormat } from './formats'

let root: string
const declaration: SourceDeclaration = { title: 'People', meaning: 'People on the board', kind: 'spreadsheet', formats: ['xlsx', 'csv', 'tsv', 'ods'], access: 'read-write', contract: 'sources/people.json' }
const contract = { sheet: 'List', headerRow: 1, identifier: 'id', fields: { id: { type: 'text', column: 'ID' } } }
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'source-format-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('T-U-008 routes the declared formats and lists accepted formats on refusal', async () => {
  for (const [format, delimiter] of [['csv', ','], ['tsv', '\t']]) {
    const path = join(root, 'people.' + format)
    writeFileSync(path, `ID${delimiter}Name\na${delimiter}Ann\n`)
    expect(await openSpreadsheet(path, declaration, contract).read()).toStrictEqual([{ id: 'a', fields: { id: 'a' } }])
  }
  expect(openSpreadsheet(join(root, 'people.xlsx'), declaration, contract).spec()).toMatchObject({ sheet: 'List' })
  expect(openSpreadsheet(join(root, 'people.ODS'), declaration, contract).spec()).toMatchObject({ format: 'ods' })
  expect(() => spreadsheetFormat('people.pdf', declaration)).toThrow(/^People accepts xlsx, csv, tsv, ods files\.$/)
})

it('T-U-009 refuses Numbers with export instructions, including a renamed file at the engine check', async () => {
  expect(() => spreadsheetFormat('people.numbers', declaration)).toThrow(new RegExp(`^${BRAND.name} can't read Numbers files\\. In Numbers, choose File ▸ Export To ▸ Excel…, then choose the exported file\\.$`))
  const renamed = join(root, 'people.xlsx')
  copyFileSync(join(process.cwd(), 'src/test/fixtures/spreadsheet-format.numbers'), renamed)
  await expect(checkSourceFile(renamed, declaration, contract)).rejects.toMatchObject({ code: 'contract' })
})

it('T-U-038 exposes the common engine methods, format and access, and discovers typed samples in every Phase A format', async () => {
  const XLSX = await import('xlsx')
  for (const format of ['csv', 'tsv', 'ods', 'xlsx'] as const) {
    const path = join(root, 'people.' + format)
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['ID', 'Age'], ['Ada', 35], ['Bela', 42]]), 'List')
    if (format === 'csv' || format === 'tsv') writeFileSync(path, ['ID,Age','Ada,35','Bela,42'].join('\n').replaceAll(',', format === 'csv' ? ',' : '\t'))
    else writeFileSync(path, XLSX.write(book, { bookType: format, type: 'buffer' }))
    const definition = { ...contract, fields: { ...contract.fields, age: { type: 'number', column: 'Age' } } }
    const engine = openSpreadsheet(path, declaration, definition)
    for (const method of ['spec','read','discover','snapshot','check','prepare','write'] as const) expect(typeof engine[method]).toBe('function')
    expect(engine.spec()).toMatchObject({ kind: 'spreadsheet', format, file: 'people.' + format, access: format === 'ods' ? 'read' : 'read-write' })
    expect(await engine.discover()).toMatchObject({ sheets: format === 'csv' || format === 'tsv' ? [] : ['List'],
      types: { ID: 'text', Age: 'number' }, samples: { ID: ['Ada','Bela'], Age: [35,42] } })
  }
})

it('T-U-010 routes JSONC, JSON, YAML and Markdown sources through checked writes and undo', async () => {
  const cases = [
    ['notes.json', '[{"id":"a"}]'],
    ['notes.jsonc', '[/* note */{"id":"a"},]'],
    ['notes.yml', '- id: a\n'],
    ['notes.yaml', '- id: a\n'],
    ['Notes', '---\nid: a\n---\ntext\n'],
  ]
  for (const [name, original] of cases) {
    const path = join(root, name)
    const folder = name === 'Notes'
    const file = folder ? join(path, 'first.md') : path
    if (folder) mkdirSync(path)
    writeFileSync(file, original)
    const source: SourceDeclaration = folder
      ? { title:'Notes', meaning:'Notes', kind:'markdown-folder', contract:'notes.json', access:'read-write' }
      : { title:'Notes', meaning:'Notes', kind:'records-file', formats:['json','yaml'], contract:'notes.json', access:'read-write' }
    const contract = {identifier:'id', fields:{id:{type:'text'}}}
    const engine = openFileSource(path,source,contract)
    expect(engine.spec()).toMatchObject({kind:source.kind,access:'read-write'})
    expect(await engine.read()).toStrictEqual([{id:'a',fields:{id:'a'}}])
    const prepared = await engine.prepare([{op:'set', id:'a', fields:{id:'b'}}])
    const result = await prepared.commit()
    expect(await engine.read()).toStrictEqual([{id:'b',fields:{id:'b'}}])
    await result.restore()
    expect(readFileSync(file,'utf8')).toBe(original)
  }
})
