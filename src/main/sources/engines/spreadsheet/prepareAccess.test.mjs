import { afterEach, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { spreadsheetConnector } from './spreadsheetConnector'

vi.mock('node:fs', async load => {
  const real=await load()
  return {...real, writeFileSync:vi.fn(real.writeFileSync)}
})
let folder
afterEach(async()=>{
  vi.clearAllMocks()
  if(folder) await rm(folder,{force:true,recursive:true})
})

it('creates a private checked copy exclusively for an empty plan, and handles null step input after a row check',async()=>{
  folder=await mkdtemp(join(tmpdir(),'empty-workbook-copy-'))
  const file=join(folder,'stock.xlsx')
  const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('Parts')
  sheet.getCell('A1').value='ID';sheet.getCell('A2').value='one'
  await book.xlsx.writeFile(file)
  const source=spreadsheetConnector(file,{sheet:'Parts',identifier:'id',fields:{id:{column:'ID',type:'text'}}})
  await source.check()
  await expect(source.prepare([null])).rejects.toMatchObject({code:'invalid-plan',message:"Step 1 isn't a step."})
  const original=fs.readFileSync(file)
  const prepared=await source.prepare([])
  try {
    expect(fs.writeFileSync.mock.calls).toContainEqual([expect.stringMatching(/\.tmp\.xlsx$/),original,{flag:'wx',mode:0o600}])
  } finally {prepared.discard()}
  expect(fs.readFileSync(file)).toEqual(original)
})
