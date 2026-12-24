import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { markdownFolder, type MarkdownContract } from './markdownFolder'
import { englishT } from '../../../../shared/i18n'

let folder: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'note-fields-'))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))
const base: MarkdownContract = { identifier: 'id', fields: { id: { type: 'text', required: true } } }
const definitions: MarkdownContract['fields'] = {
  number: { type: 'number', whole: true, min: 0, max: 2 },
  optional: { type: 'number' },
  flag: { type: 'yesno' },
  date: { type: 'date' },
  name: { type: 'text' },
  group: { type: 'choice', allowed: ['red', 'blue'] },
  tags: { type: 'list', of: 'text' },
  nums: { type: 'list', of: 'number' },
  mixed: { type: 'list' },
  required: { type: 'list', required: true },
  email: { type: 'text', format: 'email' },
}
it.each([
  ['number', 0, undefined],
  ['number', 2, undefined],
  ['number', -1, englishT('engines:shared.notValidNumber')],
  ['number', 3, englishT('engines:shared.notValidNumber')],
  ['number', 1.5, englishT('engines:shared.notValidNumber')],
  ['number', '1', englishT('engines:shared.notValidNumber')],
  ['optional', 1.5, undefined],
  ['optional', '1', englishT('engines:shared.notValidNumber')],
  ['optional', -42, undefined],
  ['optional', 28000, undefined],
  ['email', 'multiletter@multidomain.example', undefined],
  ['email', 'space here@domain.test', englishT('engines:shared.notEmail')],
  ['email', 'there@domain.test bad', englishT('engines:shared.notEmail')],
  ['tags', ['first',3], englishT('engines:shared.notListOfValues')],
  ['name', '', undefined],
  ['required', '', 'required'],
  ['flag', false, undefined],
  ['flag', 'false', englishT('engines:shared.notYesNo')],
  ['name', false, 'not text'],
  ['name', 'x', undefined],
  ['date', '2023-02-29', englishT('engines:shared.notADate')],
  ['date', '2024-02-29', undefined],
  ['date', 'x2024-02-29', englishT('engines:shared.notADate')],
  ['date', '2024-02-29T12:00:00', englishT('engines:shared.notADate')],
  ['date', 2024, englishT('engines:shared.notADate')],
  ['date', '2024-13-01', englishT('engines:shared.notADate')],
  ['date', '+012345-01-01', englishT('engines:shared.notADate')],
  ['date', '2024-02-29T12:00:00.000Z', englishT('engines:shared.notADate')],
  ['date', ['2024-02-29'], englishT('engines:shared.notADate')],
  ['group', 'red', undefined],
  ['group', 'Reddish', englishT('engines:shared.notOneOf', { allowed: 'red, blue' })],
  ['tags', ['', 'a'], undefined],
  ['tags', [1], englishT('engines:shared.notListOfValues')],
  ['tags', 'a', englishT('engines:shared.notListOfValues')],
  ['nums', [2], undefined],
  ['nums', ['1'], englishT('engines:shared.notListOfValues')],
  ['mixed', [true, 1, 'a'], undefined],
  ['mixed', [null], englishT('engines:shared.notListOfValues')],
  ['required', [], 'required'],
  ['tags', [], undefined],
  ['name', '', undefined],
  ['name', null, undefined],
  ['email', 'f@x.co', undefined],
  ['email', 'f @x.co', englishT('engines:shared.notEmail')],
  ['email', 'f@x', englishT('engines:shared.notEmail')],
] as const)('checks %s with %j and identifies its exact field and filename', (key, value, reason) => {
  const p = join(folder, 'entry.md')
  const original = '---\nid: A\n' + key + ': ' + JSON.stringify(value) + '\n---\n'
  writeFileSync(p, original)
  const c = markdownFolder(folder, { ...base, fields: { ...base.fields, [key]: definitions[key] } })
  expect(c.read()).toEqual([{ id: 'A', fields: { id: 'A', [key]: value } }])
  expect(c.check()).toEqual(reason ? [{ id: 'A', row: 'entry.md', field: key, problem: reason }] : [])
  expect(readFileSync(p, 'utf8')).toBe(original)
})
it.each([
  [{ identifier: 'unknown', fields: {} }, englishT('engines:markdown.identifierUndeclared')],
  [{ ...base, fields: { id: { type: 'unavailable' } } }, englishT('engines:markdown.unknownFieldType', { field: 'id' })],
  [{ ...base, fields: { id: { type: 'choice' } } }, englishT('engines:markdown.choiceNoAllowed', { field: 'id' })],
  [
    { ...base, fields: { id: { type: 'text', key: '' } } },
    englishT('engines:markdown.ownKey'),
  ],
  [
    { ...base, fields: { id: { type: 'text', key: 'title' }, title: { type: 'text' } } },
    englishT('engines:markdown.ownKey'),
  ],
] as const)('reports invalid mapping %# before reading any source', (contract, reason) => {
  expect(() => markdownFolder(folder, contract)).toThrow(
    expect.objectContaining({ code: 'contract', message: reason }),
  )
})
it('joins exact duplicate snapshot fields and fixes only the checked filename for removal', async () => {
  const a = '---\nid: Tea\n---\nA',
    b = '---\nid: Tea\n---\nB'
  writeFileSync(join(folder, 'one.md'), a)
  writeFileSync(join(folder, 'two.md'), b)
  const bin = mkdtempSync(join(folder, 'trash-'))
  const { desktopTrashOperations } = await import('./trash')
  const c = markdownFolder(
    folder,
    { ...base, body: 'text' },
    desktopTrashOperations(() => ({ files: bin })),
  )
  const fields = [
    { id: 'Tea', text: 'A' },
    { id: 'Tea', text: 'B' },
  ]
  expect(c.snapshot()).toEqual({ Tea: JSON.stringify(fields) })
  const probs = ['one.md', 'two.md'].map((row) => ({
    row,
    id: 'Tea',
    field: 'id',
    problem: englishT('engines:shared.usedTwice'),
  }))
  expect(c.check({ remember: false })).toEqual(probs)
  await expect(c.prepare([{ op: 'remove', row: 'two.md' }])).rejects.toMatchObject({ code: 'invalid-plan' })
  expect(c.check()).toEqual(probs)
  const removed = (await c.prepare([{ op: 'remove', row: 'two.md' }])).commit()
  expect(c.snapshot()).toEqual({ Tea: JSON.stringify(fields[0]) })
  removed.restore()
  expect(c.snapshot()).toEqual({ Tea: JSON.stringify(fields) })
})

it('handles blank and trimmed identifiers, invalid UTF-8 and missing declaration objects',()=>{
  const c=markdownFolder(folder,base),path=join(folder,'one.md')
  writeFileSync(path,'---\nid: "  With spaces  "\n---\n')
  expect(c.read()[0]).toEqual({id:'With spaces',fields:{id:'  With spaces  '}})
  writeFileSync(path,'---\nid: "   "\n---\n')
  expect(c.read()[0].id).toBeNull()
  writeFileSync(path,Buffer.from([0xc3,0x28]))
  expect(c.check()[0]).toMatchObject({id:null,row:'one.md',problem:expect.stringMatching(/encoded data|encoding/i)})
  expect(()=>markdownFolder(folder,{identifier:'id',fields:null} as unknown as MarkdownContract)).toThrow(expect.objectContaining({code:'contract'}))
})
it('a body mapping can reuse a frontmatter key without hijacking the field owning that key',()=>{
  const c=markdownFolder(folder,{identifier:'id',fields:{id:{type:'text',key:'title'},content:{type:'text',key:'title'}},body:'content'})
  writeFileSync(join(folder,'one.md'),'---\ntitle: one\n---\nbody')
  expect(c.discover().fields).toEqual({id:'title',content:'body'})
  expect(c.read()).toEqual([{id:'one',fields:{id:'one',content:'body'}}])
})

it('case folding preserves the distinction between road and street identifiers when uppercasing would create duplicates',async()=>{
  const a=join(folder,'first.md'),b=join(folder,'second.md')
  writeFileSync(a,'---\nid: Straße\n---\n')
  writeFileSync(b,'---\nid: STRASSE\n---\n')
  const c=markdownFolder(folder,base)
  expect(c.check()).toEqual([])
  const staged=await c.prepare([{op:'set',id:'strasse',fields:{id:'Strasse'}}])
  staged.commit()
  expect(readFileSync(a,'utf8')).toBe('---\nid: Straße\n---\n')
  expect(readFileSync(b,'utf8')).toContain('id: Strasse')
})

it('classifies TOML infinities and NaN as invalid numeric data even without optional numeric constraints',()=>{
  const file=join(folder,'nonfinite.md')
  const c=markdownFolder(folder,{...base,fields:{...base.fields,value:{type:'number'}}})
  for(const token of ['+inf','-inf','nan']){
    writeFileSync(file,'+++\nid = "A"\nvalue = '+token+'\n+++\n')
    expect(c.check()).toEqual([{id:'A',row:'nonfinite.md',field:'value',problem:englishT('engines:shared.notValidNumber')}])
  }
})
