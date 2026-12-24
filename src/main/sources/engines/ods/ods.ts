import { basename } from 'node:path'
import JSZip from 'jszip'
import * as SheetJS from 'xlsx'
import { readOnce, SourceError } from '../../fileSafety'
import { spreadsheetConnector } from '../spreadsheet/spreadsheetConnector'

export function odsConnector(path: string, contract: Record<string, unknown>) {
  const reader = spreadsheetConnector(path, { ...contract, format: 'xlsx' })
  async function workbookBytes() {
    const { bytes } = readOnce(path)
    try {
      const zip = await JSZip.loadAsync(bytes)
      const mime = await zip.file('mimetype')?.async('string')
      if (mime !== 'application/vnd.oasis.opendocument.spreadsheet' || !zip.file('content.xml')) {
        throw new SourceError('contract', { key: 'officeFiles:ods.unreadable', params: { file: basename(path) } })
      }
      const book = SheetJS.read(bytes, { type: 'buffer', cellFormula: true })
      return SheetJS.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    } catch (error) {
      if (error instanceof SourceError) throw error
      throw new SourceError('contract', { key: 'officeFiles:ods.unreadable', params: { file: basename(path) } })
    }
  }

  async function inspect() { return reader.inspectRows(await workbookBytes()) }

  async function readOnly(): Promise<never> {
    throw new SourceError('read-only', { key: 'officeFiles:ods.readOnly', params: { file: basename(path) } })
  }

  return {
    spec: () => ({ kind: 'spreadsheet', format: 'ods', target: path, file: basename(path), identifier: contract.identifier }),
    async read() { return (await inspect()).rows },
    async check() { return (await inspect()).problems },
    async discover() { return reader.discoverBytes(await workbookBytes()) },
    async snapshot() { return (await inspect()).snapshot },
    async allowed() { return (await inspect()).allowed },
    prepare: readOnly,
    write: readOnly,
  }
}
