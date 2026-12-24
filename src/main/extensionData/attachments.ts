// =============================================================================
// Attached files (REQ-031): ordinary files in `files/<record id>/`, beside the
// records. The record stays text.
// =============================================================================

import type { ItemFs } from './itemFs'
import { recordFilesDir } from './records'

export interface AttachmentInfo { name: string; type: string; bytes: number }

const TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', html: 'text/html', xml: 'application/xml', yaml: 'application/yaml', yml: 'application/yaml',
  zip: 'application/zip', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
}

export function attachmentType(name: string): string {
  const dot = name.lastIndexOf('.')
  return (dot > 0 ? TYPES[name.slice(dot + 1).toLowerCase()] : undefined) ?? 'application/octet-stream'
}

/** A file name safe to keep in the folder: no path parts, nothing hidden. */
export function attachmentName(raw: string): string | null {
  const name = raw.split(/[\\/]/).pop()?.trim() ?? ''
  if (name === '' || name === '.' || name === '..' || name.startsWith('.') || /[\0<>:"|?*]/.test(name)) return null
  return name
}

/** `sheet.png`, then `sheet-2.png`, `sheet-3.png`. */
export function freeName(name: string, taken: readonly string[]): string {
  if (!taken.includes(name)) return name
  const dot = name.lastIndexOf('.')
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
  for (let number = 2; ; number += 1) {
    const candidate = `${stem}-${number}${extension}`
    if (!taken.includes(candidate)) return candidate
  }
}

async function sizeOf(fs: ItemFs, file: string): Promise<number> {
  if (fs.size) return (await fs.size(file)) ?? 0
  return (await fs.readBinary(file))?.length ?? 0
}

/** Whether an attachment, or one of the folders that hold it inside the item, is a symbolic link.
 *  A link is never an attachment: an item pulled or copied from elsewhere could point one at any
 *  file the user can read, and serving it would hand that file to a panel (REQ-031.3/.4). */
export async function attachmentIsLinked(fs: ItemFs, folder: string, recordId: string, name?: string): Promise<boolean> {
  if (!fs.isSymlink) return false
  const dir = recordFilesDir(fs, folder, recordId)
  for (const candidate of [fs.dirname(dir), dir, ...(name === undefined ? [] : [fs.join(dir, name)])]) if (await fs.isSymlink(candidate)) return true
  return false
}

/** Every file kept for a record. Symbolic links are not attachments and are left out. */
export async function listRecordFiles(fs: ItemFs, folder: string, recordId: string): Promise<AttachmentInfo[]> {
  if (await attachmentIsLinked(fs, folder, recordId)) return []
  const dir = recordFilesDir(fs, folder, recordId)
  const files: AttachmentInfo[] = []
  for (const entry of await fs.list(dir)) {
    if (entry.isDirectory || entry.isSymlink || entry.name.startsWith('.')) continue
    files.push({ name: entry.name, type: attachmentType(entry.name), bytes: await sizeOf(fs, fs.join(dir, entry.name)) })
  }
  return files
}
