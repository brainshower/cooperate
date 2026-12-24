import { englishT } from '../../shared/i18n'
// PPTX Presentations REQ-003: the only way this feature writes a deck or PDF.
// Atomic (temp file in the same folder, then rename), never over newer work,
// never while PowerPoint has the deck open.
import { createHash } from 'node:crypto'
import nodePath from 'node:path'
import { PptxError } from './pptxErrors'

/** The workspace runtime's file operations, on plain host paths. */
export interface DeckFiles {
  readBinary(path: string): Promise<Uint8Array>
  writeBinary(path: string, data: Uint8Array): Promise<void>
  exists(path: string): Promise<boolean>
  mkdir(path: string): Promise<void>
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** PowerPoint's owner file for a deck: `~$Deck.pptx` beside `Deck.pptx`. */
export function ownerFilePath(deckPath: string): string {
  return nodePath.join(nodePath.dirname(deckPath), `~$${nodePath.basename(deckPath)}`)
}

export interface WriteOptions {
  /** A deck write (checks PowerPoint's owner file); false for PDFs. */
  deck: boolean
  /** The SHA-256 the target had when it was read; the write is refused if it changed. */
  expectedHash?: string
  /** The target must not exist yet (a new deck). */
  mustNotExist?: boolean
}

export async function writeGuarded(files: DeckFiles, target: string, data: Uint8Array, options: WriteOptions): Promise<void> {
  if (options.deck && await files.exists(ownerFilePath(target))) {
    throw new PptxError('pptx/open-in-powerpoint', englishT('officeFiles:deckWrite.powerPointLock', { file: String(nodePath.basename(target)) }))
  }
  if (options.mustNotExist && await files.exists(target)) {
    throw new PptxError('pptx/exists', englishT('officeFiles:deckWrite.alreadyExists', { file: String(nodePath.basename(target)) }))
  }
  if (options.expectedHash !== undefined) {
    let current: Uint8Array
    try { current = await files.readBinary(target) } catch { current = new Uint8Array() }
    if (sha256(current) !== options.expectedHash) {
      throw new PptxError('pptx/changed-on-disk', englishT('officeFiles:deckWrite.editedDuringWrite', { file: String(nodePath.basename(target)) }))
    }
  }
  // The runtime's writeBinary is itself atomic (writeAtomic: temp file + rename).
  try {
    await files.mkdir(nodePath.dirname(target))
    await files.writeBinary(target, data)
  } catch (error) {
    throw new PptxError('pptx/write-failed', englishT('officeFiles:deckWrite.writeFailed', { file: String(nodePath.basename(target)), detail: String(error instanceof Error ? error.message : String(error)) }))
  }
}

/** `<stem>.pdf`, `<stem> 2.pdf`, … : the first name not taken (never overwrites). */
export async function freeName(files: DeckFiles, path: string, isOwn: (candidate: string) => boolean = () => false): Promise<string> {
  const ext = nodePath.extname(path)
  const stem = path.slice(0, path.length - ext.length)
  let candidate = path
  for (let n = 2; await files.exists(candidate) && !isOwn(candidate); n++) {
    if (n > 999) throw new PptxError('pptx/write-failed', englishT('officeFiles:deckWrite.noFreeName'))
    candidate = `${stem} ${n}${ext}`
  }
  return candidate
}
