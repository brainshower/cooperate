import { describe, expect, it } from 'vitest'
import { fitNotes, fitRules, fitText, mapCellRow, mapRow, type RowMove } from './rowMoves'

const span = { from: 2, to: 4 }
const remove: RowMove = { kind: 'remove', r: 3, B: 6 }
const grow: RowMove = { kind: 'grow', D: 5, t: 2 }
const clear: RowMove = { kind: 'clear', r: 3 }

describe('row moves for list-owned cells, row settings and rules', () => {
  it('moves only the removed row and the rows below it through the bottom of the list', () => {
    const rows = [1, 2, 3, 4, 5, 6, 7, 8]
    expect(rows.map(y => mapRow(remove,y))).toEqual([1, 2, null, 3, 4, 5, 7, 8])
    expect(rows.map(y => mapCellRow(remove,y))).toEqual([1, 2, null, 3, 4, 5, 7, 8])
    expect(rows.map(y => mapRow(grow,y))).toEqual([1, 2, 3, 4, 5, 7, 8, 8])
    expect(rows.map(y => mapCellRow(clear,y))).toEqual([1, 2, null, 4, 5, 6, 7, 8])
    expect(rows.map(y => mapRow(clear,y))).toEqual(rows)
  })
  it.each([
    ['B1:B2 C3 D4 E5 A4 #REF!', 'B1:B2 D3 E5 A4 #REF!'],
    ['B2:D6 B3:D8 D4:D8', 'B2:D5 B3:D8 D3:D5 D7:D8'],
    ['C4:C6 C7:C8 C2:C4 C3:C3', 'C3:C5 C7:C8 C2:C3'],
    ['B6:D6 D5:D7 B3:D5 B4:D4', 'B5:D5 D4:D5 D7 B3:D4 B3:D3'],
    ['B2:B1 B8:B7', 'B2:B1 B8:B7'],
    ['B1:E5 A4:B4', 'B1:E5 A4:B4'],
  ])('maps and coalesces the range list %s', (input, result) => {
    expect(fitText(input, [remove], span)).toBe(result)
  })
  it('extends ranges through the former bottom and follows each total', () => {
    const input = 'B3:B4 C3:C5 D6 D7 D8'
    expect(fitText(input, [grow], span)).toBe('B3:B4 C3:C6 D7 D8 D8')
    expect(fitText(input, [clear], span)).toBe(input)
  })
  it('moves validation anchors and formulas in normal and extended Excel XML', () => {
    const normal = '<dataValidations count="9"><dataValidation sqref="C3"/><dataValidation type="list" sqref="B4:B6" allowBlank="1"><formula1>B4&amp;A2</formula1><formula2>$A$4</formula2></dataValidation></dataValidations>'
    const ext = '<extLst><ext uri="rules"><x14:dataValidations count="2"><x14:dataValidation><xm:f>B4+2</xm:f><xm:sqref>B4</xm:sqref></x14:dataValidation><x14:dataValidation><xm:sqref>C3</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst>'
    expect(fitRules(normal+ext,[remove],span)).toBe('<dataValidations count="1"><dataValidation type="list" sqref="B3:B5" allowBlank="1"><formula1>B3&amp;A1</formula1><formula2>$A$4</formula2></dataValidation></dataValidations><extLst><ext uri="rules"><x14:dataValidations count="1"><x14:dataValidation><xm:f>B3+2</xm:f><xm:sqref>B3</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst>')
  })
  it('removes empty extension lists and preserves unrelated rules verbatim', () => {
    const noRules = '<extLst><ext uri="test"><x14:dataValidations count="1"><x14:dataValidation><xm:sqref>C3</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst>'
    expect(fitRules(noRules,[remove],span)).toBe('')
    const other = '<x14:conditionalFormatting attr="same"><ignored/></x14:conditionalFormatting><conditionalFormatting sqref="A3"><formula>A3</formula></conditionalFormatting>'
    expect(fitRules(other,[remove],span)).toBe(other)
  })
  it('moves the note text and its VML drawing on the same cell while preserving shape offsets', () => {
    const shape = (row: number, column: number, anchor: string) => `<v:shape><x:ClientData ObjectType="Note"><x:Anchor>${anchor}</x:Anchor><x:Row> ${row} </x:Row><x:Column>${column}</x:Column></x:ClientData></v:shape>`
    const anchor = '1, 2, 1, 4, 5, 6, 9, 8'
    const kept = shape(3, 0, anchor)
    const moved = shape(3, 1, anchor)
    const gone = shape(2, 3, anchor)
    const comments = '<comment ref="B4"><text/></comment><comment ref="D3"><text/></comment><comment ref="A4"><text/></comment>'
    expect(fitNotes(comments,kept+moved+gone,[remove,clear],span)).toEqual({comments:'<comment ref="A4"><text/></comment>',vml:kept})
    expect(fitNotes(comments,kept+moved+gone,[remove],span)).toEqual({comments:'<comment ref="B3"><text/></comment><comment ref="A4"><text/></comment>',vml:kept+shape(2,1,'1, 2, 0, 4, 5, 6, 8, 8')})
    expect(fitNotes(null,null,[grow],span)).toEqual({comments:undefined,vml:undefined})
  })
})

it('removes the last singleton range, shortens a two-row range and keeps self-closing validation markup valid',()=>{
  const bottom:RowMove={kind:'remove',r:6,B:6}
  expect(fitText('B5:B6 D6 B7', [bottom],span)).toBe('B5 B7')
  expect(fitText('B1:B2 B7:B8',[bottom],span)).toBe('B1:B2 B7:B8')
  expect(fitRules('<dataValidation type="list" sqref="B4" allowBlank="1"/>',[remove],span))
    .toBe('<dataValidation type="list" sqref="B3" allowBlank="1"/>')
  const malformed='<comment authorId="0"/><comment ref="bad"/>'
  expect(fitNotes(malformed,null,[bottom],span).comments).toBe(malformed)
})

it('keeps invalid and unchanged rule anchors verbatim while shifting a multi-letter, two-digit first cell',()=>{
  const wide={from:1,to:80}
  const cut:RowMove={kind:'remove',r:10,B:19}
  const xml=(refs:string,formula:string)=>`<conditionalFormatting sqref="${refs}"><formula>${formula}</formula></conditionalFormatting>`
  expect(fitText('  B4   C4   ',[remove],span)).toBe('B3 C3')
  expect(fitRules(xml('AA11','AB11 + 1'),[cut],wide)).toBe(xml('AA10','AB10 + 1'))
  expect(fitRules(xml(' AA11','AB11 + 1'),[cut],wide)).toBe(xml('AA10','AB10 + 1'))
  expect(fitRules(xml('AA10 ?AA12','AB10 + 1'),[cut],wide)).toBe(xml('?AA12','AB10 + 1'))
  expect(fitRules(xml('AA1 AA11','&quot;x&quot;&amp;A1'),[cut],wide)).toBe(xml('AA1 AA10','&quot;x&quot;&amp;A1'))
  expect(fitRules(xml('','A1'),[cut],wide)).toBe(xml('','A1'))
  const ext='<x14:dataValidation type="whole"><xm:f>B11 + 1</xm:f>\n<xm:sqref>AA11</xm:sqref></x14:dataValidation>'
  expect(fitRules(ext,[cut],wide)).toBe(ext.replaceAll('11','10'))
  const empty='<x14:dataValidation><xm:f>1</xm:f><xm:sqref></xm:sqref></x14:dataValidation>'
  expect(fitRules(empty,[cut],wide)).toBe(empty)
  const counted='<dataValidations count="18"><dataValidation sqref="AA11"/></dataValidations><extLst>\n <ext uri="t">\n </ext>\n </extLst>'
  expect(fitRules(counted,[cut],wide)).toBe('<dataValidations count="1"><dataValidation sqref="AA10"/></dataValidations>')
})

it('moves standalone comments and complete VML note coordinates, preserving everything outside the selected row span',()=>{
  const cut:RowMove={kind:'remove',r:8,B:30}
  const wide={from:10,to:15}
  const comments='<comment authorId="0" ref="L14"/><comment ref="R14"/><comment/>'
  expect(fitNotes(comments,null,[cut],wide).comments).toBe('<comment authorId="0" ref="L13"/><comment ref="R14"/><comment/>')
  const draw=(body:string)=>'<v:shape><x:ClientData ObjectType="Note">'+body+'</x:ClientData></v:shape>'
  const xy=(r:string,c:string)=>'<x:Row> '+r+' </x:Row><x:Column> '+c+' </x:Column>'
  const anchor='<x:Anchor> 5, 0, 0, 1, 8, 0, 15, 2</x:Anchor>'
  const keep='<v:shape><v:textbox/></v:shape>'+draw('<x:Row>12</x:Row>')+draw('<x:Column>11</x:Column>')+draw(xy('05','11')+anchor)
  expect(fitNotes(null,keep+draw(xy('13','11')+anchor),[cut],wide).vml).toBe(keep+draw(xy('12','11')+'<x:Anchor>5, 0, 0, 1, 8, 0, 14, 2</x:Anchor>'))
})
