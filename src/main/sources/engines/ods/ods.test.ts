import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { odsConnector } from './ods'

let root: string
let path: string
const fields = { id: { type: 'text', column: 'ID' }, count: { type: 'number', column: 'Count' } }
const contract = { sheet: 'List', headerRow: 1, identifier: 'id', fields }
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ods-source-'))
  path = join(root, 'list.ods')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('T-U-046 maps ODS headers and reads cached results without recalculating', async () => {
  const zip = new JSZip()
  zip.file('mimetype', 'application/vnd.oasis.opendocument.spreadsheet')
  zip.file('styles.xml', '<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" office:version="1.2"/>')
  zip.file('META-INF/manifest.xml', `<?xml version="1.0"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">
<manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/>
<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`)
  zip.file('content.xml', `<?xml version="1.0"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" office:version="1.2"><office:body><office:spreadsheet><table:table table:name="List"><table:table-row>
<table:table-cell office:value-type="string"><text:p>Count</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>ID</text:p></table:table-cell></table:table-row>
<table:table-row><table:table-cell office:value-type="float" office:value="5"><text:p>5</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>A1</text:p></table:table-cell></table:table-row>
<table:table-row><table:table-cell table:formula="of:=2+3" office:value-type="float" office:value="7"><text:p>7</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>A2</text:p></table:table-cell></table:table-row>
</table:table></office:spreadsheet></office:body></office:document-content>`)
  const bytes = await zip.generateAsync({ type: 'nodebuffer' })
  writeFileSync(path, bytes)
  const source = odsConnector(path, contract)
  expect(await source.read()).toEqual([
    { id: 'A1', fields: { id: 'A1', count: 5 } }, { id: 'A2', fields: { id: 'A2', count: 7 } },
  ])
  expect(await source.discover()).toMatchObject({ sheets: ['List'], columns: { Count: 'A', ID: 'B' },
    tables: [], types: { Count: 'number', ID: 'text' }, samples: { Count: [5, 7], ID: ['A1', 'A2'] } })
  expect(await source.check()).toEqual([])
  expect(readFileSync(path)).toEqual(bytes)
})

it('T-U-047 refuses every ODS write and reports a malformed file as a contract problem', async () => {
  writeFileSync(path, 'invalid')
  const source = odsConnector(path, contract)
  const readOnly = { code: 'read-only', message: 'list.ods can be read but not changed. To change it, save it as an Excel workbook (.xlsx) and choose that.' }
  await expect(source.prepare()).rejects.toMatchObject(readOnly)
  await expect(source.write()).rejects.toMatchObject(readOnly)
  await expect(source.read()).rejects.toMatchObject({ code: 'contract', message: "list.ods can't be read as an OpenDocument spreadsheet." })
  expect(readFileSync(path, 'utf8')).toBe('invalid')
})

it('T-U-046 T-U-047 a sheet LibreOffice Calc saved reads like its Excel twin, and a write is refused in words, the file untouched', async () => {
  // Refused on purpose (REQ-017): ODS is read only. Writing back would mean rewriting the
  // workbook's XML in a format the engines' checks don't model, so nothing could prove the
  // rest of the file came through unchanged.
  const calc = readFileSync(join(import.meta.dirname, '../stress/corpus/ods/libreoffice.ods'))
  writeFileSync(path, calc)
  const source = odsConnector(path, { sheet: 'List', headerRow: 1, identifier: 'id', fields: { id: { type: 'text', column: 'ID' }, name: { type: 'text', column: 'Name' } } })
  expect(await source.read()).toEqual([{ id: 'r1', fields: { id: 'r1', name: 'Aster' } }, { id: 'r2', fields: { id: 'r2', name: 'Fern' } }])
  const refused = { code: 'read-only', message: 'list.ods can be read but not changed. To change it, save it as an Excel workbook (.xlsx) and choose that.' }
  // A plan as an action gives it; the engine takes none, as it writes nothing.
  const writer = source as unknown as { write(plan: unknown): Promise<unknown>; prepare(plan: unknown): Promise<unknown> }
  await expect(writer.write([{ op: 'set', id: 'r1', fields: { name: 'Aster, blue' } }])).rejects.toMatchObject(refused)
  await expect(writer.prepare([{ op: 'remove', id: 'r2' }])).rejects.toMatchObject(refused)
  expect(readFileSync(path).equals(calc)).toBe(true)
  expect(readdirSync(root)).toEqual(['list.ods'])
})
