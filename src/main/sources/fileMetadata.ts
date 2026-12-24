import { execFileSync } from 'node:child_process'
import { chmodSync, closeSync, fsyncSync, openSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { englishT } from '../../shared/i18n'
import { SourceError } from './fileSafety'
import { sourceFileBinary } from './datalessFile'

function macFileTool(command: string, args: string[], input?: string) {
  return execFileSync(sourceFileBinary(), [command, ...args], {
    encoding: 'utf8', stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024,
    ...(input !== undefined && { input }),
  })
}

/** What a file had when it was removed outside the Trash, so a rebuilt file gets it back. */
export interface FileMetadata {
  mode: number
  /** macOS user flags, such as hidden. */
  flags?: number
  /** macOS creation date: seconds and nanoseconds. */
  birth?: [number, number]
  /** Extended attribute values, base64. */
  xattrs?: Record<string, string>
}

export function isFileMetadata(value: unknown): value is FileMetadata {
  const m = value as FileMetadata
  return !!m && typeof m === 'object' && Number.isSafeInteger(m.mode) && m.mode >= 0
    && (m.flags === undefined || Number.isSafeInteger(m.flags))
    && (m.birth === undefined || Array.isArray(m.birth) && m.birth.length === 2 && m.birth.every(Number.isSafeInteger))
    && (m.xattrs === undefined || !!m.xattrs && typeof m.xattrs === 'object' && !Array.isArray(m.xattrs)
      && Object.values(m.xattrs).every(v => typeof v === 'string'))
}

/** The mode a file created normally in its folder gets, from the process umask. */
export function newFileMode(): number {
  return 0o666 & ~process.umask()
}

const PARTS = {
  owner: 'owner',
  group: 'group',
  permissions: 'permissions',
  xattrs: 'xattrs',
  flags: 'flags',
  'creation-date': 'creationDate',
  'exact-creation-date': 'exactCreationDate',
} as const

/** Names exactly what the native helper reported it couldn't keep. */
function metadataError(file: string, error: unknown, verb: 'changed' | 'putBack') {
  const name = basename(file)
  const lines = String((error as { stderr?: unknown })?.stderr ?? '').split('\n').map(line => line.trim())
  const notKept = (Object.keys(PARTS) as Array<keyof typeof PARTS>).filter(part => lines.includes(part === 'exact-creation-date' ? part : 'keep:' + part))
  const details = { cause: String(error), notKept }
  if (notKept.length === 1 && notKept[0] === 'exact-creation-date') {
    return new SourceError('write-failed', { key: `sources:metadata.${verb}.exactCreationDate`, params: { file: name } }, details)
  }
  if (notKept.length) {
    const parts = notKept.includes('exact-creation-date') ? notKept.filter(part => part !== 'creation-date') : notKept
    return new SourceError('write-failed', { key: `sources:metadata.${verb}.notKept`, params: { file: name, parts: parts.map(part => englishT(`sources:metadata.parts.${PARTS[part]}`)) } }, details)
  }
  if (lines.includes('flush')) {
    return new SourceError('write-failed', { key: `sources:metadata.${verb}.flush`, params: { file: name } }, details)
  }
  return new SourceError('write-failed', { key: `sources:metadata.${verb}.unknown`, params: { file: name } }, details)
}

export function syncPath(path: string) {
  const fd = openSync(path, 'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

export function flushFile(path: string) {
  if (process.platform === 'darwin') macFileTool('flush', [path])
  else syncPath(path)
}

/** After a rename, the folder gets the same full flush as the file (F_FULLFSYNC on macOS,
 *  falling back to fsync on a share that doesn't support it). */
export function flushFolder(path: string) {
  if (process.platform === 'darwin') macFileTool('flush', [path])
  else syncPath(path)
}

export function readMetadata(path: string): FileMetadata {
  if (process.platform === 'darwin') return JSON.parse(macFileTool('read-metadata', [path])) as FileMetadata
  return { mode: statSync(path).mode & 0o777 }
}

/** Gives a copy the metadata a removed file had, before the copy takes the file's name. */
export function applyMetadata(copy: string, metadata: FileMetadata, file: string) {
  try {
    if (process.platform === 'darwin') macFileTool('write-metadata', [copy], JSON.stringify(metadata))
    else chmodSync(copy, metadata.mode & 0o777)
  } catch (error) {
    throw metadataError(file, error, 'putBack')
  }
}

export function preserveMetadataAndFlush(original: string, copy: string) {
  try {
    if (process.platform === 'darwin') {
      macFileTool('prepare', [original, copy])
      return
    }
    if (process.platform === 'linux') {
      execFileSync('/bin/cp', ['--attributes-only', '--preserve=mode,xattr', '--', original, copy], { stdio: 'pipe' })
    } else {
      chmodSync(copy, statSync(original).mode)
    }
    flushFile(copy)
  } catch (error) {
    throw metadataError(original, error, 'changed')
  }
}

export function createBookmark(path: string): string | undefined {
  if (process.platform === 'darwin') {
    try { return macFileTool('bookmark', [path]) } catch { /* retain the path and file ID */ }
  }
}

export function resolveBookmark(bookmark: string | undefined, id: { device: string; inode: string }): string | undefined {
  if (process.platform === 'darwin' && bookmark) {
    try { return macFileTool('resolve', [bookmark, id.device, id.inode]) } catch { /* try the path and file ID */ }
  }
}

export function macTrashDirectory(path: string): string {
  return macFileTool('trash-directory', [path])
}
