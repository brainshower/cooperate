// =============================================================================
// A server's folders before joining (Remote Works Like Local REQ-009, REQ-010
// AC5, AC6). A computer connected to the server, with no workspace joined, asks
// the server's CoOperate (joinServer.ts, the pre-join `join-ask` requests):
//
//   - the signed-in account's home folder;
//   - a folder's folders (never files), sorted by name, hidden ones left out,
//     each with whether it holds a workspace: a `.cooperate` folder with a saved
//     `workspace.json` in that folder itself (only that folder is checked,
//     never the ones above or below);
//   - to make a folder, or to make a workspace in a folder.
//
// The server is the account's own process, so the operating system's own
// permissions decide what it may read or write; nothing here widens them
// (AC7). Symbolic links to folders are followed, as the system dialog does.
// Answers carry reason codes, never words: the asking computer says each in
// its own language.
//
// This is the server reading its own disk by nature (it is the server), so it
// uses node `fs` (listed in scripts/eslint-rules/workspace-data-exceptions.json).
// =============================================================================

import { access, constants, lstat, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { version } from '../../../package.json'
import { newFormat, portableIgnore, checkFormat, readOptional } from '../workspaceFormat'

export type FolderRefusal =
  /** The folder can't be read by this account (not an empty list, AC3). */
  | 'cant-open'
  /** The folder isn't there (deleted, moved, or never was). */
  | 'not-found'
  /** A folder or file of that name is already there (AC4). */
  | 'exists'
  /** The name isn't one a folder may have (AC4). */
  | 'bad-name'
  /** The folder can't be written (AC4, REQ-010 AC6). */
  | 'cant-write'

export type FolderAnswer<T> = ({ ok: true } & T) | { ok: false; reason: FolderRefusal }

export interface ServerFolder {
  name: string
  /** Absolute, as the server names it. */
  path: string
  /** A `.cooperate` folder with a saved workspace is in it (AC2, AC5). */
  hasWorkspace: boolean
}

/** The most folders one listing gives; a larger folder is cut there and says so. */
export const FOLDER_LIST_MAX = 2_000

/** The saved workspace file whose presence marks a workspace folder. */
const WORKSPACE_FILE = 'workspace.json'

/** The longest folder name, in bytes (the common file system limit). */
const NAME_MAX_BYTES = 255

function isAbsoluteHere(folder: string): boolean {
  return typeof folder === 'string' && folder.length > 0 && !folder.includes('\0') && path.isAbsolute(folder)
}

function refusalOf(error: unknown): FolderRefusal {
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'not-found'
  if (code === 'EEXIST') return 'exists'
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'cant-write'
  return 'cant-open'
}

/** The signed-in account's home folder (AC1). */
export function homeFolder(home: () => string = os.homedir): string {
  return home()
}

// A transferred metadata directory may still link to the original. Check
// before reading its layout, taking a lock or initializing a blank folder.
export async function containedStateFolder(folder: string): Promise<boolean> {
  const state = path.join(folder, PROJECT_DIR)
  try {
    if (!(await lstat(state)).isSymbolicLink()) return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
  try {
    const relative = path.relative(await realpath(folder), await realpath(state))
    return !!relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
  } catch { return false }
}

/** Whether `folder` itself holds a saved workspace (only that folder, AC5). */
export async function holdsWorkspace(folder: string): Promise<boolean> {
  try {
    return (await stat(path.join(folder, PROJECT_DIR, WORKSPACE_FILE))).isFile()
  } catch {
    return false
  }
}

/** Is `folder` a folder here, and does it hold a workspace? (the pre-join check, REQ-010 AC5). */
export async function checkFolder(folder: string, { forOpening = false } = {}): Promise<FolderAnswer<{ hasWorkspace: boolean; workspaceName?: string }>> {
  if (!isAbsoluteHere(folder)) return { ok: false, reason: 'not-found' }
  try {
    if (!(await stat(folder)).isDirectory()) return { ok: false, reason: 'not-found' }
  } catch (error) {
    return { ok: false, reason: refusalOf(error) === 'not-found' ? 'not-found' : 'cant-open' }
  }
  if (!await containedStateFolder(folder)) return { ok: false, reason: 'cant-open' }
  // A listing's badge is best effort. Only confirmed absence permits creation.
  const marker = path.join(folder, PROJECT_DIR, WORKSPACE_FILE)
  try {
    await lstat(marker)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { ok: false, reason: 'cant-open' }
    return { ok: true, hasWorkspace: false }
  }
  try {
    if (!(await stat(marker)).isFile()) return { ok: false, reason: 'cant-open' }
    if (forOpening) {
      // Without a saved layout the joining window seeds one from the open request.
      // Supply a custom name so that the first save cannot replace it with the basename.
      const saved = JSON.parse(await readFile(marker, 'utf8')) as { name?: unknown }
      if (typeof saved?.name === 'string' && saved.name && saved.name !== path.basename(folder)) {
        return { ok: true, hasWorkspace: true, workspaceName: saved.name }
      }
    } else await access(marker, constants.R_OK)
    return { ok: true, hasWorkspace: true }
  } catch {
    return { ok: false, reason: 'cant-open' }
  }
}

/** The folders in `folder`, sorted by name, hidden ones left out (AC2, AC3, AC6). */
export async function listFolders(folder: string): Promise<FolderAnswer<{ folders: ServerFolder[]; truncated: boolean }>> {
  if (!isAbsoluteHere(folder)) return { ok: false, reason: 'not-found' }
  let names: string[]
  try {
    names = (await readdir(folder, { withFileTypes: true }))
      .filter(entry => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
      .map(entry => entry.name)
  } catch (error) {
    const reason = refusalOf(error)
    return { ok: false, reason: reason === 'not-found' ? 'not-found' : 'cant-open' }
  }
  names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }) || (a < b ? -1 : a > b ? 1 : 0))
  const folders: ServerFolder[] = []
  for (const name of names) {
    if (folders.length >= FOLDER_LIST_MAX) return { ok: true, folders, truncated: true }
    const full = path.join(folder, name)
    // A link is kept only when it leads to a folder (followed, as the system dialog does).
    try { if (!(await stat(full)).isDirectory()) continue } catch { continue }
    folders.push({ name, path: full, hasWorkspace: await holdsWorkspace(full) })
  }
  return { ok: true, folders, truncated: false }
}

/** Whether `name` may be a new folder's name: one plain, visible name. */
export function folderNameAllowed(name: unknown): name is string {
  if (typeof name !== 'string') return false
  if (name !== name.trim() || name.length === 0) return false
  if (Buffer.byteLength(name) > NAME_MAX_BYTES) return false
  if (name === '.' || name === '..' || name.startsWith('.')) return false
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  return !/[/\\\u0000-\u001f\u007f]/.test(name)
}

/** Make folder `name` in `parent` (AC4): its path, or why not. */
export async function makeFolder(parent: string, name: unknown): Promise<FolderAnswer<{ path: string }>> {
  if (!folderNameAllowed(name)) return { ok: false, reason: 'bad-name' }
  const within = await checkFolder(parent)
  if (!within.ok) return within
  const full = path.join(parent, name)
  try {
    await mkdir(full)
  } catch (error) {
    return { ok: false, reason: refusalOf(error) }
  }
  return { ok: true, path: full }
}

/** The smallest saved workspace a new one starts with (REQ-010 AC2): its name and
 *  no layout yet, which a window opening it treats as a fresh workspace. */
export function newWorkspaceFile(name: string): string {
  return `${JSON.stringify({ version: 1, name, color: '' }, null, 2)}\n`
}

/**
 * Make a workspace in `folder` on this computer (REQ-010 AC2, AC5, AC6): its
 * `.cooperate` folder with `workspace.json` is written now, unless one is there
 * already (then it opens as saved, AC3). Resolves to whether one was made.
 */
export async function makeWorkspaceFolder(folder: string, name = path.basename(folder)): Promise<FolderAnswer<{ made: boolean }>> {
  const found = await checkFolder(folder)
  if (!found.ok) return found
  const state = path.join(folder, PROJECT_DIR, 'format.json')
  const existing = checkFormat(await readOptional({ readFile: file => readFile(file, 'utf8') }, state))
  if (found.hasWorkspace) return { ok: true, made: false }
  const dir = path.join(folder, PROJECT_DIR)
  let created
  try {
    created = await mkdir(dir, { recursive: true })
    // `wx`: a workspace saved meanwhile by another copy is kept as it is.
    await writeFile(path.join(dir, WORKSPACE_FILE), newWorkspaceFile(name || folder), { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'EEXIST' && await holdsWorkspace(folder)) return { ok: true, made: false }
    const reason = refusalOf(error)
    return { ok: false, reason: reason === 'not-found' ? 'not-found' : 'cant-write' }
  }
  if (!created) return { ok: true, made: true }
  if (!existing) {
    await writeFile(state, JSON.stringify(newFormat(version), null, 2) + '\n', { flag: 'wx' })
      .catch(error => { if (error.code !== 'EEXIST') throw error })
  }
  await writeFile(path.join(dir, '.gitignore'), portableIgnore, { flag: 'wx' })
    .catch(error => { if (error.code !== 'EEXIST') throw error })
  return { ok: true, made: true }
}
