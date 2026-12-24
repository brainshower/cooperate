import { expect, it } from 'vitest'
import { colLetter, colNum, parseRef, refsIn, refText } from './references'
import { moveFormula } from './moveFormula'
import { attr, decodeXml, encodeXml } from './xmlText'

it('reads single, rectangular and absolute references across the full workbook width', () => {
  const pairs = [[1, 'A'], [26, 'Z'], [27, 'AA'], [52, 'AZ'], [53, 'BA'], [702,'ZZ'], [703,'AAA'], [16384,'XFD']] as const
  for (const [column, text] of pairs) {
    expect(colLetter(column)).toBe(text)
    expect(colNum(text)).toBe(column)
    expect(parseRef('$'+text+'$102')).toEqual({ c1: column, c2: column, r1: 102, r2: 102 })
  }
  for (const ref of ['B2', 'B2:D2', 'B2:B4', 'B2:D4']) expect(refText(parseRef(ref)!)).toBe(ref)
  for (const ref of ['xB9', 'A1:', 'BB', '10', 'B1 C2', 'A', '', 'A1:B']) expect(parseRef(ref)).toBeNull()
})

it('separates cell references, whole rows and columns, and ignores constants and structured names', () => {
  const formula = `"A1 ""B4"""+'O''Reilly'!$D$9:$B$3+Área2!C7+Data_1!$B:$D+'Page 2'!$12:$18+XFD1048576+XFE1+A1048577+C0+FOO(B3)+My_Name1+ABC1()+Table1[A1]+AA12_B3`
  expect(refsIn(formula)).toEqual([
    {sheet:"O'Reilly",c1:2,c2:4,r1:3,r2:9,fixed:true,text:"'O''Reilly'!$D$9:$B$3"},
    {sheet:'Área2',c1:3,c2:3,r1:7,r2:7,fixed:false,text:'Área2!C7'},
    {sheet:null,c1:16384,c2:16384,r1:1048576,r2:1048576,fixed:false,text:'XFD1048576'},
    {sheet:null,c1:2,c2:2,r1:3,r2:3,fixed:false,text:'B3'},
    {sheet:'Data_1',c1:2,c2:4,r1:1,r2:1048576,fixed:true,text:'Data_1!$B:$D'},
    {sheet:'Page 2',c1:1,c2:16384,r1:12,r2:18,fixed:true,text:"'Page 2'!$12:$18"},
  ])
  expect(refsIn('A1:$D$2+B$3:D9+$E$5+100:200').map(ref => ref.fixed)).toEqual([false,false,true,false])
})

it('moves relative axes independently and leaves quoted literals, names and functions intact', () => {
  const formula = 'SUM(Z9,$Z9,Z$9,$Z$9,AA1:AB3,"Z9",NAME_Z9,LOG10(100),Data!D3)'
  expect(moveFormula(formula, 'Y9', 'AA10')).toBe('SUM(AB10,$Z10,AB$9,$Z$9,AC2:AD4,"Z9",NAME_Z9,LOG10(100),Data!D3)')
  expect(moveFormula('AB10+$Z10+AB$9', 'AA10','Y9')).toBe('Z9+$Z9+Z$9')
})

it('decodes XML entities once and escapes formula text once', () => {
  expect(attr('<n altname="ignored" name="A &amp; B" width=""/>','name')).toBe('A &amp; B')
  expect(attr('<n width=""/>','width')).toBe('')
  expect(attr('<n/>','width')).toBeUndefined()
  expect(decodeXml('&amp;lt; &lt;&gt;&quot;&apos;&amp;')).toBe('&lt; <>"\'&')
  expect(encodeXml('>&<')).toBe('&gt;&amp;&lt;')
})

it('recognises both ends of long ranges and rejects references that exceed a workbook boundary',()=>{
  expect(parseRef('$AA$7:$ZZ$81')).toEqual({c1:27,r1:7,c2:702,r2:81})
  expect(refsIn('A2:XFE4+XFE1:B4+A1:B1048577+C1048577:D4+A0:B9')).toEqual([])
  expect(refsIn('"A1"+"B2""C3"+Data[A1]+[C1]D2+E3').map(v=>v.text)).toEqual(['E3'])
})

it('escapes and decodes every XML occurrence, keeping a single layer of double-encoded references',()=>{
  expect(decodeXml('&lt;&lt;&gt;&gt;&amp;lt;&amp;lt;&quot;&quot;&apos;&apos;')).toBe('<<>>&lt;&lt;""\'\'')
  expect(encodeXml('&&<<>>')).toBe('&amp;&amp;&lt;&lt;&gt;&gt;')
})

it('ignores address-like text inside an escaped structured-reference label and around formula string literals',()=>{
  expect(refsIn('"x A10 B22"+"A3 "" C4" +Table[Price\'] A7 total]+C9').map(r=>r.text)).toEqual(['C9'])
})

it('carries real relative references around quoted strings, structured columns and qualified external workbook ranges',()=>{
  const formula='SUM(A1,Stock[Q1],Stock[[#This Row],[Q2]],Stock[Q1\']Q2],B2,"A1 ""Q1"" B2",\'A1 O\'\'Brien\'!A1:B2,[Q1.xlsx]Q2!B2:C3,$C3,D$4)'
  expect(moveFormula(formula,'A1','B2')).toBe('SUM(B2,Stock[Q1],Stock[[#This Row],[Q2]],Stock[Q1\']Q2],C3,"A1 ""Q1"" B2",\'A1 O\'\'Brien\'!A1:B2,[Q1.xlsx]Q2!B2:C3,$C4,E$4)')
})

it('keeps qualified row and column ranges with multi-letter columns and rows in the tens',()=>{
  expect(moveFormula("'B2 log'!AA15:AB19+[Q1.xlsx]June!BC12:CD131+Q1!D4+AA15", 'A1','C3'))
    .toBe("'B2 log'!AA15:AB19+[Q1.xlsx]June!BC12:CD131+Q1!D4+AC17")
})

it('keeps A1-like names outside Excel’s grid and returns reference errors when a relative cell moves off the grid',()=>{
  expect(moveFormula('SUM(XFE1,A1048577,B0,B1)', 'A2','A1')).toBe('SUM(XFE1,A1048577,B0,#REF!)')
  expect(moveFormula('SUM(A1,$A1,XFD1048576,XFE2,A0)', 'B1','A1')).toBe('SUM(#REF!,$A1,XFC1048576,XFE2,A0)')
  expect(moveFormula('$AA$001+A01', 'A1','B2')).toBe('$AA$001+B2')
  expect(moveFormula('SUM(XFD1,$XFD2,A1048576,B$1048576)', 'A1','B2')).toBe('SUM(#REF!,$XFD3,#REF!,C$1048576)')
})

it('moves table-safe totals unchanged and still identifies every cell-reference example as unsuitable for a moving Total Row',()=>{
  const safe=[
    'SUBTOTAL(109,Stock[Q1])','SUM(Stock[[#Data],[AA12]])','[A9]+[B12]',
    '"B12"&" ""AA10"" "','LOG10(100)+PI()','XFE1+ABC1048577+B0',
    'SUM(Stock[One\']Q2])','COUNT(Stock[[#Data],[Q1]:[Q3]])',
  ]
  for(const formula of safe){
    expect(refsIn(formula),formula).toEqual([])
    for(const target of ['AB13','AB15']) expect(moveFormula(formula,'AB14',target),formula).toBe(formula)
  }
  for(const formula of ['AA10','A$15','Other!A3','B:B','1:3','SUM(A1,$B$9)']) expect(refsIn(formula),formula).not.toHaveLength(0)
})
