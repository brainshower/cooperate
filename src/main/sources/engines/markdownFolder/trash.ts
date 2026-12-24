import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { macTrashDirectory, syncPath, flushFile } from '../../fileMetadata'
import { readOnce, SourceError } from '../../fileSafety'

interface TrashFolder {
  files: string
  info?: string
  mount?: string
}
const unavailable = () =>
  new SourceError(
    'write-failed',
    { key: 'engines:markdown.trashUnavailable' },
  )
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const changed = () =>
  new SourceError(
    'changed-since',
    { key: 'engines:markdown.changedAfter' },
  )

function privateFolder(base: string) {
  if (!existsSync(base)) mkdirSync(base, { mode: 0o700 })
  const st = lstatSync(base)
  if (!st.isDirectory() || st.uid !== process.getuid!() || st.mode & 0o022) throw unavailable()
  return base
}

function desktopTrash(path: string): TrashFolder {
  if (process.platform === 'darwin') return { files: macTrashDirectory(dirname(path)) }
  if (process.platform !== 'linux') throw unavailable()
  const uid = process.getuid!()
  const parent = realpathSync(dirname(path)),
    dev = statSync(parent).dev
  const homeData = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
  if (
    !process.env.XDG_CURRENT_DESKTOP &&
    !process.env.DBUS_SESSION_BUS_ADDRESS &&
    !existsSync(join(homeData, 'Trash', 'info'))
  )
    throw unavailable()
  let base: string, top: string | undefined
  if (existsSync(homeData) && statSync(homeData).dev === dev) {
    base = privateFolder(join(homeData, 'Trash'))
  } else {
    let mount = parent
    while (dirname(mount) !== mount && statSync(dirname(mount)).dev === dev) mount = dirname(mount)
    top = mount
    const shared = join(mount, '.Trash')
    const fallback = () => privateFolder(join(mount, '.Trash-' + uid))
    try {
      const st = lstatSync(shared)
      base = st.isDirectory() && (st.mode & 0o1000) ? privateFolder(join(shared, String(uid))) : fallback()
    } catch {
      base = fallback()
    }
  }
  return { files: privateFolder(join(base, 'files')), info: privateFolder(join(base, 'info')), mount: top }
}

function places(folder: TrashFolder, path: string, receipt: string) {
  if (!uuid.test(receipt)) throw new SourceError('write-failed', { key: 'engines:markdown.badReceipt' })
  const canonical = join(realpathSync(dirname(path)), basename(path))
  const scope = createHash('sha256').update(canonical).digest('hex').slice(0, 16)
  const name = `note-${receipt}-${scope}.md`
  return { trashed: join(folder.files, name), info: folder.info && join(folder.info, name + '.trashinfo') }
}

// link(2) is exclusive and stays on the original volume, preserving metadata.
// A crash between link and unlink can leave both names. A replay finishes only
// if those names still refer to the very same inode and bytes.
function transfer(from: string, to: string, fp: string) {
  if (lstatSync(from).isSymbolicLink() || readOnce(from).fp !== fp) throw changed()
  try {
    linkSync(from, to)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || lstatSync(to).isSymbolicLink()) throw error
    const a = statSync(from, {bigint:true}),
      b = statSync(to, {bigint:true})
    if (a.dev !== b.dev || a.ino !== b.ino) throw changed()
  }
  try {
    syncPath(dirname(to))
    const a = lstatSync(from, {bigint:true}),
      b = lstatSync(to, {bigint:true})
    if (!a.isFile() || !b.isFile() || a.dev !== b.dev || a.ino !== b.ino || readOnce(from).fp !== fp)
      throw changed()
    unlinkSync(from)
    syncPath(dirname(from))
  } catch (error) {
    if (existsSync(to) && !lstatSync(to).isSymbolicLink() && readOnce(to).fp === fp) {
      if (!existsSync(from)) {
        linkSync(to, from)
        syncPath(dirname(from))
      }
      const a = lstatSync(from, {bigint:true}),
        b = lstatSync(to, {bigint:true})
      if (a.dev === b.dev && a.ino === b.ino) {
        unlinkSync(to)
        syncPath(dirname(to))
      }
    }
    throw error
  }
}

type TrashLocator = (path: string) => TrashFolder

function move(locate: TrashLocator, receipt: string, path: string, fp: string, restore: boolean) {
  try {
    const folder = locate(path)
    const { trashed, info } = places(folder, path, receipt)
    if (!restore && info && !existsSync(info)) {
      const d = new Date(),
        local = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
      const original = folder.mount ? relative(folder.mount, resolve(path)) : resolve(path)
      writeFileSync(
        info,
        `[Trash Info]\nPath=${original.split('/').map(encodeURIComponent).join('/')}\nDeletionDate=${local}\n`,
        { flag: 'wx', mode: 0o600 },
      )
      try {
        flushFile(info)
        syncPath(dirname(info))
      } catch (error) {
        unlinkSync(info)
        throw error
      }
    }
    try {
      transfer(restore ? trashed : path, restore ? path : trashed, fp)
    } catch (e) {
      if (!restore && info && !existsSync(trashed) && existsSync(info)) unlinkSync(info)
      throw e
    }
    if (restore && info && existsSync(info)) {
      unlinkSync(info)
      syncPath(dirname(info))
    }
  } catch (e) {
    if (e instanceof SourceError) throw e
    throw unavailable()
  }
}

export function desktopTrashOperations(locate: TrashLocator = desktopTrash) {
  return {
    receipt: randomUUID,
    restoreTrash: (receipt: string, path: string, fp: string) => move(locate, receipt, path, fp, true),
    returnToTrash: (receipt: string, path: string, fp: string) => move(locate, receipt, path, fp, false),
  }
}

/** A move to or from the Trash that stopped between its two steps left the note under both names:
 *  the one in the Trash goes, so the note can be written again. */
export function finishTrashRestore(receipt: string, path: string, fp: string) {
  const note = lstatSync(path)
  if (note.nlink < 2) return
  const { trashed } = places(desktopTrash(path), path, receipt)
  if (existsSync(trashed) && lstatSync(trashed).ino === note.ino) restoreTrash(receipt, path, fp)
}

export function restoreTrash(receipt: string, path: string, fp: string) {
  move(desktopTrash, receipt, path, fp, true)
}
export function returnToTrash(receipt: string, path: string, fp: string) {
  move(desktopTrash, receipt, path, fp, false)
}
