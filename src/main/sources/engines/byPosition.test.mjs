import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { runAction } from '../../actions/runner'
import { csvConnector } from './csv/csvConnector'
import { spreadsheetConnector } from './spreadsheet/spreadsheetConnector'

let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'flagged-rows-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const contract = {
  sheet: 'Contacts', headerRow: 1, identifier: 'id',
  fields: { id: { column: 'Id', type: 'text' }, name: { column: 'Name', type: 'text' } },
}
const rows = [['Id', 'Name'], ['same', 'First'], ['same', 'Second'], ['third', 'Third']]
async function save(path, format, data) {
  if (format === 'csv') {
    writeFileSync(path, data.map(row => row.join(',')).join('\r\n') + '\r\n')
  } else {
    const workbook = new ExcelJS.Workbook()
    workbook.addWorksheet('Contacts').addRows(data)
    await workbook.xlsx.writeFile(path)
  }
}

for (const [format, connector] of [['csv', csvConnector], ['xlsx', spreadsheetConnector]]) {
  const extension = {
    schema: { actions: { remove: { access: 'write', uses: ['contacts'] } } },
    code: { remove: () => ({ plan: { contacts: [{ op: 'remove', row: 3 }] } }) },
  }

  it(format + ' removes only the flagged duplicate and undo restores the original bytes', async () => {
    const file = join(dir, 'contacts.' + format)
    await save(file, format, rows)
    const original = readFileSync(file)
    const contacts = connector(file, { ...contract, format })
    expect((await contacts.check()).map(problem => problem.row)).toEqual([2, 3])
    const change = await runAction(extension, 'remove', {}, { contacts })
    expect((await contacts.read()).map(row => row.fields.name)).toEqual(['First', 'Third'])
    await change.undo()
    expect(readFileSync(file)).toEqual(original)
  })

  it(format + ' refuses stale positions even when the new occupant is also flagged', async () => {
    const file = join(dir, 'contacts.' + format)
    await save(file, format, rows)
    const contacts = connector(file, { ...contract, format })
    expect((await contacts.check()).map(problem => problem.row)).toContain(3)
    await save(file, format, [rows[0], rows[2], rows[1], rows[3]])
    const reordered = readFileSync(file)
    await expect(runAction(extension, 'remove', {}, { contacts })).rejects.toMatchObject({ code: 'changed-since' })
    expect(readFileSync(file)).toEqual(reordered)
  })
}
