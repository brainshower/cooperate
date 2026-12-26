import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { storeReference, resolveReference } from '../../shared/workspaceReference'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { observeSourcePath } from './folderObservation'
import { quarantineCorruptFile } from '../quarantineCorruptFile'
import { sync as atomicWrite } from 'write-file-atomic'
import { createBookmark, flushFile, syncPath } from './fileMetadata'
import { readOnce, SourceError } from './fileSafety'

export interface SourceOwner {
  extensionId: string
  itemId: string
  access?: 'read' | 'read-write'
  testedVersion?: number
  sourceId: string
}

export interface RegisteredSource {
  id: string
  path: string
  fileId: { device: string; inode: string }
  bookmark?: string
  fingerprint: string
  lastWriter: 'outside' | 'app'
  owners: SourceOwner[]
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validEntry(entry: unknown): entry is RegisteredSource {
  if (!isObject(entry) || !isObject(entry.fileId)) return false
  return typeof entry.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(entry.id)
    && typeof entry.path === 'string' && isAbsolute(entry.path)
    && typeof entry.fileId.device === 'string' && typeof entry.fileId.inode === 'string'
    && (entry.bookmark === undefined || typeof entry.bookmark === 'string')
    && typeof entry.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(entry.fingerprint)
    && (entry.lastWriter === 'outside' || entry.lastWriter === 'app')
    && Array.isArray(entry.owners) && entry.owners.every(owner => isObject(owner)
      && typeof owner.extensionId === 'string' && typeof owner.itemId === 'string' && typeof owner.sourceId === 'string')
}

function sameOwner(a: SourceOwner, b: SourceOwner) {
  return a.extensionId === b.extensionId && a.itemId === b.itemId && a.sourceId === b.sourceId
}

// What each registry file holds, read once per process and shared by every SourceRegistry on it
// (two windows of one workspace, a screenshot's own copy). Before each use the file's signature is
// compared with the one it had when read or written: a write by another CoOperate, which always
// replaces the file (a new inode), or an edit by hand, which changes its times, is read again.
const loaded = new Map<string, { signature: string; entries: RegisteredSource[]; text: string }>()

function signature(file: string): string | undefined {
  try {
    const info = statSync(file, { bigint: true })
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw err
  }
}


export class SourceRegistry {
  private readonly file: string

  constructor(private readonly workspaceRoot: string) {
    this.file = join(workspaceRoot, PROJECT_DIR, 'sources', 'registry.json')
  }

  /** Each call gets its own copy, so changing it changes nothing until it is saved. */
  list(): RegisteredSource[] {
    const entries = structuredClone(this.current())
    return entries.filter(entry => {
      if (storeReference(this.workspaceRoot, entry.path) === entry.path) return true
      // The registry can be unchanged while a directory has been replaced.
      try {
        const actual = realpathSync(entry.path)
        if (storeReference(realpathSync(this.workspaceRoot), actual) === actual) return false
        const info = statSync(actual, { bigint: true })
        entry.fileId = { device: String(info.dev), inode: String(info.ino) }
        delete entry.bookmark
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
        // A missing leaf can still have a live parent pointing outside.
        const base = realpathSync(this.workspaceRoot)
        let parent = dirname(entry.path)
        while (parent !== this.workspaceRoot) {
          try {
            const actual = realpathSync(parent)
            if (storeReference(base, actual) === actual) return false
            break
          } catch (ancestorError) {
            if ((ancestorError as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(parent) === parent) return false
            parent = dirname(parent)
          }
        }
        entry.fileId = { device: '', inode: '' }
      }
      return true
    })
  }

  private current(): RegisteredSource[] {
    const now = signature(this.file)
    if (now === undefined) { loaded.delete(this.file); return [] }
    const kept = loaded.get(this.file)
    if (kept?.signature === now) return kept.entries
    let raw: string
    try { raw = readFileSync(this.file, 'utf8') } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') { loaded.delete(this.file); return [] }
      throw err
    }
    let parsed: unknown
    try { parsed = JSON.parse(raw) } catch (err) {
      if (!(err instanceof SyntaxError)) throw err
    }
    // An entry that isn't valid, or repeats an earlier entry's id, is set aside on its own: the
    // file is copied aside first, so nothing is lost, and the other entries are kept.
    const ids = new Set<string>()
    const entries = Array.isArray(parsed) ? parsed.filter((entry): entry is RegisteredSource => {
      if (isObject(entry) && typeof entry.relativePath === 'string') {
        if (isAbsolute(entry.relativePath) || /^[a-z]:|^\\/i.test(entry.relativePath)) return false
        entry.path = resolveReference(this.workspaceRoot, entry.relativePath)
        if (typeof entry.path !== 'string') return false
        entry.fileId = { device: '', inode: '' }
        delete entry.relativePath
        delete entry.bookmark
      }
      if (!validEntry(entry) || ids.has(entry.id)) return false
      ids.add(entry.id)
      return true
    }) : []
    if (!Array.isArray(parsed) || entries.length !== parsed.length) {
      quarantineCorruptFile(this.file)
      this.save(entries)
      return entries
    }
    loaded.set(this.file, { signature: now, entries, text: raw })
    return entries
  }

  private save(entries: RegisteredSource[]) {
    const text = JSON.stringify(entries.map(entry => {
      const relativePath = storeReference(this.workspaceRoot, entry.path)
      return relativePath === entry.path ? { ...entry, bookmark: undefined }
        : { ...entry, path: undefined, fileId: undefined, bookmark: undefined, relativePath }
    }), null, 2) + '\n'
    const kept = loaded.get(this.file)
    if (kept && kept.text === text && kept.signature === signature(this.file)) return
    const dir = dirname(this.file)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    atomicWrite(this.file, text, { mode: 0o600, fsync: true })
    flushFile(this.file)
    syncPath(dir)
    const written = signature(this.file)
    if (written) loaded.set(this.file, { signature: written, entries: structuredClone(entries), text })
    else loaded.delete(this.file)
  }

  // Called after the user has approved this path and its contract. Reconnecting
  // one item transfers its reference without disturbing other items on the old file.
  connect(path: string, owner: SourceOwner): RegisteredSource {
    const observed = observeSourcePath(path)
    const entries = structuredClone(this.current())
    let entry = entries.find(row => row.path === observed.path)
      ?? entries.find(row => row.fileId.device === observed.fileId.device && row.fileId.inode === observed.fileId.inode)
    if (!entry) {
      entry = { id: randomUUID(), path: observed.path, fileId: observed.fileId, fingerprint: observed.fp, lastWriter: 'outside', owners: [] }
      entries.push(entry)
    }
    for (const row of entries) row.owners = row.owners.filter(previous => !sameOwner(owner, previous))
    entry.bookmark = createBookmark(observed.path)
    entry.path = observed.path
    entry.fileId = observed.fileId
    if (entry.fingerprint !== observed.fp) entry.lastWriter = 'outside'
    entry.fingerprint = observed.fp
    entry.owners.push({ ...owner })
    this.save(entries.filter(row => row.owners.length > 0))
    return entry
  }

  observe(id: string, observed: Pick<ReturnType<typeof readOnce>, 'path' | 'fp' | 'fileId'>, ownWrite = false) {
    const entries = structuredClone(this.current())
    const entry = entries.find(row => row.id === id && row.path === observed.path)
    if (!entry) throw new SourceError('source-missing', { key: 'sources:registry.locate' })
    if (ownWrite) entry.lastWriter = 'app'
    else if (entry.fingerprint !== observed.fp) entry.lastWriter = 'outside'
    entry.fingerprint = observed.fp
    if (!entry.bookmark || entry.fileId.inode !== observed.fileId.inode || entry.fileId.device !== observed.fileId.device) {
      entry.bookmark = createBookmark(observed.path)
    }
    entry.fileId = observed.fileId
    this.save(entries)
    return entry
  }

  markExamples(itemId: string, version: number | undefined, bindings?: Record<string, { entryId: string }>) {
    const entries = structuredClone(this.current())
    for (const entry of entries) for (const owner of entry.owners) {
      if (owner.itemId !== itemId) continue
      if (bindings && bindings[owner.sourceId]?.entryId !== entry.id) continue
      owner.testedVersion = version
    }
    this.save(entries)
  }

  restoreOwner(owner: SourceOwner, previous?: RegisteredSource) {
    const entries = structuredClone(this.current())
    for (const row of entries) row.owners = row.owners.filter(o => !sameOwner(owner, o))
    const original = previous?.owners.find(o => sameOwner(owner, o))
    if (previous && original) {
      const entry = entries.find(row => row.id === previous.id)
      if (entry) entry.owners.push(original)
      else entries.push({ ...previous, owners: [original] })
    }
    this.save(entries.filter(row => row.owners.length > 0))
  }

  disconnect(owner: SourceOwner): void {
    const entries = structuredClone(this.current())
    for (const row of entries) row.owners = row.owners.filter(previous => !sameOwner(owner, previous))
    this.save(entries.filter(row => row.owners.length > 0))
  }

  /** Every source of one item, in one write. */
  disconnectItem(itemId: string): void {
    const entries = structuredClone(this.current())
    for (const row of entries) row.owners = row.owners.filter(previous => previous.itemId !== itemId)
    this.save(entries.filter(row => row.owners.length > 0))
  }
}
