import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { jsonConnector } from './recordsFile'
import { englishT } from '../../../../shared/i18n'

let folder
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'producer-contract-')) })
afterEach(() => rmSync(folder, { recursive: true, force: true }))

function records(text, options) {
  const path = join(folder, 'producer.json')
  writeFileSync(path, text)
  return { file: path, engine: jsonConnector(path, { format: 'json', identifier: 'id', records: 'rows', ...options }) }
}

it('assigns repeated producer keys to their enclosing, enclosed or exact public field', () => {
  const { engine } = records('{"rows":{"ada":{"who":{"name":"Ada"},"who":{"name":"Ada"},"place":{"city":"A","city":"B"},"size":1,"size":2,"outside":1,"outside":2,"id":"a","id":"b"}}}', {
    keyedBy: 'id',
    fields: { id:{type:'text'}, name:{type:'text',path:'who.name'}, location:{type:'text',path:'place'}, size:{type:'number'} },
  })
  const duplicate = engine.check().filter(p=>p.problem.includes(' twice'))
  expect(duplicate).toHaveLength(5)
  expect(duplicate).toEqual(expect.arrayContaining([
    { id:'ada', row:'ada', field:'name', problem:englishT('engines:records.keyTwice', { key: 'who' }) },
    { id:'ada', row:'ada', field:'location', problem:englishT('engines:records.keyTwice', { key: 'place.city' }) },
    { id:'ada', row:'ada', field:'size', problem:englishT('engines:records.keyTwice', { key: 'size' }) },
    { id:'ada', row:'ada', field:null, problem:englishT('engines:records.keyTwice', { key: 'outside' }) },
    { id:'ada', row:'ada', field:null, problem:englishT('engines:records.keyTwice', { key: 'id' }) },
  ]))
})

it('retains the producer key on malformed keyed records and reports the physical row to repair', () => {
  const { engine }=records('{"rows":{"A":null,"B":"not a row","C":{"annotation":"   "}}}',{
    keyedBy:'id', fields:{id:{type:'text'},annotation:{type:'text',required:true}},
  })
  expect(engine.read()).toEqual([
    {id:'A',fields:{id:'A',annotation:null}},{id:'B',fields:{id:'B',annotation:null}},{id:'C',fields:{id:'C',annotation:'   '}},
  ])
  expect(engine.check()).toEqual([
    {id:'A',row:'A',field:null,problem:englishT('engines:records.notRecord')},{id:'B',row:'B',field:null,problem:englishT('engines:records.notRecord')},
    {id:'C',row:'C',field:'annotation',problem:'required'},
  ])
})

it('moves list members with matching producer metadata and makes a new object for each new member',async()=>{
  const original='{"rows":[{"id":"A","parts":[{"code":"b","private":7},{"code":"b","private":8},{"code":"c","private":9}]}]}'
  const {engine,file}=records(original,{fields:{id:{type:'text'},parts:{type:'list',of:'text',path:'parts[].code'}}})
  const prepared=await engine.prepare([{op:'set',id:'A',fields:{parts:['c','b','new','b','new']}}])
  const saved=prepared.commit()
  expect(JSON.parse(readFileSync(file,'utf8')).rows[0].parts).toEqual([
    {code:'c',private:9},{code:'b',private:7},{code:'new'},{code:'b',private:8},{code:'new'},
  ])
  saved.restore()
  expect(readFileSync(file,'utf8')).toBe(original)
})

it('checks choice and text constraints independently of empty strings, including both allowed labels',()=>{
  const {engine}=records('{"rows":[{"id":"A","choice":"   ","other":17,"label":"bad"},{"id":"B","choice":""}]}',{
    fields:{id:{type:'text'},choice:{type:'choice',allowed:['A','B'],required:true},other:{type:'choice',allowed:['Yes','No']},label:{type:'text',allowed:['First','Last']}},
  })
  expect(engine.check()).toEqual([
    {id:'A',row:0,field:'choice',problem:englishT('engines:shared.notOneOf', { allowed: 'A, B' })},
    {id:'A',row:0,field:'other',problem:englishT('engines:shared.notOneOf', { allowed: 'Yes, No' })},
    {id:'A',row:0,field:'label',problem:englishT('engines:shared.notOneOf', { allowed: 'First, Last' })},
    {id:'B',row:1,field:'choice',problem:englishT('engines:shared.notOneOf', { allowed: 'A, B' })},
  ])
})

it('distinguishes a producer identifier ending in x from the same number without its check digit',async()=>{
  const {engine,file}=records('{"rows":[{"id":"ABC-2x","note":"keep"},{"id":"2","note":"original"}]}',{
    normalize:'digits',fields:{id:{type:'text'},note:{type:'text'}},
  })
  expect(engine.check()).toEqual([])
  await engine.write([{op:'set',id:'2 X',fields:{note:'Revised'}}])
  expect(JSON.parse(readFileSync(file,'utf8')).rows).toEqual([{id:'ABC-2x',note:'Revised'},{id:'2',note:'original'}])
})

it('stores text and yes/no field representations without applying another field type’s word mapping',async()=>{
  const {engine,file}=records('{"rows":[{"id":"A"}]}',{fields:{id:{type:'text'},boolText:{type:'text',values:['Y','N']},flag:{type:'yesno',values:['Y','N']}}})
  await engine.write([{op:'set',id:'A',fields:{boolText:true,flag:'N'}}])
  expect(JSON.parse(readFileSync(file,'utf8')).rows[0]).toEqual({id:'A',boolText:true,flag:'N'})
  expect(engine.read()[0].fields).toEqual({id:'A',boolText:'true',flag:false})
})

it('supports date-on-write without setting a field type and leaves absent optional lists out of the file',async()=>{
  const {engine,file}=records('{"rows":[{"id":"A","items":["was here"]}]}',{fields:{id:{type:'text'},items:{type:'list'}},fileFields:{updated:{onWrite:'today'}}})
  const {changed}=await engine.write([{op:'set',id:'A',fields:{items:undefined}}],{today:'2026-11-20'})
  expect(changed).toContain('A')
  expect(JSON.parse(readFileSync(file,'utf8'))).toEqual({rows:[{id:'A'}],updated:'2026-11-20'})
})

it('rejects a keyed position that is neither a numeric index nor a literal producer key',async()=>{
  const {engine}=records('{"rows":{"A":{"value":"One"}}}',{keyedBy:'id',fields:{id:{type:'text'},value:{type:'text'}}})
  await expect(engine.prepare([{op:'remove',row:false}])).rejects.toMatchObject({code:'invalid-plan',message:"Step 1 of the plan: false isn't a row. Use the row check() gives for the record."})
})

it('retains a producer’s signed zero unless the contract declares rounding',()=>{
  const {engine}=records('{"rows":[{"id":"A","unrounded":-0,"rounded":-0}]}',{
    fields:{id:{type:'text'},unrounded:{type:'number'},rounded:{type:'number',decimals:0}},
  })
  const [{fields}]=engine.read()
  expect(Object.is(fields.unrounded,-0)).toBe(true)
  expect(Object.is(fields.rounded,0)).toBe(true)
})

it('reports a declared email format only for a scalar email string, even if a producer list stringifies to one',()=>{
  const {engine}=records('{"rows":[{"id":"A","recipients":["a@example.net"]}]}',{fields:{id:{type:'text'},recipients:{type:'list',format:'email'}}})
  expect(engine.check()).toEqual([{id:'A',row:0,field:'recipients',problem:englishT('engines:shared.notEmail')}])
})

it('refuses an unsupported field type supplied after an already validated contract has been used',()=>{
  const fields={id:{type:'text'},value:{type:'text'}}
  const {engine}=records('{"rows":[{"id":"A","value":"legacy"}]}',{fields})
  expect(engine.read()[0].fields.value).toBe('legacy')
  fields.value.type='currency'
  expect(()=>engine.read()).toThrow(expect.objectContaining({code:'contract',message:englishT('engines:records.unknownType', { type: 'currency' })}))
})


it('distinguishes a null list member from a nested object in a plan and preserves the producer file on either refusal',async()=>{
  const original='{"rows":[{"id":"A","tags":["before"]}]}'
  const {engine,file}=records(original,{fields:{id:{type:'text'},tags:{type:'list'}}})
  const set=tags=>engine.prepare([{op:'set',id:'A',fields:{tags}}])
  await expect(set([null])).rejects.toMatchObject({code:'contract',details:[{id:'A',field:'tags',problem:englishT('engines:shared.notListOfValues')}]})
  await expect(set([{}])).rejects.toMatchObject({code:'invalid-value',message:'Step 1 of the plan: tags is a list of values, not of lists or objects.'})
  expect(readFileSync(file,'utf8')).toBe(original)
})

it('does not coerce a producer number supplied as text just because its field rounds numeric inputs',async()=>{
  const original='{"rows":[{"id":"A","amount":1}]}'
  const {engine,file}=records(original,{fields:{id:{type:'text'},amount:{type:'number',decimals:1}}})
  await expect(engine.prepare([{op:'set',id:'A',fields:{amount:'2.59'}}])).rejects.toMatchObject({code:'contract',details:[{id:'A',field:'amount',problem:englishT('engines:records.notANumber')}]})
  expect(readFileSync(file,'utf8')).toBe(original)
})

it('removes a named record when its optional fields payload is null',async()=>{
  const {engine}=records('{"rows":[{"id":"A"},{"id":"B"}]}',{fields:{id:{type:'text'}}})
  await engine.write([{op:'remove',id:'A',fields:null}])
  expect(engine.read()).toEqual([{id:'B',fields:{id:'B'}}])
})

it('writes a producer’s signed zero to an unrounded YAML number without changing its sign',async()=>{
  const {engine,file}=records('rows:\n  - id: A\n    amount: 1\n',{format:'yaml',fields:{id:{type:'text'},amount:{type:'number'}}})
  await engine.write([{op:'set',id:'A',fields:{amount:-0}}])
  expect(readFileSync(file,'utf8')).toMatch(/amount: -0\b/)
  expect(Object.is(engine.read()[0].fields.amount,-0)).toBe(true)
})

it('reports a non-text producer file-level choice with the exact accepted labels',()=>{
  const {engine}=records('{"rows":[],"state":17}',{fields:{id:{type:'text'}},fileFields:{state:{type:'choice',allowed:['Open','Closed']}}})
  expect(engine.fileFields()).toEqual({state:17})
  expect(engine.check()).toEqual([{id:null,field:'state',problem:englishT('engines:shared.notOneOf', { allowed: 'Open, Closed' })}])
})

it('repairs a flagged row by position when an explicitly absent id accompanies the position',async()=>{
  const {engine}=records('{"rows":[{"id":null}]}',{fields:{id:{type:'text',required:true}}})
  expect(engine.check()).toEqual([{id:null,row:0,field:'id',problem:'required'}])
  await engine.write([{op:'set',row:0,id:null,fields:{id:'Known'}}])
  expect(engine.read()).toEqual([{id:'Known',fields:{id:'Known'}}])
})
