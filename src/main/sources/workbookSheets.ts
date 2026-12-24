// The sheets of a workbook, read only, for the agent (`data sheets`): which sheets it has, its
// tables, and which sheets look alike (the same column headings in the same order) with the one
// named latest. At setup the agent asks which look-alike sheet a source should use before there is
// a contract (REQ-007.8); for a connected source, the same discovery the engine gives on the sheet
// the item uses, with the look-alike sheet waiting for an answer (REQ-031.9).
import { basename, extname } from 'node:path'
import XlsxPopulate from 'xlsx-populate'
import type { FileSourceDeclaration } from '../../shared/actionSchema'
import { openSpreadsheet } from './formats'
import { readOnce, SourceError } from './fileSafety'
import { forDisplay } from './parsedSources'

/** The workbook as a read-only source of its own, named by its file. */
const probe = (path: string) => ({ kind: 'spreadsheet', title: basename(path), meaning: '', formats: ['xlsx'], access: 'read', contract: '' }) as FileSourceDeclaration
const IDENTIFIER = 'heading'
// The engine didn't find the stand-in heading as it shows it, or found formulas under it; anything
// else (a macro workbook, say) is the answer.
const STAND_IN_MISSED = new Set(['officeFiles:spreadsheet.contract.columnsMissing', 'officeFiles:spreadsheet.contract.columnHeadedTwice', 'officeFiles:spreadsheet.contract.formulaColumn'])

export interface WorkbookSheets { file: string; headerRow: number; sheets: string[]; tables: string[]; lookAlike: { sheets: string[]; latest: string | null }[] }

/** The sheets of an `.xlsx` with no contract yet: a heading of one sheet stands in for a list, so
 *  the engine reads the workbook as it will once there is one, and compares every sheet's headings
 *  on `headerRow`. */
export async function workbookSheets(path: string, headerRow = 1): Promise<WorkbookSheets> {
  if (extname(path).toLowerCase() !== '.xlsx') throw new SourceError('bad-args', { key: 'sources:sheets.notWorkbook', params: { file: basename(path) } })
  if (!Number.isInteger(headerRow) || headerRow < 1) throw new SourceError('bad-args', { key: 'sources:sheets.headerRow' })
  return forDisplay(async () => {
    let book: Awaited<ReturnType<typeof XlsxPopulate.fromDataAsync>>
    try { book = await XlsxPopulate.fromDataAsync(readOnce(path).bytes) }
    catch (error) {
      if (error instanceof SourceError) throw error
      throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.unreadable', params: { file: basename(path) } })
    }
    const names = book.sheets().map(sheet => sheet.name())
    // Each sheet's headings that appear once on its row, tried in turn until the engine reads one.
    for (const sheet of book.sheets()) {
      const width = sheet.usedRange()?.endCell().columnNumber() ?? 0
      const texts = Array.from({ length: width }, (_, column) => {
        const value = sheet.row(headerRow).cell(column + 1).value()
        return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''
      })
      for (const heading of texts.filter(text => text && texts.filter(other => other === text).length === 1)) {
        const contract = { sheet: sheet.name(), headerRow, identifier: IDENTIFIER, fields: { [IDENTIFIER]: { column: heading, type: 'text' } } }
        try {
          const found = await (openSpreadsheet(path, probe(path), contract) as unknown as { discover(): Promise<Omit<WorkbookSheets, 'file' | 'headerRow'>> }).discover()
          return { file: basename(path), headerRow, sheets: found.sheets, tables: found.tables, lookAlike: found.lookAlike }
        } catch (error) {
          // A heading the engine shows differently (a formatted number), or one over formulas, doesn't stand in: try the next.
          if (!(error instanceof SourceError) || !STAND_IN_MISSED.has(String(error.ref?.key))) throw error
        }
      }
    }
    return { file: basename(path), headerRow, sheets: names, tables: [], lookAlike: [] }
  })
}

/** What the engine discovers in a connected source, on the contract the item reads it with. */
export async function sourceDiscovery(path: string, source: FileSourceDeclaration, contract: Record<string, unknown>): Promise<Record<string, unknown>> {
  return forDisplay(() => (openSpreadsheet(path, source, contract) as unknown as { discover(): Promise<Record<string, unknown>> }).discover())
}
