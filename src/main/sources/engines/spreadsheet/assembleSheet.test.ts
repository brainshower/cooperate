// How a written sheet is put together from the file's own rows and the library's (Test Plan
// T-U-040): rows and strings the write didn't touch stay the file's text, and where keeping them
// isn't safe, the library's are taken whole.
import { expect, it } from 'vitest'
import { assembleSheet, keptStrings } from './assembleSheet'

const sheet = (rows: string) => `<worksheet><dimension ref="A1:B3"/><sheetData>${rows}</sheetData></worksheet>`
const header = '<row r="1" spans="1:2"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
const touched = (whole: number[] = [], cells: [number, number[]][] = []) => ({ whole: new Set(whole), cells: new Map(cells.map(([r, c]) => [r, new Set(c)])) })

it('T-U-040 an untouched row is the file\'s text, and an empty row the library made up is left out', () => {
  const file = sheet(header + '<row r="2" spans="1:2"><c r="A2" s="3"><v>312.39999999999998</v></c><c r="B2" t="s"><v>2</v></c></row>')
  const library = sheet(header + '<row r="2"><c r="A2" s="3"><v>312.4</v></c><c r="B2" t="s"><v>2</v></c></row><row r="3"><c r="A3"/><c r="B3"/></row>')
  expect(assembleSheet(file, library, 1, touched())).toBe(sheet(header + '<row r="2" spans="1:2"><c r="A2" s="3"><v>312.39999999999998</v></c><c r="B2" t="s"><v>2</v></c></row>'))
})

it('T-U-042 a row the file never had and the write didn\'t touch is left out, even with the column\'s look on its cells', () => {
  // The library writes a row for every row looked at, each cell in its column's look.
  const file = sheet(header + '<row r="2"><c r="A2" t="s"><v>2</v></c></row>')
  const library = sheet(header + '<row r="2"><c r="A2" t="s"><v>2</v></c></row><row r="3"><c r="A3" s="4"/><c r="B3" s="4"/></row><row r="9" ht="20"/>')
  expect(assembleSheet(file, library, 1, touched())).toBe(file)
})

it('T-U-040 a set row keeps its own cells and row settings, and takes only the set cell from the library', () => {
  const file = sheet(header + '<row r="2" spans="1:2" ht="20" customHeight="1"><c r="A2" s="0" t="s"><v>2</v></c><c r="B2" s="0" t="s"><v>3</v></c></row>')
  const library = sheet(header + '<row r="2" ht="20" customHeight="1"><c r="A2" t="s" s="0"><v>2</v></c><c r="B2" t="s" s="0"><v>9</v></c></row>')
  expect(assembleSheet(file, library, 1, touched([], [[2, [2]]]))).toContain('<row r="2" spans="1:2" ht="20" customHeight="1"><c r="A2" s="0" t="s"><v>2</v></c><c r="B2" t="s" s="0"><v>9</v></c></row>')
})

it('T-U-040 a set into a column outside the row\'s spans takes the library\'s row settings, so the spans cover it', () => {
  const file = sheet(header + '<row r="2" spans="1:1"><c r="A2" t="s"><v>2</v></c></row>')
  const library = sheet(header + '<row r="2" spans="1:2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>9</v></c></row>')
  expect(assembleSheet(file, library, 1, touched([], [[2, [2]]]))).toContain('<row r="2" spans="1:2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>9</v></c></row>')
})

it('T-U-042 a row the write rewrote is the library\'s, without the empty cells it adds; a shared formula made ordinary is the library\'s, its row\'s other cells their own', () => {
  const file = sheet(header + '<row r="2"><c r="A2"><f t="shared" ref="A2:A3" si="0">B2+1</f><v>2</v></c></row><row r="3"><c r="A3"><f t="shared" si="0"/><v>3</v></c><c r="B3" t="s"><v>2</v></c></row>')
  const library = sheet(header + '<row r="2"><c r="A2"><f>B2+1</f></c><c r="C2"/></row><row r="3"><c r="A3"><f>B3+1</f></c><c r="B3"/></row>')
  expect(assembleSheet(file, library, 1, { ...touched([2]), sharedFormulasUnshared: true })).toBe(
    sheet(header + '<row r="2"><c r="A2"><f>B2+1</f></c></row><row r="3"><c r="A3"><f>B3+1</f></c><c r="B3" t="s"><v>2</v></c></row>'))
})

it('T-U-040 the string table is the file\'s own when the library added nothing, and gets the new strings at its end', () => {
  const file = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<sst xmlns="x" count="3" uniqueCount="2"><si><t>ID</t></si><si><t/></si></sst>'
  expect(keptStrings(file, '<?xml version="1.0"?><sst xmlns="x"><si><t>ID</t></si><si><t></t></si></sst>')).toBe(file)
  expect(keptStrings(file, '<sst xmlns="x"><si><t>ID</t></si><si><t></t></si><si><t xml:space="preserve">New</t></si></sst>')).toBe(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<sst xmlns="x"><si><t>ID</t></si><si><t/></si><si><t xml:space="preserve">New</t></si></sst>')
  expect(keptStrings(null, '<sst/>')).toBe('<sst/>')
})

it('T-U-040 a string table the library renumbered can\'t be kept, and then no row keeps its own text', () => {
  const file = '<sst xmlns="x"><si><t>ID</t></si><si><t>Name</t></si></sst>'
  expect(keptStrings(file, '<sst xmlns="x"><si><t>Name</t></si><si><t>ID</t></si></sst>')).toBeNull()
  expect(keptStrings(file, '<sst xmlns="x"><si><t>ID</t></si></sst>')).toBeNull()
  // Without the rows a write touched, every row below the headers is the library's.
  const own = sheet(header + '<row r="2"><c r="A2" t="s"><v>1</v></c></row>')
  const library = sheet(header + '<row r="2"><c r="A2" t="s"><v>0</v></c></row>')
  expect(assembleSheet(own, library, 1)).toContain('<row r="2"><c r="A2" t="s"><v>0</v></c></row>')
})

it('T-U-042 the string table is kept when the library wrote the same strings another way: characters for references, and nothing for whitespace alone', () => {
  const file = '<sst xmlns="x" count="3" uniqueCount="3"><si><t>&#26085;&#26399; Don&#039;t</t></si><si><t> \t\n</t></si><si><t>Name</t></si></sst>'
  expect(keptStrings(file, '<sst xmlns="x"><si><t>日期 Don\'t</t></si><si><t/></si><si><t>Name</t></si></sst>')).toBe(file)
  // Text the library really changed still can't be kept.
  expect(keptStrings(file, '<sst xmlns="x"><si><t>日期 Dont</t></si><si><t/></si><si><t>Name</t></si></sst>')).toBeNull()
  expect(keptStrings(file, '<sst xmlns="x"><si><t>日期 Don\'t</t></si><si><t>x</t></si><si><t>Name</t></si></sst>')).toBeNull()
  expect(keptStrings('<sst><si><t>a b</t></si></sst>', '<sst><si><t>ab</t></si></sst>')).toBeNull()
})

it('T-U-042 a string\'s text is all its runs, without its phonetic guide, however its text elements are written', () => {
  const file = '<sst><si><r><t xml:space="preserve">A </t></r><r><rPr><b/></rPr><t>B</t></r><rPh sb="0" eb="1"><t>x</t></rPh></si><si><t>&#26085;</t></si></sst>'
  expect(keptStrings(file, '<sst><si><r><t>A </t></r><r><rPr><b/></rPr><t>B</t></r></si><si><t>日</t></si></sst>')).toBe(file)
  expect(keptStrings(file, '<sst><si><r><t>A</t></r><r><rPr><b/></rPr><t>B</t></r></si><si><t>日</t></si></sst>')).toBeNull()
  // The same text in one run is the same string: its number still says which one it is.
  expect(keptStrings(file, '<sst><si><t>A B</t></si><si><t>日</t></si></sst>')).toBe(file)
})

it('T-U-042 a reference to the last character is that character, and one past it stays the text it is', () => {
  const file = '<sst><si><t>&#x10FFFF;</t></si><si><t>&#x110000;</t></si></sst>'
  expect(keptStrings(file, '<sst><si><t>\u{10FFFF}</t></si><si><t>&amp;#x110000;</t></si></sst>')).toBe(file)
})

it('T-U-040 a set cell takes its place in column order among the row\'s own cells, and an empty one the file never had is left out', () => {
  const file = sheet(header + '<row r="2" spans="1:4"><c r="A2" t="s"><v>2</v></c><c r="C2" t="s"><v>3</v></c></row>')
  const library = sheet(header + '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>9</v></c><c r="C2" t="s"><v>3</v></c><c r="D2"/></row>')
  expect(assembleSheet(file, library, 1, touched([], [[2, [2, 4]]]))).toContain('<row r="2" spans="1:4"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>9</v></c><c r="C2" t="s"><v>3</v></c></row>')
})

it('T-U-040 the row settings stay the file\'s only while its spans cover every set column, counted in whole numbers', () => {
  const file = sheet(header + '<row r="2" spans="10:12"><c r="K2" t="s"><v>2</v></c></row>')
  const library = (spans: string) => sheet(header + `<row r="2" spans="${spans}"><c r="K2" t="s"><v>9</v></c><c r="L2" t="s"><v>8</v></c></row>`)
  expect(assembleSheet(file, library('1:12'), 1, touched([], [[2, [11, 12]]]))).toContain('<row r="2" spans="10:12">')
  expect(assembleSheet(file, library('9:12'), 1, touched([], [[2, [9, 12]]]))).toContain('<row r="2" spans="9:12">')
  expect(assembleSheet(file, library('10:13'), 1, touched([], [[2, [11, 13]]]))).toContain('<row r="2" spans="10:13">')
})

it('T-U-040 an emptied cell is written as the library leaves it, bare or with its look', () => {
  const file = sheet(header + '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>')
  const library = sheet(header + '<row r="2"><c r="A2"/><c r="B2" s="5"/></row>')
  expect(assembleSheet(file, library, 1, touched([], [[2, [1, 2]]]))).toContain('<row r="2"><c r="A2"/><c r="B2" s="5"/></row>')
  // A rewritten row left with nothing in it is written as an empty row, the file's row number kept.
  expect(assembleSheet(file, sheet(header + '<row r="2" ht="20"><c r="A2"/><c r="B2"/></row>'), 1, touched([2]))).toContain('<row r="2" ht="20"/>')
})

it('T-U-040 the header row is never the library\'s, even when the write names it', () => {
  const library = sheet('<row r="1"><c r="A1" t="s"><v>7</v></c></row>')
  expect(assembleSheet(sheet(header), library, 1, touched([1], [[1, [1]]]))).toBe(sheet(header))
  expect(assembleSheet(sheet(header), library, 1, { ...touched(), sharedFormulasUnshared: true })).toBe(sheet(header))
})

it('T-U-040 a row or cell the file writes without its r attribute is left as it is, and a cell past column Z is told apart too', () => {
  const file = sheet(header + '<row><c t="s"><v>2</v></c></row><row r="3" spans="1:27"><c r="AA3" t="s"><v>3</v></c></row>')
  const library = sheet(header + '<row r="3"><c r="AA3"/></row>')
  // AA3 was set to nothing: the library's bare cell replaces the file's.
  expect(assembleSheet(file, library, 1, touched([], [[3, [27]]]))).toBe(sheet(header + '<row r="3" spans="1:27"><c r="AA3"/></row>'))
  // A bare cell past column Z that the file never had is left out of a rewritten row.
  expect(assembleSheet(sheet(header), sheet(header + '<row r="4"><c r="AB4"/><c r="AC4" t="s"><v>5</v></c></row>'), 1, touched([4]))).toBe(sheet(header + '<row r="4"><c r="AC4" t="s"><v>5</v></c></row>'))
})

it('T-U-040 a set in the first column of the row\'s spans keeps the file\'s row settings', () => {
  const file = sheet(header + '<row r="2" spans="10:12"><c r="J2" t="s"><v>2</v></c></row>')
  expect(assembleSheet(file, sheet(header + '<row r="2"><c r="J2" t="s"><v>9</v></c></row>'), 1, touched([], [[2, [10]]]))).toContain('<row r="2" spans="10:12"><c r="J2" t="s"><v>9</v></c></row>')
})

it('T-U-040 a rewritten row the library didn\'t write at all is left out', () => {
  const file = sheet(header + '<row r="2"><c r="A2" t="s"><v>2</v></c></row>')
  expect(assembleSheet(file, sheet(header), 1, touched([2]))).toBe(sheet(header))
})

it('T-U-042 a header row\'s shared formula stays the file\'s even when the write made the list\'s shared formulas ordinary', () => {
  const head = '<row r="1" spans="1:2"><c r="A1"><f t="shared" ref="A1:B1" si="0">ROW()</f><v>1</v></c><c r="B1"><f t="shared" si="0"/><v>1</v></c></row>'
  const library = sheet('<row r="1"><c r="A1"><f>ROW()</f><v>1</v></c><c r="B1"><f>ROW()</f><v>1</v></c></row>')
  expect(assembleSheet(sheet(head), library, 1, { ...touched(), sharedFormulasUnshared: true })).toBe(sheet(head))
})

it('T-U-042 a shared formula\'s cells come from the library, found by its t attribute among the others', () => {
  const file = sheet(header + '<row r="2" spans="1:2"><c r="A2"><f ca="1" t="shared" ref="A2:A3" si="0">ROW()</f><v>2</v></c><c r="B2" t="s"><v>2</v></c></row>')
  const library = sheet(header + '<row r="2" spans="1:3"><c r="A2"><f ca="1">ROW()</f><v>2</v></c><c r="B2" t="s"><v>2</v></c></row>')
  expect(assembleSheet(file, library, 1, { ...touched(), sharedFormulasUnshared: true })).toContain('<row r="2" spans="1:2"><c r="A2"><f ca="1">ROW()</f><v>2</v></c><c r="B2" t="s"><v>2</v></c></row>')
})

it('T-U-040 a string table without its end or its opening, as a damaged file has it, can\'t keep its own text', () => {
  const added = '<sst count="2" uniqueCount="2"><si><t>a</t></si><si><t>b</t></si></sst>'
  expect(keptStrings('<sst count="1"><si><t>a</t></si>', added)).toBeNull()
  expect(keptStrings('<si><t>a</t></si></sst>', added)).toBeNull()
  // The counts go wherever they sit in the opening tag, however they are spaced.
  expect(keptStrings('<sst  count="1"\n uniqueCount="1" xmlns="x"><si><t>a</t></si></sst>', added)).toBe('<sst xmlns="x"><si><t>a</t></si><si><t>b</t></si></sst>')
})

it('T-U-042 a set row without moved rows keeps its shared formula as the file has it', () => {
  const file = sheet(header + '<row r="2"><c r="A2"><f t="shared" ref="A2:A3" si="0">B2+1</f><v>2</v></c><c r="B2"><v>1</v></c></row>')
  const library = sheet(header + '<row r="2"><c r="A2"><f t="shared" ref="A2:A3" si="0">B2+1</f></c><c r="B2"><v>9</v></c></row>')
  expect(assembleSheet(file, library, 1, touched([], [[2, [2]]]))).toContain('<row r="2"><c r="A2"><f t="shared" ref="A2:A3" si="0">B2+1</f><v>2</v></c><c r="B2"><v>9</v></c></row>')
})

it('T-U-040 cells set on a row the file doesn\'t have are its only cells', () => {
  const file = sheet(header), library = sheet(header + '<row r="3" spans="1:2"><c r="A3"/><c r="B3" t="s"><v>4</v></c></row>')
  expect(assembleSheet(file, library, 1, touched([], [[3, [2]]]))).toBe(sheet(header + '<row r="3" spans="1:2"><c r="B3" t="s"><v>4</v></c></row>'))
})

it('T-U-040 a row whose cells are all emptied keeps its own settings', () => {
  const file = sheet(header + '<row r="2" ht="20" customHeight="1"/>'), library = sheet(header + '<row r="2"><c r="B2"/></row>')
  expect(assembleSheet(file, library, 1, touched([], [[2, [2]]]))).toContain('<row r="2" ht="20" customHeight="1"/>')
})

it('T-U-040 a cell that names no address stays in its row', () => {
  const file = sheet(header + '<row r="2"><c><v>1</v></c></row>'), library = sheet(header + '<row r="2"><c r="B2"><v>9</v></c></row>')
  expect(assembleSheet(file, library, 1, touched([], [[2, [2]]]))).toContain('<row r="2"><c><v>1</v></c><c r="B2"><v>9</v></c></row>')
})
