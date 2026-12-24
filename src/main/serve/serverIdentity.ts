// =============================================================================
// The server's identity (Always-On Server REQ-004 AC1, Spec §7.6): a random id
// made the first time this computer serves, kept in `<serve root>/server-id`
// and read back on every later start, whatever the release. A joining app knows
// a workspace by this id and its folder, never by the address it used.
//
// The id is short (20 hex digits, 80 random bits) so the join socket's path,
// which is named after it, fits the Unix socket limit (serveRoot.ts).
// =============================================================================

import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const SERVER_ID_FILE = 'server-id'

/** What a stored id must look like; anything else is replaced. */
export const SERVER_ID_PATTERN = /^[0-9a-f]{20}$/

export function newServerId(random: (bytes: number) => Buffer = randomBytes): string {
  return random(10).toString('hex')
}

function readStored(file: string): string | null {
  try {
    const text = readFileSync(file, 'utf8').trim()
    return SERVER_ID_PATTERN.test(text) ? text : null
  } catch {
    return null
  }
}

/**
 * This server's id: the one in `<root>/server-id`, or a new one written there
 * when there is none (or what is there isn't an id). The folder is made private
 * to the user (0700) and the file 0600. Written through a temporary file and a
 * rename, so a crash never leaves half an id.
 */
export function ensureServerId(root: string, random?: (bytes: number) => Buffer): string {
  const file = path.join(root, SERVER_ID_FILE)
  const stored = readStored(file)
  if (stored) return stored
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const id = newServerId(random)
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${id}\n`, { mode: 0o600 })
  renameSync(temp, file)
  return id
}

/** "Set up as a server" (Always-On Server REQ-010 AC5) as a file beside the
 *  identity: present from the first join, start by Connect or keep-running
 *  mode, and kept (there is no way to unset it yet). */
export function fileSetUpMarkStore(root: string): { load(): boolean; save(): void } {
  const file = path.join(root, 'set-up')
  return {
    load() {
      try { return readFileSync(file, 'utf8').trim().length > 0 } catch { return false }
    },
    save() {
      mkdirSync(root, { recursive: true, mode: 0o700 })
      writeFileSync(file, `${new Date().toISOString()}\n`, { mode: 0o600 })
    },
  }
}
