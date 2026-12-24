import { Buffer } from 'node:buffer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Document, parse as readYaml } from 'yaml'
import { jsonConnector } from './recordsFile'
import { englishT } from '../../../../shared/i18n'

let directory, path
const fields = { id: { type: 'text', required: true }, name: { type: 'text' } }
const contract = { format: 'json', records: 'items', identifier: 'id', fields }
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'records-contract-'))
  path = join(directory, 'source.json')
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

const field = (value) => ({ fields: { ...fields, x: value } })
const keyed = { keyedBy: 'id' }
const settings = [
  [{ format: 'csv' }, englishT('engines:records.formatJsonOrYaml')],
  [
    { records: 8 },
    englishT('engines:records.recordsPath'),
  ],
  [
    { keyedBy: 'code' },
    englishT('engines:records.keyedByField', { field: 'code' }),
  ],
  [{ ...keyed, identifier: 'name' }, englishT('engines:records.keyedIdentifier', { keyedBy: 'id', identifier: 'name' })],
  [
    { ...keyed, fields: { id: { type: 'text', path: 'isbn' } } },
    englishT('engines:records.keyNoPath', { field: 'id' }),
  ],
  [
    { ...keyed, fields: { id: { type: 'number' } } },
    englishT('engines:records.keyText', { field: 'id' }),
  ],
  [{ identifier: 'isbn' }, englishT('engines:shared.identifierNotField', { identifier: 'isbn' })],
  [{ normalize: 'trim' }, englishT('engines:records.normalize')],
  [
    { records: '', check: { path: 'version', equals: 1 } },
    englishT('engines:records.onlyRecords'),
  ],
  [
    { records: '', fileFields: { version: {} } },
    englishT('engines:records.onlyRecords'),
  ],
  [
    field({ type: 'decimal' }),
    englishT('engines:records.fieldType', { field: 'x', type: 'decimal', types: 'text, number, date, choice, yesno, list' }),
  ],
  [field({ type: 'choice' }), englishT('engines:records.choiceNoAllowed', { field: 'x' })],
  [
    field({ type: 'yesno', values: ['maybe'] }),
    englishT('engines:records.yesnoValues', { field: 'x' }),
  ],
  [field({ type: 'text', absent: 'empty' }), englishT('engines:records.absent', { field: 'x' })],
  [
    field({ type: 'text', path: 'values[].a' }),
    englishT('engines:records.eachList', { field: 'x' }),
  ],
  [{ fields: { id: { type: 'list' } } }, englishT('engines:records.identifierOne', { field: 'id' })],
  [{ fileFields: { x: { onWrite: 'yesterday' } } }, englishT('engines:records.onWrite', { field: 'x' })],
  [
    { fileFields: { x: { type: 'number', onWrite: 'today' } } },
    englishT('engines:records.onWriteDate', { field: 'x' }),
  ],
  [{ fileFields: { x: { path: 'values[]' } } }, englishT('engines:records.fileFieldEach', { field: 'x' })],
  [
    { check: { path: 'version' } },
    englishT('engines:records.checkShape'),
  ],
  [field({ type: 'list', path: '   ' }), englishT('engines:records.noPath', { what: 'The field x' })],
  [field({ type: 'list', path: 'a[].b[]' }), englishT('engines:records.pathTwoEach', { what: 'The field x', path: 'a[].b[]' })],
  ...['[].a', 'values..name', 'values.__proto__'].map((path) => [
    field({ type: 'list', path }),
    englishT('engines:records.notAPath', { what: englishT('engines:records.what.field', { field: 'x' }), path }),
  ]),
]
it.each(settings)(
  'invalid declaration reports its specific error before creating the file (%#)',
  (options, message) => {
    const engine = jsonConnector(path, { ...contract, ...options })
    expect(() => engine.create()).toThrow(expect.objectContaining({ code: 'contract', message }))
    expect(readdirSync(directory)).toEqual([])
  },
)

for (const format of ['json', 'yaml']) {
  for (const keyedBy of [undefined, 'id']) {
    it(`creates an empty ${format} ${keyedBy ? 'keyed object' : 'array'} with nested version and day, and refuses overwrite`, () => {
      const engine = jsonConnector(path, {
        ...contract,
        format,
        keyedBy,
        records: 'library.items',
        check: { path: 'meta.version', equals: 2 },
        fileFields: { modified: { path: 'meta.updated', type: 'date', onWrite: 'today' } },
      })
      engine.create()
      const original = readFileSync(path, 'utf8')
      const data = format === 'json' ? JSON.parse(original) : readYaml(original)
      expect(data).toEqual({
        library: { items: keyedBy ? {} : [] },
        meta: { version: 2, updated: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
      })
      expect(engine.read()).toEqual([])
      expect(engine.check()).toEqual([])
      expect(engine.fileFields()).toEqual({ modified: data.meta.updated })
      expect(engine.discover()).toEqual({
        records: 'library.items',
        count: 0, columns: [], types: {}, samples: {},
        keys: [],
        fileKeys: ['library', 'meta'],
        fields: { id: 'id', name: 'name' },
      })
      expect(() => engine.create()).toThrow(
        expect.objectContaining({ code: 'exists', message: englishT('engines:records.exists', { file: 'source.json' }) }),
      )
      expect(readFileSync(path, 'utf8')).toBe(original)
      expect(readdirSync(directory)).toEqual(['source.json'])
    })
  }
}

it('checks all field bounds, mappings, case and whitespace with exact row and values', () => {
  const configured = {
    ...fields,
    amount: { type: 'number', min: 0, max: 2, whole: true },
    ratio: { type: 'number', decimals: 2 },
    email: { type: 'text', format: 'email' },
    status: { type: 'choice', allowed: ['Open', 'Done'] },
    items: { type: 'list', of: 'text', path: 'items[].name' },
    flag: { type: 'yesno', values: ['on', 'off'] },
    date: { type: 'date' },
    fixed: { type: 'text', allowed: ['A'] },
  }
  const rows = [
    {
      id: ' a ',
      amount: 0,
      ratio: 1.236,
      email: 'a@x.co',
      status: ' open ',
      items: [{ name: 7 }],
      flag: ' OFF ',
      date: '2024-02-29',
      fixed: 'A',
    },
    {
      id: 'b',
      amount: 2,
      email: 'bad@example',
      status: 2,
      items: [{ other: 7 }],
      flag: 'maybe',
      date: '2023-02-29',
      fixed: 'B',
    },
    {
      id: 'c',
      amount: 0.5,
      email: 12,
      status: 'Closed',
      items: 'none',
      flag: true,
      date: '2024-13-01',
      fixed: [],
    },
    { id: 'd', amount: -1 },
    { id: 'e', amount: 3 },
    { id: 'f', amount: '1' },
  ]
  writeFileSync(path, JSON.stringify({ items: rows }))
  const engine = jsonConnector(path, { ...contract, fields: configured })
  expect(engine.find(' A ')).toEqual({
    id: 'a',
    fields: {
      id: ' a ',
      name: null,
      amount: 0,
      ratio: 1.24,
      email: 'a@x.co',
      status: 'Open',
      items: ['7'],
      flag: false,
      date: '2024-02-29',
      fixed: 'A',
    },
  })
  expect(engine.find('  ')).toBeUndefined()
  expect(engine.allowed()).toEqual({ status: ['Open', 'Done'] })
  const diagnostics = engine.check().map(({ id, row, field, problem }) => [id, row, field, problem])
  expect(diagnostics).toEqual([
    ['b', 1, 'email', englishT('engines:shared.notEmail')],
    ['b', 1, 'status', englishT('engines:shared.notOneOf', { allowed: 'Open, Done' })],
    ['b', 1, 'items', englishT('engines:shared.notListOfValues')],
    ['b', 1, 'flag', 'not on or off'],
    ['b', 1, 'date', englishT('engines:shared.notADate')],
    ['b', 1, 'fixed', englishT('engines:shared.notOneOf', { allowed: 'A' })],
    ['c', 2, 'amount', englishT('engines:shared.notValidNumber')],
    ['c', 2, 'email', englishT('engines:shared.notEmail')],
    ['c', 2, 'status', englishT('engines:shared.notOneOf', { allowed: 'Open, Done' })],
    ['c', 2, 'items', englishT('engines:records.notAList')],
    ['c', 2, 'date', englishT('engines:shared.notADate')],
    ['c', 2, 'fixed', 'not text'],
    ['d', 3, 'amount', englishT('engines:shared.notValidNumber')],
    ['e', 4, 'amount', englishT('engines:shared.notValidNumber')],
    ['f', 5, 'amount', englishT('engines:records.notANumber')],
  ])
})

it('rounds exact decimal halves toward positive infinity and preserves finite very large magnitudes',()=>{
  writeFileSync(path,'{"items":[{"id":"a","amount":1.005},{"id":"b","amount":-1.005},{"id":"c","amount":1e308},{"id":"d","amount":1e-308}]}')
  const engine=jsonConnector(path,{...contract,fields:{id:{type:'text'},amount:{type:'number',decimals:2}}})
  expect(engine.read().map(r=>r.fields.amount)).toEqual([1.01,-1,1e308,0])
  expect(engine.check()).toEqual([])
})

it.each(['json','yaml'])('reads heterogeneous lists and nonconforming values through their declared %s fields, preserving raw input',format=>{
  const cases = [
    [{type:'list',of:'text'},[true,'two',5],['true','two','5']],
    [{type:'list',of:'number'},[1,2.5],[1,2.5]],
    [{type:'list',of:'number'},[3,'2'],[3,'2'],englishT('engines:records.notListOfNumbers')],
    [{type:'list',of:'number'},[null,3],[null,3],englishT('engines:shared.notListOfValues')],
    [{type:'list'},['first',{}],['first',{}],englishT('engines:shared.notListOfValues')],
    [{type:'list',of:'text'},[[],1],[[],1],englishT('engines:shared.notListOfValues')],
    [{type:'list'},true,true,englishT('engines:records.notAList')],
    [{type:'list',path:'v[].name'},[{}, {name:'ok'}],[undefined,'ok'],englishT('engines:shared.notListOfValues')],
    [{type:'list',path:'v[]'},englishT('engines:records.notAList'),englishT('engines:records.notAList'),englishT('engines:records.notAList')],
    [{type:'list',path:'v[]'},null,null],
    [{type:'list',path:'v[]'},['str',true],['str',true]],
    [{type:'yesno'},'not a boolean','not a boolean',englishT('engines:shared.notYesNo')],
    [{type:'yesno',values:['On','Off']},true,true],
    [{type:'yesno',values:['On','Off']},' on ',true],
    [{type:'yesno',values:['On','Off']},' oFF ',false],
    [{type:'yesno',values:['On','Off']},3,3,'not On or Off'],
    [{type:'text'},[1],null,'not text'],
    [{type:'text'},true,'true'],
    [{type:'choice',allowed:['Blue','Purple']},'   BLUE ','Blue'],
    [{type:'choice',allowed:['Blue','Purple']},false,false,englishT('engines:shared.notOneOf', { allowed: 'Blue, Purple' })],
  ]
  for (const [declaration,value,expected,problem] of cases) {
    const original=JSON.stringify({items:[{id:'record',v:value}]})
    writeFileSync(path,original)
    const c=jsonConnector(path,{...contract,format,fields:{id:fields.id,shown:{path:'v',...declaration}}})
    expect(c.read()[0].fields.shown).toEqual(expected)
    expect(c.check()).toEqual(problem?[{id:'record',row:0,field:'shown',problem}]:[])
    expect(readFileSync(path,'utf8')).toBe(original)
  }
})
it.each(['json','yaml'])('takes only a real civil day, never a timestamp, and keeps years earlier than 0100 in %s',format=>{
  const days=['0001-01-01','0096-02-29','0097-02-29','2024-02-30T13:45:00Z','2025-02-29T23:00:00+03:00','2024-02-29T23:00:00-03:00']
  writeFileSync(path,JSON.stringify({items:days.map((day,i)=>({id:String(i),day}))}))
  const c=jsonConnector(path,{...contract,format,fields:{...fields,day:{type:'date'}}})
  expect(c.check()).toEqual([2,3,4,5].map(i=>({row:i,id:String(i),field:'day',problem:englishT('engines:shared.notADate')})))
  expect(c.read().map(r=>r.fields.day)).toEqual(days)
})

it.each([
  [{fields:{...fields,x:{type:'number',decimals:-1}}},englishT('engines:records.decimals', { field: 'x' })],
  [{fields:{...fields,x:{type:'number',decimals:1.5}}},englishT('engines:records.decimals', { field: 'x' })],
  [{fields:{...fields,x:{type:'number',decimals:'2'}}},englishT('engines:records.decimals', { field: 'x' })],
  [{fileFields:{v:{path:'revision',type:'currency'}}},englishT('engines:records.fileFieldType', { field: 'v', type: 'currency', types: 'text, number, date, choice, yesno, list' })],
  [{fileFields:{v:{path:'meta..bad'}}},englishT('engines:records.notAPath', { what: 'The file field v', path: 'meta..bad' })],
  [{check:{path:'',equals:1}},englishT('engines:records.noPath', { what: 'A check' })],
  [{records:'broken..path'},englishT('engines:records.notAPath', { what: 'The records', path: 'broken..path' })],
  [{fields:{'1':{type:'text'}},keyedBy:1},englishT('engines:records.keyedByField', { field: '1' })],
])('reports the precise configuration diagnostic on the real file entry point %#',(options,message)=>{
  writeFileSync(path,'{"items":[]}')
  expect(()=>jsonConnector(path,{...contract,...options}).read()).toThrow(expect.objectContaining({code:'contract',message}))
})
it.each(['yaml','json'])('returns producer-level values with or without type conversion in %s',format=>{
  const c=jsonConnector(path,{...contract,format,fileFields:{missing:{path:'v.missing'},raw:{path:'v.raw'},typed:{path:'v.choice',type:'choice',allowed:['Accept','Reject']}}})
  writeFileSync(path,'{"items":[],"v":{"raw":{"rev":2},"choice":"ACCEPT"}}')
  expect(c.fileFields()).toEqual({missing:null,raw:{rev:2},typed:'Accept'})
  expect(c.check()).toEqual([])
})
it('required lists and clean zero-decimal values are independent of optional or producer-only field settings',()=>{
  const c=jsonConnector(path,{...contract,fields:{...fields,requiredList:{type:'list',required:true},qty:{type:'number',decimals:0},textWithProducerValues:{type:'text',values:['one']}}})
  writeFileSync(path,JSON.stringify({items:[{id:'A',qty:3.6,requiredList:[],textWithProducerValues:'  '},{id:'B',qty:2,requiredList:[3]}]}))
  expect(c.read().map(r=>r.fields.qty)).toEqual([4,2])
  expect(c.check()).toEqual([{id:'A',field:'requiredList',row:0,problem:'required'}])
})

it('checks positional, no-change and stale-write boundaries separately and identifies the refusal on disk',async()=>{
  const original='{"items":[{"id":"S"},{"id":"s"},{"id":"healthy"}]}'
  writeFileSync(path,original)
  const c=jsonConnector(path,contract)
  const remove={op:'remove',row:0}
  await expect(c.prepare([remove])).rejects.toMatchObject({code:'invalid-plan',message:englishT('engines:records.reportedRowOnly')})
  c.read();c.check()
  await expect(c.prepare([remove,remove])).rejects.toMatchObject({code:'not-found',message:englishT('engines:records.rowRemoved', { row: '0' })})
  await expect(c.prepare([{op:'remove',id:'s'}])).rejects.toMatchObject({code:'duplicate',message:englishT('engines:records.idTwice', { id: 's' })})
  const verification=[]
  const p=await c.prepare([],{verify:(snapshot,changed,extra)=>verification.push({snapshot,changed,extra})})
  expect(verification).toEqual([{snapshot:c.snapshot(),changed:[],extra:{rows:c.read().map((r,row)=>({...r,row}))}}])
  writeFileSync(path,original+'\n')
  expect(()=>p.commit()).toThrow(expect.objectContaining({code:'changed-since',message:englishT('engines:records.changedSinceChecked')}))
  await expect(c.prepare([{op:'remove',id:'healthy'},remove])).rejects.toMatchObject({code:'changed-since',message:englishT('engines:records.changedAfterChecked')})
  await expect(c.prepare([{op:'remove',id:'healthy'}])).rejects.toMatchObject({code:'changed-since',message:englishT('engines:shared.changedSinceRead')})
  expect(readFileSync(path,'utf8')).toBe(original+'\n')
})
it('matches producer codes using the declared case/digits normalization and distinguishes text with no digits',async()=>{
  const original='{"items":[{"id":"Straße"},{"id":"Strasse"},{"id":"book-x2"},{"id":"alpha"},{"id":"bravo"}]}'
  writeFileSync(path,original)
  const c=jsonConnector(path,{...contract,normalize:'digits'})
  expect(c.check()).toEqual([])
  for(const [argument,id] of [['STRASSE','Strasse'],['  ALPHA ','alpha'],['X-2','book-x2']]){
    const p=await c.prepare([{op:'set',id:argument,fields:{name:'changed'}}])
    expect(p.changed).toEqual([id])
    p.discard()
  }
  expect(readFileSync(path,'utf8')).toBe(original)
})
it('lets only the requested field type perform its decimals, yes/no and object-list conversions',async()=>{
  const original='{"items":[{"id":"a","tags":["old"]}]}'
  writeFileSync(path,original)
  const declarations={text:{type:'text',decimals:1,values:['Y','N']},amount:{type:'number',decimals:1},word:{type:'yesno',values:['Y','N']},flag:{type:'yesno'},tags:{type:'list',path:'tags[]'}}
  const c=jsonConnector(path,{...contract,fields:{...fields,...declarations}})
  const p=await c.prepare([{op:'set',id:'a',row:null,fields:{text:2.155,amount:3.56,word:false,flag:true,tags:['new','other']}}])
  const result=p.commit()
  expect(JSON.parse(readFileSync(path,'utf8')).items[0]).toEqual({id:'a',text:2.155,amount:3.6,word:'N',flag:true,tags:['new','other']})
  result.restore()
  await expect(c.prepare([{op:'set',id:'a',fields:{tags:'two'}}])).rejects.toMatchObject({code:'invalid-value',message:englishT('engines:records.plan.takesList', { at: 'Step 1 of the plan', field: 'tags', value: '"two"' })})
  expect(readFileSync(path,'utf8')).toBe(original)
})

it('reports the syntax location inside the file and never mistakes the final line for the error position', () => {
  const text = 'heading: 1\nbooks:\n   - {x: 3, broken: ]}\nafter: something else\n'
  writeFileSync(path, text)
  expect(() => jsonConnector(path, {...contract,format:'yaml'}).read()).toThrow(
    expect.objectContaining({code:'contract',message:expect.stringMatching(/isn't valid YAML \(line 3, column \d+\)/)}),
  )
})

it.each(['json','yaml'])('inspects a mismatched version and declares source key and column ownership for %s', format => {
  const schema={...contract,format,keyedBy:'id',fields:{id:fields.id,shown:{type:'text',path:'title'}},check:{path:'v',equals:2}}
  const raw=Buffer.from('{"v":1,"items":{"alpha":{"title":"first"}}}\n')
  writeFileSync(path,raw)
  const c=jsonConnector(path,schema)
  expect(c.spec()).toMatchObject({kind:'records-file',format,keyedBy:'id',records:'items'})
  expect(()=>c.read()).toThrow(expect.objectContaining({code:'contract'}))
  expect(c.discover()).toMatchObject({count:1,fields:{id:'id',shown:'title'}})
  expect(c.discoverBytes(raw)).toEqual(c.discover())
  expect(c.inspectRows(raw)).toMatchObject({
    columns:{id:'id',shown:'title'},rows:[{id:'alpha',fields:{id:'alpha',shown:'first'}}],
    problems:[{field:'v',problem:englishT('engines:records.checkMismatch', { expected: '2', found: '1' })}],
  })
})
it.each([['json',false,'[]\n'],['json',true,'{}\n'],['yaml',false,'[]\n'],['yaml',true,'{}\n']])('creates an exact top-level %s empty collection (keyed %s)', (format,keyed,expected) => {
  const c=jsonConnector(path,{format,fields,...(keyed?{keyedBy:'id'}:{identifier:'id'})})
  c.create()
  expect(readFileSync(path,'utf8')).toBe(expected)
  expect(c.read()).toEqual([])
})
it('find without an identifier performs no filesystem read, even if a row has a missing identifier',()=>{
  const c=jsonConnector(path,contract)
  for(const v of [null,undefined,NaN,'   '])expect(c.find(v)).toBeUndefined()
  writeFileSync(path,'{"items":[{"name":"blank"}]}')
  expect(c.find('')).toBeUndefined()
})

it.each(['json','yaml'])('refuses to initialize a %s file when a version declaration would populate the new collection', format => {
  const c=jsonConnector(path,{...contract,format,check:{path:'items',equals:[{id:'existing'}]}})
  expect(()=>c.create()).toThrow(expect.objectContaining({code:'check-failed',message:englishT('engines:records.newFileRows')}))
  expect(readdirSync(directory)).toEqual([])
})

it('permits a JSON document whose earlier filename component resembles a JSON Lines extension',()=>{
  const named=join(directory,'books.ndjson.backup.json')
  writeFileSync(named,'{"items":[{"id":"t"}]}')
  expect(jsonConnector(named,contract).read().map(r=>r.id)).toEqual(['t'])
})

it('initialization diagnoses the actual conflicting producer version or file-field path and never leaves a temporary file',()=>{
  for(const [checks,fileFields,message] of [
    [[{path:'meta',equals:10},{path:'meta.n',equals:20}],{}, englishT('engines:records.blockedPath', { what: 'The version check', blocked: 'meta', path: 'meta.n' })],
    [[{path:'meta',equals:10}],{stamp:{type:'date',path:'meta.day',onWrite:'today'}},englishT('engines:records.blockedPath', { what: 'The file field stamp', blocked: 'meta', path: 'meta.day' })],
  ]){
    expect(()=>jsonConnector(path,{...contract,check:checks,fileFields}).create()).toThrow(expect.objectContaining({code:'contract',message}))
    expect(readdirSync(directory)).toEqual([])
  }
})

it('creates YAML metadata using the local day and leaves undeclared file metadata absent',()=>{
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-02-03T01:15:00Z'))
  const offset=vi.spyOn(Date.prototype,'getTimezoneOffset').mockReturnValue(300)
  try {
    jsonConnector(path,{...contract,format:'yaml',fileFields:{
      when:{path:'stamp',type:'date',onWrite:'today'}, producer:{path:'vendor',type:'text'},
    }}).create()
    const text=readFileSync(path,'utf8')
    expect(text).toContain('items: []')
    expect(text).not.toContain('vendor')
    expect(readYaml(text)).toEqual({items:[],stamp:'2027-02-02'})
  } finally {offset.mockRestore();vi.useRealTimers()}
})

it('continues to return file-owned problems after a reported row is removed without a replacement id', async()=>{
  writeFileSync(path,'{"items":[{"id":15,"name":"number ID"},{"name":"blank"}]}')
  const c=jsonConnector(path,contract)
  expect(c.find(15)?.fields.name).toBe('number ID')
  expect(c.check()).toContainEqual(expect.objectContaining({row:1,id:null}))
  await expect(c.prepare([{op:'remove',id:'   '}])).rejects.toMatchObject({code:'not-found'})
  expect(c.read()).toHaveLength(2)
})

it('names the flagged physical position when an anonymous record contains an externally referenced anchor',async()=>{
  const original='items:\n  - id: null\n    title: &retained first\nreference: *retained\n'
  writeFileSync(path,original)
  const c=jsonConnector(path,{...contract,format:'yaml'})
  expect(c.check()).toContainEqual(expect.objectContaining({id:null,row:0,field:'id'}))
  await expect(c.prepare([{op:'remove',row:0}])).rejects.toMatchObject({
    code:'cant-move',message:`The record at row 0 holds values that other parts of ${basename(path)} share (the anchor &retained), so it can't be changed or removed here without changing them too. Change it in the file itself.`,
    details:{anchor:'retained'},
  })
  expect(readFileSync(path,'utf8')).toBe(original)
})

it('refuses to remove an anchored property from a keyed YAML record whose descendant still supplies a value to another part',async()=>{
  const original='items:\n  first:\n    name: First\n    notes: {raw: &shared source}\n  second:\n    name: Second\narchive: *shared\n'
  writeFileSync(path,original)
  const c=jsonConnector(path,{...contract,format:'yaml',keyedBy:'id'})
  await expect(c.prepare([{op:'remove',id:'first'}])).rejects.toMatchObject({
    code:'cant-move',details:{anchor:'shared'},message:`The record first holds values that other parts of ${basename(path)} share (the anchor &shared), so it can't be changed or removed here without changing them too. Change it in the file itself.`,
  })
  expect(readFileSync(path,'utf8')).toBe(original)
})
it('refuses duplicate external keys with the producer filename and first physical key path', async()=>{
  const original='{"version":2,"version":3,"items":[{"id":"first"}]}'
  writeFileSync(path,original)
  const c=jsonConnector(path,contract)
  await expect(c.prepare([{op:'remove',id:'first'}])).rejects.toMatchObject({
    code:'contract',message:englishT('engines:records.fileKeyTwice', { file: 'source.json', key: 'version' }),details:['version'],
  })
  expect(readFileSync(path,'utf8')).toBe(original)
})

it('preserves serializer exceptions and translates an unresolved reordered cross-record alias into a safe refusal',async()=>{
  const text='items:\n  - id: one\n    name: First\n'
  writeFileSync(path,text)
  const engine=jsonConnector(path,{...contract,format:'yaml'})
  const origin=new RangeError('YAML serializer rejected its token range')
  const injected=vi.spyOn(Document.prototype,'toString').mockImplementationOnce(()=>{throw origin})
  try {
    await expect(engine.prepare([{op:'set',id:'one',fields:{name:'Other'}}])).rejects.toBe(origin)
  } finally {injected.mockRestore()}
  const shared='items:\n  - id: one\n    credits:\n      - person: Alex\n        key: &work note\n      - person: Sam\n        key: *work\n'
  writeFileSync(path,shared)
  const catalog=jsonConnector(path,{...contract,format:'yaml',fields:{...fields,people:{type:'list',of:'text',path:'credits[].person'}}})
  await expect(catalog.prepare([{op:'set',id:'one',fields:{people:['Sam','Alex']}}])).rejects.toMatchObject({
    code:'cant-move',message:englishT('engines:records.danglingAlias', { file: 'source.json' }),
    details:{error:expect.stringMatching(/anchor.*before.*alias.*work/i)},
  })
  expect(readFileSync(path,'utf8')).toBe(shared)
})

it('names the original format error when multiple independent YAML documents are present',()=>{
  writeFileSync(path,'---\nitems: [{id: x}]\n---\nitems: [{id: y}]\n')
  expect(()=>jsonConnector(path,{...contract,format:'yaml'}).read()).toThrow(expect.objectContaining({
    code:'contract',message:englishT('engines:records.multipleYaml', { file: 'source.json' }),
    details:{error:expect.stringMatching(/multiple documents/i)},
  }))
})

it('retains the producer’s hexadecimal number style and quotes a changed sexagesimal-looking string',async()=>{
  const text='items:\n  - id: item\n    name: 12:30\n    amount: 0x10\n'
  writeFileSync(path,text)
  const engine=jsonConnector(path,{...contract,format:'yaml',fields:{...fields,amount:{type:'number'}}})
  await engine.write([{op:'set',id:'item',fields:{name:'4:45',amount:23}}])
  expect(readFileSync(path,'utf8')).toBe(text.replace('12:30','"4:45"').replace('0x10','0x17'))
})

it('retains intentional quoting on an unchanged row while adding a plain boolean-looking text value from a later producer example',async()=>{
  const text='items:\n  - id: number-example\n    word: 5\n  - id: producer-example\n    word: yes\n  - id: quoted\n    word: "yes"\n    name: Before\n'
  writeFileSync(path,text)
  const engine=jsonConnector(path,{...contract,format:'yaml',fields:{...fields,word:{type:'text'}}})
  await engine.write([{op:'set',id:'quoted',fields:{name:'After'}},{op:'add',fields:{id:'new',word:'no'}}])
  const output=readFileSync(path,'utf8')
  expect(output).toContain('word: "yes"\n    name: After')
  expect(output).toMatch(/id: new\n +word: no\n$/)
})

it('turns an old YAML date scalar into an actual list instead of coercing a one-item array to the same dated node',async()=>{
  const text='%YAML 1.1\n---\nitems:\n  - id: x\n    weeks: 2025-01-01\n'
  writeFileSync(path,text)
  const engine=jsonConnector(path,{...contract,format:'yaml',fields:{...fields,weeks:{type:'list',of:'text'}}})
  await engine.write([{op:'set',id:'x',fields:{weeks:['2026-03-08']}}])
  expect(readYaml(readFileSync(path,'utf8')).items[0].weeks).toEqual(['2026-03-08'])
})

it('returns actual mapping keys and file-level key lists for root scalar rows',()=>{
  const raw=Buffer.from('[1,2]')
  const engine=jsonConnector(path,{...contract,records:''})
  expect(engine.discoverBytes(raw)).toMatchObject({keys:[],columns:[],fileKeys:[]})
})

it('requires actual string field paths and retains the first nested key when a list suffix has no initial dot',()=>{
  const bad=jsonConnector(path,{...contract,fields:{...fields,data:{path:42,type:'text'}}})
  expect(()=>bad.discoverBytes(Buffer.from('{"items":[]}'))).toThrow(expect.objectContaining({code:'contract'}))
  const raw=Buffer.from('{"items":[{"id":"x","books":[{"author":{"name":"Kai"}}]}]}')
  const engine=jsonConnector(path,{...contract,fields:{...fields,people:{path:'books[]author.name',type:'list',of:'text'}}})
  expect(engine.inspectRows(raw).rows[0].fields.people).toEqual(['Kai'])
})

it.each([
  ['- id: a',false,'[]'],
  ['a: {name: First}',true,'{}'],
  ['items:\n- id: a',false,'items:\n []'],
  ['items:\n  a: {name: First}',true,'items:\n  {}'],
])('deleting the only block record preserves the missing final newline and marks an empty list or map',async(source,keyed,expected)=>{
  writeFileSync(path,source)
  const container=source.startsWith('items:')?'items':''
  const engine=jsonConnector(path,{format:'yaml',records:container,fields,...(keyed?{keyedBy:'id'}:{identifier:'id'})})
  await engine.write([{op:'remove',id:'a'}])
  expect(readFileSync(path,'utf8')).toBe(expected)
})

it('reads raw elements of a root array without inventing discovery field or producer keys',()=>{
  const engine=jsonConnector(path,{...contract,records:''})
  const discovery=engine.discoverBytes(Buffer.from('[null,["ignored"],4]'))
  expect(discovery).toEqual({records:'',count:3,columns:[],types:{},samples:{},keys:[],fileKeys:[],fields:{id:'id',name:'name'}})
})

it('checks the full email token including multi-character local and domain parts',()=>{
  const emails=['a@b.c','alex@house.example',' alice@b.com','me@a.b extra','@@a@b.c','a@b.c@@']
  const raw=Buffer.from(JSON.stringify({items:emails.map((address,i)=>({id:String(i),address}))}))
  const engine=jsonConnector(path,{...contract,fields:{...fields,address:{type:'text',format:'email'}}})
  expect(engine.inspectRows(raw).problems).toEqual([2,3,4,5].map(i=>({id:String(i),row:i,field:'address',problem:englishT('engines:shared.notEmail')})))
})

it('rejects local dates or timestamps supplied through JS wrappers instead of strings',async()=>{
  writeFileSync(path,'{"items":[{"id":"a"}]}')
  const engine=jsonConnector(path,contract)
  for (const date of [new String('2027-03-12'),'2027-03-12T01:15:00Z','x2027-03-12','2027-03-12x'])
    await expect(engine.prepare([{op:'set',id:'a',fields:{name:'b'}}],{today:date})).rejects.toMatchObject({code:'contract'})
})

it('refuses an explicit-complex mapping key with no independently spliceable row',async()=>{
  const source='items:\n  ? key\n  : {name: First}\nother: [yes,no]\n'
  writeFileSync(path,source)
  const engine=jsonConnector(path,{...contract,format:'yaml',keyedBy:'id'})
  expect(engine.read()).toEqual([{id:'key',fields:{id:'key',name:'First'}}])
  await expect(engine.prepare([{op:'set',id:'key',fields:{name:'Other'}}])).rejects.toMatchObject({
    code:'cant-move',message:englishT('engines:records.yamlLayout'),
  })
  expect(readFileSync(path,'utf8')).toBe(source)
})

it('clearing a nested optional field whose parent is absent is a safe no-op',async()=>{
  writeFileSync(path,'{"items":[{"id":"x"}]}')
  const c=jsonConnector(path,{...contract,fields:{...fields,slot:{type:'text',path:'missing.x'}}})
  await c.write([{op:'set',id:'x',fields:{slot:null}}])
  expect(readFileSync(path,'utf8')).toBe('{"items":[{"id":"x"}]}')
})
it('allows removal of an unused nested YAML anchor',async()=>{
  const text='items:\n  - id: a\n    name: &unused value\n  - id: b\n    name: literal\n'
  writeFileSync(path,text)
  const c=jsonConnector(path,{...contract,format:'yaml'})
  await c.write([{op:'remove',id:'a'}])
  expect(readFileSync(path,'utf8')).toBe('items:\n  - id: b\n    name: literal\n')
})
it('identifies the first physical field that deleting two overrides would expose from a merge',async()=>{
  const text='base: &data {b: b1,a: a1}\nitems:\n  - {id: x, <<: *data, a: a2, b: b2}\n'
  writeFileSync(path,text)
  const c=jsonConnector(path,{...contract,format:'yaml',fields:{...fields,a:{type:'text'},b:{type:'text'}}})
  await expect(c.prepare([{op:'set',id:'x',fields:{a:null,b:null}}])).rejects.toMatchObject({code:'cant-move',details:{field:'a'}})
  expect(readFileSync(path,'utf8')).toBe(text)
})
it('treats an inherited quoted << property as ordinary data even alongside an unquoted YAML merge',async()=>{
  const text='base: &data {"<<": original}\nitems:\n  - id: x\n    <<: *data\n'
  writeFileSync(path,text)
  const c=jsonConnector(path,{...contract,format:'yaml',fields:{...fields,literal:{path:'<<',type:'text'}}})
  expect(c.read()[0].fields.literal).toBe('original')
  await c.write([{op:'set',id:'x',fields:{literal:'changed'}}])
  expect(c.read()[0].fields.literal).toBe('changed')
  expect(readFileSync(path,'utf8')).toContain('<<: *data')
})

it('preserves raw scalars and mapped names in clear and add plans even where a prior row uses a different scalar kind',async()=>{
  const original='items:\n  - id: a\n    q: "8"\n    title: no\n'
  writeFileSync(path,original)
  const c=jsonConnector(path,{...contract,format:'yaml',fields:{...fields,q:{type:'number'},title:{type:'text'}}})
  await c.write([{op:'set',id:'a',fields:{q:9}},{op:'add',fields:{id:'next',title:'2:30'}}])
  const text=readFileSync(path,'utf8')
  expect(text).toMatch(/q: 9\n/)
  expect(text).toMatch(/title: "2:30"/)
})

it('includes a YAML parser diagnostic and its line number for a syntax error',()=>{
  writeFileSync(path,'items:\n  - id: one\n    broken: ]\n')
  expect(()=>jsonConnector(path,{...contract,format:'yaml'}).read()).toThrow(expect.objectContaining({
    code:'contract',message:"source.json isn't valid YAML (line 3, column 13). Fix it, or ask the app that writes it to, then try again.",details:{error:expect.stringContaining(']')},
  }))
})

it('can assign a primitive to a present implicit YAML key whose original pair has no value node',async()=>{
  const original='items: [{id: x, ? name}]\n'
  writeFileSync(path,original)
  const c=jsonConnector(path,{...contract,format:'yaml'})
  expect(c.read()[0].fields.name).toBeNull()
  await c.write([{op:'set',id:'x',fields:{name:'assigned'}}])
  expect(c.read()[0].fields.name).toBe('assigned')
})

it.each(['!!bool true','!!str "09"'])('corrects an explicitly tagged nonnumeric scalar into a legitimate YAML number',async tagged=>{
  writeFileSync(path,'items:\n  - id: x\n    amount: '+tagged+'\n')
  const engine=jsonConnector(path,{...contract,format:'yaml',fields:{...fields,amount:{type:'number'}}})
  await engine.write([{op:'set',id:'x',fields:{amount:9}}])
  expect(readFileSync(path,'utf8')).toBe('items:\n  - id: x\n    amount: 9\n')
  expect(engine.read()[0].fields.amount).toBe(9)
})
