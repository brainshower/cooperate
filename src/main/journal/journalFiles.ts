import * as fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/
export const RUN_PATTERN = /^run_[0-9A-HJKMNP-TV-Z]{26}$/
export const CONTENT_TREES = ['runs', 'archive', 'flags', 'details', 'evidence'] as const
/** A file saved in `evidence/<day>/` (REQ-075 AC4): a CPU profile, named by its process and time. */
export const EVIDENCE_FILE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}\.cpuprofile$/
export const JOURNAL_DIRECTORIES = ['schema', 'index', 'tools', ...CONTENT_TREES] as const

export function missingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

export async function journalDirectoryExists(folder: string): Promise<boolean> {
  try {
    if (!(await fs.lstat(folder)).isDirectory()) throw new Error('journal-path-conflict')
    return true
  } catch (error) {
    if (missingFile(error)) return false
    throw error
  }
}

export async function checkJournalDirectories(root: string): Promise<void> {
  for (const name of JOURNAL_DIRECTORIES) await journalDirectoryExists(path.join(root, name))
  await journalDirectoryExists(path.join(root, 'index', 'live'))
}

export async function listDirectory(folder: string) {
  try {
    return await fs.readdir(folder, { withFileTypes: true })
  } catch (error) {
    if (missingFile(error)) return []
    throw error
  }
}

export async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (error) {
    if (missingFile(error)) return undefined
    throw error
  }
}

export async function writeAtomically(file: string, data: string | Buffer, mode = 0o600, io = fs): Promise<void> {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`)
  try {
    await io.writeFile(temp, data, { mode, flag: 'wx' })
    await io.rename(temp, file)
  } finally {
    await io.rm(temp, { force: true }).catch(() => {})
  }
}

// Child directories can be created only while the configured root exists.
// Validate existing child entries with lstat so symlinks cannot divert writes.
export async function ensureChildDirectory(parent: string, name: string): Promise<string> {
  const folder = path.join(parent, name)
  try {
    await fs.mkdir(folder, { mode: 0o700 })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    if (!(await fs.lstat(folder)).isDirectory()) throw err
  }
  return folder
}
