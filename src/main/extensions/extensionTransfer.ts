import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { addedAccess, MANIFEST_FILE } from '../../shared/extensionDeclaration'
import type { ExtensionImportReview, InstalledExtension } from '../../shared/extensionData'
import { t } from '../../shared/i18n'
import type { AgentExtensions } from './agentExtensions'
import { ArchiveFailure, archiveSuffix, decode, limits, pack, type ArchiveFile, type ArchiveJob } from './extensionArchive'
import { fingerprintFolder } from './extensionVersion'

export function exportFilename(name: string, id: string) {
  const base = name.replace(/[\\/:\p{Cc}]/gu, '-').trim().replace(/^\.+/, '')
  return ([...base].slice(0, 55).join('') || id) + '.' + archiveSuffix
}

function archiveError(code: string, file = '') {
  switch (code) {
    case 'limit': return new Error(t('extensions:transfer.limit'))
    case 'unsupported': return new Error(t('extensions:transfer.unsupported'))
    case 'portable': return new Error(t('extensions:transfer.portable', { file }))
    default: return new Error(t('extensions:transfer.invalid'))
  }
}

async function archive(job: ArchiveJob, script?: string): Promise<Uint8Array | ArchiveFile[]> {
  if (!script) {
    try { return job.action === 'pack' ? pack(job.files) : decode(job.bytes) }
    catch (error) { throw archiveError((error as Error).message, error instanceof ArchiveFailure ? error.file : '') }
  }
  return new Promise((resolve, reject) => {
    const thread = new Worker(script, { workerData: job, resourceLimits: { maxOldGenerationSizeMb: 768 } })
    thread.once('message', result => result.error ? reject(archiveError(result.error, result.file)) : resolve(result))
    thread.once('error', () => reject(archiveError('invalid')))
    thread.once('exit', () => reject(archiveError('invalid')))
  })
}

async function readBounded(file: string, max: number) {
  const handle = await fs.open(file, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > max) throw archiveError('limit')
    const data = Buffer.alloc(stat.size)
    const { bytesRead } = await handle.read(data)
    if (bytesRead !== stat.size) throw archiveError('invalid')
    return data
  } finally { await handle.close() }
}

async function collect(folder: string, server?: { command: string }) {
  // npm links each package's commands in .bin. A server started with plain `node <file>` doesn't
  // need them; one started through npx, a package script or .bin might, so its links stop the export.
  const skipCommandLinks = !!server && /^\s*node\s/.test(server.command) && !server.command.includes('.bin')
  const files: ArchiveFile[] = []
  let remaining = limits.expanded
  async function visit(relative: string) {
    for (const entry of await fs.readdir(path.join(folder, relative), { withFileTypes: true })) {
      const name = relative ? relative + '/' + entry.name : entry.name
      if (name === 'node_modules' && !server) continue
      if (skipCommandLinks && entry.name === '.bin' && path.basename(relative) === 'node_modules') continue
      if (entry.isDirectory()) {
        if (Buffer.byteLength(name) > limits.path || name.split('/').length >= 64) throw archiveError('limit')
        await visit(name)
      } else {
        if (!entry.isFile()) throw archiveError('portable', name)
        if (files.length >= limits.count) throw archiveError('limit')
        const bytes = await readBounded(path.join(folder, name), remaining)
        remaining -= bytes.length
        files.push([name, bytes])
      }
    }
  }
  await visit('')
  return files
}

async function materialize(parent: string, files: ArchiveFile[]) {
  await fs.mkdir(parent, { recursive: true })
  const folder = await fs.mkdtemp(path.join(parent, 'extension-'))
  try {
    for (const [name, bytes] of files) {
      const dest = path.join(folder, name)
      await fs.mkdir(path.dirname(dest), { recursive: true })
      await fs.writeFile(dest, bytes, { flag: 'wx', mode: 0o600 })
    }
    return folder
  } catch (error) {
    await fs.rm(folder, { recursive: true, force: true })
    throw error
  }
}

interface Pending {
  review: ExtensionImportReview
  previous?: InstalledExtension
  files: ArchiveFile[]
  expires: ReturnType<typeof setTimeout>
}

export function createExtensionTransfer(registry: AgentExtensions, dir: string, workerScript?: string) {
  const pending = new Map<number, Pending>()
  const staging = path.join(dir, 'transfer-staging')
  const imports = path.join(dir, 'imports')
  let cleanup: Promise<void> | undefined

  function forget(owner: number) {
    clearTimeout(pending.get(owner)?.expires)
    pending.delete(owner)
  }

  async function inspect(owner: number, file: string): Promise<ExtensionImportReview | { kind: 'unchanged' }> {
    forget(owner)
    const bytes = await readBounded(file, limits.compressed)
    const files = await archive({ action: 'unpack', bytes }, workerScript) as ArchiveFile[]
    await (cleanup ??= fs.rm(staging, { recursive: true, force: true }))
    const folder = await materialize(staging, files)
    try {
      const check = await registry.checkFolder(folder, true)
      if ('ok' in check) throw new Error(check.message)
      const { declaration, manifestVersion } = check
      const { id, name } = declaration
      if (!Number.isSafeInteger(manifestVersion) || Number(manifestVersion) < 1 ||
        (!declaration.server && files.some(([key]) => key.startsWith('node_modules/')))) throw archiveError('invalid')
      const previous = registry.entry(id)
      const current = registry.installed(id)
      if (current && current.state !== 'ready') throw new Error(t('extensions:transfer.stale'))
      const decision = await registry.decide(check, folder)
      if (decision.kind === 'unchanged') return { kind: 'unchanged' }
      if (decision.kind === 'older') throw new Error(t('extensions:installation.versionOrder', {
        installed: String(decision.installed), extension: name, candidate: String(decision.version),
      }))
      const access = registry.accessOf(declaration)
      const review: ExtensionImportReview = {
        kind: 'review', token: randomUUID(), id, name, sourceVersion: Number(manifestVersion),
        installedVersion: current?.version, version: decision.version, access,
        added: current ? addedAccess(registry.accessOf(current.declaration), access) : [],
      }
      forget(owner)
      pending.set(owner, { review, previous, files, expires: setTimeout(() => forget(owner), 600_000).unref() })
      return review
    } finally { await fs.rm(folder, { recursive: true, force: true }) }
  }

  /** True when an entry's source folder is one of our imports and nobody worked in it since:
   *  an agent may have edited it without installing the result yet. */
  async function isUntouchedImport(entry: InstalledExtension) {
    if (path.dirname(entry.source) !== imports || await fingerprintFolder(entry.source) !== entry.fingerprint) return false
    const installedAt = Date.parse(entry.replacedAt ?? entry.installedAt)
    // The fingerprint leaves out dot-folders and node_modules. Installing writes the manifest's version.
    for (const name of await fs.readdir(entry.source, { recursive: true })) {
      if (name !== MANIFEST_FILE && Math.floor((await fs.lstat(path.join(entry.source, name))).ctimeMs) > installedAt) return false
    }
    return true
  }

  async function finish(owner: number, token: string, approve: boolean) {
    const item = pending.get(owner)
    if (!item || item.review.token !== token) throw new Error(t('extensions:transfer.stale'))
    forget(owner)
    if (!approve) return { kind: 'cancelled' } as const
    // Recreate only the bytes held in main. Neither the picked file nor a mutable preview folder is trusted.
    const source = await materialize(imports, item.files)
    const { id, version } = item.review
    try {
      await registry.importReviewed(source, id, item.previous, version)
      // The import is in place: failing to clear the one before it only leaves a folder behind.
      try { if (item.previous && await isUntouchedImport(item.previous)) await fs.rm(item.previous.source, { recursive: true, force: true }) } catch { /* kept */ }
      return { kind: 'installed', id } as const
    } finally {
      if (registry.entry(id)?.source !== source) await fs.rm(source, { recursive: true, force: true })
    }
  }

  async function exportTo(id: string, destination: string) {
    const entry = registry.installed(id)
    if (!entry || entry.state !== 'ready') throw new Error(t('extensions:transfer.missing'))
    if (entry.origin !== 'agent') throw new Error(t('extensions:transfer.legacy'))
    const folder = await registry.ensureCode(entry)
    const parent = await fs.realpath(path.dirname(destination))
    const managed = await fs.realpath(dir)
    if (parent === managed || parent.startsWith(managed + path.sep)) throw new Error(t('extensions:transfer.save'))
    const files = await collect(folder, entry.declaration.server)
    const bytes = await archive({ action: 'pack', files }, workerScript) as Uint8Array
    const temporary = path.join(parent, '.' + randomUUID())
    try {
      await fs.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 })
      if (await fingerprintFolder(folder) !== entry.fingerprint || registry.installed(id) !== entry) {
        throw new Error(t('extensions:transfer.stale'))
      }
      await fs.rename(temporary, path.join(parent, path.basename(destination)))
    } finally { await fs.rm(temporary, { force: true }) }
  }

  return { inspect, finish, exportTo, forget }
}
