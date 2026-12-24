// =============================================================================
// The computers that can connect to this server (Remote Works Like Local
// REQ-019; REQ-018 AC1; INV-03). A computer that signed in here added its own
// key to this account's `~/.ssh/authorized_keys` with a mark at the end of the
// line (REQ-017 AC3):
//
//   ssh-ed25519 AAAA… cooperate: <computer name>, added <YYYY-MM-DD>
//
// Only lines with that mark are listed, and only such a line is ever removed;
// every other line, and the file's other bytes, stay exactly as they were.
// The text rules are pure; `createAuthorizedComputers` reads and writes the file.
// =============================================================================

import { createHash } from 'node:crypto'
import { chown, readFile, realpath, rename, stat, writeFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { BRAND } from '../../shared/brand'

/** The mark's first word: the line's comment starts with it. */
export const KEY_MARK = `${BRAND.pinned.cliCommand}:`

export interface AuthorizedComputer {
  /** The key's SHA256 fingerprint: what Remove names. */
  id: string
  /** The computer's name from the mark. */
  name: string
  /** The day it was added, `YYYY-MM-DD`, from the mark. */
  added: string
}

/** The mark for this computer's line, added on `date` (this computer's local day). */
export function keyMark(computerName: string, date: Date): string {
  const name = computerName.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() || 'computer'
  const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  return `${KEY_MARK} ${name}, added ${day}`
}

/** The whole marked line for a public key (`type base64 [comment]`). */
export function markedKeyLine(publicKey: string, computerName: string, date: Date): string {
  const [type, blob] = publicKey.trim().split(/\s+/)
  if (!type || !blob) throw new Error('not-a-public-key')
  return `${type} ${blob} ${keyMark(computerName, date)}`
}

/** A key's SHA256 fingerprint as OpenSSH prints it, from its base64 blob. */
export function keyFingerprint(blob: string): string {
  return `SHA256:${createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64').replace(/=+$/, '')}`
}

interface MarkedLine { blob: string; name: string; added: string }

const KEY_TYPE = /^(ssh-[a-z0-9@.-]+|ecdsa-sha2-[a-z0-9@.-]+|sk-[a-z0-9@.-]+)$/
const MARK = new RegExp(`^${KEY_MARK.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} (.+), added (\\d{4}-\\d{2}-\\d{2})$`)

/** A line CoOperate added (no options before the key, the mark as its comment); null for any other line. */
export function parseMarkedLine(line: string): MarkedLine | null {
  const trimmed = line.replace(/\r$/, '').trim()
  const match = /^(\S+)\s+([A-Za-z0-9+/=]+)\s+(.+)$/.exec(trimmed)
  if (!match || !KEY_TYPE.test(match[1]!)) return null
  const mark = MARK.exec(match[3]!.trim())
  if (!mark) return null
  return { blob: match[2]!, name: mark[1]!, added: mark[2]! }
}

/** The file's lines, each with its own line ending (the last may have none). */
function segments(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? []
}

/** The marked lines of an `authorized_keys` text as computers, in file order. */
export function listAuthorizedComputers(text: string): AuthorizedComputer[] {
  const computers: AuthorizedComputer[] = []
  for (const segment of segments(text)) {
    const marked = parseMarkedLine(segment.replace(/\n$/, ''))
    if (marked) computers.push({ id: keyFingerprint(marked.blob), name: marked.name, added: marked.added })
  }
  return computers
}

/** Take out the marked lines `matches` picks; every other byte stays. */
function removeMarked(text: string, matches: (line: MarkedLine) => boolean): { text: string; removed: number } {
  let removed = 0
  const kept = segments(text).filter(segment => {
    const marked = parseMarkedLine(segment.replace(/\n$/, ''))
    if (marked && matches(marked)) { removed += 1; return false }
    return true
  })
  return { text: kept.join(''), removed }
}

/** Remove the marked line of the computer `id` names (Remove, REQ-019 AC2). */
export function removeComputerById(text: string, id: string): { text: string; removed: number } {
  return removeMarked(text, line => keyFingerprint(line.blob) === id)
}

/** Remove the marked line of one key, given as `type base64` (Forget, REQ-018 AC1). */
export function removeComputerByKey(text: string, publicKey: string): { text: string; removed: number } {
  const blob = publicKey.trim().split(/\s+/)[1]
  if (!blob) return { text, removed: 0 }
  return removeMarked(text, line => line.blob === blob)
}

export type AuthorizedComputersFailure = 'cant-read' | 'cant-write'

export class AuthorizedComputersError extends Error {
  constructor(readonly reason: AuthorizedComputersFailure) {
    super(reason)
  }
}

export interface AuthorizedComputers {
  /** The computers with a marked line here. Throws `cant-read` when the file can't be read. */
  list(): Promise<AuthorizedComputer[]>
  /** Remove one computer's line by its id; false when no marked line had it. */
  remove(id: string): Promise<boolean>
  /** Remove the marked line of one public key (`type base64`); false when there was none. */
  removeKey(publicKey: string): Promise<boolean>
}

/** The signed-in account's `authorized_keys` (ASSUMPTION-02: the account that runs CoOperate here). */
export function defaultAuthorizedKeysPath(): string {
  return join(homedir(), '.ssh', 'authorized_keys')
}

/**
 * The server's list of computers over its `authorized_keys` file. A missing
 * file is an empty list. A change is written beside the file (beside its
 * target, when it is a link, so the link stays) and renamed over it, with the
 * file's own mode and owner, so a failure leaves the file as it was. A line
 * added while the change was written (another computer's set-up, the person's
 * own) is kept: the change is made again on the file as it now is (INV-03).
 * `beforeReplace` runs just before that last look (tests add a line there).
 */
export function createAuthorizedComputers(opts: { path?: string; beforeReplace?: () => Promise<void> } = {}): AuthorizedComputers {
  const file = () => opts.path ?? defaultAuthorizedKeysPath()
  const read = async (path: string): Promise<string | null> => {
    try {
      return await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw new AuthorizedComputersError('cant-read')
    }
  }
  const change = async (edit: (text: string) => { text: string; removed: number }): Promise<boolean> => {
    let target: string
    try {
      target = await realpath(file())
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw new AuthorizedComputersError('cant-read')
    }
    for (let attempt = 0; attempt < CHANGE_ATTEMPTS; attempt += 1) {
      const text = await read(target)
      if (text === null) return false
      const next = edit(text)
      if (!next.removed) return false
      const temporary = `${target}.${process.pid}.tmp`
      try {
        const info = await stat(target)
        await writeFile(temporary, next.text, { mode: info.mode & 0o777 })
        await chown(temporary, info.uid, info.gid).catch(() => {})
        await opts.beforeReplace?.()
        if (await readFile(target, 'utf8') !== text) {
          await rm(temporary, { force: true })
          continue
        }
        await rename(temporary, target)
        return true
      } catch {
        await rm(temporary, { force: true }).catch(() => {})
        throw new AuthorizedComputersError('cant-write')
      }
    }
    throw new AuthorizedComputersError('cant-write')
  }
  return {
    async list() {
      const text = await read(file())
      return text === null ? [] : listAuthorizedComputers(text)
    },
    remove: id => change(text => removeComputerById(text, id)),
    removeKey: publicKey => change(text => removeComputerByKey(text, publicKey)),
  }
}

/** How many times a change is made again when the file keeps changing under it. */
const CHANGE_ATTEMPTS = 5
