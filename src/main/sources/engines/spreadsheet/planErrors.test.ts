import { afterAll, beforeAll, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import ExcelJS from 'exceljs'
import { spreadsheetConnector } from './spreadsheetConnector'
import { englishT } from '../../../../shared/i18n'

// The engine's English, from the same resources: the key and its values, so a wording change needs no test edit.
const say = (key: string, params: Record<string, unknown> = {}) => englishT(('officeFiles:spreadsheet.' + key) as 'officeFiles:spreadsheet.plan.step', params as { number: number }) as string
const step1 = say('plan.step',{number:1})

const contract = { sheet:'List', identifier:'id', fields:{
  id:{column:'Code',type:'text'}, name:{column:'Name',type:'text'}, due:{column:'Due',type:'date'}, tags:{column:'Tags',type:'list'},
} }
let dir: string, path: string, original: Buffer
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(),'spreadsheet-plan-'))
  path = join(dir,'rows.xlsx')
  const wb = new ExcelJS.Workbook()
  wb.addWorksheet('List').addRows([['Code','Name','Due','Tags'],['A1','One'],['A2','Two']])
  await wb.xlsx.writeFile(path)
  original = readFileSync(path)
})
afterAll(() => rmSync(dir,{recursive:true,force:true}))

it.each([
  [undefined,say('plan.notList')], [{},say('plan.notList')],
  [[{}],say('plan.unknownOp',{step:step1,op:'undefined'})],
  [[[]],say('plan.notStep',{step:step1})], [[42],say('plan.notStep',{step:step1})],
  [[{op:'set',id:'A1',when:1,why:1}],say('plan.extraPart',{step:step1,parts:'when, why',op:'set',count:2})],
  [[{op:'add',id:'A1'}],say('plan.extraPartAdd',{step:step1,parts:'id',count:1})],
  [[{op:'add',fields:[]}],say('plan.needsFieldsAdd',{step:step1})],
  [[{op:'set',fields:null}],say('plan.needsFields',{step:step1,op:'set'})],
  [[{op:'set',id:2,fields:{extra:1}}],say('plan.unknownField',{step:step1,names:'extra',fields:'id, name, due, tags',count:1})],
  [[{op:'add',fields:{a:2,b:1}}],say('plan.unknownField',{step:step1,names:'a, b',fields:'id, name, due, tags',count:2})],
  [[{op:'add',fields:{id:null}}],say('plan.addNeedsIdentifier',{step:step1,identifier:'id'})],
  [[{op:'set',id:' ',fields:{name:'N'}}],say('plan.idType',{step:step1})],
  [[{op:'remove',id:true}],say('plan.idType',{step:step1})],
  [[{op:'remove',row:null}],say('plan.idOrRow',{step:step1,identifier:'id'})],
  [[{op:'remove',row:0}],say('plan.rowType',{step:step1})],
  [[{op:'remove',row:2.5}],say('plan.rowType',{step:step1})],
  [[{op:'set',row:'2',fields:{name:'X'}}],say('plan.rowType',{step:step1})],
  [[{op:'set',id:'A1',fields:{id:null}}],say('plan.identifierCleared',{step:step1,identifier:'id'})],
  [[{op:'remove',row:2}],say('plan.rowNotFixable',{step:step1,row:2,identifier:'id'})],
] as const)('rejects malformed plan %# with a precise explanation', async (plan,message) => {
  await expect(spreadsheetConnector(path,contract).prepare(plan)).rejects.toMatchObject({code:'invalid-plan',message,ref:{key:expect.stringMatching(/^officeFiles:spreadsheet\.plan\./)}})
  expect(readFileSync(path).equals(original)).toBe(true)
  expect(readdirSync(dir)).toEqual(['rows.xlsx'])
})

it.each([
  ['name',()=>{}, say('values.notCellValue',{column:'Name'})],
  ['name',Symbol('x'),say('values.notCellValue',{column:'Name'})],
  ['name',100n,say('values.notCellValue',{column:'Name'})],
  ['name',[],say('values.listOrObject',{column:'Name'})],
  ['name',Infinity,say('values.notFinite',{column:'Name',value:'Infinity'})],
  ['name','x'.repeat(32768),say('values.tooLong',{column:'Name',length:32768,max:32767})],
  ['tags','A, B',say('values.notList',{column:'Tags'})],
  ['tags',['A',Infinity],say('values.notList',{column:'Tags'})],
  ['tags',['A',false],say('values.notList',{column:'Tags'})],
  ['due','1900-02-28',say('values.tooEarly',{column:'Due',value:'1900-02-28',earliest:'1900-03-01'})],
  ['due','2025-02-29',say('values.notDate',{column:'Due',value:'"2025-02-29"'})],
] as const)('rejects unacceptable workbook value %# before changing the file', async (field,value,message) => {
  await expect(spreadsheetConnector(path,contract).prepare([{op:'set',id:'A1',fields:{[field]:value}}])).rejects.toMatchObject({code:'invalid-value',message,details:{field},ref:{key:expect.stringMatching(/^officeFiles:spreadsheet\.values\./)}})
  expect(readFileSync(path).equals(original)).toBe(true)
})

it('accepts a list of plain values and keeps supported whitespace and Unicode', async () => {
  const c=spreadsheetConnector(path,contract)
  const name='tab\treturn\rnewline\n😀'
  const prepared=await c.prepare([{op:'set',id:'A1',fields:{name,tags:['A',2]}}],{ verify(_snapshot,changed,{rows}) {
    expect(changed).toEqual(['A1'])
    expect(rows[0]).toEqual({row:2,id:'A1',fields:{id:'A1',name,due:null,tags:['A','2']}})
  } })
  prepared.discard()
  expect(readFileSync(path).equals(original)).toBe(true)
})

it.each([
  [{op:'unexpected'}, {step:1}],
  [{op:'remove',id:'A1',extra:true}, {step:1}],
  [{op:'set',id:'A1'}, {step:1}],
  [{op:'set',id:'A1',fields:{foo:1,bar:3}}, {step:1,unknown:['foo','bar']}],
  [{op:'add',fields:{name:'Missing'}}, {step:1}],
  [{op:'set',fields:{name:'Missing selector'}},{step:1}],
  [{op:'remove',id:true},{step:1}],
  [{op:'remove',row:0},{step:1}],
])('reports the zero-based offending step and unknown field names for diagnostic %#',async(step,details)=>{
  const c=spreadsheetConnector(path,contract)
  await expect(c.prepare([{op:'set',id:'A1',fields:{name:'First'}},step])).rejects.toMatchObject({code:'invalid-plan',details})
})

it('enforces XML limits on text and on concatenated list values including their separator',async()=>{
  const fields={...contract.fields,tags:{...contract.fields.tags,separator:' * '}}
  const c=spreadsheetConnector(path,{...contract,fields})
  for(const character of [0,1,8,11,12,14,31,0xfffe,0xffff,0xd800,0xdc00]){
    await expect(c.prepare([{op:'set',id:'A1',fields:{name:'X'+String.fromCharCode(character)+'Y'}}])).rejects.toMatchObject({code:'invalid-value',ref:{key:'officeFiles:spreadsheet.values.controlCharacter'},message:say('values.controlCharacter',{column:'Name'}),details:{field:'name'}})
  }
  await expect(c.prepare([{op:'set',id:'A1',fields:{tags:['a'.repeat(32764),'z']}}])).rejects.toMatchObject({code:'invalid-value',message:say('values.tooLong',{column:'Tags',length:32768,max:32767})})
  const prepared=await c.prepare([{op:'set',id:'A1',fields:{tags:null,due:undefined}}])
  prepared.discard()
})

it('rejects by-position writes to a row that only has a non-identifier contract problem',async()=>{
  const c=spreadsheetConnector(path,{...contract,fields:{...contract.fields,name:{column:'Name',type:'choice',allowed:['Different']}}})
  expect(await c.check()).toContainEqual({row:2,id:'A1',field:'name',problem:'not one of Different'})
  await expect(c.prepare([{op:'remove',row:2}])).rejects.toMatchObject({code:'invalid-plan',details:{step:0}})
})

it('refuses a generated workbook if the backing library creates unexpected rows',async()=>{
  const {default:XlsxPopulate}=await import('xlsx-populate')
  const {vi}=await import('vitest')
  const template=await XlsxPopulate.fromBlankAsync()
  template.sheet(0).cell('A2').value('Unexpected')
  const spy=vi.spyOn(XlsxPopulate,'fromBlankAsync').mockResolvedValueOnce(template)
  try {
    await expect(spreadsheetConnector(join(dir,'new.xlsx'),contract).create()).rejects.toMatchObject({code:'check-failed',ref:{key:'officeFiles:spreadsheet.write.newFileHasRows'},message:say('write.newFileHasRows')})
    expect(readdirSync(dir)).toEqual(['rows.xlsx'])
  } finally {spy.mockRestore()}
})
it('refuses library output that loses its workbook sheet part before assembly',async()=>{
  const {default:XlsxPopulate}=await import('xlsx-populate')
  const {default:JSZip}=await import('jszip')
  const {vi}=await import('vitest')
  const workbook=await XlsxPopulate.fromDataAsync(original)
  const realOutput=workbook.outputAsync.bind(workbook)
  const into=vi.spyOn(workbook,'outputAsync').mockImplementation(async(options)=>{
    const zip=await JSZip.loadAsync(await realOutput(options))
    zip.remove('xl/worksheets/sheet1.xml')
    return zip.generateAsync({type:'nodebuffer'})
  })
  const read=vi.spyOn(XlsxPopulate,'fromDataAsync').mockResolvedValueOnce(workbook)
  try {
    await expect(spreadsheetConnector(path,contract).prepare([{op:'set',id:'A1',fields:{name:'Changed'}}])).rejects.toMatchObject({code:'contract',message:say('contract.partMissing',{part:'xl/worksheets/sheet1.xml'})})
    expect(readFileSync(path).equals(original)).toBe(true)
    expect(readdirSync(dir)).toEqual(['rows.xlsx'])
  }finally{read.mockRestore();into.mockRestore()}
})

it('a plan containing a field name inherited from Object does not address a declared column',async()=>{
  await expect(spreadsheetConnector(path,contract).prepare([{op:'set',id:'A1',fields:{constructor:'Reference'}}]))
    .rejects.toMatchObject({code:'invalid-plan',details:{step:0,unknown:['constructor']}})
})

it('rejects an existing workbook before allocating or generating another workbook',async()=>{
  const {default:XlsxPopulate}=await import('xlsx-populate')
  const {vi}=await import('vitest')
  const spy=vi.spyOn(XlsxPopulate,'fromBlankAsync')
  try {
    await expect(spreadsheetConnector(path,contract).create()).rejects.toMatchObject({code:'exists',ref:{key:'officeFiles:spreadsheet.write.exists'},message:say('write.exists',{file:'rows.xlsx'})})
    expect(spy).not.toHaveBeenCalled()
    expect(readFileSync(path)).toEqual(original)
  } finally {spy.mockRestore()}
})

it('keeps an unrelated filesystem failure when placing a checked new file and discards its generated copy',async()=>{
  const {vi}=await import('vitest')
  const safeWrite=await import('../../safeWrite')
  const error=Object.assign(new Error('volume disconnected'),{code:'EIO'})
  let temporary=''
  const spy=vi.spyOn(safeWrite,'placeNew').mockImplementationOnce((tmp)=>{temporary=tmp;throw error})
  try {
    await expect(spreadsheetConnector(join(dir,'new.xlsx'),contract).create()).rejects.toBe(error)
    expect(temporary).toMatch(/\.tmp\.xlsx$/)
    expect(readdirSync(dir)).toEqual(['rows.xlsx'])
  } finally {spy.mockRestore()}
})

it('reports the precise plan step that attempts to replace an identifier with whitespace',async()=>{
  await expect(spreadsheetConnector(path,contract).prepare([{op:'set',id:'A1',fields:{name:'First'}},{op:'set',id:'A2',fields:{id:'  '}}]))
    .rejects.toMatchObject({code:'invalid-plan',details:{step:1},message:say('plan.identifierCleared',{step:say('plan.step',{number:2}),identifier:'id'})})
})
