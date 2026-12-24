import { expect, it } from 'vitest'
import JSZip from 'jszip'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changedParts, diff, inspect, parts, sheetRest } from './inspect'
import { englishT } from '../../../../shared/i18n'

const worksheet = 'xl/worksheets/items.xml'
const workbook = '<workbook><sheets><sheet name="Stock &amp; Gear" r:id="s1" state="hidden"/></sheets><definedNames><definedName name="Target">Stock!$B$2&amp;A1</definedName></definedNames></workbook>'
const relationship = (id: string, target: string, type: string) => `<Relationship Target="${target}" Type="test/${type}" Id="${id}"/>`
function sample(sheet: string) {
  const zip = new JSZip()
  zip.file('xl/workbook.xml',workbook)
  zip.file('xl/_rels/workbook.xml.rels',relationship('s1','/xl/worksheets/items.xml','worksheet'))
  zip.file(worksheet,sheet)
  return zip
}
const bytes = (zip: JSZip) => zip.generateAsync({type:'nodebuffer'})
const key = (ref: string) => 'Stock & Gear!'+ref

it('reads built-in and custom workbook styles, with cell, row, column and default lookup', async () => {
  const codes: Record<string,string> = {0:'General',1:'0',2:'0.00',3:'#,##0',4:'#,##0.00',9:'0%',10:'0.00%',14:'m/d/yyyy',15:'d-mmm-yy',16:'d-mmm',17:'mmm-yy',22:'m/d/yyyy h:mm',49:'@',51:'builtin:51',170:'units & more'}
  const formats = Object.keys(codes).map(id => `<xf numFmtId="${id}"/>`).join('')
  const formatCells = Object.keys(codes).map((_,i) => `<c r="B${10+i}" s="${i}"><v>1</v></c>`).join('')
  const zip = sample('<worksheet><cols><col min="26" max="27" width="9.25" style="3"/></cols><sheetData><row r="3" s="2" customFormat="1"><c r="AA3"><v>2</v></c><c r="AC3" s="0"><v>2</v></c></row><row r="4" s="2"><c r="Z4"><v>8</v></c></row><row r="8">'+formatCells+'<c r="Z3" s="1"><v>2</v></c></row></sheetData></worksheet>')
  zip.file('xl/styles.xml','<styleSheet><numFmts><numFmt formatCode="units &amp; more" numFmtId="170"/></numFmts><fonts><font><sz val="10"/><b/></font></fonts><fills><fill/></fills><borders><border/></borders><cellXfs>'+formats+'</cellXfs></styleSheet>')
  const {cells,styleOf,features} = await inspect(await bytes(zip))
  for (const [index,format] of Object.values(codes).entries()) {
    expect(JSON.parse(cells[key('B'+(10+index))].style!)).toEqual({numFmt:format,font:'<font><b/><sz val="10"/></font>',fill:'<fill/>',border:'<border/>',align:''})
  }
  const style = (ref:string) => JSON.parse(styleOf(key(ref))!).numFmt
  expect(['Z3','AA3','AB3','Y4','Z4','AA4','AB4'].map(style)).toEqual(['0','0.00','0.00','General','#,##0','#,##0','General'])
  expect(style('AC3')).toBe('General')
  expect(styleOf(key('missing'))).toBe(cells[key('B10')].style)
  expect(styleOf('Missing!Z99')).toBe(cells[key('B10')].style)
  expect(features['Stock & Gear:colWidths']).toBe('26-27:9.3')
})

it('inspects rich shared strings, formula results, link-only cells and independent sheet metadata', async () => {
  const zip = sample('<worksheet><sheetViews><pane state="frozen"/></sheetViews><sheetData>'+
    '<row r="1" hidden="true" ht="22.00" customHeight="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>here</t></is></c><c r="C1" t="s"><v>1</v></c><c r="D1" t="n"><v>003.40</v></c><c r="E1"/><c r="F1" t="str"><v></v></c></row>'+
    '<row r="2" hidden="1"><c r="B2"><f t="shared" si="7">A1&amp;"B1"</f><v>9</v></c></row><row r="3" ht="12" customHeight="true"><c r="B3"><f t="shared" si="7"/><v>0.00</v></c></row><row r="4" hidden="0" ht="18" customHeight="0"/>'+
    '</sheetData><mergeCells><mergeCell ref="A5:B5"/></mergeCells><hyperlinks><hyperlink ref="A1" r:id="url"/><hyperlink ref="E6" location="List!A1"/></hyperlinks>'+
    '<dataValidations><dataValidation prompt="x > y" sqref="A2 B2"/></dataValidations><conditionalFormatting sqref="C1:C8"/>'+
    '<x14:dataValidation><xm:sqref>D4</xm:sqref></x14:dataValidation><x14:conditionalFormatting><xm:sqref>B3</xm:sqref></x14:conditionalFormatting></worksheet>')
  zip.file('xl/sharedStrings.xml','<sst><si><r><rPr><b/><sz val="010"/></rPr><t>First</t></r><r><rPr><sz val="10"/><b/></rPr><t xml:space="preserve"> &amp; </t></r><r><t>third</t><t/></r><rPh><t>phonetic</t></rPh></si><si/></sst>')
  zip.file('xl/worksheets/_rels/items.xml.rels',relationship('url','https://example.com/?a&amp;b','hyperlink')+relationship('note','../comments1.xml','comments')+relationship('vml','../drawings/comments.vml','vmlDrawing')+relationship('thread','/xl/threadedComments/x.xml','threadedComment'))
  zip.file('xl/comments1.xml','<commentList><comment ref="A1"><t>Cell &lt;note&gt;</t></comment></commentList>')
  zip.file('xl/drawings/comments.vml','<x:ClientData ObjectType="Note"><x:Row> 1 </x:Row><x:Column> 2 </x:Column><x:Anchor>1, 3, 2, 4</x:Anchor></x:ClientData>')
  zip.file('xl/threadedComments/x.xml','<threadedComment ref="D1"/><threadedComment ref="A2"/><threadedComment ref="D1"/>')
  zip.file('xl/tables/table1.xml','<table name="Stock" ref="B1:D5"/>')
  zip.file('xl/charts/chart2.xml','<chart/>')
  zip.file('xl/drawings/drawing3.xml','<drawing/>')
  zip.file('xl/drawings/drawingNote.xml','<unrelated/>')
  const {cells,features} = await inspect(await bytes(zip))
  expect(cells[key('A1')]).toEqual({value:'First & third',formula:null,link:'https://example.com/?a&b',style:null,rich:JSON.stringify({runs:[['b sz val=10','First & '],['','third']],guides:['<rPh><t>phonetic</t></rPh>']}),kind:'text',extra:null})
  expect(cells[key('B1')].value).toBe('here')
  expect(cells[key('D1')].value).toBe('3.4')
  for (const ref of ['C1','E1','F1']) expect(cells[key(ref)]).toBeUndefined()
  expect(cells[key('B2')]).toMatchObject({value:'9',formula:'A1&"B1"'})
  expect(cells[key('B3')]).toMatchObject({value:'0',formula:'A2&"B1"'})
  expect(cells[key('E6')]).toEqual({value:null,formula:null,style:null,rich:null,link:'List!A1',kind:null,extra:null})
  expect(features).toMatchObject({
    sheets:['Stock & Gear'],hiddenSheets:['Stock & Gear'],definedNames:['Target=Stock!$B$2&A1'],
    tables:1,charts:1,drawings:1,notes:1,'table:Stock':'B1:D5',
    'Stock & Gear:notes':{A1:'Cell <note>'},'Stock & Gear:noteShapes':'2,1@1,3,2,4','Stock & Gear:threads':'A2 D1',
    'Stock & Gear:rows':{'1':'hidden, height 22','2':'hidden','3':'height 12'},
    'Stock & Gear:merges':'A5:B5','Stock & Gear:frozen':true,'Stock & Gear:hyperlinks':2,
    'Stock & Gear:dataValidations':'A2 B2 D4','Stock & Gear:conditionalFormats':'C1:C8 B3',
  })
})

it('compares intended and unintended cell changes, resolves absent styled cells and tracks parts byte-for-byte', async () => {
  const cell = {value:'1',formula:'B3',style:'look',rich:'bold',link:'http://example.com/'}
  const empty = {value:null,formula:null,style:'look',rich:null,link:null}
  expect(diff({cells:{A:cell,B:cell,C:cell},features:{removed:1,same:2},styleOf:()=>'look'},
    {cells:{A:empty,B:empty,D:empty},features:{added:5,same:2}},['A','E']))
    .toEqual({features:['removed: 1 → undefined','added: undefined → 5'],unintended:['B (value, formula, link, rich text)','C (value, formula, link, rich text, style)'],missingIntended:['E']})
  expect(diff({cells:{A:{...empty,value:''}},features:{}},{cells:{A:empty},features:{}})).toEqual({features:[],unintended:[],missingIntended:[]})
  const old = new JSZip(), next = new JSZip()
  old.file('dir/a','a').file('gone','').file('same','same')
  next.file('dir/a','b').file('added','').file('same','same')
  expect(Object.keys(await parts(await bytes(old)))).toEqual(['dir/a','gone','same'])
  const result = await changedParts(await bytes(old),await bytes(next))
  expect(result).toMatchObject({changed:['dir/a'],added:['added'],removed:['gone']})
  expect(result.before['dir/a']).toEqual(Buffer.from('a'))
  expect(result.after['dir/a']).toEqual(Buffer.from('b'))
})

it('preserves meaning when workbook producers order attributes or relocate a rule', () => {
  const a = '<?xml version="1.0"?><worksheet><dimension ref="A1"/><sheetPr/><sheetData/><autoFilter ref="A1:B3"/><conditionalFormatting sqref="B2"><formula>A1</formula></conditionalFormatting><dataValidations count="1"><dataValidation sqref="B2"><formula2>A1</formula2></dataValidation></dataValidations><extra width="01.20" flag="ok" xml:space="preserve"/></worksheet>'
  const b = '<worksheet><sheetData><row/></sheetData><autoFilter ref="B1:C4"/><conditionalFormatting sqref="C3"><formula>B2</formula></conditionalFormatting><dataValidations count="2"><dataValidation sqref="C3"><formula2>B2</formula2></dataValidation></dataValidations><extra flag="ok" width="1.2"/></worksheet>'
  expect(sheetRest(a)).toBe(sheetRest(b))
  expect(sheetRest(a)).toContain('<extra flag=ok width=1.2/>')
  expect(sheetRest(a)).not.toBe(sheetRest(b.replace('width="1.2"','width="1.3"')))
})

it('raises a precise error for missing references in malformed worksheet XML', async () => {
  const zip = sample('<worksheet><sheetData><row r="1"><c t="n"><v>4</v></c></row></sheetData></worksheet>')
  await expect(inspect(await bytes(zip))).rejects.toMatchObject({code:'contract',ref:{key:'officeFiles:spreadsheet.contract.cellReferenceMissing'},message:englishT('officeFiles:spreadsheet.contract.cellReferenceMissing')})
  zip.file('xl/workbook.xml','<workbook><sheet name="A" r:id="missing"/></workbook>')
  await expect(inspect(await bytes(zip))).rejects.toMatchObject({code:'contract',message:englishT('officeFiles:spreadsheet.contract.sheetRelationshipMissing')})
  zip.file('xl/workbook.xml','<workbook><sheet r:id="s1"/></workbook>')
  await expect(inspect(await bytes(zip))).rejects.toMatchObject({code:'contract',message:englishT('officeFiles:spreadsheet.contract.xmlValueMissing')})
})

it('retains the exact formula body and normalises only sheet metadata tracked independently', () => {
  const original = '<?xml version="1.0"?>\n<worksheet>\n<sheetPr> </sheetPr>\n<dimension ref="F25"/>\n<sheetData />'+
    '<hyperlinks><hyperlink ref="C3"/></hyperlinks><mergeCells count="1">\n<mergeCell ref="A3:B3"/>\n</mergeCells>'+
    '<autoFilter filterMode="on" ref="B2:C9"/><dataValidations allowBlank="yes" count="12">'+
    '<dataValidation format="date" sqref=" $B$2 C4" allowBlank="1"><formula1>A1 + 1</formula1><formula2>$D$5</formula2></dataValidation></dataValidations>'+
    '<x14:dataValidations count="1"><x14:dataValidation allowBlank="1"><xm:f>A1 / 2</xm:f>\n<xm:sqref>$B$2</xm:sqref></x14:dataValidation></x14:dataValidations>'+
    '<x14:conditionalFormatting><xm:f>A1</xm:f></x14:conditionalFormatting><other a="" b="01"/></worksheet>'
  expect(sheetRest(original)).toBe('<worksheet><autoFilter filterMode=on/><dataValidations allowBlank=yes>'+
    '<dataValidation allowBlank=1 format=date><formula1>ZZ99999 + 1</formula1><formula2>$D$5</formula2></dataValidation></dataValidations>'+
    '<x14:dataValidations><x14:dataValidation allowBlank=1><xm:f>ZZ99999 / 2</xm:f></x14:dataValidation></x14:dataValidations>'+
    '<x14:conditionalFormatting><xm:f>A1</xm:f></x14:conditionalFormatting><other a= b=1/></worksheet>')
  expect(sheetRest('<worksheet><conditionalFormatting sqref="*A1"><formula>A1</formula></conditionalFormatting></worksheet>')).toBe('<worksheet><conditionalFormatting><formula>A1</formula></conditionalFormatting></worksheet>')
})

it('reads formatting properties even when a producer explicitly closes empty style elements', async () => {
  const zip=sample('<worksheet><sheetData><row r="1"><c r="B1" s="1"><v>1</v></c></row></sheetData></worksheet>')
  zip.file('xl/styles.xml','<styleSheet><fonts><font/><font family="A"><u val="single"></u><i ></i><b  /></font></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf/><xf fontId="1"><alignment  horizontal="center"  vertical="top" /></xf></cellXfs></styleSheet>')
  const book=await inspect(await bytes(zip))
  expect(JSON.parse(book.cells[key('B1')].style!)).toEqual({numFmt:'General',font:'<font family="A"><b/><i/><u val="single"/></font>',fill:'<fill/>',border:'<border/>',align:'<alignment horizontal="center" vertical="top"/>'})
})

it('T-U-042 resolves the same style from definitions written with line breaks and indents between elements',async()=>{
  const styled=(styles: string)=>{ const zip=sample('<worksheet><sheetData><row r="1"><c r="B1" s="0"><v>1</v></c></row></sheetData></worksheet>'); zip.file('xl/styles.xml',styles); return bytes(zip) }
  const compact='<styleSheet><fonts><font><b/></font></fonts><fills><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills><borders><border><left style="thin"><color rgb="FF000000"/></left></border></borders><cellXfs><xf/></cellXfs></styleSheet>'
  const pretty=compact.replace(/></g,'>\n   <').replace('<fgColor','  <fgColor')
  const a=await inspect(await styled(compact)),b=await inspect(await styled(pretty))
  expect(b.cells[key('B1')].style).toBe(a.cells[key('B1')].style)
  const other=await inspect(await styled(pretty.replace('FFFFFF00','FFFF0000')))
  expect(other.cells[key('B1')].style).not.toBe(a.cells[key('B1')].style)
})

it('T-U-042 decodes numeric character references in strings, and an escaped ampersand before one stays text',async()=>{
  const zip=sample('<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>&#x65E5;&#26399; Don&#039;t</t></is></c><c r="C1" t="s"><v>1</v></c></row></sheetData></worksheet>')
  zip.file('xl/sharedStrings.xml','<sst><si><t>&#26085;&#26399; I&#039;m &#x1F600;</t></si><si><t>&amp;#039; &amp;amp; &lt;b&gt;</t></si></sst>')
  const book=await inspect(await bytes(zip))
  expect(book.cells[key('A1')].value).toBe("日期 I'm \u{1F600}")
  expect(book.cells[key('B1')].value).toBe("日期 Don't")
  expect(book.cells[key('C1')].value).toBe('&#039; &amp; <b>')
})

it('T-U-042 reads a shared formula\'s cell written as an empty element, not self-closed, as the shared formula moved to it',async()=>{
  const zip=sample('<worksheet><sheetData><row r="1"><c r="A1"><f t="shared" ref="A1:C1" si="0">D1+1</f><v>1</v></c><c r="B1"> <f t="shared" si="0"></f> </c><c r="C1"><f t="shared" si="0"> </f><v>3</v></c><c r="E1"><f t="shared" si="7"></f></c></row></sheetData></worksheet>')
  const {cells}=await inspect(await bytes(zip))
  expect(cells[key('B1')].formula).toBe('E1+1')
  expect(cells[key('C1')].formula).toBe('F1+1')
  // A cell of a shared formula the sheet doesn't have holds no formula.
  expect(cells[key('E1')]).toBeUndefined()
})

it('T-U-042 leaves a reference past the last character as text, decodes the last one, and reads a short or spaced shared formula',async()=>{
  const zip=sample('<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>&#x10FFFF;|&#x110000;|&#1114112;</t></is></c>'+
    '<c r="B1"><f t="shared" ref="B1:C1" si="0">1</f><v>1</v></c><c r="C1"><f t="shared" si="0"/><v>1</v></c>'+
    '<c r="D1"><f t="shared" ref="D1:E1" si="1"> F1</f><v>1</v></c><c r="E1"><f t="shared" si="1"/><v>1</v></c></row></sheetData></worksheet>')
  const {cells}=await inspect(await bytes(zip))
  expect(cells[key('A1')].value).toBe('\u{10FFFF}|&#x110000;|&#1114112;')
  expect(cells[key('C1')].formula).toBe('1')
  expect(cells[key('E1')].formula).toBe(' G1')
})

it('counts the actual chart, table, note and drawing parts without counting similarly named attachments',async()=>{
  const zip=sample('<worksheet><sheetData/></worksheet>')
  for(const [folder,stem] of [['charts','chart'],['tables','table'],['drawings','drawing']] as const){
    const path='xl/'+folder+'/'+stem
    for(const name of [path+'1.xml',path+'23.xml','archive/'+path+'3.xml',path+'4.xml.backup',path+'A.xml']) {
      zip.file(name,'<table name="'+name+'" ref="A1:B2"/>')
    }
  }
  for(const name of ['xl/comments.xml','xl/comments12.xml','archive/xl/comments1.xml','xl/comments4.xml.bak','extra.xml']) zip.file(name,'<comment ref="A2"/>')
  const result=await inspect(await bytes(zip))
  expect(result.features).toMatchObject({tables:2,drawings:2,charts:2,notes:2})
  expect(Object.keys(result.features).filter(k=>k.startsWith('table:')).sort()).toEqual(['table:xl/tables/table1.xml','table:xl/tables/table23.xml'])
})

it('keeps hidden and visible sheets distinct, resolves arbitrary attributes around names and ignores phonetics',async()=>{
  const zip=sample('<worksheet><sheetData/></worksheet>')
  zip.file('xl/workbook.xml','<workbook><sheet name="Visible" r:id="a"/><sheet name="Hidden" state="hidden" r:id="b"/><definedNames><definedName localSheetId="0" name="Prefix" hidden="1">Visible!B2</definedName></definedNames></workbook>')
  zip.file('xl/_rels/workbook.xml.rels',relationship('a','xl/worksheets/items.xml','worksheet')+relationship('b','worksheets/xl/other.xml','worksheet'))
  zip.file('xl/worksheets/xl/other.xml','<worksheet><sheetData><row r="40">'+
    '<c t="n" r="AA40" s="1">\n <f si="4" t="shared">ZZ9 + B1</f><v> 8 </v></c>'+
    '<c r="AB40"><f si="4" t="shared"/></c><c r="AC40" t="s"/><c r="AD40" t="n"><v></v></c>'+
    '<c r="AE40" t="inlineStr"><is>\n<r><t xml:space="preserve">A B</t></r><rPh><t>x y</t></rPh></is></c>'+
    '</row></sheetData><hyperlinks><hyperlink ref="AF40" location="Visible!B1"></hyperlink></hyperlinks></worksheet>')
  const {cells,features}=await inspect(await bytes(zip))
  expect(features.sheets).toEqual(['Visible','Hidden'])
  expect(features.hiddenSheets).toEqual(['Hidden'])
  expect(features.definedNames).toEqual(['Prefix=Visible!B2'])
  expect(cells['Hidden!AA40']).toMatchObject({value:'8',formula:'ZZ9 + B1'})
  expect(cells['Hidden!AB40'].formula).toBe('AAA9 + C1')
  expect(cells['Hidden!AC40']).toBeUndefined()
  expect(cells['Hidden!AD40']).toBeUndefined()
  expect(cells['Hidden!AE40'].value).toBe('A B')
  expect(cells['Hidden!AF40'].link).toBe('Visible!B1')
})

it('unpacks by path or bytes identically and distinguishes a newly applied rich run from unchanged empty text',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'sheet-parts-'))
  try {
    const file=join(folder,'sample.xlsx'),zip=sample('<worksheet><sheetData/></worksheet>'),content=await bytes(zip)
    writeFileSync(file,content)
    expect(await parts(file)).toEqual(await parts(content))
    const blank={value:null,formula:null,link:null,style:null,rich:null}
    expect(diff({cells:{A:blank,B:blank},features:{}},{cells:{A:{...blank,rich:'bold'},B:{...blank,value:'changed'}},features:{}},['B','C','C']))
      .toEqual({features:[],unintended:['A (rich text)'],missingIntended:['C','C']})
  }finally{rmSync(folder,{recursive:true,force:true})}
})

it('finds column, row, merge and comment attributes regardless of their order among producer-specific metadata',async()=>{
  const sheet='<worksheet><cols><col customWidth="1" max="2" width="11.5" min="1"/><col customWidth="1" width="17" max="4" min="3" style="2"/></cols>'+
    '<sheetData><row spans="1:4" ht="23" hidden="1" customHeight="true" customFormat="1" s="1" r="11"/><row spans="1:4" r="12"/></sheetData>'+
    '<mergeCells><mergeCell ref="J12:K12"/><mergeCell ref="P8:P9"/></mergeCells></worksheet>'
  const zip=sample(sheet)
  zip.file('xl/styles.xml','<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="1"/><xf numFmtId="9"/></cellXfs></styleSheet>')
  zip.file('xl/worksheets/_rels/items.xml.rels',relationship('comments','./../comments12.xml','comments')+relationship('vml','./../drawings/comment.vml','vmlDrawing')+relationship('thread','./../threadedComments/one.xml','threadedComment'))
  zip.file('xl/comments12.xml','<comments><comment authorId="0" ref="C11"><r><t>&apos;&quot;&lt;&gt;&amp;</t></r></comment></comments>')
  zip.file('xl/threadedComments/one.xml','<threadedComment id="unique" ref="A3"/>')
  zip.file('xl/drawings/comment.vml','<x:ClientData ObjectType="Note"><x:Column>  12 </x:Column><x:Row> 14 </x:Row></x:ClientData>')
  const {styleOf,features}=await inspect(await bytes(zip))
  expect(features['Stock & Gear:rows']).toEqual({'11':'hidden, height 23'})
  expect(features['Stock & Gear:colWidths']).toBe('1-2:11.5 3-4:17.0')
  expect(features['Stock & Gear:merges']).toBe('J12:K12 P8:P9')
  expect(features['Stock & Gear:threads']).toBe('A3')
  expect(features['Stock & Gear:notes']).toEqual({C11:'\'"<>&'})
  expect(features['Stock & Gear:noteShapes']).toBe('12,14@')
  const format=(ref:string)=>JSON.parse(styleOf(key(ref))!).numFmt
  expect(['A11','D11','A12','B12','C12','D12','E12','A11tail','model D11'].map(format)).toEqual(['0','0','General','General','0%','0%','General','General','General'])
})
it('normalises repeated spaces and a multi-letter, two-digit rule anchor without changing untracked tags',()=>{
  const registers='<sheetPr></sheetPr><autoFilter test="1"    ref="B2"/><dataValidations test="1"   count="12"><dataValidation sqref="AC12"><formula1>AB11</formula1></dataValidation></dataValidations>'
  expect(sheetRest('<worksheet>'+registers+'</worksheet>')).toBe('<worksheet><autoFilter test=1/><dataValidations test=1><dataValidation><formula1>ZZ99999</formula1></dataValidation></dataValidations></worksheet>')
})

it('resolves inherited cell styles on a sheet whose actual name contains an exclamation mark',async()=>{
  const zip=sample('<worksheet><cols><col min="2" max="3" style="1"/></cols><sheetData><row r="1"><c r="A1" s="1"><v>8</v></c></row></sheetData></worksheet>')
  zip.file('xl/workbook.xml','<workbook><sheet name="Yes! Now" r:id="s1"/></workbook>')
  zip.file('xl/styles.xml','<styleSheet><fills><fill/><fill><patternFill patternType="solid"></patternFill></fill></fills><cellXfs><xf/><xf numFmtId="9" fillId="1"/></cellXfs></styleSheet>')
  const {styleOf,cells}=await inspect(await bytes(zip))
  expect(JSON.parse(styleOf('Yes! Now!C31')!)).toMatchObject({numFmt:'0%',fill:'<fill><patternFill patternType="solid"/></fill>'})
  expect(cells['Yes! Now!A1'].style).toBe(styleOf('Yes! Now!B100'))
})
it.each(['<f t="shared">A5+1</f>','<f t="shared"/>'])('refuses a shared formula without its mandatory group index',async formula=>{
  const zip=sample('<worksheet><sheetData><row r="1"><c r="A1">'+formula+'<v>2</v></c></row></sheetData></worksheet>')
  await expect(inspect(await bytes(zip))).rejects.toMatchObject({code:'contract',message:englishT('officeFiles:spreadsheet.contract.xmlValueMissing')})
})

it('infers an omitted row number from the last explicit row when checking height and inherited style',async()=>{
  const zip=sample('<worksheet><sheetData><row r="8"/><row/><row ht="18" customHeight="1" customFormat="1" s="1"/></sheetData></worksheet>')
  zip.file('xl/styles.xml','<styleSheet><cellXfs><xf/><xf numFmtId="9"/></cellXfs></styleSheet>')
  const {features,styleOf}=await inspect(await bytes(zip))
  expect(features['Stock & Gear:rows']).toEqual({'10':'height 18'})
  expect(JSON.parse(styleOf(key('ZZ10'))!).numFmt).toBe('0%')
  expect(JSON.parse(styleOf(key('ZZ9'))!).numFmt).toBe('General')
})

it.each([
  ['<Relationship Id="r" Target="../a.xml"/>',''],
  [relationship('r','../a.xml','comments'),'<commentList><comment authorId="0"><t>Missing reference</t></comment></commentList>'],
  [relationship('r','../a.xml','threadedComment'),'<threadedComment id="only"/>'],
])('rejects a metadata relationship or comment missing its required reference',async(rels,body)=>{
  const zip=sample('<worksheet><sheetData/></worksheet>')
  zip.file('xl/worksheets/_rels/items.xml.rels',rels)
  zip.file('xl/a.xml',body)
  await expect(inspect(await bytes(zip))).rejects.toMatchObject({code:'contract',message:englishT('officeFiles:spreadsheet.contract.xmlValueMissing')})
})

it('uses each relationship type and its target for link-only cells and displayed note anchors',async()=>{
  const zip=sample('<worksheet><sheetData><row r="1"><c r="A1"/></row></sheetData><hyperlinks><hyperlink display="Item link" ref="A1" location="Items!B1"/></hyperlinks></worksheet>')
  zip.file('xl/_rels/workbook.xml.rels',relationship('s1','xl/worksheets/items.xml','worksheet'))
  const c1=relationship('x','../comments1.xml','comments').replace('/>','></Relationship>')
  zip.file('xl/worksheets/_rels/items.xml.rels',c1+relationship('v','../note.vml','vmlDrawing')+relationship('other','../supplement.xml','customXml'))
  zip.file('xl/supplement.xml','<comment ref="Wrong"><t>Opaque attachment</t></comment><threadedComment ref="Wrong"/>')
  zip.file('xl/comments1.xml','<comments><comment ref="A2"><t>Actual</t></comment></comments>')
  zip.file('xl/note.vml','<x:ClientData ObjectType="Note" xmlns:x="urn:sheet"><x:Column>1</x:Column><x:Row>3</x:Row><x:Anchor>1,2</x:Anchor></x:ClientData>')
  const {cells,features}=await inspect(await bytes(zip))
  expect(cells[key('A1')]).toMatchObject({value:null,formula:null,rich:null,link:'Items!B1'})
  expect(features['Stock & Gear:notes']).toEqual({A2:'Actual'})
  expect(features['Stock & Gear:threads']).toBe('')
  expect(features['Stock & Gear:noteShapes']).toBe('1,3@1,2')
})

it('keeps the rich style of an explicitly empty hyperlink cell',async()=>{
  const zip=sample('<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><r><rPr><b/></rPr><t></t></r></is></c></row></sheetData><hyperlinks><hyperlink ref="A1" location="Sheet2!Z4"/></hyperlinks></worksheet>')
  const {cells}=await inspect(await bytes(zip))
  expect(cells[key('A1')]).toMatchObject({value:'',link:'Sheet2!Z4',rich:JSON.stringify([['b','']])})
})

it('removes only the actual autoFilter range and validation count and retains foreign namespaced attributes',()=>{
  expect(sheetRest('<worksheet><dataValidations foreign:count="9" count="2" label="keep"/><x14:dataValidations foreign:count="8" count="3"/><autoFilter foreign:ref="D5" ref="A1:B2"/><other count="5" ref="C5"/></worksheet>'))
    .toBe('<worksheet><dataValidations foreign:count=9 label=keep/><x14:dataValidations foreign:count=8/><autoFilter foreign:ref=D5/><other count=5 ref=C5/></worksheet>')
})
it('rejects a workbook whose relationship names a missing worksheet, and an archive with no workbook part',async()=>{
  const zip=sample('<worksheet/>')
  zip.remove(worksheet)
  await expect(inspect(await bytes(zip))).rejects.toMatchObject({code:'contract',ref:{key:'officeFiles:spreadsheet.contract.partMissing'},message:englishT('officeFiles:spreadsheet.contract.partMissing',{part:'xl/worksheets/items.xml'})})
  zip.remove('xl/workbook.xml')
  await expect(inspect(await bytes(zip))).rejects.toThrow(englishT('officeFiles:spreadsheet.contract.partMissing',{part:'xl/workbook.xml'}))
})

it('a width-only column description does not hide an inherited style covering the same column',async()=>{
  const zip=sample('<worksheet><cols><col min="1" max="1" width="23"/><col min="1" max="2" style="1"/></cols><sheetData/></worksheet>')
  zip.file('xl/styles.xml','<styleSheet><cellXfs><xf/><xf numFmtId="9"/></cellXfs></styleSheet>')
  const {styleOf}=await inspect(await bytes(zip))
  expect(JSON.parse(styleOf(key('A10'))!).numFmt).toBe('0%')
})
it.each(['comments','vmlDrawing','threadedComment','table'])('refuses a dangling worksheet relationship to a %s part',async type=>{
  const zip=sample('<worksheet><sheetData/></worksheet>')
  zip.file('xl/worksheets/_rels/items.xml.rels',relationship('metadata','../missing.xml',type))
  await expect(inspect(await bytes(zip))).rejects.toThrow(englishT('officeFiles:spreadsheet.contract.partMissing',{part:'xl/missing.xml'}))
})

it('retains worksheet settings sharing a name prefix with the empty sheetPr element',()=>{
  expect(sheetRest('<worksheet><sheetProtection/><sheetPr/></worksheet>')).toBe('<worksheet><sheetProtection/></worksheet>')
})

it('refuses a live worksheet table relationship whose target is present but has no table definition',async()=>{
  const zip=sample('<worksheet><sheetData/></worksheet>')
  zip.file('xl/worksheets/_rels/items.xml.rels',relationship('inventory','../tables/items.xml','table'))
  zip.file('xl/tables/items.xml','<metadata name="Items" ref="B10:D20"/>')
  await expect(inspect(await bytes(zip))).rejects.toMatchObject({code:'contract',message:englishT('officeFiles:spreadsheet.contract.tableDefinitionMissing',{path:'xl/tables/items.xml'})})
})

it('T-U-042 a row style marked customFormat="true", as LibreOffice writes it, styles the row\'s cells with no element of their own',async()=>{
  const zip = sample('<worksheet><sheetData><row r="2" s="1" customFormat="true"><c r="A2" s="1"><v>1</v></c></row><row r="3" s="1" customFormat="false"><c r="A3" s="1"><v>1</v></c></row></sheetData></worksheet>')
  zip.file('xl/styles.xml','<styleSheet><fonts><font/><font><b/></font></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf fontId="0"/><xf fontId="1"/></cellXfs></styleSheet>')
  const {cells,styleOf} = await inspect(await bytes(zip))
  expect(styleOf(key('B2'))).toBe(cells[key('A2')].style)
  expect(styleOf(key('B3'))).not.toBe(cells[key('A3')].style)
})

const cellsOf = async (row: string) => (await inspect(await bytes(sample('<worksheet><sheetData><row r="2">' + row + '</row></sheetData></worksheet>')))).cells

it('tells each kind of value apart by its t attribute: text written any way is text, and an unknown t is kept as written', async () => {
  const cells = await cellsOf('<c r="A2" t="s"><v>0</v></c><c r="B2" t="inlineStr"><is><t>x</t></is></c><c r="C2" t="str"><v>x</v></c><c r="D2" t="b"><v>1</v></c><c r="E2" t="e"><v>#N/A</v></c><c r="F2" t="d"><v>2026-01-01</v></c><c r="G2"><v>3</v></c><c r="H2" t="q"><v>3</v></c><c r="I2" t="str"><f>""</f><v></v></c>')
  expect(['A2', 'B2', 'C2', 'D2', 'E2', 'F2', 'G2', 'H2', 'I2'].map(ref => cells[key(ref)]?.kind)).toEqual(['text', 'text', 'text', 'bool', 'error', 'date', 'number', 't=q', null])
})

it('keeps a formula\'s range as steps from its own cell, so a formula and its range moved together compare equal', async () => {
  const at = async (ref: string, range: string) => (await cellsOf(`<c r="${ref}"><f t="array" ref="${range}">ROW()</f><v>1</v></c>`))[key(ref)].extra
  expect(await at('B2', 'B2:C4')).toBe('f.ref=0,0:1,2 f.t=array')
  expect(await at('AB2', 'AB2:AC3')).toBe(await at('B2', 'B2:C3'))
  expect(await at('B2', '$B$2:$D$2')).toBe('f.ref=0,0:2,0 f.t=array')
  // Across the end of the alphabet, and rows of two digits.
  expect(await at('Z2', 'Z2:AA10')).toBe('f.ref=0,0:1,8 f.t=array')
  // A range that names no cells stays as written.
  expect(await at('B2', 'Name')).toBe('f.ref=Name f.t=array')
  expect(await at('B2', 'Sheet!B2')).toBe('f.ref=Sheet!B2 f.t=array')
  expect(await at('B2', 'B2#')).toBe('f.ref=B2# f.t=array')
})

it('keeps a cell\'s other attributes, its formula\'s settings in name order, and anything else inside it as its settings', async () => {
  const cells = await cellsOf('<c r="A2" ph="1" cm="12"><f ca="1" aca="0">NOW( )</f><v>1 </v><extLst><ext/></extLst></c><c r="B2"><f t="shared" ref="B2:B3" si="0" ca="1">A2 + 1</f><v>1</v></c><c r="C2"><f t="dataTable" ref="C2" r1="A5"/><v>1</v></c><c r="D2"><is><t>a b</t></is></c>')
  expect(cells[key('A2')].extra).toBe('cm=12 ph=1 f.aca=0 f.ca=1 <extLst><ext/></extLst>')
  // A shared formula's kind, range and index aren't settings: made ordinary, it is the same formula.
  expect(cells[key('B2')].extra).toBe('f.ca=1')
  // Only a formula's range is written from its cell; another cell it names stays as written.
  expect(cells[key('C2')].extra).toBe('f.r1=A5 f.ref=0,0 f.t=dataTable')
  expect(cells[key('D2')].extra).toBeNull()
})

it('keeps an empty cell with settings of its own, and leaves out one in the default look', async () => {
  const cells = await cellsOf('<c r="A2" ph="1"/><c r="B2" s="0"/><c r="C2"/>')
  expect(cells[key('A2')]).toMatchObject({ value: null, extra: 'ph=1' })
  expect(cells[key('B2')]).toBeUndefined()
  expect(cells[key('C2')]).toBeUndefined()
})

it('names each part of a cell a write changed: its kind of value and its settings too', async () => {
  const before = await inspect(await bytes(sample('<worksheet><sheetData><row r="2"><c r="A2" t="str"><v>0</v></c><c r="B2"><v>5</v></c><c r="C2"><f t="array" ref="C2">ROW()</f><v>2</v></c><c r="D2"/></row></sheetData></worksheet>')))
  const after = await inspect(await bytes(sample('<worksheet><sheetData><row r="2"><c r="A2"><v>0</v></c><c r="B2"><v>5</v></c><c r="C2"><f>ROW()</f><v>2</v></c><c r="D2" t="str"/></row></sheetData></worksheet>')))
  // An empty cell has no kind, whatever its t says.
  expect(diff(before, after).unintended.sort()).toEqual([key('A2') + ' (kind of value)', key('C2') + ' (settings)'])
})

it('T-U-042 an empty cell counts by its look when its row or column looks another way, and not when it looks as they do',async()=>{
  const zip = sample('<worksheet><cols><col min="4" max="4" width="9" style="2"/></cols><sheetData><row r="2" s="1" customFormat="1"><c r="A2" s="0"/><c r="B2" s="1"/></row><row r="3"><c r="A3" s="0"/><c r="B3" s="1"/><c r="D3" s="2"/><c r="E3" s="2"/></row></sheetData></worksheet>')
  zip.file('xl/styles.xml','<styleSheet><fonts><font/><font><b/></font><font><i/></font></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf fontId="0"/><xf fontId="1"/><xf fontId="2"/></cellXfs></styleSheet>')
  const {cells,styleOf} = await inspect(await bytes(zip))
  expect(Object.keys(cells)).toEqual([key('A2'),key('B3'),key('E3')])
  expect(styleOf(key('A2'))).toBe(styleOf(key('A3')))
  expect(styleOf(key('B2'))).toBe(styleOf(key('B3')))
})
