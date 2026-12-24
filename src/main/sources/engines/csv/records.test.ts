import { expect, it } from 'vitest'
import { blank, colLetter, detectDelimiter, escapeFormula, quoteCell, records, unescapeFormula } from './records'
import { englishT } from '../../../../shared/i18n'

it('retains original quoting, bare quotes, multiline fields and mixed endings', () => {
  const text = 'ID|Label\r\n1|"a""b\r\nc"\n2|55" TV\r|||'
  const rows = records(text, '|')
  expect(rows.map(row => row.text + row.eol).join('')).toBe(text)
  expect(rows[1].cells[1]).toEqual({ raw: '"a""b\r\nc"', value: 'a"b\r\nc' })
  expect(rows[2].cells[1].value).toBe('55" TV')
  expect(blank(rows[3], '|')).toBe(true)
  expect(blank(records('""|', '|')[0], '|')).toBe(false)
})

it('refuses an unclosed quoted field with the record number', () => {
  expect(() => records('id,name\na,"b', ',')).toThrow(expect.objectContaining({
    code: 'contract', details: { row: 2 },
  }))
})

it.each([',', ';', '\t', '|'])('detects delimiter %j outside quotes', delimiter => {
  expect(detectDelimiter(['"a,b"', 'Label', 'Price'].join(delimiter))).toBe(delimiter)
})

it.each(['=2+2', "'=2+2", '-3', '+1', '@mail', '\tlabel', '\rlabel', ' name, "quote" '])(
  'round-trips a protected text field %j', text => {
    const cell = records(quoteCell(escapeFormula(text), ','), ',')[0].cells[0]
    if (/^['=+@\t\r-]/.test(text)) expect(cell.value.startsWith("'")).toBe(true)
    expect(unescapeFormula(cell.value)).toBe(text)
  },
)

it('writes just the necessary quotes in the actual dialect', () => {
  for (const delimiter of [',', ';', '|', '\t']) {
    expect(quoteCell('plain', delimiter)).toBe('plain')
    expect(quoteCell('a' + delimiter + 'b', delimiter)).toBe('"a' + delimiter + 'b"')
    expect(quoteCell('a"b', delimiter)).toBe('"a""b"')
    for (const ch of [' ', '\t']) {
      expect(quoteCell(ch + 'a', delimiter)).toBe('"' + ch + 'a"')
      expect(quoteCell('a' + ch, delimiter)).toBe('"a' + ch + '"')
    }
    for (const ch of ['\r', '\n']) expect(quoteCell('a' + ch + 'b', delimiter)).toBe('"a' + ch + 'b"')
  }
})

it('stops at the requested record count and offset and uses the first equal-scoring delimiter', () => {
  expect(records('skip\na,b\nc,d\ne,f', ',', 5, 1)).toEqual([{ text: 'a,b', eol: '\n', cells: [{ raw: 'a', value: 'a' }, { raw: 'b', value: 'b' }] }])
  expect(records('a,b', ',', 0, 0)).toEqual([])
  expect(detectDelimiter('a|b,c')).toBe(',')
  expect(detectDelimiter('a')).toBe(',')
  expect(detectDelimiter('a,"unclosed')).toBe(',')
})

it('keeps literal quotes and apostrophes after cell content and names malformed files and rows', () => {
  expect(records('abc"def",x', ',')[0].cells.map(c => c.value)).toEqual(['abc"def"', 'x'])
  expect(unescapeFormula("keep'=literal")).toBe("keep'=literal")
  expect(() => records('ok\n"x', ',')).toThrow(englishT('engines:csv.unclosedQuote', { file: englishT('engines:shared.theFile'), row: 2 }))
  expect(detectDelimiter('')).toBe(',')
})

it('names columns across Excel letter boundaries', () => {
  expect([0, 25, 26, 51, 52, 701, 702].map(colLetter)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA'])
})
