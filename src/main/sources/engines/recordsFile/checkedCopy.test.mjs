import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { jsonConnector } from './recordsFile'
import { englishT } from '../../../../shared/i18n'
let root, path
const original =
  '\uFEFF{\r\n  "version": 2,\r\n  "meta": {"date": "2020-01-01"},\r\n  "outside": "fixed",\r\n  "books": [\r\n    {"id":"a", "name":"First"},\r\n    {"id":"b", "name":"Second"}\r\n  ]\r\n}\r\n'
const first = '{"id":"a", "name":"First"}'
const plan = [{ op: 'set', id: 'b', fields: { name: 'Changed' } }]
const contract = {
  format: 'json',
  records: 'books',
  identifier: 'id',
  fields: { id: { type: 'text', required: true }, name: { type: 'text' } },
  fileFields: { date: { path: 'meta.date', onWrite: 'today', type: 'date' } },
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'record-check-copy-'))
  path = join(root, 'books.json')
  writeFileSync(path, original)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))
it.each([
  ['untouched sibling', (s) => s.replace('First', 'Other'), ['a']],
  ['spelling of untouched tokens', (s) => s.replace(first, '{"id":"a","name":"First"}'), [englishT('engines:records.differs.itsText', { id: 'a' })]],
  ['changed row', (s) => s.replace('Changed', 'other'), ['b']],
  ['number of rows', (s) => s.replace(first + ',', ''), [englishT('engines:records.differs.recordCount', { now: '1', expected: '2' }), 'b']],
  [
    'adding outside data',
    (s) => s.replace('"fixed"', '"other"'),
    [englishT('engines:records.differs.outsideValues'), englishT('engines:records.differs.outsideText')],
  ],
  ['outside whitespace', (s) => s.replace('"outside":', '"outside" :'), [englishT('engines:records.differs.outsideText')]],
  ['incorrect modified day', (s) => s.replace('2026-11-26', '2025-01-01'), [englishT('engines:records.differs.fileField', { field: 'date' })]],
  ['removed BOM', (s) => s.slice(1), [englishT('engines:records.differs.lineEnding')]],
  [
    'removed last newline',
    (s) => s.trimEnd(),
    [englishT('engines:records.differs.outsideText'), englishT('engines:records.differs.lineEnding')],
  ],
])('prepare refuses %s before returning any committable object', async (_name, corrupt, details) => {
  const c = jsonConnector(path, contract)
  c.read()
  const verify = () => {
    throw Error('a damaged copy reached external verification')
  }
  await expect(
    c.prepare(plan, {
      today: '2026-11-26',
      tamper: (p) => writeFileSync(p, corrupt(readFileSync(p, 'utf8'))),
      verify,
    }),
  ).rejects.toMatchObject({
    code: 'check-failed',
    message: englishT('engines:records.wroteUnmeant'),
    details,
  })
  expect(readFileSync(path, 'utf8')).toBe(original)
  expect(readdirSync(root)).toEqual(['books.json'])
})
it('committed, discarded and failed prepared writes cannot be reused and undo restores fingerprint and bytes', async () => {
  const c = jsonConnector(path, contract)
  c.read()
  const staged = await c.prepare(plan, { today: '2026-11-26' })
  const result = staged.commit()
  expect(staged.changed).toEqual(['b'])
  expect(result.changed).toEqual(['b'])
  expect(() => staged.commit()).toThrow(englishT('engines:records.alreadyState', { state: 'committed' }))
  staged.discard()
  result.restore()
  expect(readFileSync(path, 'utf8')).toBe(original)
  const discarded = await c.prepare(plan)
  discarded.discard()
  discarded.discard()
  expect(() => discarded.commit()).toThrow(englishT('engines:records.alreadyState', { state: 'discarded' }))
  const conflicted = await c.prepare(plan)
  writeFileSync(path, original + '\r\n')
  expect(() => conflicted.commit()).toThrow(expect.objectContaining({ code: 'changed-since' }))
  expect(() => conflicted.commit()).toThrow(englishT('engines:records.alreadyState', { state: 'discarded' }))
  expect(readFileSync(path, 'utf8')).toBe(original + '\r\n')
})

it.each(['json', 'yaml'])('creates the optional file date parent on the first %s write', async (format) => {
  const file = join(root, 'dated.' + format),
    c = jsonConnector(file, { ...contract, format })
  const text =
    format === 'json'
      ? '{"books":[{"id":"b","name":"Untouched"}],"version":2}'
      : 'books:\n  - id: b\n    name: Untouched\nversion: 2\n'
  writeFileSync(file, text)
  expect(c.fileFields()).toEqual({ date: null })
  const changed = await c.prepare(plan, { today: '2026-11-26' })
  const result = changed.commit()
  expect(c.fileFields()).toEqual({ date: '2026-11-26' })
  result.restore()
  expect(readFileSync(file, 'utf8')).toBe(text)
})

it('refuses a touched record with duplicate member names before writing, with the exact offending path',async()=>{
  const text='{"books":[{"id":"b","name":"first","name":"second"}]}'
  writeFileSync(path,text)
  const c=jsonConnector(path,{...contract,fileFields:{}})
  await expect(c.prepare(plan)).rejects.toMatchObject({code:'contract',message:englishT('engines:records.recordKeyTwice', { what: 'The record b', key: 'name' }),details:['name']})
  expect(readFileSync(path,'utf8')).toBe(text)
})
const yamlComments='books:\n  # Group A\n  - id: a\n    name: First\n  # Group B\n  - id: b\n    name: Second\n\n  # Group C\n  - id: c\n    name: Third # Quiet\n'
it.each([
  ['# Group B','# Other B',englishT('engines:records.differs.commentsAbove', { id: 'b' })],
  ['Third # Quiet','Third # Noisy',englishT('engines:records.differs.itsText', { id: 'c' })],
  ['Changed\n\n  # Group C','Changed\n  # Group C',englishT('engines:records.differs.commentsAfter', { id: 'b' })],
])('prepare detects corruption at the precise YAML boundary %s',async(from,to,fault)=>{
  const source=join(root,'source.yaml')
  writeFileSync(source,yamlComments)
  const c=jsonConnector(source,{...contract,format:'yaml',fileFields:{}});c.read()
  const stages=()=>{throw Error('a damaged YAML copy reached external verification')}
  await expect(c.prepare(plan,{verify:stages,tamper:tmp=>{const s=readFileSync(tmp,'utf8');expect(s).toContain(from);writeFileSync(tmp,s.replace(from,to))}})).rejects.toMatchObject({code:'check-failed',details:expect.arrayContaining([fault])})
  expect(readFileSync(source,'utf8')).toBe(yamlComments)
  expect(readdirSync(root).sort()).toEqual(['books.json','source.yaml'])
})

it('creates a private checked copy and preserves read-only metadata around file and record edits',async()=>{
  const c=jsonConnector(path,{...contract,fileFields:{...contract.fileFields,version:{path:'version',type:'number'}}})
  const checked=await c.prepare(plan,{today:'2026-11-26',tamper:tmp=>expect(statSync(tmp).mode & 0o777).toBe(0o600)})
  checked.commit()
  expect(c.fileFields()).toEqual({date:'2026-11-26',version:2})
  expect(readFileSync(path,'utf8')).toBe(original.replace('2020-01-01','2026-11-26').replace('Second','Changed'))
})

it('names scalar records by their reported position when repairing a non-record',async()=>{
  writeFileSync(path,'{"books":[17]}')
  const c=jsonConnector(path,{...contract,fileFields:{}})
  expect(c.check().length).toBeGreaterThan(0)
  await expect(c.prepare([{op:'set',row:0,fields:{name:'Repaired'}}])).rejects.toMatchObject({code:'contract',message:expect.stringMatching(/at row 0.*isn.t a record/)})
})

it('reports all details of a new duplicate, alongside existing unrelated records',async()=>{
  writeFileSync(path,original.replace(first,'{"id":"unrelated","name":"Other"}, '+first))
  const c=jsonConnector(path,{...contract,fileFields:{}})
  c.read()
  await expect(c.prepare([{op:'set',id:'b',fields:{id:'a'}}])).rejects.toMatchObject({code:'contract',details:expect.arrayContaining([{id:'a',field:'id',problem:englishT('engines:shared.usedTwice')}])})
})

it('keeps an unchanged malformed row repairable and explains new problems on the touched row',async()=>{
  writeFileSync(path,'{"books":[{"id":"already-bad"},{"id":"b","name":"Valid"}]}')
  const c=jsonConnector(path,{...contract,fields:{id:{type:'text',required:true},name:{type:'text',required:true}},fileFields:{}})
  await expect(c.prepare([{op:'set',id:'b',fields:{name:null}}])).rejects.toMatchObject({code:'contract',details:[{id:'b',field:'name',problem:expect.any(String)}]})
  const clear=await c.prepare([{op:'set',id:'b',fields:{name:'Still valid'}}]);clear.discard()
})

it('detects a changed line-ending convention even where a rewrite changed the entire records container',async()=>{
  writeFileSync(path,'[\r\n  {"id":"b", "name":"Before"}\r\n]')
  const c=jsonConnector(path,{...contract,records:'',fileFields:{}})
  await expect(c.prepare(plan,{tamper:tmp=>writeFileSync(tmp,readFileSync(tmp,'utf8').replaceAll('\r\n','\n'))})).rejects.toMatchObject({code:'check-failed',details:expect.arrayContaining([englishT('engines:records.differs.lineEnding')])})
})

it('keeps an escaped but unchanged file date and accepts records whose metadata follows the array',async()=>{
  const before='{"books":[{"id":"b","name":"Second"}],"meta":{"date":"\\u0032026-11-26"},"other":2}'
  writeFileSync(path,before)
  const c=jsonConnector(path,contract)
  ;(await c.prepare(plan,{today:'2026-11-26'})).commit()
  expect(readFileSync(path,'utf8')).toBe(before.replace('Second','Changed'))
  ;(await c.prepare([{op:'set',id:'b',fields:{name:'A much longer changed name'}}],{today:'2026-11-27'})).commit()
  expect(readFileSync(path,'utf8')).toBe('{"books":[{"id":"b","name":"A much longer changed name"}],"meta":{"date":"2026-11-27"},"other":2}')
})

it('preserves the boundary between trivia immediately before and after the records',async()=>{
  const before='{"books":  [{"id":"b","name":"Second"}] ,"extra":2}'
  writeFileSync(path,before)
  const c=jsonConnector(path,{...contract,fileFields:{}})
  await expect(c.prepare(plan,{tamper:tmp=>writeFileSync(tmp,readFileSync(tmp,'utf8').replace('"books":  [','"books":   [').replace('] ,','],'))})).rejects.toMatchObject({code:'check-failed',details:[englishT('engines:records.differs.outsideText')]})
})

it('identifies the intended file field when its path crosses a scalar',async()=>{
  writeFileSync(path,'{"books":[{"id":"b","name":"Second"}],"meta":false}')
  await expect(jsonConnector(path,contract).prepare(plan)).rejects.toMatchObject({code:'contract',message:"The file field date: meta in the file isn't an object, so it can't hold meta.date."})
})

it('reports the missing identifier by its one-based position among YAML records when the checker refuses corruption',async()=>{
  const file=join(root,'sort.yaml'), source='books:\n  - id: b\n    name: Second\n  - name: Missing\n    # Tail\n'
  writeFileSync(file,source)
  const c=jsonConnector(file,{...contract,format:'yaml',fileFields:{}})
  await expect(c.prepare(plan,{tamper:tmp=>writeFileSync(tmp,readFileSync(tmp,'utf8').replace('# Tail','# Different'))})).rejects.toMatchObject({code:'check-failed',details:expect.arrayContaining([englishT('engines:records.differs.itsText', { id: 'record 2' })])})
})

it('rejects a YAML copy that has no item spans even if it still parses into the expected rows',async()=>{
  const file=join(root,'rows.yaml')
  writeFileSync(file,'books:\n  - id: b\n    name: Second\n')
  const c=jsonConnector(file,{...contract,format:'yaml',fileFields:{}})
  await expect(c.prepare(plan,{tamper:tmp=>writeFileSync(tmp,'books: [{id: b, name: Changed}]\n')})).rejects.toMatchObject({code:'check-failed',details:expect.arrayContaining([englishT('engines:records.differs.recordsText')])})
})

it('discards only a ready proposal; discarding a committed proposal retains its committed state',async()=>{
  const proposal=await jsonConnector(path,contract).prepare(plan)
  proposal.commit()
  proposal.discard()
  expect(()=>proposal.commit()).toThrow(englishT('engines:records.alreadyState', { state: 'committed' }))
})

it('rejects a YAML record map borrowing entries through a merge key',()=>{
  const file=join(root,'borrowed.yml')
  writeFileSync(file,'defaults: &base\n  first: {name: One}\nbooks:\n  <<: *base\n  another: {name: Two}\n')
  const c=jsonConnector(file,{format:'yaml',records:'books',keyedBy:'id',fields:{id:{type:'text'},name:{type:'text'}}})
  expect(()=>c.read()).toThrow(expect.objectContaining({code:'contract',message:"The records in borrowed.yml take some records from elsewhere (<<), so they can't be told apart from shared ones."}))
})

it('compares object member keys separately from their values',async()=>{
  writeFileSync(path,'{"books":{"a":{"name":"First"},"b":{"name":"Second"}}}')
  const c=jsonConnector(path,{format:'json',records:'books',keyedBy:'id',fields:{id:{type:'text'},name:{type:'text'}}})
  await expect(c.prepare(plan,{tamper:tmp=>writeFileSync(tmp,readFileSync(tmp,'utf8').replace('"b":','"c":'))})).rejects.toMatchObject({code:'check-failed',details:['c']})
})

it('reports an altered comment immediately above the first named YAML item',async()=>{
  const file=join(root,'notes.yml'),s='books:\n  # First group\n  - id: a\n    name: A\n  - id: b\n    name: B\n'
  writeFileSync(file,s)
  const c=jsonConnector(file,{...contract,format:'yaml',fileFields:{}})
  await expect(c.prepare(plan,{tamper:tmp=>writeFileSync(tmp,readFileSync(tmp,'utf8').replace('First group','Wrong group'))})).rejects.toMatchObject({code:'check-failed',details:expect.arrayContaining([englishT('engines:records.differs.commentsAbove', { id: 'a' })])})
})

it.each([
  ['', 'Third\n', 'Third \n'],
  ['\n', 'Third\n', 'Third\n\n'],
])('an untouched last YAML body may gain one separator when an item follows it, but keeps its remaining text (%j)',async(finalEol,from,to)=>{
  const file=join(root,'append.yml')
  const before='books:\n  - id: b\n    name: Second\n  - id: c\n    name: Third'+finalEol
  writeFileSync(file,before)
  const c=jsonConnector(file,{...contract,format:'yaml',fileFields:{}})
  const add=[{op:'add',fields:{id:'d',name:'Fourth'}}]
  const ok=await c.prepare(add);ok.discard()
  await expect(c.prepare(add,{tamper:tmp=>{
    const s=readFileSync(tmp,'utf8');expect(s).toContain(from)
    writeFileSync(tmp,s.replace(from,to))
  }})).rejects.toMatchObject({code:'check-failed',details:expect.arrayContaining([englishT('engines:records.differs.itsText', { id: 'c' })])})
  expect(readFileSync(file,'utf8')).toBe(before)
})

it('falls back to record 1 when an unnamed first YAML row loses its leading comment',async()=>{
  const file=join(root,'missing-id.yml')
  writeFileSync(file,'books:\n  # First group\n  - name: First\n  - id: b\n    name: B\n')
  const c=jsonConnector(file,{...contract,format:'yaml',fileFields:{}})
  await expect(c.prepare(plan,{tamper:tmp=>writeFileSync(tmp,readFileSync(tmp,'utf8').replace('First group','Wrong group'))})).rejects.toMatchObject({code:'check-failed',details:expect.arrayContaining([englishT('engines:records.differs.commentsAbove', { id: 'record 1' })])})
})

it.each([
  ['{"name":"Unnamed"}','{"name":"Wrong"}','record 2'],
  ['{"name":"Unnamed"}','{ "name" : "Unnamed" }',englishT('engines:records.differs.itsText', { id: 'record 2' })],
])('identifies an unnamed JSON row by its one-based position when the copy changes its value or bytes',async(from,to,diagnostic)=>{
  writeFileSync(path,'{"books":[{"id":"b","name":"Second"},{"name":"Unnamed"}]}')
  const c=jsonConnector(path,{...contract,fileFields:{}})
  await expect(c.prepare(plan,{tamper:tmp=>writeFileSync(tmp,readFileSync(tmp,'utf8').replace(from,to))})).rejects.toMatchObject({code:'check-failed',details:[diagnostic]})
})

it('reports the next unnamed YAML row when its leading comment was changed',async()=>{
  const source=join(root,'next.yml')
  writeFileSync(source,'books:\n  - id: b\n    name: Second\n  # About the next person\n  - name: Unnamed\n')
  const c=jsonConnector(source,{...contract,format:'yaml',fileFields:{}})
  await expect(c.prepare(plan,{tamper:tmp=>writeFileSync(tmp,readFileSync(tmp,'utf8').replace('About the next person','Altered note'))})).rejects.toMatchObject({code:'check-failed',details:expect.arrayContaining([englishT('engines:records.differs.commentsAbove', { id: 'record 2' })])})
})

it('refuses the missing YAML text span when a truncated copy retains a valid records sequence',async()=>{
  const source=join(root,'truncated.yml')
  writeFileSync(source,'books:\n  - id: b\n    name: Second\n  - id: c\n    name: Third\n')
  const c=jsonConnector(source,{...contract,format:'yaml',fileFields:{}})
  await expect(c.prepare(plan,{tamper:tmp=>writeFileSync(tmp,readFileSync(tmp,'utf8').replace('  - id: c\n    name: Third\n',''))})).rejects.toMatchObject({code:'check-failed',details:expect.arrayContaining([englishT('engines:records.differs.recordCount', { now: '1', expected: '2' }),englishT('engines:records.differs.recordsText')])})
})

it('refuses an altered parent of file metadata without treating the broken copy as the live contract',async()=>{
  const c=jsonConnector(path,contract)
  await expect(c.prepare(plan,{today:'2026-11-26',tamper:tmp=>writeFileSync(tmp,readFileSync(tmp,'utf8').replace('{"date": "2026-11-26"}','17'))})).rejects.toMatchObject({code:'check-failed',details:[englishT('engines:records.differs.outsideValues'),englishT('engines:records.differs.fileField', { field: 'date' })]})
  expect(readFileSync(path,'utf8')).toBe(original)
})

it('identifies the newly added record when two declared write paths cross a scalar',async()=>{
  const c=jsonConnector(path,{...contract,fileFields:{},fields:{...contract.fields,
    details:{type:'text'},subfield:{type:'text',path:'details.title'}}})
  await expect(c.prepare([{op:'add',fields:{id:'new-id',details:'literal',subfield:'child'}}])).rejects.toThrow(englishT('engines:records.what.newRecord', { id: 'new-id' }))
})

it.each([
  ['first','{id: a, name: First}','{id: a, name: "First"}','a'],
  ['later','{id: c, name: Third}','{id: c, name: "Third"}','c'],
])('refuses a lexical change to the %s untouched YAML flow record',async(_where,from,to,id)=>{
  const file=join(root,'flow.yml')
  writeFileSync(file,'books: [{id: a, name: First}, {id: b, name: Second}, {id: c, name: Third}]\n')
  const c=jsonConnector(file,{...contract,format:'yaml',fileFields:{}})
  await expect(c.prepare(plan,{tamper:tmp=>writeFileSync(tmp,readFileSync(tmp,'utf8').replace(from,to))})).rejects.toMatchObject({code:'check-failed',details:[englishT('engines:records.differs.itsText', { id })]})
})
it('checks a newly inserted top-level YAML sequence record with a file header',async()=>{
  const file=join(root,'header.yml')
  writeFileSync(file,'# File header\n- id: a\n  name: First\n')
  const c=jsonConnector(file,{...contract,format:'yaml',records:'',fileFields:{}})
  const write=await c.prepare([{op:'add',fields:{id:'new',name:'New'}}])
  write.commit()
  expect(readFileSync(file,'utf8')).toContain('# File header\n')
  expect(c.read().map(r=>r.id)).toEqual(['a','new'])
})
it('keeps the file without a final newline when an untouched record becomes last',async()=>{
  const file=join(root,'last.yml')
  writeFileSync(file,'books:\n  - id: b\n    name: Second\n  - id: c\n    name: Third')
  const c=jsonConnector(file,{...contract,format:'yaml',fileFields:{}})
  const write=await c.prepare([{op:'remove',id:'c'}])
  write.commit()
  expect(readFileSync(file,'utf8')).toBe('books:\n  - id: b\n    name: Second')
})

it('validates an overlapping file date against the proposed keyed record contents',async()=>{
  writeFileSync(path,'{"books":{"a":{"name":"First"},"b":{"name":"Second"}}}')
  const c=jsonConnector(path,{...contract,keyedBy:'id',fileFields:{date:{path:'books.b.name.day',type:'date',onWrite:'today'}}})
  await expect(c.prepare(plan)).rejects.toThrow(englishT('engines:records.blockedPath', { what: englishT('engines:records.what.fileField', { field: 'date' }), blocked: 'name', path: 'books.b.name.day' }))
})

it('reports only the final newline when the copy adds one to the untouched last YAML record',async()=>{
  const file=join(root,'added-newline.yml')
  writeFileSync(file,'books:\n  - id: b\n    name: Second\n  - id: c\n    name: Third')
  const c=jsonConnector(file,{...contract,format:'yaml',fileFields:{}})
  await expect(c.prepare(plan,{tamper:tmp=>writeFileSync(tmp,readFileSync(tmp,'utf8')+'\n')})).rejects.toMatchObject({code:'check-failed',details:[englishT('engines:records.differs.lineEnding')]})
})
