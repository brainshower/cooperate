// What every file engine shares about the file itself, so each engine only has to know its
// format. Decision recorded 2026-11-25:
//   - a read-only file is respected: a write is refused with a plain message;
//   - a file another app has open (its lock file is beside it) isn't written: "close it first";
//   - a symlink is followed, and the real file is written;
//   - a write prepares and checks its copy first and swaps it in later, so an action over several
//     sources can check every copy before swapping any, and put back the ones already swapped if
//     a later swap fails.
//
// The engine's interface, for writes:
//   prepare(plan, opts) -> { changed, commit, discard }   the copy written and checked, not swapped
//   commit()            -> { changed, restore }           swapped in; restore() puts the old file back
//   write(plan, opts)   =  prepare, then commit
import { readFileSync, writeFileSync, renameSync, rmSync, statSync, chmodSync, existsSync, accessSync, realpathSync, lstatSync, linkSync, openSync, fsyncSync, closeSync, constants } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { dirname, basename, join } from 'node:path'

export class SourceError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details } }

export const fingerprintOf = (bytes) => createHash('sha256').update(bytes).digest('hex')

// The real file a path names: a symlink is followed, so its target is what's read and written.
export function target(path) {
  try { return lstatSync(path).isSymbolicLink() ? realpathSync(path) : path } catch { return path }
}

// The file's bytes and their fingerprint, from one read. An engine parses exactly these bytes, so
// a save by another app during the parse can never be mistaken for what was read.
export function readOnce(path) {
  const p = target(path)
  if (!existsSync(p)) throw new SourceError('no-file', `${basename(path)} isn't there.`)
  const bytes = readFileSync(p)
  return { bytes, fp: fingerprintOf(bytes) }
}
export const fingerprint = (path) => readOnce(path).fp

// The lock files apps leave beside a file they have open: Excel and Word (~$name), LibreOffice
// (.~lock.name#).
const lockFiles = (p) => [join(dirname(p), `~$${basename(p)}`), join(dirname(p), `~$${basename(p).slice(2)}`), join(dirname(p), `.~lock.${basename(p)}#`)]

// Before any write: the file is there, can be written, and isn't open in another app.
export function canWrite(path) {
  const p = target(path)
  if (!existsSync(p)) throw new SourceError('no-file', `${basename(path)} isn't there.`)
  try { accessSync(p, constants.W_OK) } catch { throw new SourceError('read-only-file', `${basename(path)} is read-only, so it can't be changed. Allow changes to it, then try again.`) }
  if (!(statSync(p).mode & 0o200)) throw new SourceError('read-only-file', `${basename(path)} is read-only, so it can't be changed. Allow changes to it, then try again.`)
  const lock = lockFiles(p).find(existsSync)
  if (lock) throw new SourceError('open-elsewhere', `${basename(path)} is open in another app. Close it there, then try again.`, { lock: basename(lock) })
  return p
}

// On the disk, not only in memory: a file's bytes before it replaces another, and a folder's
// entries after a rename or link, so a crash or power cut never leaves a file empty or half
// written. A folder that can't be fsynced (some network and FUSE disks refuse) is let go: the
// file itself already is on the disk.
// (On macOS, fsync leaves the bytes in the drive's own cache; F_FULLFSYNC would flush that too,
// which Node can't ask for. CoOperate's own file layer should, as SQLite does.)
export function syncFile(p) { const fd = openSync(p, 'r'); try { fsyncSync(fd) } finally { closeSync(fd) } }
export function syncDir(d) {
  let fd
  try { fd = openSync(d, 'r') } catch { return }
  try { fsyncSync(fd) } catch (e) { if (!['EINVAL', 'ENOTSUP', 'EISDIR', 'EBADF', 'EPERM'].includes(e.code)) throw e } finally { closeSync(fd) }
}
// Replaces `p` with the copy at `tmp` in one step, once the copy is on the disk.
export function replaceWith(tmp, p) { syncFile(tmp); renameSync(tmp, p); syncDir(dirname(p)) }
// Puts the copy at `tmp` in place as the new file `p`. Fails with EEXIST if `p` is there, in any
// case on a disk that ignores case, so a file is never replaced this way. The copy stays at `tmp`.
export function placeNew(tmp, p) { syncFile(tmp); linkSync(tmp, p); syncDir(dirname(p)) }

// A temporary copy beside the real file, on the same disk, so the swap is one rename.
export const tempBeside = (path, ext = '.tmp') => { const p = target(path); return join(dirname(p), `.${basename(p)}.${randomBytes(4).toString('hex')}${ext}`) }

// The commit step every engine ends with. The copy at `tmp` has been written and checked.
// Checks the file is still what was read, keeps its permissions, and swaps the copy in, in one
// step. Returns restore(), which puts the old bytes back (also in one step) as long as nobody
// has changed the file since.
export function swapper(path, tmp, startedFrom) {
  const p = target(path)
  let done = false
  return {
    commit() {
      if (done) throw new Error('already committed')
      let now, mode
      // Any refusal before the rename throws the copy away, so none is left beside the file.
      try {
        now = readOnce(p)
        if (now.fp !== startedFrom) throw new SourceError('changed-since', 'The file changed while it was being written. Read it again and retry.')
        canWrite(p)
        mode = statSync(p).mode
        chmodSync(tmp, mode)
        replaceWith(tmp, p); done = true
      } catch (e) { rmSync(tmp, { force: true }); throw e }
      const old = now.bytes
      const wrote = fingerprint(p)
      return {
        fp: wrote,
        restore() {
          if (fingerprint(p) !== wrote) throw new SourceError('changed-since', `${basename(p)} changed after it was written, so it wasn't put back.`)
          const back = tempBeside(p)
          writeFileSync(back, old); chmodSync(back, mode)
          try { replaceWith(back, p) } catch (e) { rmSync(back, { force: true }); throw e }
        },
      }
    },
    discard() { if (!done) rmSync(tmp, { force: true }) },
  }
}
