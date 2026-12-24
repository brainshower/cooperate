import { constants } from 'node:fs'
import { lstat, open, type FileHandle } from 'node:fs/promises'
import type { ContextEnvelope } from '../../shared/contextCapture'

export const FLAG_NOTE_LIMIT = 60_000

export function formatJournalFlag(eventId: string, timestamp: string, note: string, envelope?: ContextEnvelope): string {
  const crumbs = envelope?.path?.map(level => level.label.replace(/[\r\n]/g, ' ')).join(' › ')
  return [
    `## ${timestamp} · ${eventId}`,
    ...(crumbs ? ['', crumbs] : []),
    '',
    ...note.split(/\r?\n/).map(line => '> ' + line),
    '',
    ''
  ].join('\n')
}


const flagHeading = /(?:^|\n)## \d{4}-\d{2}-\d{2}T[0-9:.]+Z · evt_[0-9A-HJKMNP-TV-Z]{26}\n/

/** A journal flags file holds at least one flag heading at the start of a line, anywhere: the
 *  person may add a title or notes above the first flag (REQ-038 AC2). A file with no heading
 *  is not the journal's and is never appended to or deleted. */
async function holdsFlagHeading(descriptor: FileHandle): Promise<boolean> {
  const chunk = Buffer.alloc(64 * 1024)
  let carry = ''
  for (let position = 0; ;) {
    const { bytesRead } = await descriptor.read(chunk, 0, chunk.length, position)
    if (!bytesRead) return false
    position += bytesRead
    const text = carry + chunk.toString('latin1', 0, bytesRead)
    if (flagHeading.test(Buffer.from(text, 'latin1').toString('utf8'))) return true
    carry = text.slice(-120)
  }
}

async function openJournalFlag(file: string, flags: number): Promise<FileHandle | undefined> {
  const info = await lstat(file).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  })
  if (!info?.isFile()) return
  const descriptor = await open(file, flags | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const opened = await descriptor.stat()
    if (opened.isFile() && opened.ino === info.ino && opened.dev === info.dev) {
      if (await holdsFlagHeading(descriptor)) return descriptor
    }
  } catch (error) {
    await descriptor.close()
    throw error
  }
  await descriptor.close()
}

export async function journalFlagBytes(file: string): Promise<number | undefined> {
  const descriptor = await openJournalFlag(file, constants.O_RDONLY).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  })
  if (!descriptor) return
  try { return (await descriptor.stat()).size }
  finally { await descriptor.close() }
}

export async function appendJournalFlag(file: string, entry: string): Promise<void> {
  let descriptor: FileHandle | undefined
  try { descriptor = await open(file, 'ax', 0o600) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    descriptor = await openJournalFlag(file, constants.O_RDWR | constants.O_APPEND)
    if (!descriptor) throw new Error('journal-path-conflict')
  }
  try { await descriptor.appendFile(entry) }
  finally { await descriptor.close() }
}
