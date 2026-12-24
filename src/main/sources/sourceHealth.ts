import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import type { FileSourceDeclaration } from '../../shared/actionSchema'
import type { SourceIssue } from '../../shared/extensionData'
import { t } from '../../shared/i18n'
import { canWrite, SourceError } from './fileSafety'
import { readMarkdownFolder, trustedFolderFingerprint } from './folderObservation'
import { checkSourceFile } from './formats'
import { placeholderIssue } from './cloudPlaceholder'
import { warmParsedSources } from './parseWorker'

const shapes = new Map<string, { version: string; problem: Promise<string | undefined> }>()

/** Cache the expensive workbook check across panel renders. Inode and file timestamps
 * change on external saves and replacements. The contract and format are part of the key. */
export async function sourceIssue(path: string, source: FileSourceDeclaration, contract: string, checkWrite: boolean,codeFolder?:string): Promise<SourceIssue | undefined> {
  if (realpathSync(path) !== path) throw new SourceError('no-access', { key: 'sources:health.chooseFile' })
  // A cloud placeholder isn't read: the band says it's downloading, and the download starts.
  const waiting = source.kind === 'markdown-folder' ? undefined : placeholderIssue(path)
  if (waiting) return waiting
  const info = statSync(path, { bigint: true })
  const version = JSON.stringify([String(info.dev), String(info.ino), String(info.mtimeNs), String(info.ctimeNs), String(info.size), source.formats, contract, codeFolder, source.connector, source.kind, source.kind==='markdown-folder'?trustedFolderFingerprint(path) ?? readMarkdownFolder(path).fp:null])
  let cached = shapes.get(path)
  if (!cached || cached.version !== version) {
    // Parsed in the worker first, so checking it here finds it parsed and holds nothing up.
    const declared = source.kind==='document'?{}:JSON.parse(contract)
    const problem = warmParsedSources([{ path, source, contract: declared }]).then(() => checkSourceFile(path, source, declared,codeFolder)).then(() => undefined, error => {
      if (error instanceof SourceError && error.code === 'contract') return error.message
      throw error
    })
    cached = { version, problem }
    shapes.set(path, cached)
    if (shapes.size > 128) shapes.delete(shapes.keys().next().value!)
  }
  let shape: string | undefined
  try { shape = await cached.problem } catch (error) { if (shapes.get(path) === cached) shapes.delete(path); throw error }
  if (shape) return { code: 'contract', message: shape }
  if (checkWrite) try {
    if(source.kind==='markdown-folder'){
      try { accessSync(path,constants.W_OK|constants.X_OK) } catch {return {code:'read-only-file', message:t('sources:folder.readOnly')}}
    }else canWrite(path)
  } catch (error) {
    if (error instanceof SourceError && (error.code === 'read-only-file' || error.code === 'open-elsewhere')) return { code: error.code, message: error.message }
    if (!(error instanceof SourceError && error.code === 'linked-file')) throw error
  }
}
