// Public APIs and workbook-node properties used with pinned xlsx-populate 1.21.0.
// The upstream package ships JavaScript without TypeScript declarations.
declare module 'xlsx-populate' {
  class RichText { text(): string; copy(cell: Cell): RichText }
  class FormulaError { error(): string }
  export interface XmlElement { name: string; attributes?: Record<string, unknown>; children: XmlChild[] }
  export type XmlChild = string | number | XmlElement
  export type CellValue = string | number | boolean | null | undefined | RichText | FormulaError | XmlChild[]
  export interface Cell {
    value(): CellValue
    value(value: CellValue): Cell
    style(name: 'numberFormat'): string
    style(name: string, value: string | boolean | number): Cell
    style(values: Record<string, string | boolean | number>): Cell
    formula(): string | undefined
    formula(formula: string): Cell
    hyperlink(): string | undefined
    address(): string
    rowNumber(): number
    columnNumber(): number
    _styleId?: number
    _formulaType?: string
    _formula?: string
    _sharedFormulaId?: number
    _formulaRef?: string
    /** What the cell holds, as parsed (xlsx-populate internals): a text that holds only digits is
     *  read as a number, and an error value as a FormulaError. */
    _value?: CellValue
    _style?: unknown
    /** Attributes, formula attributes and child elements the library keeps without reading them. */
    _remainingAttributes?: Record<string, unknown>
    _remainingFormulaAttributes?: Record<string, unknown>
    _remainingChildren?: XmlChild[]
  }
  export interface Row {
    cell(column: number): Cell
    hasCell(column: number): boolean
    height(): number | undefined
    height(value: number | undefined): Row
    hidden(): boolean
    hidden(value: boolean): Row
    /** The row element's attributes as the file has them (xlsx-populate internals). */
    _node: { attributes: Record<string, unknown> }
  }
  export interface Range { startCell(): Cell; endCell(): Cell; value(): CellValue[][] }
  export interface Sheet {
    name(): string
    name(name: string): Sheet
    usedRange(): Range | undefined
    row(number: number): Row
    column(number: number): { width(value: number): unknown }
    cell(address: string): Cell
    range(address: string): Range
    freezePanes(x: number, y: number): Sheet
    hyperlink(address: string, value: string | undefined): Sheet
    _hyperlinks: Record<string, { attributes: { ref: string } }>
    /** The sheet's rows by number, a sparse array holding only those that exist (xlsx-populate
     *  internals): forEach visits just those. */
    _rows: Row[]
  }
  export interface Workbook {
    sheet(index: number): Sheet
    sheet(name: string): Sheet | undefined
    sheets(): Sheet[]
    definedName(name: string): Range | Cell | string | number | undefined
    outputAsync(options: { type: 'nodebuffer' }): Promise<Buffer>
    toFileAsync(path: string): Promise<void>
  }
  const XlsxPopulate: { RichText: typeof RichText; FormulaError: typeof FormulaError; fromDataAsync(bytes: Buffer): Promise<Workbook>; fromBlankAsync(): Promise<Workbook> }
  export default XlsxPopulate
}
