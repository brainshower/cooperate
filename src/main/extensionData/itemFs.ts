// =============================================================================
// Every file operation on extension items goes through ItemFs, so a remote
// host can be plugged in later. `localItemFs` is the local disk.
// =============================================================================

import fsp from 'fs/promises'
import path from 'path'
import { watch as watchFiles } from 'chokidar'

export interface ItemFs {
  join(...parts: string[]): string
  dirname(p: string): string
  basename(p: string): string
  relative(from: string, to: string): string
  /** Null when missing. */
  readText(p: string): Promise<string | null>
  readBinary(p: string): Promise<Buffer | null>
  /** Creates parents; atomic (temp + rename) locally. */
  writeText(p: string, content: string): Promise<void>
  writeBinary(p: string, data: Buffer): Promise<void>
  appendText(p: string, content: string): Promise<void>
  /** Empty when missing. */
  list(p: string): Promise<Array<{ name: string; isDirectory: boolean; isSymlink?: boolean }>>
  kind(p: string): Promise<'file' | 'dir' | null>
  mkdir(p: string): Promise<void>
  /** Recursive; a missing path is fine. */
  remove(p: string): Promise<void>
  /** Falls back to copy + delete across volumes, all-or-nothing. */
  rename(from: string, to: string): Promise<void>
  copyDir(from: string, to: string): Promise<void>
  /** Debounced change notices for anything under `dir`; returns an unsubscribe. */
  watch(dir: string, onChange: (paths: string[]) => void): () => void
  /** Debounced notices of what was created, changed or removed anywhere in a workspace's ordinary
   *  folders, from a watcher the host runs for the workspace anyway. Optional: the local disk has
   *  none to share, and the workspace is walked instead. */
  watchArrivals?(dir: string, onChange: (changes: Array<{ path: string; type: 'create' | 'update' | 'delete' }>) => void): () => void
  /** A file's size in bytes, null when missing. Optional: without it the file is read. */
  size?(p: string): Promise<number | null>
  /** Whether the path itself is a symbolic link (not what it points at). Optional: a host that can't tell answers nothing. */
  isSymlink?(p: string): Promise<boolean>
}

export interface LocalItemFsOptions {
  /** How long change notices are gathered before they are delivered. */
  debounceMs?: number
  /** The rename primitive, replaceable so a move across volumes can be tested. */
  renamePath?: (from: string, to: string) => Promise<void>
}

const isMissing = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

let temporarySequence = 0
const temporaryName = (target: string, word: string): string => {
  temporarySequence = (temporarySequence + 1) & 0x7fffffff
  return `${target}.${word}-${process.pid}-${temporarySequence}`
}

/** Folders a watcher never reports: copies kept before upgrades and work in progress. */
const NOT_WATCHED = /(^|[\\/])(\.backups|\.upgrade-[^\\/]*|\.staged-[^\\/]*|node_modules|\.git)([\\/]|$)|\.(tmp|moving)-\d+-\d+$/

export function localItemFs(options: LocalItemFsOptions = {}): ItemFs {
  const renamePath = options.renamePath ?? ((from: string, to: string) => fsp.rename(from, to))
  const debounceMs = options.debounceMs ?? 60

  const writeAtomic = async (target: string, data: string | Buffer): Promise<void> => {
    await fsp.mkdir(path.dirname(target), { recursive: true })
    const temporary = temporaryName(target, 'tmp')
    try {
      await fsp.writeFile(temporary, data)
      await fsp.rename(temporary, target)
    } catch (error) {
      await fsp.rm(temporary, { force: true }).catch(() => undefined)
      throw error
    }
  }

  return {
    join: (...parts) => path.join(...parts),
    dirname: p => path.dirname(p),
    basename: p => path.basename(p),
    relative: (from, to) => path.relative(from, to),
    async readText(p) {
      try { return await fsp.readFile(p, 'utf8') } catch (error) { if (isMissing(error)) return null; throw error }
    },
    async readBinary(p) {
      try { return await fsp.readFile(p) } catch (error) { if (isMissing(error)) return null; throw error }
    },
    writeText: (p, content) => writeAtomic(p, content),
    writeBinary: (p, data) => writeAtomic(p, data),
    async appendText(p, content) {
      await fsp.mkdir(path.dirname(p), { recursive: true })
      await fsp.appendFile(p, content, 'utf8')
    },
    async list(p) {
      try {
        const entries = await fsp.readdir(p, { withFileTypes: true })
        return entries.map(entry => ({ name: entry.name, isDirectory: entry.isDirectory(), ...(entry.isSymbolicLink() ? { isSymlink: true } : {}) })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      } catch (error) { if (isMissing(error)) return []; throw error }
    },
    async kind(p) {
      try {
        const stats = await fsp.stat(p)
        return stats.isDirectory() ? 'dir' : stats.isFile() ? 'file' : null
      } catch { return null }
    },
    async mkdir(p) { await fsp.mkdir(p, { recursive: true }) },
    async remove(p) { await fsp.rm(p, { recursive: true, force: true }) },
    async rename(from, to) {
      await fsp.mkdir(path.dirname(to), { recursive: true })
      try { await renamePath(from, to); return } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
      }
      // Another volume: copy beside the destination, swap the copy in, and only
      // then delete the original. A failure leaves the original where it was.
      const staging = temporaryName(to, 'moving')
      try {
        await fsp.cp(from, staging, { recursive: true, errorOnExist: true })
        await fsp.rename(staging, to)
      } catch (error) {
        await fsp.rm(staging, { recursive: true, force: true }).catch(() => undefined)
        throw error
      }
      await fsp.rm(from, { recursive: true, force: true })
    },
    async copyDir(from, to) {
      await fsp.mkdir(path.dirname(to), { recursive: true })
      await fsp.cp(from, to, { recursive: true })
    },
    async size(p) {
      try { return (await fsp.stat(p)).size } catch { return null }
    },
    async isSymlink(p) {
      try { return (await fsp.lstat(p)).isSymbolicLink() } catch { return false }
    },
    watch(dir, onChange) {
      const pending = new Set<string>()
      let timer: NodeJS.Timeout | null = null
      let closed = false
      const watcher = watchFiles(dir, { ignoreInitial: true, ignored: candidate => NOT_WATCHED.test(candidate) })
      watcher.on('all', (_event, changed) => {
        if (closed) return
        pending.add(changed)
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          timer = null
          const paths = [...pending]
          pending.clear()
          if (!closed) onChange(paths)
        }, debounceMs)
      })
      watcher.on('error', () => undefined)
      return () => {
        closed = true
        if (timer) clearTimeout(timer)
        void watcher.close()
      }
    },
  }
}
