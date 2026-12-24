import { createHash } from 'node:crypto'
import { accessSync, closeSync, constants, existsSync, fstatSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { englishT } from '../../shared/i18n'
import { messageWords, type SourceMessage } from '../../shared/extensionData'
import { downloadingMessage, isDataless } from './datalessFile'

export type { SourceMessage }

/** The English text of a source message: what agents, the CLI and extension code read. */
export function sourceText(message: SourceMessage): string {
  return messageWords(message, (key, params) => englishT(key, params) as string)
}

/** A refusal from a source, an engine or the action runner. `message` is English; `ref` (when the
 *  message came from a resource) is the key and values, so a window can show it translated. */
export class SourceError extends Error {
  readonly ref?: SourceMessage
  constructor(readonly code: string, message: string | SourceMessage, readonly details?: Record<string, unknown> | readonly unknown[], cause?: unknown) {
    super(typeof message === 'string' ? message : sourceText(message), { cause })
    if (typeof message !== 'string') this.ref = message
  }
}

export function target(path: string): string {
  try {
    return realpathSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new SourceError('no-file', { key: 'sources:files.missing', params: { file: basename(path) } })
    }
    throw error
  }
}

export function fingerprintOf(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function readOnce(path: string) {
  let fd: number | undefined
  try {
    const resolved = target(path)
    // Opening a cloud placeholder would hold everything up until it downloads: callers wait for
    // it first (waitForDownload), and anything that didn't is refused instead of reading it here.
    if (isDataless(resolved)) throw new SourceError('unreadable', downloadingMessage(resolved))
    fd = openSync(resolved, 'r')
    const { dev, ino, size, mtimeNs, ctimeNs } = fstatSync(fd, { bigint: true })
    const bytes = readFileSync(fd)
    // The file's signature as it was when the read began (parsedSources.ts keeps it with the fingerprint).
    return { path: resolved, bytes, fp: fingerprintOf(bytes), fileId: { device: String(dev), inode: String(ino) }, signature: { text: [dev, ino, size, mtimeNs, ctimeNs].join(':'), mtimeNs, ctimeNs } }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM') {
      throw new SourceError('unreadable', { key: 'sources:files.unreadable', params: { file: basename(path) } })
    }
    throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// Run both before preparing the copy and immediately before replacing its target.
export function sourceLockPaths(path: string) {
  const name = basename(path)
  return [`~$${name}`, `~$${name.slice(2)}`, `.~lock.${name}#`].map(lock => join(dirname(path), lock))
}

export function canWrite(path: string): string {
  const resolved = target(path)
  // Never write while the file is only a placeholder of a cloud service's file.
  if (isDataless(resolved)) throw new SourceError('unreadable', downloadingMessage(resolved))
  const file = statSync(resolved)
  const name = basename(resolved)
  if (file.nlink > 1) {
    throw new SourceError('linked-file', { key: 'sources:files.linked', params: { file: name } })
  }

  const lock = sourceLockPaths(resolved).find(path => existsSync(path))
  if (lock) throw new SourceError('open-elsewhere', { key: 'sources:files.openElsewhere', params: { file: name } }, { lock: basename(lock) })

  const readOnly = () => new SourceError('read-only-file', { key: 'sources:files.readOnly', params: { file: name } })
  if (!(file.mode & 0o222)) throw readOnly()
  try {
    accessSync(resolved, constants.W_OK)
  } catch (error) {
    if (['EACCES', 'EPERM', 'EROFS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw readOnly()
    throw error
  }

  return resolved
}
