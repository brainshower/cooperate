// What a CRM write keeps — Phase 22, Extension Sources (REQ-026, REQ-036, REQ-038).
// Test Plan: extension-sources §§4.4.3, 4.7.4 and 4.7.6 (T-E-009/015/016).
// A real installed CRM writes a workbook: an outside row added meanwhile, the checks that gate
// writes, and the workbook's formulas, formatting and other sheets all survive. Only native picker
// answers are supplied. Engine lane (`npm run test:engines:e2e`): run when an engine, the action
// runner or file safety changes.
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { expect } from '@playwright/test'
import { test } from './fixtures/extensionSources'
import { cateRun, pressInPanel } from './fixtures/extensions'
import { connectWriteCrm, installWriteCrm, namesIn, writeContacts } from './fixtures/sourceWrites'

test('T-E-009 an outside row inserted after the panel read survives its next write',async ({sourceApp:f})=>{
  const file=path.join(f.workspace,'contacts.xlsx')
  await writeContacts(file,[['Original']])
  await installWriteCrm(f)
  const {panel,text}=await connectWriteCrm(f,file)
  await expect.poll(()=>text('#people')).toContain('Original')
  await pressInPanel(f,panel,'#import')
  await expect.poll(()=>text('#last')).toBe('Saving Long-running import')
  // A zero-wait Refresh proves the panel owns the real source hold before the outside save.
  const read = await cateRun(f,f.terminal,'source-crm','refresh','--item','Suppliers','--wait','0','--json')
  expect(read.output).toContain('busy')
  await writeContacts(file,[['Original'],['Added in Excel']])
  await expect.poll(()=>namesIn(file), {timeout:10000}).toEqual(['Original','Added in Excel','Long-running import'])
})

test('T-E-015 changed examples block writes until they pass on disposable copies',async ({sourceApp:f})=>{
  const file=path.join(f.workspace,'contacts.xlsx')
  const privateName='Private supplier 4729'
  await writeContacts(file,[[privateName]])
  const before=readFileSync(file)
  await installWriteCrm(f)
  const {text}=await connectWriteCrm(f,file)
  await expect.poll(()=>text('#people')).toContain(privateName)
  expect(readFileSync(file)).toEqual(before)
  const folder=await installWriteCrm(f,true)
  const cli=()=>cateRun(f,f.terminal,'source-crm','add-contact','--item','Suppliers','--input',JSON.stringify({name:'Approved contact'}),'--json')
  const refused=await cli()
  expect(refused.code).toBe(1)
  expect(refused.output).toContain('connector-untested')
  expect(readFileSync(file)).toEqual(before)
  for(const name of readdirSync(folder)) expect(readFileSync(path.join(folder,name)).includes(Buffer.from(privateName))).toBe(false)
  await installWriteCrm(f)
  const approved=await cli()
  expect(approved.code,approved.output).toBe(0)
  expect(await namesIn(file)).toEqual([privateName,'Approved contact'])
})

test('T-E-016 the panel adds a row while existing formulas, cell formatting and the other worksheet survive', async ({sourceApp:f})=>{
  const file=path.join(f.workspace,'contacts.xlsx')
  await writeContacts(file,[['Original','2026-11-26']])
  const excel=createRequire(path.resolve('package.json'))('xlsx-populate')
  const book=await excel.fromFileAsync(file)
  const contacts=book.sheet('Contacts')
  contacts.cell('A2').style({bold:true,fontColor:'AA3311'})
  contacts.cell('C1').value('Length')
  contacts.cell('C2').formula('LEN(A2)')
  const reference=book.addSheet('Reference')
  reference.cell('A1').value('Annual total')
  reference.cell('B1').value(1234.5).style('numberFormat','#,##0.00')
  reference.cell('B2').formula('B1*2')
  await book.toFileAsync(file)

  await installWriteCrm(f)
  const {panel,text}=await connectWriteCrm(f,file)
  await expect.poll(()=>text('#people')).toContain('Original')
  await pressInPanel(f,panel,'#add')
  await expect.poll(()=>text('#last')).toBe('Saved Panel contact')

  const saved=await excel.fromFileAsync(file)
  const updated=saved.sheet('Contacts')
  expect(saved.sheets().map((s:{name():string})=>s.name())).toEqual(['Contacts','Reference'])
  expect(updated.range('A2:B3').value()).toEqual([['Original','2026-11-26'],['Panel contact',undefined]])
  expect(updated.cell('C2').formula()).toBe('LEN(A2)')
  expect(updated.cell('A2').style('bold')).toBe(true)
  expect(updated.cell('A2').style('fontColor')).toEqual({rgb:'AA3311'})
  const retained=saved.sheet('Reference')
  expect(retained.cell('A1').value()).toBe('Annual total')
  expect(retained.cell('B1').value()).toBe(1234.5)
  expect(retained.cell('B1').style('numberFormat')).toBe('#,##0.00')
  expect(retained.cell('B2').formula()).toBe('B1*2')
})
