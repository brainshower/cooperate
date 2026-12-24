import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { parse as readJsonc } from 'jsonc-parser'
import { jsonConnector, type RecordsContract } from './recordsFile'
import { englishT } from '../../../../shared/i18n'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'records-roundtrip-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('keeps JSONC comments, trailing commas, BOM, CRLF and the original byte snapshot across edits and undo', async () => {
  const path = join(dir, 'books.json')
  const original =
    '\uFEFF{\r\n  // Reading app collection\r\n  "items": [ /* shelf */ {"id":"1","title":"A","vendor":1.00}, ],\r\n}\r\n'
  writeFileSync(path, original)
  const c = jsonConnector(path, {
    format: 'json',
    records: 'items',
    identifier: 'id',
    fields: { id: { type: 'text' }, title: { type: 'text' } },
  })
  expect(c.discover()).toMatchObject({
    columns: ['id', 'title', 'vendor'],
    types: { vendor: 'number' },
    samples: { vendor: [1] },
  })
  c.read()
  const none = await c.prepare([])
  none.commit()
  expect(readFileSync(path, 'utf8')).toBe(original)
  const p = await c.prepare([{ op: 'set', id: '1', fields: { title: 'B' } }]),
    result = p.commit()
  expect(readFileSync(path, 'utf8')).toBe(original.replace('"title":"A"', '"title":"B"'))
  expect(readJsonc(readFileSync(path, 'utf8').slice(1)).items[0].title).toBe('B')
  result.restore()
  expect(readFileSync(path, 'utf8')).toBe(original)
})

it('discovers the actual books contract and inspects supplied bytes without rereading the source', () => {
  const source = new URL('../fixtures/samples/books/books.json', import.meta.url)
  const bytes = readFileSync(source),
    path = join(dir, 'missing.json')
  const contract: RecordsContract = JSON.parse(
    readFileSync(
      new URL('../fixtures/extensions/books/sources/books.contract.json', import.meta.url),
      'utf8',
    ),
  )
  const c = jsonConnector(path, contract)
  expect(c.discoverBytes(bytes)).toMatchObject({ records: 'books', count: 3 })
  const report = c.inspectRows(bytes)
  expect(report.problems).toEqual([])
  expect(report.rows[0].fields.authors).toEqual(['Mara Ellison'])
})

it('an external replacement between check and by-position removal or between no-op prepare and commit refuses', async () => {
  const path = join(dir, 'list.json'),
    original = '[{"title":"Requires an identifier"}]'
  writeFileSync(path, original)
  const c = jsonConnector(path, {
    format: 'json',
    identifier: 'id',
    fields: { id: { type: 'text', required: true }, title: { type: 'text' } },
  })
  expect(c.check()[0]).toMatchObject({ row: 0 })
  const p = await c.prepare([])
  writeFileSync(path, original + '\n')
  expect(() => p.commit()).toThrow(expect.objectContaining({ code: 'changed-since' }))
  await expect(c.prepare([{ op: 'remove', row: 0 }])).rejects.toMatchObject({ code: 'changed-since' })
})

it('repairs only explicitly reported rows and prevents a runner preflight from replacing the user’s checked fingerprint',async()=>{
  const path=join(dir,'list.json'),text='[{"id":"dup"},{"id":"Dup"},{"id":"unique"}]'
  writeFileSync(path,text)
  const c=jsonConnector(path,{format:'json',identifier:'id',fields:{id:{type:'text'}}})
  const step=[{op:'remove',row:0}]
  c.read();c.check({remember:false})
  await expect(c.prepare(step)).rejects.toMatchObject({code:'invalid-plan'})
  expect(c.check().map(p=>'row' in p?p.row:null)).toEqual([0,1])
  writeFileSync(path,text+'\n');c.check({remember:false})
  await expect(c.prepare(step)).rejects.toMatchObject({code:'changed-since'})
  c.read();c.check()
  const p=await c.prepare(step),applied=p.commit()
  expect(c.read().map(r=>r.id)).toEqual(['Dup','unique'])
  applied.restore();expect(readFileSync(path,'utf8')).toBe(text+'\n')
})

it.each(['json','yaml'] as const)('refuses invalid UTF-8 before parsing or rewriting unrelated producer bytes in %s',async format=>{
  const name='producer.'+format,path=join(dir,name)
  const bytes=Buffer.concat([Buffer.from('[{"id":"A","opaque":"'),Buffer.from([0xc3,0x28]),Buffer.from('"}]')])
  writeFileSync(path,bytes)
  const c=jsonConnector(path,{format,identifier:'id',fields:{id:{type:'text'}}})
  const problem={code:'contract',message:englishT('engines:records.invalidUtf8', { file: name })}
  expect(()=>c.read()).toThrow(expect.objectContaining(problem))
  expect(()=>c.discoverBytes(bytes)).toThrow(expect.objectContaining(problem))
  await expect(c.prepare([{op:'set',id:'A',fields:{id:'B'}}])).rejects.toMatchObject(problem)
  expect(readFileSync(path)).toEqual(bytes)
})
