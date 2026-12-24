import { expect, it } from 'vitest'
import JSZip from 'jszip'
import { bookOf, relsIn, tablesOf, textOf } from './workbookParts'
import { assembleSheet } from './assembleSheet'
import { englishT } from '../../../../shared/i18n'

const relationship = (id: string, target: string, type = 'sheet', mode = '') =>
  `<Relationship Id="${id}" Type="schemas/${type}" Target="${target}"${mode}/>`

it('follows package relationships relative to the source part and skips external targets', async () => {
  const zip = new JSZip()
  const wb = '<workbook><workbookPr date1904="true"/><sheets><sheet name="Lost" r:id="r0"/><sheet name="A &amp; B" r:id="r2"/><sheet name="Chart" r:id="r3"/></sheets></workbook>'
  zip.file('xl/workbook.xml',wb)
  const relationships = '<Relationships>'+relationship('r2','./worksheets/a.xml')+relationship('r3','/outside/here.xml')+'</Relationships>'
  zip.file('xl/_rels/workbook.xml.rels',relationships)
  expect(await textOf(zip,'xl/workbook.xml')).toBe(wb)
  expect(await textOf(zip,'missing')).toBeNull()
  const result = await bookOf(zip)
  expect(result.date1904).toBe(true)
  expect(result.sheets).toEqual({'A & B':{index:1,path:'xl/worksheets/a.xml',rels:'xl/worksheets/_rels/a.xml.rels'},Chart:{index:2,path:'outside/here.xml',rels:'outside/_rels/here.xml.rels'}})
  expect(await bookOf(new JSZip())).toEqual({wbXml:'',rels:[],sheets:{},date1904:false})
  const table = relationship('tab','../tables/A&amp;B.xml','table')
  const external = relationship('url','https://example.com/list','table',' TargetMode="External"')
  const unrelated = relationship('note','elsewhere','note')
  const missing = relationship('missing','../tables/missing.xml','table')
  const sheetRels = relsIn(table+external+unrelated+missing,'xl/worksheets/a.xml')
  expect(sheetRels[0]).toEqual({id:'tab',type:'schemas/table',target:'xl/tables/A&B.xml',raw:table})
  expect(sheetRels[1]).toEqual({id:'url',type:'schemas/table',target:null,raw:external})
  zip.file('xl/tables/A&B.xml','<tables><table name="Stock" displayName="Rows" ref="B2:H9" totalsRowCount="1" headerRowCount="0"/></tables>')
  expect(await tablesOf(zip,sheetRels)).toEqual([{path:'xl/tables/A&B.xml',name:'Stock',displayName:'Rows',ref:{c1:2,r1:2,c2:8,r2:9},totals:1,headerRows:0}])
})

it('copies worksheet data and links while retaining header bytes and producer metadata', () => {
  const oldHeader = '<row r="1" origin="old"/><row r="2" origin="old"><c/></row>'
  const oldData = '<sheetData>'+oldHeader+'<row r="3"/></sheetData>'
  const newData = '<sheetData new="1"><row r="1"/><row r="2"/><row r="3"><c r="A3"/></row><row r="4"/><row/></sheetData>'
  const expectedData = newData.replace('<row r="1"/><row r="2"/>',oldHeader)
  const links = '<hyperlinks><hyperlink ref="A2"/></hyperlinks>'
  const original = '<worksheet><dimension ref="A1:A3"/>'+oldData+'<pageMargins/><extLst/></worksheet>'
  expect(assembleSheet(original,'<worksheet><dimension ref="A1:A4"/>'+newData+links+'</worksheet>',2)).toBe('<worksheet><dimension ref="A1:A4"/>'+expectedData+links+'<pageMargins/><extLst/></worksheet>')
  expect(assembleSheet(original.replace('<pageMargins/>','<hyperlinks/>'),'<worksheet>'+newData+'</worksheet>',2)).toBe('<worksheet>'+expectedData+'<extLst/></worksheet>')
  expect(assembleSheet('<worksheet><sheetData/></worksheet>','<worksheet><sheetData/>'+links+'</worksheet>',0)).toBe('<worksheet><sheetData/>'+links+'</worksheet>')
  expect(() => assembleSheet('<worksheet/>',newData,2)).toThrow(englishT('officeFiles:spreadsheet.contract.sheetDataMissing'))
  expect(() => assembleSheet(oldData,'<worksheet/>',2)).toThrow(englishT('officeFiles:spreadsheet.contract.sheetDataMissing'))
})

it('retains a multiline header at row 12, accepts rows with implicit numbering and replaces attributed hyperlinks', () => {
  const oldHeader = '<row r="12"><c r="A12"><v>two words</v></c>\n<c r="B12"/></row>'
  const links = '<hyperlinks xmlns:r="relationships"><hyperlink ref="B13"/></hyperlinks>'
  const old = '<worksheet><sheetData><row/>'+oldHeader+'</sheetData><hyperlinks old="1"><hyperlink ref="C2"/></hyperlinks></worksheet>'
  const fresh = '<worksheet><sheetData><row/><row r="12"/><row r="13"/></sheetData>'+links+'</worksheet>'
  expect(assembleSheet(old,fresh,12)).toBe(fresh.replace('<row r="12"/>',oldHeader))
})

it('moves relative rows and columns independently, preserves absolute references and Excel string literals', async () => {
  const { moveFormula } = await import('./moveFormula')
  const formula = 'SUM(A9,$Z10,AA$12,$AB$13,"AA9",A100:B101)+LOG10(20)+Sheet!C3+Table[Item]'
  expect(moveFormula(formula,'Y12','AA14')).toBe('SUM(C11,$Z12,AC$12,$AB$13,"AA9",C102:D103)+LOG10(20)+Sheet!C3+Table[Item]')
  expect(moveFormula('AA30 + Z200 + "two words X19"','AA12','Z10')).toBe('Z28 + Y198 + "two words X19"')
})

it('reads non-self-closing workbook part declarations, optional relationship attributes and table defaults', async () => {
  const zip = new JSZip()
  const relationship = '<Relationship Id="r1" Target="worksheets/one.xml"></Relationship>'
  zip.file('xl/_rels/workbook.xml.rels',relationship)
  zip.file('xl/workbook.xml','<workbook><workbookPr codeName="Probe" date1904="1"/><sheet name="One" r:id="r1"></sheet></workbook>')
  const book = await bookOf(zip)
  expect(book.date1904).toBe(true)
  expect(book.sheets.One.path).toBe('xl/worksheets/one.xml')
  expect(book.rels).toEqual([{id:'r1',type:'',target:'xl/worksheets/one.xml',raw:relationship.split('</')[0]}])
  expect(relsIn(null,'xl/workbook.xml')).toEqual([])
  const broken = '<Relationship Type="schemas/table"/>'
  expect(relsIn(broken,'xl/workbook.xml')).toEqual([{id:undefined,type:'schemas/table',target:'xl/',raw:broken}])
  zip.file('xl/tables/tab.xml','<table displayName="Shown" ref="B1:C4"/>')
  const links = relsIn('<Relationship Type="schemas/table" Target="tables/tab.xml"/>','xl/workbook.xml')
  expect(await tablesOf(zip,links)).toEqual([{path:'xl/tables/tab.xml',name:undefined,displayName:'Shown',ref:{c1:2,r1:1,c2:3,r2:4},totals:0,headerRows:1}])
})

it('rejects malformed shared-formula origins and destinations instead of shifting a substring', async () => {
  const { moveFormula } = await import('./moveFormula')
  for (const ref of ['!A1','A1#']) {
    expect(()=>moveFormula('B1',ref,'A1')).toThrow()
    expect(()=>moveFormula('B1','A1',ref)).toThrow()
  }
})

it('discovers an actual sheet named __proto__ and handles a table part without a table element', async () => {
  const zip = new JSZip()
  zip.file('xl/workbook.xml','<workbook><sheet name="__proto__" r:id="r"/></workbook>')
  zip.file('xl/_rels/workbook.xml.rels','<Relationship Id="r" Target="worksheets/one.xml"/>')
  expect(Object.keys((await bookOf(zip)).sheets)).toEqual(['__proto__'])
  zip.file('xl/tables/empty.xml','<placeholder/>')
  const links = relsIn('<Relationship Type="schemas/table" Target="tables/empty.xml"/>','xl/workbook.xml')
  expect(await tablesOf(zip,links)).toEqual([{ path:'xl/tables/empty.xml', name:undefined, displayName:undefined, ref:null, totals:0, headerRows:1 }])
})

it('T-U-042 style definitions written with line breaks and indents between elements are the same definitions', async () => {
  const { sameStyleDefinitions } = await import('./workbookParts')
  const compact = '<styleSheet xmlns="urn:styles"><fills count="1"><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills></styleSheet>'
  const pretty = '<styleSheet xmlns="urn:styles">\n  <fills count="1">\n    <fill>\n      <patternFill patternType="solid"> <fgColor rgb="FFFFFF00"/> </patternFill>\n    </fill>\n  </fills>\n</styleSheet>\n'
  expect(sameStyleDefinitions(pretty, compact)).toBe(true)
  expect(sameStyleDefinitions(pretty, compact.replace('FFFFFF00', 'FFFF0000'))).toBe(false)
  // Text that says something is never whitespace between elements.
  expect(sameStyleDefinitions('<s><a>x</a></s>', '<s><a> x </a></s>')).toBe(false)
})

it('T-U-042 a sheet\'s relationships stay the producer\'s text, with only the links the write added or dropped changed', async () => {
  const { keptRelationships } = await import('./workbookParts')
  const link = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink'
  const file = '<?xml version="1.0"?>\r\n<Relationships xmlns="p"><Relationship Id="rId1" Type="t/drawing" Target="../drawings/d1.xml" />' +
    `<Relationship Id="rId2" Type="${link}" Target="https://example.invalid/a" TargetMode="External" /></Relationships>`
  const library = (extra = '') => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="p"><Relationship Id="rId1" Type="t/drawing" Target="../drawings/d1.xml"/>' + extra + '</Relationships>'
  const kept = `<Relationship Id="rId2" Type="${link}" Target="https://example.invalid/a" TargetMode="External"/>`
  const added = `<Relationship Id="rId3" Type="${link}" Target="mailto:a@example.invalid" TargetMode="External"/>`
  // Written another way, nothing changed: the file's own text.
  expect(keptRelationships(file, library(kept))).toBe(file)
  // A link added goes at the end; a link dropped goes, and nothing else moves.
  expect(keptRelationships(file, library(kept + added))).toBe(file.replace('</Relationships>', added + '</Relationships>'))
  expect(keptRelationships(file, library())).toBe(file.replace(/<Relationship Id="rId2"[^>]*\/>/, ''))
  // A relationship the library changed, or a part the file didn't have, is the library's.
  expect(keptRelationships(file, library(kept.replace('/a"', '/b"')))).toBe(library(kept.replace('/a"', '/b"')))
  expect(keptRelationships(null, library())).toBe(library())
  expect(keptRelationships(file, null)).toBeNull()
  expect(keptRelationships('<Relationships><Relationship Id="rId1" Type="t" Target="x"></Relationship></Relationships>', library())).toBe(library())
})

it('T-U-042 relationships are told apart by every part, whatever order the producer writes their attributes in', async () => {
  const { keptRelationships } = await import('./workbookParts')
  const tag = (id: string, type: string, target: string, mode = '') => `<Relationship Target="${target}"${mode} Type="${type}" Id="${id}"/>`
  const external = ' TargetMode="External"'
  const file = `<Relationships xmlns="p">${tag('rId1', 't/drawing', 'd.xml')}${tag('rId2', 't/hyperlink', 'https://a', external)}</Relationships>`
  const library = (...tags: string[]) => `<?xml version="1.0"?><Relationships xmlns="p">${tags.join('')}</Relationships>`
  // The library gave a link another Id: the link goes under its new Id, at the end.
  const renumbered = tag('rId5', 't/hyperlink', 'https://a', external), another = tag('rId6', 't/hyperlink', 'https://c', external)
  expect(keptRelationships(file, library(tag('rId1', 't/drawing', 'd.xml'), renumbered, another)))
    .toBe(file.replace(tag('rId2', 't/hyperlink', 'https://a', external), '').replace('</Relationships>', renumbered + another + '</Relationships>'))
  // The same Id with another target, type or mode: the library's part.
  for (const changed of [tag('rId2', 't/hyperlink', 'https://b', external), tag('rId2', 't/other', 'https://a', external), tag('rId2', 't/hyperlink', 'https://a')]) {
    const out = library(tag('rId1', 't/drawing', 'd.xml'), changed)
    expect(keptRelationships(file, out)).toBe(out)
  }
  // Parts that would run together are still different relationships.
  const joined = '<Relationships>' + tag('r1', 'xy', 't') + '</Relationships>'
  expect(keptRelationships(joined, library(tag('r1x', 'y', 't')))).toBe('<Relationships>' + tag('r1x', 'y', 't') + '</Relationships>')
})

it('T-U-042 a relationships part written with closing tags, or with none at all, is the library\'s', async () => {
  const { keptRelationships } = await import('./workbookParts')
  const same = '<Relationships><Relationship Id="a" Type="t" Target="x"/></Relationships>'
  expect(keptRelationships('<Relationships><Relationship Id="a" Type="t" Target="x"></Relationship></Relationships>', same)).toBe(same)
  const linked = '<Relationships xmlns="p"><Relationship Id="h" Type="t/hyperlink" Target="https://a" TargetMode="External"/></Relationships>'
  expect(keptRelationships('<Relationships xmlns="p"/>', linked)).toBe(linked)
})

it('T-U-042 a link added with dollar signs in its target goes in as written', async () => {
  const { keptRelationships } = await import('./workbookParts')
  const file = '<Relationships xmlns="p"><Relationship Id="rId1" Type="t/drawing" Target="d.xml"/></Relationships>'
  const link = '<Relationship Id="rId2" Type="t/hyperlink" Target="https://example.invalid/?a=$&amp;b=$$&amp;c=$\'&amp;d=$`" TargetMode="External"/>'
  expect(keptRelationships(file, '<Relationships xmlns="p"><Relationship Id="rId1" Type="t/drawing" Target="d.xml"/>' + link + '</Relationships>'))
    .toBe('<Relationships xmlns="p"><Relationship Id="rId1" Type="t/drawing" Target="d.xml"/>' + link + '</Relationships>')
})
