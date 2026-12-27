import fs from 'fs'
import path from 'path'
import log from './logger'
import { PROJECT_DIR } from '../shared/brandFolders'

// ---------------------------------------------------------------------------
// Per-project lock for .cooperate/workspace.json
//
// The single-instance lock (index.ts) is keyed on Electron's userData dir, but
// a dev build and an installed build deliberately use *different* userData dirs
// (the `app.isPackaged` split), so they each win their own single-instance lock
// and can run side by side. When both open the *same project*, both autosave
// .cooperate/workspace.json (~30s) and each reads the other's write as an external
// edit — the spurious "Reload workspace?" loop.
//
// So we drop a .cooperate/workspace.lock holding the owning pid when a project opens
// here. A second Cate that finds a *live* owner won't autosave that project.
// The pid lets us recover from a crash: a leftover lock whose pid is gone is
// reclaimed. A transferred lock can have a live PID but belongs to a different
// state directory. Failure to publish the lock never establishes ownership.
// ---------------------------------------------------------------------------

const heldRoots = new Set<string>()

function lockPath(rootPath: string): string {
  return path.join(rootPath, PROJECT_DIR, 'workspace.lock')
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0) // signal 0 = existence check, sends nothing
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM' // exists, not ours to signal
  }
}

function directoryIdentity(file: string): string {
  const { dev, ino } = fs.statSync(path.dirname(file), { bigint: true })
  return dev + '/' + ino
}

function ownerPid(file: string): number | null {
  try {
    if (fs.lstatSync(file).isSymbolicLink()) return null
    const owner = JSON.parse(fs.readFileSync(file, 'utf-8'))
    if (owner?.directory && owner.directory !== directoryIdentity(file)) return null
    const pid = owner?.pid
    return typeof pid === 'number' ? pid : null
  } catch {
    return null // missing or corrupt
  }
}

// Reserve the pathname exclusively. A competing writer cannot overwrite a
// lock between the ownership check and creation. Never follow a lock symlink.
export function acquireProjectLock(rootPath: string): boolean {
  const file = lockPath(rootPath)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const relative = path.relative(fs.realpathSync(rootPath), fs.realpathSync(path.dirname(file)))
    if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) return false
    const directory = directoryIdentity(file)
    if (fs.existsSync(file)) {
      const pid = ownerPid(file)
      if (pid === process.pid) {
        heldRoots.add(rootPath)
        return true
      }
      if (pid !== null && isProcessAlive(pid)) return false
      // A just-created lock may still be receiving its owner record.
      const info = fs.lstatSync(file)
      if (info.isSymbolicLink() || (info.size === 0 && Date.now() - info.mtimeMs < 5000)) return false
      fs.unlinkSync(file)
    }
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, directory }), { flag: 'wx' })
  } catch (err) {
    log.warn('projectLock: could not acquire lock for %s: %O', rootPath, err)
    return false
  }
  heldRoots.add(rootPath)
  return true
}

/** Look only: true when another live instance holds this project's lock (a
 *  joined screen's folder is then refused, never opened with today's warning:
 *  Always-On Server REQ-001 AC2). Takes nothing and writes nothing. */
export function projectLockHeldElsewhere(rootPath: string): boolean {
  if (heldRoots.has(rootPath)) return false
  const pid = ownerPid(lockPath(rootPath))
  return pid !== null && pid !== process.pid && isProcessAlive(pid)
}

export function holdsProjectLock(rootPath: string): boolean {
  return heldRoots.has(rootPath)
}

/** Release one project's lock, but only if the file on disk is still ours. */
export function releaseProjectLock(rootPath: string): void {
  if (!heldRoots.delete(rootPath)) return
  const file = lockPath(rootPath)
  if (ownerPid(file) === process.pid) {
    try { fs.unlinkSync(file) } catch { /* best effort */ }
  }
}

/** Release every lock this process holds. Called on quit. */
export function releaseAllProjectLocks(): void {
  for (const root of [...heldRoots]) releaseProjectLock(root)
}
