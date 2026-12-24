import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import XlsxPopulate from 'xlsx-populate'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { tmpdir } from 'node:os'
import { requiredXml, sameStyleDefinitions } from './workbookParts'
import { spreadsheetConnector } from './spreadsheetConnector'
import { englishT } from '../../../../shared/i18n'
// The English the engine gives, from the same resources, so a wording change needs no test edit.
const say = (key, params) => englishT('officeFiles:spreadsheet.' + key, params)

const sheet = "O'Brien! Parts"
const contract = {sheet,headerRow:11,identifier:'id',fields:{id:{type:'text',column:'ID'}, qty:{type:'number',column:'Quantity'}}}
const relationType = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
const relationships = 'xl/_rels/workbook.xml.rels'
const contentTypes = '[Content_Types].xml'
const bookXml = 'xl/workbook.xml'
const set = [{op:'set', id:'two', fields:{qty:25}}]
let dir, file
beforeEach(async()=>{
  dir=await mkdtemp(join(tmpdir(),'workbook-check-'))
  file=join(dir,'stock.xlsx')
})
afterEach(async()=>{await rm(dir,{force:true,recursive:true})})

async function makeBook() {
  const wb=new ExcelJS.Workbook()
  const ws=wb.addWorksheet(sheet)
  wb.addWorksheet('Other')
  for(const [i,values] of [['ID','Quantity'],['one',1],['two',2],['three',3]].entries()) {
    ws.getCell('AA'+(11+i)).value=values[0]
    ws.getCell('AB'+(11+i)).value=values[1]
  }
  await wb.xlsx.writeFile(file)
}
async function editZip(path,edit) {
  const zip=await JSZip.loadAsync(await readFile(path))
  const text=key=>zip.file(key).async('string')
  await edit(zip,text)
  await writeFile(path,await zip.generateAsync({type:'nodebuffer'}))
}

it('drops exactly the calculation chain, keeps lookalike parts, and retains one shared-string relationship and content type',async()=>{
  await makeBook()
  const target='xl/calc.Chain[1].xml',other='xl/calcXChain1.xml'
  await editZip(file,async(zip,text)=>{
    zip.file(target,'<calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><c r="AB14" i="1"/></calcChain>')
    zip.file(other,'<same/>')
    zip.file(relationships,(await text(relationships)).replace('</Relationships>','<Relationship Id="rIdOldCalc" Type="'+relationType+'calcChain" Target="calc.Chain[1].xml"/></Relationships>'))
    zip.file(contentTypes,(await text(contentTypes)).replace('</Types>','<Override PartName="/'+target+'" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/><Override PartName="/'+other+'" ContentType="application/xml"/></Types>'))
  })
  const c=spreadsheetConnector(file,contract)
  await c.read()
  expect((await c.write(set)).fitted).toEqual([])
  const zip=await JSZip.loadAsync(await readFile(file))
  const rels=await zip.file(relationships).async('string'), types=await zip.file(contentTypes).async('string')
  expect(zip.file(target)).toBeNull()
  expect(rels).not.toContain('rIdOldCalc')
  expect(types).not.toContain(target)
  expect(await zip.file(other).async('string')).toBe('<same/>')
  expect(types).toContain(other)
  expect(rels.match(/Type="[^"]*\/sharedStrings"/g)).toHaveLength(1)
  expect(types.match(/PartName="\/xl\/sharedStrings.xml"/g)).toHaveLength(1)
})

it('fits a local filter with relative multi-letter addresses and leaves names in another sheet or another namespace intact',async()=>{
  await makeBook()
  const prefix="'O''Brien! Parts'!"
  const names=[
    ['_xlnm._FilterDatabase',0,prefix+'AA11:AB14'],
    ['_xlnm._FilterDatabase',1,'Other!AA11:AB14'],
    ['custom_xlnm._FilterDatabase',0,prefix+'AA11:AB31'],
    ['customRange',0,prefix+'AA11:AB31'],
  ]
  const elements=names.map(([name,index,formula])=>'<definedName name="'+name+'" localSheetId="'+index+'">'+formula+'</definedName>').join('')
  await editZip(file,async(zip,text)=>zip.file(bookXml,(await text(bookXml)).replace('</sheets>','</sheets><definedNames>'+elements+'</definedNames>')))
  const c=spreadsheetConnector(file,contract)
  await c.read()
  await c.write([{op:'remove',id:'two'}])
  const zip=await JSZip.loadAsync(await readFile(file))
  const xml=await zip.file(bookXml).async('string')
  expect(xml).toContain(elements.replace(prefix+'AA11:AB14',prefix+'$AA$11:$AB$13'))
})

it('preserves notes and row heights beside a one-row table while its emptied row loses cell notes and keeps its own formatting',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  ws.addTable({name:'Stock',ref:'AA11',headerRow:true,totalsRow:true,columns:[{name:'ID',totalsRowLabel:'Total'},{name:'Quantity',totalsRowFunction:'sum'}],rows:[['two',2]]})
  ws.getCell('AA12').note='remove this note'
  ws.getCell('Z12').value='outside the table'
  ws.getCell('Z12').note='beside table'
  ws.getRow(12).height=28
  ws.getRow(13).height=39
  ws.getCell('AB13').value={formula:'SUM(AB12:AB12)',result:2}
  await wb.xlsx.writeFile(file)
  const c=spreadsheetConnector(file,{...contract,table:'Stock'})
  await c.read()
  await c.write([{op:'remove',id:'two'}])
  const after=new ExcelJS.Workbook()
  await after.xlsx.readFile(file)
  const updated=after.getWorksheet(sheet)
  expect(updated.getCell('AA12').value).toBeNull()
  expect(updated.getCell('AA12').note).toBeUndefined()
  expect(updated.getCell('Z12').note).toBe('beside table')
  expect(updated.getRow(12).height).toBe(28)
  expect(updated.getRow(13).height).toBe(39)
  expect(updated.getCell('AB13').formula).toBe('SUM(AB12:AB12)')
})

it('refuses a changed opaque related part and attributes outside the permitted filter range in a checked copy',async()=>{
  await makeBook()
  const fileRels='xl/worksheets/_rels/sheet1.xml.rels', opaque='xl/opaque.xml'
  await editZip(file,async(zip)=>{
    zip.file(opaque,'<factory model="F1"/>')
    zip.file(fileRels,'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdMachine" Type="'+relationType+'commentsMetadata" Target="../opaque.xml"/></Relationships>')
  })
  const before=await readFile(file)
  const c=spreadsheetConnector(file,contract)
  await c.read()
  await expect(c.prepare(set,{tamper:tmp=>editZip(tmp,async zip=>zip.file(opaque,'<factory model="F2"/>'))}))
    .rejects.toMatchObject({code:'check-failed',details:{parts:[opaque]}})
  expect(await readFile(file)).toEqual(before)
})

it('does not accept a new filter name scope, unrelated table attribute or a relinked non-hyperlink in a checked copy',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  ws.addTable({name:'Stock',ref:'AA11',headerRow:true,columns:[{name:'ID'},{name:'Quantity'}],rows:[['one',1],['two',2]]})
  await wb.xlsx.writeFile(file)
  const table='xl/tables/table1.xml',fileRels='xl/worksheets/_rels/sheet1.xml.rels'
  await editZip(file,async(zip,text)=>{
    zip.file(table,(await text(table)).replace('<autoFilter ref=','<autoFilter hiddenButton="1"    ref='))
    zip.file(bookXml,(await text(bookXml)).replace('</sheets>',"</sheets><definedNames><definedName name=\"_xlnm._FilterDatabase\" localSheetId=\"0\">'O''Brien! Parts'!AA11:AB13</definedName></definedNames>"))
  })
  const c=spreadsheetConnector(file,{...contract,table:'Stock'})
  await c.read()
  for(const [part, from, to, description] of [
    [bookXml,'localSheetId="0"','localSheetId="1"',say('write.partBeyondRecalculation',{part:'xl/workbook.xml'})],
    [table,'hiddenButton="1"','hiddenButton="0"',say('write.partBeyondRange',{part:table})],
    [fileRels,'Id="rId1"','Id="renamedRelationship"',say('write.partBeyondLinks',{part:fileRels})],
  ]) {
    const original=await readFile(file)
    await expect(c.prepare(set,{tamper:tmp=>editZip(tmp,async(zip,text)=>{
      const xml=await text(part)
      expect(xml).toContain(from)
      zip.file(part,xml.replace(from,to))
    })})).rejects.toMatchObject({code:'check-failed',details:{parts:expect.arrayContaining([description])}})
    expect(await readFile(file)).toEqual(original)
  }
})

it('describes the intended cell and absence of a checked copy cell while leaving source bytes unchanged',async()=>{
  await makeBook()
  const c=spreadsheetConnector(file,contract)
  await c.read()
  const before=await readFile(file)
  const part='xl/worksheets/sheet1.xml'
  await expect(c.prepare(set,{tamper:tmp=>editZip(tmp,async(zip,text)=>{
    const xml=await text(part)
    const cell=/<c r="AB13"[^>]*>[\s\S]*?<\/c>/
    expect(xml).toMatch(cell)
    zip.file(part,xml.replace(cell,''))
  })})).rejects.toMatchObject({code:'check-failed',details:{cells:[expect.stringMatching(/AB13: expected .*"value":"25".*got {"value":null,"kind":null,"formula":null,"link":null,"style":null,"rich":null,"extra":null}/)]}})
  expect(await readFile(file)).toEqual(before)
})

it('names a missing required workbook part and distinguishes empty XML from absence',async()=>{
  const zip=new JSZip()
  zip.file('xl/sheets.xml','')
  expect(await requiredXml(zip,'xl/sheets.xml')).toBe('')
  await expect(requiredXml(zip,'xl/worksheets/lost.xml')).rejects.toMatchObject({code:'contract',ref:{key:'officeFiles:spreadsheet.contract.partMissing'},message:say('contract.partMissing',{part:'xl/worksheets/lost.xml'})})
})

it('starts an empty headed list using its first data row style and no header formula or header note',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  ws.getCell('AA11').value='ID';ws.getCell('AB11').value='Quantity';ws.getCell('AC11').value='Extra'
  for(const addr of ['AA11','AB11','AC11']) ws.getCell(addr).font={bold:true}
  ws.getCell('AB12').numFmt='0.000'
  ws.getCell('AC11').note='header only'
  await wb.xlsx.writeFile(file)
  const c=spreadsheetConnector(file,contract)
  expect(await c.read()).toEqual([])
  const result=await c.write([{op:'add',fields:{id:'new',qty:3}}])
  expect(result.fitted).toEqual([])
  const out=new ExcelJS.Workbook();await out.xlsx.readFile(file)
  const after=out.getWorksheet(sheet)
  expect(after.getCell('AA12').value).toBe('new')
  expect(after.getCell('AB12').numFmt).toBe('0.000')
  expect(after.getCell('AA12').font?.bold).toBeFalsy()
  expect(after.getCell('AC12').note).toBeUndefined()
  expect(after.getCell('AC12').value).toBeNull()
})

it('classifies a changed header as outside the data rows when checking a copy',async()=>{
  await makeBook()
  const c=spreadsheetConnector(file,contract)
  await c.read()
  const part='xl/worksheets/sheet1.xml'
  let error
  try {
    await c.prepare(set,{tamper:tmp=>editZip(tmp,async(zip,text)=>{
      const xml=await text(part)
      const re=/<c r="AA11"[^>]*>[\s\S]*?<\/c>/
      expect(xml).toMatch(re)
      zip.file(part,xml.replace(re,'<c r="AA11" t="inlineStr"><is><t>Moved header</t></is></c>'))
    })})
  } catch(cause) {error=cause}
  expect(error).toMatchObject({code:'check-failed',details:{cells:[]}})
  expect(JSON.stringify(error.details.elsewhere)).toContain(sheet+'!AA11')
})

it('reports only a fitted sheet and table when filter attributes precede the range; an unrelated table stays byte-identical',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  ws.addTable({name:'Legend',ref:'A1',headerRow:true,columns:[{name:'Key'}],rows:[['ok']]})
  ws.addTable({name:'Stock',ref:'AA11',headerRow:true,columns:[{name:'ID'},{name:'Quantity'}],rows:[['one',1],['two',2],['three',3]]})
  await wb.xlsx.writeFile(file)
  const sheetPart='xl/worksheets/sheet1.xml',stock='xl/tables/table2.xml',legend='xl/tables/table1.xml'
  let originalLegend
  await editZip(file,async(zip,text)=>{
    originalLegend=await text(legend)
    zip.file(sheetPart,(await text(sheetPart)).replace('</sheetData>','</sheetData><autoFilter extAttr="keep"   ref="AA11:AB14"/>'))
    zip.file(stock,(await text(stock)).replace('<autoFilter ref=','<autoFilter extAttr="keep"   ref='))
  })
  const c=spreadsheetConnector(file,{...contract,table:'Stock'})
  await c.read()
  const result=await c.write([{op:'remove',id:'two'}])
  expect(result.fitted).toEqual([sheetPart,stock])
  const zip=await JSZip.loadAsync(await readFile(file))
  for(const part of [sheetPart,stock]) expect(await zip.file(part).async('string')).toContain('<autoFilter extAttr="keep"   ref="AA11:AB13"')
  expect(await zip.file(legend).async('string')).toBe(originalLegend)
})

it.each([true,false])('creates one string-table relationship without colliding with other IDs, existing content-type override %s',async(predeclared)=>{
  await makeBook()
  const sheetPart='xl/worksheets/sheet1.xml'
  await editZip(file,async(zip,text)=>{
    const strings=[...(await text('xl/sharedStrings.xml')).matchAll(/<si><t>(.*?)<\/t><\/si>/g)].map(m=>m[1])
    expect(strings).toContain('two')
    const xml=await text(sheetPart)
    zip.file(sheetPart,xml.replace(/<c ([^>]*?)t="s"><v>(\d+)<\/v><\/c>/g,(_m,attrs,idx)=>'<c '+attrs+'t="inlineStr"><is><t>'+strings[Number(idx)]+'</t></is></c>'))
    zip.remove('xl/sharedStrings.xml')
    const rels=(await text(relationships)).replace(/<Relationship\b[^>]*Type="[^"]*\/sharedStrings"[^>]*\/>/,'')
    zip.file(relationships,rels.replace('</Relationships>','<Relationship Id="rIdS1" Type="urn:fixture" Target="styles.xml"/></Relationships>'))
    if(!predeclared) zip.file(contentTypes,(await text(contentTypes)).replace(/<Override PartName="\/xl\/sharedStrings.xml"[^>]*\/>/,''))
  })
  const c=spreadsheetConnector(file,contract)
  await c.read()
  await c.write([{op:'set', id:'two',fields:{id:'second'}}])
  const zip=await JSZip.loadAsync(await readFile(file))
  const rels=await zip.file(relationships).async('string')
  expect(rels.match(/Type="[^"]*\/sharedStrings"/g)).toHaveLength(1)
  expect(rels).toContain('Id="rIdS2" Type="'+relationType+'sharedStrings"')
  expect((await zip.file(contentTypes).async('string')).match(/PartName="\/xl\/sharedStrings.xml"/g)).toHaveLength(1)
  expect(await zip.file('xl/sharedStrings.xml').async('string')).toContain('second')
})

it.each([
  ["<calcPr calcId='124' fullCalcOnLoad = 'false'/>", "<calcPr calcId='124' fullCalcOnLoad = '1'/>"],
  ['<calcPr   fullCalcOnLoad="true" calcId="1"/>','<calcPr   fullCalcOnLoad="1" calcId="1"/>'],
  ['<calcPr   fullCalcOnLoad="false" calcMode="auto">   </calcPr>','<calcPr   fullCalcOnLoad="1" calcMode="auto">   </calcPr>'],
])('preserves all existing calculation settings and spacing around a prior recalculation flag in %s',async(before,after)=>{
  await makeBook()
  await editZip(file,async(zip,text)=>{
    const xml=await text(bookXml)
    expect(xml).toMatch(/<calcPr\b[^>]*\/>/)
    zip.file(bookXml,xml.replace(/<calcPr\b[^>]*\/>/,before))
  })
  const c=spreadsheetConnector(file,contract)
  await c.read()
  await c.write(set)
  const zip=await JSZip.loadAsync(await readFile(file))
  expect(await zip.file(bookXml).async('string')).toContain(after)
})

it('records protected name changes separately from the workbook feature comparison',async()=>{
  await makeBook()
  const names=[
    ['_xlnm._FilterDatabase',0,"'O''Brien! Parts'!AA11:AB14+1","'O''Brien! Parts'!AA12:AB14+1"],
    ['_xlnm._FilterDatabase',1,'Other!AA11:AB14','Other!AA12:AB14'],
    ['RangeAlias',0,'Other!AA11:AB14','Other!AA12:AB14'],
  ]
  const element=([name,scope],value)=>'<definedName name="'+name+'" localSheetId="'+scope+'">'+value+'</definedName>'
  await editZip(file,async(zip,text)=>zip.file(bookXml,(await text(bookXml)).replace('</sheets>','</sheets><definedNames>'+names.map(row=>element(row,row[2])).join('')+'</definedNames>')))
  const c=spreadsheetConnector(file,contract)
  await c.read()
  for(const name of names){
    await expect(c.prepare(set,{tamper:tmp=>editZip(tmp,async(zip,text)=>{
      const xml=await text(bookXml),before=element(name,name[2])
      expect(xml).toContain(before)
      zip.file(bookXml,xml.replace(before,element(name,name[3])))
    })})).rejects.toMatchObject({code:'check-failed',details:{parts:expect.arrayContaining([say('write.partBeyondRecalculation',{part:'xl/workbook.xml'})])}})
  }
})

it('keeps a Q1 structured reference in a moved Total Row while moving ordinary cell references in data rows',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  ws.addTable({name:'Stock',ref:'AA11',headerRow:true,totalsRow:true,
    columns:[{name:'ID',totalsRowLabel:'Total'},{name:'Quantity',totalsRowFunction:'sum'},{name:'Q1'}],
    rows:[['one',1,null],['two',2,null],['three',3,null]]})
  ws.getCell('AB15').value={formula:'SUBTOTAL(109,Stock[Q1])',result:4}
  ws.getCell('AC13').value={formula:'B5+3',result:8}
  ws.getRow(12).height=22
  ws.getRow(13).height=33
  await wb.xlsx.writeFile(file)
  const c=spreadsheetConnector(file,{...contract,table:'Stock'})
  await c.read()
  await c.write([{op:'remove',id:'one'}])
  const out=new ExcelJS.Workbook();await out.xlsx.readFile(file)
  const after=out.getWorksheet(sheet)
  expect(after.getCell('AB14').formula).toBe('SUBTOTAL(109,Stock[Q1])')
  expect(after.getCell('AC12').formula).toBe('B4+3')
  expect(after.getRow(12).height).toBe(33)
})

it('clears the sole row then fills that same slot without moving the totals or claiming the row below the table',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  ws.addTable({name:'Stock',ref:'AA11',headerRow:true,totalsRow:true,columns:[{name:'ID',totalsRowLabel:'Total'},{name:'Quantity',totalsRowFunction:'sum'}],rows:[['two',2]]})
  ws.getCell('AB14').value=1001
  await wb.xlsx.writeFile(file)
  const c=spreadsheetConnector(file,{...contract,table:'Stock'})
  await c.read()
  const plan=[{op:'remove',id:'two'},{op:'add',fields:{id:'one',qty:1}}]
  const part='xl/worksheets/sheet1.xml'
  let error
  try {
    await c.prepare(plan,{tamper:tmp=>editZip(tmp,async(zip,text)=>{
      const xml=await text(part)
      expect(xml).toContain('<v>1001</v>')
      zip.file(part,xml.replace('<v>1001</v>','<v>1002</v>'))
    })})
  } catch(cause){error=cause}
  expect(error).toMatchObject({code:'check-failed',details:{cells:[]}})
  expect(JSON.stringify(error.details.elsewhere)).toContain(sheet+'!AB14')
  await c.write(plan)
  const out=new ExcelJS.Workbook();await out.xlsx.readFile(file)
  const after=out.getWorksheet(sheet)
  expect(after.getCell('AA12').value).toBe('one')
  expect(after.getCell('AA13').value).toBe('Total')
  expect(after.getCell('AB14').value).toBe(1001)
})

it.each(['comments','drawing'])('moves a worksheet’s remaining %s when its companion relationship is absent',async(keep)=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  for(const [i,[id,qty]] of [['ID','Quantity'],['one',1],['two',2],['three',3]].entries()){
    ws.getCell('AA'+(11+i)).value=id
    ws.getCell('AB'+(11+i)).value=qty
  }
  ws.getCell('AB14').note='the third row'
  await wb.xlsx.writeFile(file)
  const sheetRels='xl/worksheets/_rels/sheet1.xml.rels'
  let sourceComment,sourceDrawing
  await editZip(file,async(zip,text)=>{
    sourceComment=await text('xl/comments1.xml')
    sourceDrawing=await text('xl/drawings/vmlDrawing1.vml')
    const rels=await text(sheetRels)
    const omit=keep==='comments'?'vmlDrawing':'comments'
    const re=new RegExp('<Relationship\\b[^>]*Type="[^"]*/'+omit+'"[^>]*/>')
    expect(rels).toMatch(re)
    zip.file(sheetRels,rels.replace(re,''))
  })
  const c=spreadsheetConnector(file,contract)
  await c.read()
  await c.write([{op:'remove',id:'one'}])
  const zip=await JSZip.loadAsync(await readFile(file))
  const comment=await zip.file('xl/comments1.xml').async('string')
  const drawing=await zip.file('xl/drawings/vmlDrawing1.vml').async('string')
  if(keep==='comments'){
    expect(comment).toContain('ref="AB13"')
    expect(drawing).toBe(sourceDrawing)
  } else {
    expect(drawing).toContain('<x:Row>12</x:Row>')
    expect(comment).toBe(sourceComment)
  }
})

it.each(["<calcPr fullCalcOnLoad = 'true'/>", '<calcPr fullCalcOnLoad="1"/>','<calcPr fullCalcOnLoad="1"    />','<calcPr fullCalcOnLoad="1">  </calcPr>','<calcPr fullCalcOnLoad="1"   >   </calcPr>'])(
  'accepts the newly required recalculation flag with equivalent XML whitespace %s',async(spelling)=>{
    await makeBook()
    await editZip(file,async(zip,text)=>zip.file(bookXml,(await text(bookXml)).replace(/<calcPr\b[^>]*\/>/,'')))
    const c=spreadsheetConnector(file,contract)
    await c.read()
    const prepared=await c.prepare(set,{tamper:tmp=>editZip(tmp,async(zip,text)=>{
      const xml=await text(bookXml)
      expect(xml).toContain('<calcPr fullCalcOnLoad="1"/>')
      zip.file(bookXml,xml.replace('<calcPr fullCalcOnLoad="1"/>',spelling))
    })})
    prepared.discard()
  })

it.each(['', ' fullCalcOnLoad="0"', " fullCalcOnLoad='false'"])('refuses a checked copy with recalculation disabled (%s)', async flag => {
  await makeBook()
  const connector = spreadsheetConnector(file, contract)
  await connector.read()
  await expect(connector.prepare(set, { tamper: tmp => editZip(tmp, async (zip, text) => {
    const xml = await text(bookXml)
    expect(xml).toContain(' fullCalcOnLoad="1"')
    zip.file(bookXml, xml.replace(' fullCalcOnLoad="1"', flag))
  }) })).rejects.toMatchObject({ code: 'check-failed', details: { parts: expect.arrayContaining([say('write.partRecalculationMissing',{part:'xl/workbook.xml'})]) } })
})

it('checks the exact table range when the table relationship names a producer-specific part',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  ws.addTable({name:'Stock',ref:'AA11',headerRow:true,columns:[{name:'ID'},{name:'Quantity'}],rows:[['one',1],['two',2]]})
  await wb.xlsx.writeFile(file)
  const previous='xl/tables/table1.xml',custom='xl/tables/supplier-list.xml', rels='xl/worksheets/_rels/sheet1.xml.rels'
  await editZip(file,async(zip,text)=>{
    zip.file(custom,(await text(previous)).replace(' name="Stock"',''));zip.remove(previous)
    zip.file(rels,(await text(rels)).replace('table1.xml','supplier-list.xml'))
    zip.file(contentTypes,(await text(contentTypes)).replace(previous,custom))
  })
  const c=spreadsheetConnector(file,{...contract,table:'Stock'})
  await c.read()
  const bytes=await readFile(file)
  await expect(c.prepare(set,{tamper:tmp=>editZip(tmp,async(zip,text)=>{
    const xml=await text(custom)
    expect(xml).toContain('ref="AA11:AB13"')
    zip.file(custom,xml.replace('ref="AA11:AB13"','ref="AA11:AB14"'))
  })})).rejects.toMatchObject({code:'check-failed',details:{features:[expect.stringContaining('table:Stock')]}})
  expect(await readFile(file)).toEqual(bytes)
  await c.write([{op:'remove',id:'one'}])
  const out=await JSZip.loadAsync(await readFile(file))
  expect(await out.file(custom).async('string')).toContain('ref="AA11:AB12"')
})

it('keeps an untouched validation container on data-only writes and reports no fitted parts',async()=>{
  await makeBook()
  const part='xl/worksheets/sheet1.xml',empty='<dataValidations count="0"></dataValidations>'
  await editZip(file,async(zip,text)=>zip.file(part,(await text(part)).replace('</sheetData>','</sheetData>'+empty)))
  const c=spreadsheetConnector(file,contract)
  await c.read()
  expect((await c.write(set)).fitted).toEqual([])
  const zip=await JSZip.loadAsync(await readFile(file))
  expect(await zip.file(part).async('string')).toContain(empty)
})

it('accepts an empty text field written as an empty cell',async()=>{
  await makeBook()
  const c=spreadsheetConnector(file,{...contract,fields:{...contract.fields,qty:{column:'Quantity',type:'text'}}})
  await c.read()
  await c.write([{op:'set',id:'two',fields:{qty:''}}])
  const after=new ExcelJS.Workbook();await after.xlsx.readFile(file)
  expect([null,'']).toContain(after.getWorksheet(sheet).getCell('AB13').value)
})

it('identifies a changed formula or dropped rich text in an untouched column of the data row',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  for(const [addr,value] of Object.entries({AA11:'ID',AB11:'Quantity',AC11:'Calculated',AD11:'Memo',AA12:'two',AB12:2,AC12:{formula:'B3+7',result:7}, AD12:{richText:[{text:'fragile',font:{bold:true}}]}})) ws.getCell(addr).value=value
  await wb.xlsx.writeFile(file)
  const c=spreadsheetConnector(file,contract)
  await c.read()
  for(const [part,from,to,address,diagnostic] of [
    ['xl/worksheets/sheet1.xml','<f>B3+7</f>','<f>B3+8</f>','AC12','"formula":"B3+7"'],
    ['xl/sharedStrings.xml','<b/>','','AD12','"rich":"rich"'],
  ]){
    await expect(c.prepare(set,{tamper:tmp=>editZip(tmp,async(zip,text)=>{
      const xml=await text(part)
      expect(xml).toContain(from)
      zip.file(part,xml.replace(from,to))
    })})).rejects.toMatchObject({code:'check-failed',details:{cells:expect.arrayContaining([expect.stringContaining(address+': expected'),expect.stringContaining(diagnostic)])}})
  }
})

it('retains ZIP timestamps and complete note parts when every note is outside the changing list',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  for(const [i,[id,qty]] of [['ID','Quantity'],['one',1],['two',2],['three',3]].entries()){
    ws.getCell('AA'+(11+i)).value=id
    ws.getCell('AB'+(11+i)).value=qty
  }
  ws.getCell('Z13').value='outside';ws.getCell('Z13').note='separate note'
  await wb.xlsx.writeFile(file)
  const originals=new Map()
  await editZip(file,async(zip,text)=>{
    const parts=Object.keys(zip.files).filter(p=>p.endsWith('.vml') || /^xl\/comments\d+\.xml$/.test(p))
    expect(parts).toHaveLength(2)
    for (const part of parts){
      const xml=await text(part)
      originals.set(part,xml)
      zip.file(part,xml,{date:new Date('2003-02-01T10:00:00Z')})
    }
  })
  const c=spreadsheetConnector(file,{...contract,columns:'AA:AB'})
  await c.read()
  await c.write([{op:'remove',id:'one'}])
  const zip=await JSZip.loadAsync(await readFile(file))
  for(const [part,xml] of originals){
    expect(await zip.file(part).async('string')).toBe(xml)
    expect(zip.file(part).date.toISOString()).toBe('2003-02-01T10:00:00.000Z')
  }
})

it('normalizes the ordering of unrelated worksheet relationships and omits a relationship part if none is needed',async()=>{
  await makeBook()
  const fileRels='xl/worksheets/_rels/sheet1.xml.rels'
  let c=spreadsheetConnector(file,contract)
  await c.read()
  await c.write(set)
  let zip=await JSZip.loadAsync(await readFile(file))
  expect(zip.file(fileRels)).toBeNull()
  const a='<Relationship Id="rA" Type="urn:producer" Target="../A.xml"/>',b='<Relationship Id="rB" Type="urn:producer" Target="../B.xml"/>'
  await editZip(file,async z=>{
    z.file('xl/A.xml','<a/>');z.file('xl/B.xml','<b/>')
    z.file(fileRels,'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+a+b+'</Relationships>')
  })
  c=spreadsheetConnector(file,contract)
  await c.read()
  const change=await c.prepare([{op:'set',id:'two',fields:{qty:26}}],{tamper:tmp=>editZip(tmp,async(z,text)=>{
    const xml=await text(fileRels)
    expect(xml).toContain(a+b)
    z.file(fileRels,xml.replace(a+b,b+a))
  })})
  change.commit()
  zip=await JSZip.loadAsync(await readFile(file))
  expect(await zip.file(fileRels).async('string')).toContain(b+a)
})

it('compares VML note order after a removal crosses a two-digit row number',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  ws.getCell('AA1').value='ID';ws.getCell('AB1').value='Quantity'
  for(let r=2;r<=12;r++){ws.getCell('AA'+r).value='id'+r;ws.getCell('AB'+r).value=r}
  ws.getCell('AB10').note='ten';ws.getCell('AB11').note='eleven'
  await wb.xlsx.writeFile(file)
  const c=spreadsheetConnector(file,{...contract,headerRow:1})
  await c.read()
  await c.write([{op:'remove',id:'id3'}])
  const out=new ExcelJS.Workbook();await out.xlsx.readFile(file)
  expect(out.getWorksheet(sheet).getCell('AB9').note).toBe('ten')
  expect(out.getWorksheet(sheet).getCell('AB10').note).toBe('eleven')
})

it('uses the style table belonging to the generated row XML when the workbook library allocates an equivalent style ID',async()=>{
  await makeBook()
  const input=new ExcelJS.Workbook()
  await input.xlsx.readFile(file)
  input.getWorksheet(sheet).getCell('AB13').numFmt='0.000'
  await input.xlsx.writeFile(file)
  const proto=Object.getPrototypeOf(await XlsxPopulate.fromBlankAsync())
  const original=proto.outputAsync
  const writer=vi.spyOn(proto,'outputAsync').mockImplementation(async function(...args){
    // Reindex a cell to a byte-for-byte duplicate style in the generated package.
    // The cell XML and style table must be taken from the same serialization.
    const zip=await JSZip.loadAsync(await original.apply(this,args))
    const part='xl/worksheets/sheet1.xml',stylesPart='xl/styles.xml'
    const xml=await zip.file(part).async('string'),styles=await zip.file(stylesPart).async('string')
    const cell=/<c\b[^>]*\br="AB13"[^>]*>/.exec(xml)[0]
    const id=Number(/\bs="(\d+)"/.exec(cell)[1])
    const styleList=/<cellXfs\b([^>]*?)>([\s\S]*?)<\/cellXfs>/.exec(styles)
    const formats=[...styleList[2].matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g)].map(m=>m[0])
    expect(formats[id]).toBeDefined()
    const count=formats.length
    zip.file(stylesPart,styles.replace(styleList[0],'<cellXfs'+styleList[1].replace(/count="\d+"/,'count="'+(count+1)+'"')+'>'+styleList[2]+formats[id]+'</cellXfs>'))
    zip.file(part,xml.replace(cell,cell.replace(/\bs="\d+"/,'s="'+count+'"')))
    return zip.generateAsync({type:'nodebuffer'})
  })
  try {
    const c=spreadsheetConnector(file,contract)
    await c.read()
    await c.write(set)
  } finally {writer.mockRestore()}
  const result=new ExcelJS.Workbook();await result.xlsx.readFile(file)
  expect(result.getWorksheet(sheet).getCell('AB13').numFmt).toBe('0.000')
  expect(result.getWorksheet(sheet).getCell('AB13').value).toBe(25)
})

it('distinguishes a protected table attribute from whitespace separating its permitted range',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  ws.addTable({name:'Stock',ref:'AA11',headerRow:true,columns:[{name:'ID'},{name:'Quantity'}],rows:[['one',1],['two',2]]})
  await wb.xlsx.writeFile(file)
  const part='xl/tables/table1.xml'
  await editZip(file,async(zip,text)=>{
    const xml=await text(part)
    zip.file(part,xml.replace(/(<table\b[^>]*?) ref=/,'$1 customStyle="keep"   ref=').replace(/(<autoFilter\b[^>]*?) ref=/,'$1 filterMode="on"   ref='))
  })
  const c=spreadsheetConnector(file,{...contract,table:'Stock'})
  await c.read()
  const legal=await c.prepare(set,{tamper:tmp=>editZip(tmp,async(zip,text)=>{
    zip.file(part,(await text(part)).replaceAll('   ref=',' ref='))
  })})
  legal.discard()
  await expect(c.prepare(set,{tamper:tmp=>editZip(tmp,async(zip,text)=>{
    const xml=await text(part)
    expect(xml).toContain('customStyle="keep"')
    zip.file(part,xml.replace('customStyle="keep"','customStyle="changed"'))
  })})).rejects.toMatchObject({code:'check-failed',details:{parts:[say('write.partBeyondRange',{part})]}})
})

it('accepts a newly inserted calculation flag preceding another calculation attribute, retaining that attribute exactly',async()=>{
  await makeBook()
  await editZip(file,async(zip,text)=>zip.file(bookXml,(await text(bookXml)).replace(/<calcPr\b[^>]*\/>/,'<calcPr calcId="42"/>')))
  const c=spreadsheetConnector(file,contract)
  await c.read()
  const prepared=await c.prepare(set,{tamper:tmp=>editZip(tmp,async(zip,text)=>{
    const xml=await text(bookXml)
    expect(xml).toContain('<calcPr calcId="42" fullCalcOnLoad="1"/>')
    zip.file(bookXml,xml.replace('<calcPr calcId="42" fullCalcOnLoad="1"/>','<calcPr   fullCalcOnLoad="1" calcId="42"/>'))
  })})
  prepared.discard()
})

it('retains a shared formula during a set-only write and a separate array formula when moving rows',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  for(const [i,[id,qty]] of [['ID','Quantity'],['one',1],['two',2],['three',3]].entries()){
    ws.getCell('AA'+(11+i)).value=id
    ws.getCell('AB'+(11+i)).value=qty
  }
  ws.getCell('AC11').value='User calculation'
  ws.fillFormula('AC12:AC18','AB12+5',[6,7,8,5,5,5,5],'shared')
  ws.fillFormula('H18:H19','B18+1',[1,1],'shared')
  ws.fillFormula('J18:J19','Q3:Q4*2',[0,2],'array')
  await wb.xlsx.writeFile(file)
  const c=spreadsheetConnector(file,contract)
  await c.read()
  const part='xl/worksheets/sheet1.xml'
  const cellFormula=(xml,ref)=>new RegExp('<c r="'+ref+'"[^>]*><f([^>]*)').exec(xml)?.[1]
  await c.write(set)
  let zip=await JSZip.loadAsync(await readFile(file))
  const flat=await zip.file(part).async('string')
  expect(cellFormula(flat,'AC12')).toContain('t="shared"')
  expect(cellFormula(flat,'AC13')).toContain('t="shared"')
  expect(cellFormula(flat,'J18')).toContain('t="array"')
  await c.write([{op:'set',id:'three',fields:{qty:4}},{op:'remove',id:'one'}])
  zip=await JSZip.loadAsync(await readFile(file))
  const moved=await zip.file(part).async('string')
  expect(cellFormula(moved,'J18')).toContain('t="array"')
  const after=new ExcelJS.Workbook();await after.xlsx.readFile(file)
  expect(after.getWorksheet(sheet).getCell('AC12').formula).toBe('AB12+5')
  expect(after.getWorksheet(sheet).getCell('AC13').formula).toBe('AB13+5')
  expect(after.getWorksheet(sheet).getCell('AC18').formula).toBe('AB18+5')
  expect(after.getWorksheet(sheet).getCell('H19').formula).toBe('B19+1')
  expect(moved).not.toContain('<f t=""')
})

it('reports the required blank separator separately from a non-carried formula occupying a new row',async()=>{
  await makeBook()
  const wb=new ExcelJS.Workbook();await wb.xlsx.readFile(file)
  const ws=wb.getWorksheet(sheet)
  ws.getCell('AC11').value='Extra'
  ws.getCell('AC16').value='keep'
  await wb.xlsx.writeFile(file)
  const add=[{op:'add',fields:{id:'new',qty:5}}]
  const blank=spreadsheetConnector(file,{...contract,end:'blank-row'})
  await blank.read()
  await expect(blank.prepare(add)).rejects.toMatchObject({code:'no-room',ref:{key:'officeFiles:spreadsheet.room.noRoomBlank'},message:say('room.noRoomBlank',{row:16})})
  ws.getCell('AC16').value=null
  ws.getCell('AC15').value={formula:'1+5',result:6}
  await wb.xlsx.writeFile(file)
  const c=spreadsheetConnector(file,contract)
  await c.read()
  await expect(c.prepare(add)).rejects.toMatchObject({code:'no-room',ref:{key:'officeFiles:spreadsheet.room.noRoomWhy'},message:say('room.noRoomWhy',{row:15,why:'AC15'})})
  ws.getCell('AC15').value='handwritten note'
  await wb.xlsx.writeFile(file)
  const plain=spreadsheetConnector(file,{...contract,columns:'AA:AC'})
  await plain.read()
  await expect(plain.prepare(add)).rejects.toMatchObject({code:'no-room',message:expect.stringContaining('(AC15)')})

})

it('with end "blank-row", a merge over the new row is named as what is in the way, with the blank row still asked for',async()=>{
  await makeBook()
  const wb=new ExcelJS.Workbook();await wb.xlsx.readFile(file)
  wb.getWorksheet(sheet).mergeCells('AA15:AB15')
  await wb.xlsx.writeFile(file)
  const blank=spreadsheetConnector(file,{...contract,end:'blank-row'})
  await blank.read()
  const why=englishT('officeFiles:spreadsheet.room.merged',{range:'AA15:AB15'})
  await expect(blank.prepare([{op:'add',fields:{id:'new',qty:5}}])).rejects.toMatchObject({code:'no-room',ref:{key:'officeFiles:spreadsheet.room.noRoomWhyBlank'},message:say('room.noRoomWhyBlank',{row:15,why})})
})

it('adds below a list beside a disjoint merged cell and leaves the merge untouched',async()=>{
  await makeBook()
  const wb=new ExcelJS.Workbook();await wb.xlsx.readFile(file)
  wb.getWorksheet(sheet).mergeCells('A15:B15')
  await wb.xlsx.writeFile(file)
  const c=spreadsheetConnector(file,contract)
  await c.read();await c.write([{op:'add',fields:{id:'new',qty:5}}])
  const after=new ExcelJS.Workbook();await after.xlsx.readFile(file)
  expect(after.getWorksheet(sheet).getCell('B15').master.address).toBe('A15')
  expect(after.getWorksheet(sheet).getCell('AA15').value).toBe('new')
})

it('never copies a header formula down or treats a first-row formula as a carried data formula',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  ws.getCell('AA11').value='ID';ws.getCell('AB11').value='Quantity'
  ws.getCell('AC11').value={formula:'B11+5',result:5}
  const source={...contract,columns:'AA:AC'}
  const add=[{op:'add',fields:{id:'new',qty:4}}]
  await wb.xlsx.writeFile(file)
  let c=spreadsheetConnector(file,source)
  await c.read();await c.write(add)
  const written=new ExcelJS.Workbook();await written.xlsx.readFile(file)
  expect(written.getWorksheet(sheet).getCell('AC12').value).toBeNull()
  ws.getCell('AC12').value={formula:'B12+5',result:5}
  await wb.xlsx.writeFile(file)
  c=spreadsheetConnector(file,source)
  await c.read()
  await expect(c.prepare(add)).rejects.toMatchObject({code:'no-room',details:{row:12}})
})

it('preserves compound local defined names verbatim during a removal that has no filter or table to fit',async()=>{
  await makeBook()
  const formula="'O''Brien! Parts'!AA11:AB14+0"
  await editZip(file,async(zip,text)=>zip.file(bookXml,(await text(bookXml)).replace('</sheets>','</sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0">'+formula+'</definedName></definedNames>')))
  const c=spreadsheetConnector(file,contract)
  await c.read()
  expect((await c.write([{op:'remove',id:'two'}])).fitted).toEqual([])
  const out=await JSZip.loadAsync(await readFile(file))
  expect(await out.file(bookXml).async('string')).toContain('>'+formula+'</definedName>')
})

it('moves Total Row height and visibility onto its new row while retaining a separately formatted data row',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  ws.addTable({name:'Stock',ref:'AA11',headerRow:true,totalsRow:true,
    columns:[{name:'ID',totalsRowLabel:'Total'},{name:'Quantity',totalsRowFunction:'sum'}],
    rows:[['one',1],['two',2],['three',3]]})
  ws.getRow(13).height=29;ws.getRow(13).hidden=true
  ws.getRow(15).height=41;ws.getRow(15).hidden=true
  await wb.xlsx.writeFile(file)
  const c=spreadsheetConnector(file,{...contract,table:'Stock'})
  await c.read()
  await c.write([{op:'add',fields:{id:'new',qty:5}}])
  const out=new ExcelJS.Workbook();await out.xlsx.readFile(file)
  const s=out.getWorksheet(sheet)
  expect(s.getRow(13).height).toBe(29);expect(s.getRow(13).hidden).toBe(true)
  expect(s.getRow(15).height).toBeUndefined();expect(s.getRow(15).hidden).toBe(false)
  expect(s.getRow(16).height).toBe(41);expect(s.getRow(16).hidden).toBe(true)
})

it('preserves unfamiliar VML drawing coordinates as stored instead of interpreting a trailing number as a column',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  for (const [i,[id,qty]] of [['ID','Quantity'],['one',1],['two',2],['three',3]].entries()) {
    ws.getCell('AA'+(11+i)).value=id;ws.getCell('AB'+(11+i)).value=qty
  }
  ws.getCell('AB14').note='note with legacy, opaque placement'
  await wb.xlsx.writeFile(file)
  const drawing='xl/drawings/vmlDrawing1.vml'
  let original
  await editZip(file,async(zip,text)=>{
    original=(await text(drawing)).replace('<x:Column>27</x:Column>','<x:Column>legacy27</x:Column>')
    expect(original).toContain('legacy27')
    zip.file(drawing,original)
  })
  const c=spreadsheetConnector(file,contract)
  await c.read()
  await c.write([{op:'remove',id:'one'}])
  const out=await JSZip.loadAsync(await readFile(file))
  expect(await out.file(drawing).async('string')).toBe(original)
})

it('preserves the bytes of an unrelated table part with no declared range on an ordinary cell update',async()=>{
  await makeBook()
  const orphan='xl/tables/legacy.xml',rels='xl/worksheets/_rels/sheet1.xml.rels'
  const xml='<table name="Legacy" displayName="Legacy"><tableColumns count="1"><tableColumn id="1" name="No range"/></tableColumns></table>'
  await editZip(file,async(zip,text)=>{
    zip.file(orphan,xml)
    zip.file(rels,'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdLegacy" Type="'+relationType+'table" Target="../tables/legacy.xml"/></Relationships>')
    zip.file(contentTypes,(await text(contentTypes)).replace('</Types>','<Override PartName="/'+orphan+'" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/></Types>'))
  })
  const source=spreadsheetConnector(file,contract)
  await source.read();await source.write(set)
  const out=await JSZip.loadAsync(await readFile(file))
  expect(await out.file(orphan).async('string')).toBe(xml)
})

it('retains the original style XML byte for byte on a CRM append',async()=>{
  const fixtures=fileURLToPath(new URL('../fixtures/',import.meta.url))
  const bytes=await readFile(join(fixtures,'samples/crm/contacts.xlsx'))
  const schema=JSON.parse(await readFile(join(fixtures,'extensions/crm/sources/contacts.contract.json'),'utf8'))
  await writeFile(file,bytes)
  const c=spreadsheetConnector(file,schema)
  await c.read()
  await c.write([{op:'add',fields:{name:'Ada Example',email:'ada@example.org',status:'Lead'}}])
  expect((await c.read()).at(-1).id).toBe('ada@example.org')
  const before=await JSZip.loadAsync(bytes),after=await JSZip.loadAsync(await readFile(file))
  expect(await after.file('xl/styles.xml').async('nodebuffer')).toEqual(await before.file('xl/styles.xml').async('nodebuffer'))
})

it('compares ordered style definitions, disregarding only accurate optional counts on known style collections',()=>{
  const wrap=(body)=>'<styleSheet xmlns="urn:styles">'+body+'</styleSheet>'
  for (const key of ['numFmts','fonts','fills','borders','cellStyleXfs','cellXfs','cellStyles','dxfs','tableStyles']) {
    const a=wrap('<'+key+' count="2"><one/><two/></'+key+'>')
    expect(sameStyleDefinitions(a,a.replace(' count="2"',''))).toBe(true)
    expect(sameStyleDefinitions(a,a.replace('count="2"','count="3"'))).toBe(false)
    expect(sameStyleDefinitions(a,a.replace('<one/><two/>','<two/><one/>'))).toBe(false)
  }
  for(const name of ['private','s:fonts xmlns:s="urn:vendor"']) {
    const a=wrap('<'+name+' count="0"/>')
    expect(sameStyleDefinitions(a,a.replace(' count="0"',''))).toBe(false)
  }
  expect(sameStyleDefinitions(wrap('<fonts count="0"/>'),wrap('<fonts count="0"/>'))).toBe(true)
})

it('never reaches style assembly after the workbook parser rejects a missing stylesheet',async()=>{
  await makeBook()
  await editZip(file,async(zip,text)=>{
    zip.remove('xl/styles.xml')
    zip.file(relationships,(await text(relationships)).replace(/<Relationship\b[^>]*Type="[^"]*\/styles"[^>]*\/>/,''))
    zip.file(contentTypes,(await text(contentTypes)).replace(/<Override PartName="\/xl\/styles.xml"[^>]*\/>/,''))
  })
  const original=await readFile(file)
  const c=spreadsheetConnector(file,contract)
  await expect(c.prepare(set)).rejects.toMatchObject({code:'contract',ref:{key:'officeFiles:spreadsheet.contract.unreadable'}})
  expect(await readFile(file)).toEqual(original)
})

it('T-U-042 a write to a workbook whose calculation settings end in a space adds only the recalculation flag',async()=>{
  await makeBook()
  await editZip(file,async(zip,text)=>{
    const xml=await text(bookXml)
    const spaced=xml.replace(/<calcPr\b[^>]*\/>|(?=<\/workbook>)/,'<calcPr calcId="144525" />')
    expect(spaced).toContain('<calcPr calcId="144525" />')
    zip.file(bookXml,spaced)
  })
  const was=await (await JSZip.loadAsync(await readFile(file))).file(bookXml).async('string')
  const c=spreadsheetConnector(file,contract)
  await c.read()
  await c.write(set)
  const now=await (await JSZip.loadAsync(await readFile(file))).file(bookXml).async('string')
  expect(now).toBe(was.replace('<calcPr calcId="144525" />','<calcPr calcId="144525" fullCalcOnLoad="1" />'))
})

it('T-U-042 a write keeps the list sheet\'s relationships as the producer wrote them',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(sheet)
  for(const [i,values] of [['ID','Quantity'],['one',1],['two',2],['three',3]].entries()) { ws.getCell('AA'+(11+i)).value=values[0]; ws.getCell('AB'+(11+i)).value=values[1] }
  ws.getCell('A1').value={text:'Example',hyperlink:'https://example.invalid/'}
  await wb.xlsx.writeFile(file)
  const rels='xl/worksheets/_rels/sheet1.xml.rels'
  await editZip(file,async(zip,text)=>{
    const xml=await text(rels)
    expect(xml).toMatch(/"\/>/)
    zip.file(rels,xml.replace(/"\/>/g,'" />'))
  })
  const was=await (await JSZip.loadAsync(await readFile(file))).file(rels).async('string')
  const c=spreadsheetConnector(file,contract)
  await c.read()
  await c.write(set)
  expect(await (await JSZip.loadAsync(await readFile(file))).file(rels).async('string')).toBe(was)
})
