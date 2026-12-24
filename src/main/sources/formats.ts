import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { discardSourceCopy, tempBeside, placeNew } from './safeWrite'
import { quoteCell } from './engines/csv/records'
import { decodeFile, ENCODING_NAMES } from './engines/csv/encoding'
import { basename, extname } from 'node:path'
import { jsonConnector, type RecordsContract } from './engines/recordsFile/recordsFile'
import type { desktopTrashOperations } from './engines/markdownFolder/trash'
import { markdownFolder, type MarkdownContract } from './engines/markdownFolder/markdownFolder'
import { customConnector, fileHookKind } from './engines/customConnector'
import { installedDocument } from './engines/document/installedDocument'
import type { FileSourceDeclaration, SourceDeclaration } from '../../shared/actionSchema'
import { SourceError } from './fileSafety'
import { csvConnector, type CsvContract } from './engines/csv/csvConnector'
import { odsConnector } from './engines/ods/ods'
import { spreadsheetConnector } from './engines/spreadsheet/spreadsheetConnector'

export function spreadsheetFormat(path: string, source: SourceDeclaration) {
  if (source.kind!=='spreadsheet')throw new SourceError('contract', { key: 'sources:formats.needsFormat' })
  const format = extname(path).slice(1).toLowerCase()
  if (format === 'numbers') {
    throw new SourceError('contract', { key: 'sources:formats.numbers' })
  }
  const accepted = source.formats.find(f => f === format)
  if (!accepted) throw new SourceError('contract', { key: 'sources:formats.accepts', params: { title: source.title, formats: source.formats.join(', ') } })
  return accepted
}

export function openSpreadsheet(path: string, source: SourceDeclaration, contract: Record<string, unknown>) {
  const format = spreadsheetFormat(path, source)
  const engine = format === 'ods' ? odsConnector(path, contract)
    : format === 'csv' || format === 'tsv' ? csvConnector(path, {
      ...(contract as unknown as CsvContract), ...(format === 'tsv' ? { delimiter: '\t' } : {}),
    }) : spreadsheetConnector(path, contract)
  return { ...engine, spec: () => ({ ...engine.spec(), format, access: format === 'ods' ? 'read' as const : source.access }) }
}

export function fileSourceFormat(path:string, source:FileSourceDeclaration) {
  if(source.kind==='spreadsheet')return spreadsheetFormat(path,source)
  if(source.kind==='markdown-folder') {
    if(!statSync(path).isDirectory())throw new SourceError('contract', { key: 'sources:formats.chooseFolder' })
    return 'markdown'
  }
  let ext=extname(path).slice(1).toLowerCase()
  if(source.kind==='records-file') {
    if(ext==='yml')ext='yaml'
    if(ext==='jsonc')ext='json'
  }
  if(!source.formats.some(f=>f===ext))throw new SourceError('contract', { key: 'sources:formats.accepts', params: { title: source.title, formats: source.formats.join(', ') } })
  return ext
}

export function openFileSource(path:string, source:FileSourceDeclaration, contract:Record<string,unknown>, codeFolder?:string, trash?:ReturnType<typeof desktopTrashOperations>) {
  if(source.kind==='spreadsheet')return openSpreadsheet(path,source,contract)
  const format=fileSourceFormat(path,source)
  if(source.kind==='document'){
    if(!codeFolder)throw new SourceError('contract', { key: 'sources:formats.noParser' })
    return installedDocument(codeFolder,source.contract,path)
  }
  const engine=source.kind==='markdown-folder'
    ? markdownFolder(path,contract as unknown as MarkdownContract,trash)
    : jsonConnector(path,{...contract,format} as RecordsContract)
  return {...engine,spec:()=>({...engine.spec(),access:source.access})}
}

export async function checkSourceFile(path:string, source:FileSourceDeclaration, contract:Record<string,unknown>, codeFolder?:string) {
  try {
    const engine = source.connector && codeFolder && await fileHookKind(codeFolder, source.connector) === 'custom'
      ? customConnector(codeFolder, source, path, contract)
      : openFileSource(path, source, contract, codeFolder)
    if(source.kind==='records-file' || source.kind==='document')await engine.read()
    else await engine.check()
  } catch(error) {
    if(error instanceof SourceError)throw error
    throw new SourceError('contract', { key: source.kind==='spreadsheet' ? 'sources:formats.notWorkbook' : 'sources:formats.notDeclared', params: { file: basename(path) } },{cause:String(error)})
  }
}

export async function createSourceFile(path: string, source: FileSourceDeclaration, contract: Record<string, unknown>) {
  if(source.kind==='document')throw new SourceError('read-only', { key: 'sources:formats.documentReadOnly' })
  if(source.kind==='markdown-folder'){mkdirSync(path,{mode:0o700});return}
  if(source.kind==='records-file'){
    const format=fileSourceFormat(path,source)
    return jsonConnector(path,{...contract,format} as RecordsContract).create()
  }
  const format = spreadsheetFormat(path, source)
  if (format === 'ods') throw new SourceError('read-only', { key: 'sources:formats.chooseNewFormat' })
  if (format !== 'csv' && format !== 'tsv') return spreadsheetConnector(path, contract).create({ title: source.title })
  const csv = contract as unknown as CsvContract
  const delimiter = format === 'tsv' ? '\t' : csv.delimiter ?? ','
  const heading = Object.values(csv.fields).map(f => quoteCell(f.column, delimiter)).join(delimiter)
  const preamble = Array.from({ length: (csv.headerRow ?? 1) - 1 }, (_, i) => i === 0 ? quoteCell(source.title, delimiter) : '')
  const text = [...preamble, heading].join('\r\n') + '\r\n'
  const { codec } = decodeFile(Buffer.alloc(0), ENCODING_NAMES[csv.encoding ?? 'utf-8'])
  const encoded = codec.encode(text)
  if (!encoded) throw new SourceError('contract', { key: 'sources:formats.headersEncoding' })
  const tmp = tempBeside(path, '.' + format)
  try {
    writeFileSync(tmp, Buffer.concat([codec.bom, encoded]), { flag: 'wx', mode: 0o600 })
    const rows = await openSpreadsheet(tmp, source, contract).read()
    if (rows.length) throw new SourceError('check-failed', { key: 'sources:formats.newFileRows' })
    placeNew(tmp, path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new SourceError('exists', { key: 'sources:formats.exists', params: { file: basename(path) } })
    throw error
  } finally { discardSourceCopy(tmp) }
}
