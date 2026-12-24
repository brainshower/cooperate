import { basename, extname, isAbsolute, join, resolve } from 'node:path'
import { lstat, realpath } from 'node:fs/promises'
import { readRecords, portableRecordId } from './records'
import type { ItemFs } from './itemFs'
import type { AttachmentStandIn } from '../../shared/actionSchema'

/** The file an extension's declaration says stands in for its read-only document source: the one
 *  attached to the item's single record of the declared kind. Its original, when the record names
 *  one the user has approved, is used instead. */
export async function attachmentStandIn(fs: ItemFs, folder: string, workspace: string, allowed: Set<string>, standIn: AttachmentStandIn, formats: string[]) {
  const records = (await readRecords(fs, folder)).filter(r => r.kind === standIn.record)
  if (records.length !== 1) return
  const [{ id, fields }] = records
  const declared = (path: string) => formats.includes(extname(path).slice(1).toLowerCase())
  const file = fields[standIn.file]
  if (!portableRecordId(id) || typeof file !== 'string' || basename(file) !== file || !declared(file)) return
  const root = await realpath(folder)
  const attachment = join(root, 'files', id, file)
  if (await realpath(attachment).catch(() => null) !== attachment || !(await lstat(attachment)).isFile()) return
  const source = standIn.original === undefined ? undefined : fields[standIn.original]
  if (typeof source === 'string' && source.trim()) {
    const original = isAbsolute(source) ? source : resolve(workspace, source)
    if (declared(original) && allowed.has(original) && await realpath(original).catch(() => null) === original && (await lstat(original)).isFile())
      return { path: original, attached: false }
  }
  return { path: attachment, attached: true }
}
