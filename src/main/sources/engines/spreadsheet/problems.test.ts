import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import XlsxPopulate from 'xlsx-populate'
import { afterEach, expect, it } from 'vitest'
import { spreadsheetConnector, type SheetContract } from './spreadsheetConnector'
import { englishT } from '../../../../shared/i18n'

const work: string[] = []
afterEach(() => { for (const folder of work.splice(0)) rmSync(folder,{recursive:true,force:true}) })
const contract: SheetContract = {sheet:'Contacts', identifier:'name', headerRow:1, fields:{
  name:{column:'Name',type:'text',required:true}, due:{column:'Due',type:'date'},
}}
async function workbook(dates: string[], header = 'Due') {
  const folder=mkdtempSync(join(tmpdir(),'workbook-problems-'))
  work.push(folder)
  const file=join(folder,'contacts.xlsx'), book=await XlsxPopulate.fromBlankAsync()
  const sheet=book.sheet(0).name('Contacts')
  sheet.cell('A1').value('Name'); sheet.cell('B1').value(header)
  for(const [n,date] of dates.entries()) {
    sheet.cell('A'+(n+2)).value('Person '+(n+1))
    sheet.cell('B'+(n+2)).value(date)
  }
  await book.toFileAsync(file)
  return {file, engine:spreadsheetConnector(file,contract)}
}
it('T-U-034 reads the good date and names just the field and row with an invalid date', async()=>{
  const {engine}=await workbook(['n/a','2026-11-26'])
  expect((await engine.read()).map(row=>row.id)).toEqual(['Person 1','Person 2'])
  expect((await engine.read())[1].fields.due).toBe('2026-11-26')
  expect(await engine.check()).toEqual([{id:'Person 1',row:2,field:'due',problem:englishT('officeFiles:spreadsheet.problems.notDate')}])
})
it('T-U-035 preserves all-bad rows and permits an independent valid add, then refuses a new bad date',async()=>{
  const {file,engine}=await workbook(['n/a','never'])
  const originalProblems=await engine.check()
  expect(originalProblems).toHaveLength(2)
  expect((await engine.read()).map(row=>row.id)).toEqual(['Person 1','Person 2'])
  await engine.write([{op:'add',fields:{name:'Person 3',due:'2026-12-01'}}])
  expect(await engine.check()).toEqual(originalProblems)
  const before=readFileSync(file)
  await expect(engine.write([{op:'set',id:'Person 3',fields:{due:'2026-02-30'}}])).rejects.toMatchObject({code:'invalid-value'})
  expect(readFileSync(file)).toEqual(before)
  const renamed=await workbook(['2026-11-26'],'Previously due')
  await expect(renamed.engine.read()).rejects.toMatchObject({code:'contract',message:expect.stringContaining('Due')})
})

it('T-U-034 the summary a parse keeps is keyed by the engine, the file and the contract, and holds the rows, problems and snapshot a read gives', async()=>{
  const {file,engine}=await workbook(['n/a','2026-11-26'])
  const summary=await engine.summary()
  expect(JSON.parse(summary.key)).toEqual(['spreadsheet',expect.stringMatching(/contacts\.xlsx$/),contract])
  expect(summary.value.records.map(({id,fields})=>({id,fields}))).toEqual(await engine.read())
  expect(summary.value.problems).toEqual(await engine.check())
  expect(Object.keys(summary.value.snapshot)).toEqual(['Person 1','Person 2'])
  expect(spreadsheetConnector(file,{...contract,headerRow:2}).parsedKey()).not.toBe(summary.key)
})
