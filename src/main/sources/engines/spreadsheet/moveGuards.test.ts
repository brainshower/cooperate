import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { spreadsheetConnector } from './spreadsheetConnector'
import { englishT } from '../../../../shared/i18n'

const work:string[]=[]
afterEach(()=>{for(const folder of work.splice(0)) rmSync(folder,{recursive:true,force:true})})

async function listWithFormula(at:string, formula:string, table:boolean) {
  const folder=mkdtempSync(join(tmpdir(),'list-formula-'))
  work.push(folder)
  const file=join(folder,'list.xlsx'), wb=new ExcelJS.Workbook()
  const list=wb.addWorksheet('List'), neighbour=wb.addWorksheet('Other')
  const rows=[['','R1','One',''],['','R2','Two',''],['','R3','Three',''],['','R4','Four','']]
  const headers=['Left','Code','Name','Right']
  if (table) {
    list.addTable({name:'ListTable',ref:'B2',headerRow:true,totalsRow:true,columns:headers.map(name=>({name})),rows})
  } else {
    headers.forEach((name,i)=>{list.getCell(2,i+2).value=name})
    rows.forEach((row,y)=>row.forEach((value,x)=>{if(value) list.getCell(y+3,x+2).value=value}))
  }
  const [sheet,ref]=at.split('!')
  ;(sheet==='List'?list:neighbour).getCell(ref).value={formula,result:1}
  await wb.xlsx.writeFile(file)
  const definition={sheet:'List',identifier:'code',headerRow:2,fields:{code:{column:'Code',type:'text'},name:{column:'Name',type:'text'}},...(table?{table:'ListTable'}:{columns:'B:E'})}
  return {file,engine:spreadsheetConnector(file,definition)}
}

it.each([
  // The removal shifts rows 4–6 of B:E. A reference spanning all those rows is safe;
  // one touching any smaller part is unsafe, including at a column or row boundary.
  ['Other!A1','List!A4',true],['Other!A1','List!F4',true],
  ['Other!A1','List!B4',false],['Other!A1','List!E6',false],
  ['Other!A1','List!B3',true],['Other!A1','List!E7',true],
  ['Other!A1','List!A2:B4',false],['Other!A1','List!E6:F7',false],
  ['Other!A1','List!C4:C6',true],['Other!A1','List!B3:B7',true],['Other!A1','List!D5:D7',false],
  ['Other!A1','Other!B4',true],['Other!A1','lIsT!B4',false],
  // Inside the moving list relative references move together. A fixed target still refuses.
  ['List!B3','D4',true],['List!E3','D4',true],['List!B6','D4',true],['List!E6','D4',true],
  ['List!B3','D$4',false],['List!E6','D$4',false],
  ['List!A3','D4',false],['List!F6','D4',false],['List!B1','D4',false],['List!E7','D4',false],
  ['Other!E6','List!D4',false],
] as const)('independently guards %s using %s on removal (permitted %s)',async(at,formula,allowed)=>{
  const {file,engine}=await listWithFormula(at,formula,false)
  const original=readFileSync(file), pending=engine.prepare([{op:'remove',id:'R2'}])
  if(allowed) (await pending).discard()
  else await expect(pending).rejects.toMatchObject({code:'cant-move',details:{what:'reference',ref:formula,from:englishT('officeFiles:spreadsheet.moves.formulaIn',{cell:at})}})
  expect(readFileSync(file).equals(original)).toBe(true)
})

it.each([
  ['List!B7',false], ['List!B6',true], ['List!B8',true], ['List!A7',true], ['List!F7',true],
  ['List!B6:E7',false], ['List!B6:E8',true], ['List!B7:E8',true],
] as const)('growing an Excel table moves its Total Row while guarding the outside reference %s',async(formula,allowed)=>{
  const {file,engine}=await listWithFormula('Other!A1',formula,true)
  const original=readFileSync(file), pending=engine.prepare([{op:'add',fields:{code:'R5',name:'Five'}}])
  if(allowed)(await pending).discard()
  else await expect(pending).rejects.toMatchObject({code:'cant-move',ref:{key:'officeFiles:spreadsheet.moves.cantAdd'},details:{what:'reference',ref:formula,from:englishT('officeFiles:spreadsheet.moves.formulaIn',{cell:'Other!A1'})}})
  expect(readFileSync(file).equals(original)).toBe(true)
})

it.each([
  ['conditionalFormatting','formula','B4:E6','D4',true], ['dataValidation','formula1','B4:E6','D$4',false],
  ['x14:conditionalFormatting','xm:f','B4:E6','D$4',false], ['x14:dataValidation','xm:f','B4:E6','D4',true],
  ['dataValidation','formula2','A3','D4',false], ['x14:dataValidation','xm:f','E7','D4',false],
  ['conditionalFormatting','formula','B4:E6 A4','D4',false],
] as const)('reads %s/%s refs on %s with formula %s (permitted %s)',async(tag,formulaTag,sq,formula,allowed)=>{
  const {file,engine}=await listWithFormula('Other!A1','1',false)
  const zip=await JSZip.loadAsync(readFileSync(file)),part='xl/worksheets/sheet1.xml'
  const sheet=await zip.file(part)!.async('string')
  const body='<'+formulaTag+'>'+formula+'</'+formulaTag+'>'
  const rule=tag.startsWith('x14:')?'<'+tag+' priority="1">'+body+'<xm:sqref>'+sq+'</xm:sqref></'+tag+'>':'<'+tag+' type="expression" sqref="'+sq+'" allowBlank="1">'+body+'</'+tag+'>'
  zip.file(part,sheet.replace('</worksheet>',rule+'</worksheet>'))
  writeFileSync(file,await zip.generateAsync({type:'nodebuffer'}))
  const original=readFileSync(file), pending=engine.prepare([{op:'remove',id:'R2'}])
  if(allowed)(await pending).discard()
  else await expect(pending).rejects.toMatchObject({code:'cant-move',details:{what:'reference',ref:formula,from:englishT(tag.includes('conditional')?'officeFiles:spreadsheet.moves.colourRule':'officeFiles:spreadsheet.moves.dropdown',{range:'List!'+sq})}})
  expect(readFileSync(file).equals(original)).toBe(true)
})

it.each([
  ['Other!A1','List!B4:E7',false],
  ['Other!A1','List!B4:E8',true],
  ['List!E6','D5',true],
] as const)('removing a table row guards the total boundary and moves its last data formula (%s %s)',async(at,formula,allowed)=>{
  const {engine}=await listWithFormula(at,formula,true)
  const prepare=engine.prepare([{op:'remove',id:'R2'}])
  if(allowed)(await prepare).discard()
  else await expect(prepare).rejects.toMatchObject({code:'cant-move',details:{what:'reference',ref:formula}})
})
