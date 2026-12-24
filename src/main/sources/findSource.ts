import { readdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { FileSourceDeclaration } from '../../shared/actionSchema'
import { resolveBookmark } from './fileMetadata'
import { t } from '../../shared/i18n'
import { observeSourcePath } from './folderObservation'
import { checkSourceFile, fileSourceFormat } from './formats'
import type { RegisteredSource } from './registry'

type Found = { path: string; reason: 'sources:suggestion.renamed' | 'sources:suggestion.sameContents' | 'sources:suggestion.columnsMatch' | 'sources:suggestion.contractMatches' } | undefined
const shown = (found: Found) => found && { path: found.path, reason: t(found.reason) }
// The last answer per missing source, with the folder as it was then (each candidate's name, size,
// times and inode): asked again while nothing there changed, the files aren't opened again.
const answers = new Map<string, { folder: string; answer: Found }>()

/** Prefer identity, then content, then a unique contract match in the last known folder. */
export async function findSource(entry: RegisteredSource, source: FileSourceDeclaration, contract: Record<string, unknown>, codeFolder?:string) {
  const relocated = resolveBookmark(entry.bookmark, entry.fileId)
  if (relocated && relocated !== entry.path) return { path: relocated, reason: t('sources:suggestion.renamed') }
  const folder = dirname(entry.path)
  const files = (await readdir(folder, { withFileTypes: true }).catch(() => []))
    .filter(file => !((source.kind==='markdown-folder'?!file.isDirectory():!file.isFile()) || file.name.startsWith('.') || file.name.startsWith('~$')))
  const listing = JSON.stringify(await Promise.all(files.map(async file => {
    const info = await stat(join(folder, file.name), { bigint: true }).catch(() => undefined)
    return [file.name, String(info?.ino), String(info?.size), String(info?.mtimeNs), String(info?.ctimeNs)]
  })))
  // A folder source's pages can change without the folder listing changing, so it is always looked at.
  const asked = JSON.stringify([entry.id, entry.path, entry.fingerprint, entry.fileId, source, contract, codeFolder])
  const known = answers.get(asked)
  if (source.kind !== 'markdown-folder' && known?.folder === listing) return shown(known.answer)
  const answer = await look(entry, source, contract, folder, files.map(file => file.name), codeFolder)
  answers.delete(asked)
  answers.set(asked, { folder: listing, answer })
  if (answers.size > 64) answers.delete(answers.keys().next().value!)
  return shown(answer)
}

async function look(entry: RegisteredSource, source: FileSourceDeclaration, contract: Record<string, unknown>, folder: string, names: string[], codeFolder?: string): Promise<Found> {
  const identities: string[] = [], copies: string[] = [], compatible: string[] = []
  for (const name of names) {
    const path = join(folder, name)
    try {
      fileSourceFormat(path, source)
      const observation = observeSourcePath(path)
      if (observation.fileId.device === entry.fileId.device && observation.fileId.inode === entry.fileId.inode) identities.push(path)
      if (observation.fp === entry.fingerprint) copies.push(path)
      await checkSourceFile(path, source, contract,codeFolder)
      compatible.push(path)
    } catch { /* An unreadable file is never a contract match. */ }
  }
  for (const [paths, reason] of [[identities, 'sources:suggestion.renamed'], [copies, 'sources:suggestion.sameContents'], [compatible, source.kind==='spreadsheet'?'sources:suggestion.columnsMatch':'sources:suggestion.contractMatches']] as const) {
    if (paths.length) return paths.length === 1 ? { path: paths[0]!, reason } : undefined
  }
}
