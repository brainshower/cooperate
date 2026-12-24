import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { csvConnector, type CsvContract } from './csvConnector'
import { decodeFile } from './encoding'
import { englishT } from '../../../../shared/i18n'

it.each([
  ['utf-8', 'efbbbf41e282ac', 'A€', 'efbbbf'],
  ['utf-8', '41e282ac', 'A€', ''],
  ['utf-16le', 'fffe4100ac20', 'A€', 'fffe'],
  ['utf-16be', 'feff004120ac', 'A€', 'feff'],
  ['windows-1252', '4180', 'A€', ''],
])('reads and re-encodes %s bytes %s exactly', (name, hex, text, bom) => {
  const result = decodeFile(Buffer.from(hex, 'hex'))
  expect(result).toMatchObject({ name, text, faithful: true, sure: true })
  expect(result.bom.toString('hex')).toBe(bom)
  expect(Buffer.concat([result.bom, result.codec.encode(text)!]).toString('hex')).toBe(hex)
})

it('distinguishes a readable guess from a confirmed encoding', () => {
  const bytes = Buffer.from('A,米\n', 'utf16le')
  expect(decodeFile(bytes)).toMatchObject({ text: 'A,米\n', sure: false })
  expect(decodeFile(bytes, 'utf-16le')).toMatchObject({ text: 'A,米\n', sure: true, faithful: true })
  const undefinedByte = Buffer.from([0x81])
  expect(decodeFile(undefinedByte)).toMatchObject({ name: 'windows-1252', sure: false })
})

it('detects malformed bytes and rejects text the file cannot represent', () => {
  expect(decodeFile(Buffer.from('fffe410041', 'hex')).faithful).toBe(false)
  expect(decodeFile(Buffer.from('efbbbfff', 'hex')).faithful).toBe(false)
  const windows = decodeFile(Buffer.from([0x80]))
  expect(windows.codec.encode('米')).toBeNull()
  expect(decodeFile(Buffer.alloc(0)).codec.encode(String.fromCharCode(0xd800))).toBeNull()
})

it('decodes every Windows-1252 byte to its Unicode code point and round-trips it', () => {
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index))
  const controls = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F\u0090‘’“”•–—˜™š›œ\u009DžŸ'
  const expected = bytes.subarray(0, 128).toString('latin1') + controls + bytes.subarray(160).toString('latin1')
  const decoded = decodeFile(bytes, 'windows-1252')
  expect(decoded.text).toBe(expected)
  expect(decoded.codec.encode(expected)).toEqual(bytes)
  for (const byte of [0x81, 0x8d, 0x8f, 0x90, 0x9d]) {
    expect(decodeFile(Buffer.from([byte])).sure).toBe(false)
  }
})

it('reads the declared byte order, strips just one BOM and labels each encoding', () => {
  const little = decodeFile(Buffer.from('fffefffe4100', 'hex'))
  const big = decodeFile(Buffer.from('fefffeff0041', 'hex'))
  const utf = decodeFile(Buffer.from('efbbbfefbbbf41', 'hex'))
  for (const file of [little, big, utf]) expect(file.text).toBe('\uFEFFA')
  expect([little.codec.label, big.codec.label, utf.codec.label, decodeFile(Buffer.from([0x80])).codec.label])
    .toEqual(['UTF-16', 'UTF-16', 'UTF-8', 'Windows-1252'])
  expect(decodeFile(Buffer.from('00410042', 'hex'))).toMatchObject({ name: 'utf-16be', sure: false, faithful: true, text: 'AB' })
  expect(decodeFile(Buffer.from([0, 0]))).toMatchObject({ name: 'utf-16le', sure: false })
  expect(decodeFile(Buffer.from('feff004100', 'hex'))).toMatchObject({ faithful: false, text: 'A' })
})

it('rejects C1 code points assigned to different Windows-1252 glyphs', () => {
  const w = decodeFile(Buffer.from([0x80])).codec
  for (const c of [0x80, 0x82, 0x9c, 0x100]) expect(w.encode(String.fromCharCode(c))).toBeNull()
})

// Bytes as other encodings write them: Mac Roman (é 8E, ë 91, ü 9F, ä 8A, ö 9A, í 92, ñ 96,
// curly quotes D2 D3, apostrophe D5) and ISO-8859-2 (ł B3, Ł A3, ó F3, ź BC, ż BF, ś B6, ą B1).
const bytesOf = (...parts: Array<string | number[]>) => Buffer.concat(parts.map(p => typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p)))
const macRoman = {
  name: bytesOf('ID,Name\n1,R', [0x8E], 'nee\n'),
  german: bytesOf('ID,Name\n1,M', [0x9F], 'ller\n2,K', [0x9A], 'ln\n'),
  spanish: bytesOf('ID,Name\n1,Mart', [0x92], 'nez\n2,Espa', [0x96], 'a\n'),
  quotes: bytesOf('ID,Name\n1,', [0xD2], 'Fern', [0xD3], '\n2,don', [0xD5], 't\n'),
}
const latin2 = {
  town: bytesOf('ID,Name\n1,P', [0xB3], 'ock\n'),
  city: bytesOf('ID,Name\n1,', [0xA3], [0xF3], 'd', [0xBC], '\n'),
  words: bytesOf('ID,Name\n1,mo', [0xBF], 'e\n2,', [0xB6], 'wi', [0xEA], 'to\n'),
}

it.each([...Object.entries(macRoman), ...Object.entries(latin2)])('reads %s bytes from a non-Windows encoding but is not sure of it', (_label, bytes) => {
  const result = decodeFile(bytes)
  expect(result).toMatchObject({ name: 'windows-1252', sure: false, faithful: true })
  expect(result.text.startsWith('ID,Name\n1,')).toBe(true)
})

const windows = [
  ['accented names', 'ID,Name\n1,Café Müller\n2,Señor Ñúñez\n3,Zoë\n4,naïve façade\n5,Ærøskøbing\n'],
  ['euro amounts', 'ID,Price\n1,€5\n2,5 €\n3,12,50€\n'],
  ['smart quotes and dashes', 'ID,Note\n1,“Best” – 5\n2,„Gut“ — sehr\n3,‘ok’\n4,1–2\n'],
  ['apostrophes', 'ID,Note\n1,don’t\n2,l’été\n3,dell’arte\n4,Matt’s\n'],
  ['symbols', 'ID,Note\n1,© 2024\n2,25°C\n3,1½ kg\n4,¿Qué?\n5,Volume (m³)\n6,nº 4\n7,Brand™\n8,à Paris\n9,col·legi\n'],
] as const

it.each(windows)('is sure of typical Windows-1252 text with %s and writes it back byte for byte', (_label, text) => {
  const bytes = windows1252(text)
  const result = decodeFile(bytes)
  expect(result).toMatchObject({ name: 'windows-1252', text, sure: true, faithful: true })
  expect(result.codec.encode(result.text)).toEqual(bytes)
})

// One thing at a time, each where a Windows-1252 text would have it, and where only another
// encoding's letters read as Windows-1252 would.
it.each([
  ['an English ending', 'don’t DON’T we’re they’ll we’ve I’d I’m Matt’s\n', true],
  ['an elision at the start of the file', 'qu’il vient de la maison\n', true],
  ['an elision of one letter', '1,l’Espagne d’ores\n', true],
  ['an elision in ll', '1,dell’arte DELL’ARTE\n', true],
  ['an apostrophe inside another word', '1,Mart’nez\n', false],
  ['an apostrophe before letters that only end in an ending', '1,Mart’nes\n', false],
  ['an apostrophe before letters that only start with one', '1,Mart’sen\n', false],
  ['an apostrophe after letters that only hold an elision', '1,Fallo’nez\n', false],
  ['an apostrophe beside one letter', '1,boys’ ’tis\n', true],
  ['a no-break space between words', '1,Café\u00A0bleu\n', true],
  ['a soft hyphen in a word', '1,Wach\u00ADstube café\n', true],
  ['a unit before a word', '1,5 m² x\n', true],
  ['an ordinal after a number', '1,1ª vez\n', true],
  ['a superscript at the start of a word', '1,³ock\n', false],
  ['a superscript at the end of a word', '1,ab²\n', false],
  ['an opening question mark', '1,¿Qué? ¡Sí!\n', true],
  ['an opening question mark after a letter', '1,mo¿ 1\n', false],
  ['an opening exclamation mark after a letter', '1,mo¡ 1\n', false],
  ['a Catalan middle dot', '1,col·legi COL·LEGI\n', true],
  ['a middle dot between other letters', '1,a·b\n', false],
  ['a middle dot after one l only', '1,l·b\n', false],
  ['a middle dot before one l only', '1,b·l\n', false],
  ['a middle dot after a word, as a bullet', '1,a· b ·c\n', true],
  ['a letter that is a word', '1,vis à vis\n', true],
  ['a letter alone that is no word', '1,ñ,2\n', false],
  ['a capital at the start of the file', 'Été,Nom\n', true],
  ['a capital inside a word', '1,caÉa\n', false],
  ['a symbol between letters', '1,a©b\n', false],
  ['a symbol after a word', '1,a© b\n', true],
])('%s: sure of it only where Windows-1252 text has one', (_, text, sure) => {
  expect(decodeFile(windows1252(text))).toMatchObject({ name: 'windows-1252', text, sure, faithful: true })
})

it('keeps pure ASCII and UTF-8 text as UTF-8', () => {
  expect(decodeFile(Buffer.from('ID,Name\n1,Fern\n'))).toMatchObject({ name: 'utf-8', sure: true, faithful: true })
  expect(decodeFile(Buffer.from('ID,Name\n1,Rénee\n2,Płock\n'))).toMatchObject({ name: 'utf-8', text: 'ID,Name\n1,Rénee\n2,Płock\n', sure: true, faithful: true })
})

function windows1252(text: string) {
  const bytes = decodeFile(Buffer.from([0x80]), 'windows-1252').codec.encode(text)
  if (!bytes) throw new Error('not Windows-1252 text')
  return bytes
}

describe('a CSV file in an encoding that cannot be told', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'csv-encoding-')) })
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  const contract: CsvContract = { identifier: 'id', fields: { id: { type: 'text', column: 'ID' }, label: { type: 'text', column: 'Name' } } }
  const connect = (bytes: Buffer, config = contract) => {
    const path = join(root, 'data.csv'); writeFileSync(path, bytes)
    return { path, source: csvConnector(path, config) }
  }

  it.each([['Mac Roman', macRoman.name], ['ISO-8859-2', latin2.town]])('a %s file reads but refuses writes with unknown-encoding', async (_label, bytes) => {
    const { path, source } = connect(bytes)
    expect(source.read().map(r => r.fields.id)).toEqual(['1'])
    await expect(source.prepare([{ op: 'add', fields: { id: '2', label: 'Fern' } }])).rejects.toMatchObject({
      code: 'unknown-encoding', message: englishT('engines:csv.encodingUnsure', { file: 'data.csv' }),
    })
    expect(readFileSync(path)).toEqual(bytes)
  })

  it('a Mac Roman file is writable when the contract names its encoding as Windows-1252', async () => {
    const { source } = connect(macRoman.name, { ...contract, encoding: 'windows-1252' })
    await expect(source.prepare([])).resolves.toBeDefined()
  })

  it('a typical Windows-1252 file stays writable and keeps its bytes', async () => {
    const bytes = windows1252('ID,Name\r\n1,Café “Müller” – €5\r\n2,Señor Núñez\r\n')
    const { path, source } = connect(bytes)
    expect(source.read().map(r => r.fields.label)).toEqual(['Café “Müller” – €5', 'Señor Núñez'])
    const done = (await source.prepare([{ op: 'add', fields: { id: '3', label: 'Zoë’s façade' } }])).commit()
    expect(readFileSync(path)).toEqual(Buffer.concat([bytes, windows1252('3,Zoë’s façade\r\n')]))
    done.restore()
    expect(readFileSync(path)).toEqual(bytes)
  })
})
