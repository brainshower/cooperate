import { resolve } from 'node:path'
import { target } from '../../fileSafety'
import { parsedSourceAsync } from '../../parsedSources'
import { inspect } from './inspect'

type Cells = Awaited<ReturnType<typeof inspect>>['cells']
/** Under what a workbook's formula cells are kept (parsedSources.ts). */
export const formulaKey = (path: string) => JSON.stringify(['formula-results', resolve(target(path))])
/** A workbook's formula cells and their saved values, as plain data. */
export const formulaCellsOf = (cells: Cells) =>
  Object.entries(cells).filter(([, cell]) => cell.formula !== null).map(([address, cell]) => [address, cell.value] as const)

/** The formula cells of the workbook as it is, kept by its fingerprint, so an unchanged workbook
 *  isn't inspected again. */
export const formulaCells = (path: string) =>
  parsedSourceAsync(path, formulaKey(path), async bytes => formulaCellsOf((await inspect(bytes)).cells), cells => cells.length + 1)

/** Display data for refresh. Action code only receives the declared data fields. */
export async function formulaResults(path: string, lastAppFingerprint?: string) {
  const { fp, value } = await formulaCells(path)
  const current = fp !== lastAppFingerprint
  return Object.fromEntries(value.map(([address, cellValue]) => [address, { value: structuredClone(cellValue), current }]))
}
