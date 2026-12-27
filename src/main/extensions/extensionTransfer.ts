import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { addedAccess } from '../../shared/extensionDeclaration'
import type { ExtensionImportReview, InstalledExtension } from '../../shared/extensionData'
import { t } from '../../shared/i18n'
import type { AgentExtensions } from './agentExtensions'
import { archiveSuffix, decode, limits, pack, type ArchiveFile, type ArchiveJob } from './extensionArchive'
import { fingerprintFolder } from './extensionVersion'

export function exportFilename(name: string, id: string) {
  const base = name.replace(/[\\/:\p{Cc}]/gu, '-').trim().replace(/^\.+/, '')
  return ([...base].slice(0, 55).join('') || id) + '.' + archiveSuffix
}

function archiveError(code: string) {
  switch (code) {
    case 'limit': return new Error(t('extensions:transfer.limit'))
    case 'unsupported': return new Error(t('extensions:transfer.unsupported'))
    case 'portable': return new Error(t('extensions:transfer.portable'))
    default: return new Error(t('extensions:transfer.invalid'))
  }
}

async function archive(job: ArchiveJob, script?: string): Promise<Uint8Array | ArchiveFile[]> {
  if (!script) {
    try { return job.action === 'pack' ? pack(job.files) : decode(job.bytes) }
    catch (error) { throw archiveError((error as Error).message) }
  }
  return new Promise((resolve, reject) => {
    const thread = new Worker(script, { workerData: job, resourceLimits: { maxOldGenerationSizeMb: 768 } })
    thread.once('message', result => result.error ? reject(archiveError(result.error)) : resolve(result))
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

async function collect(folder: string, server: boolean) {
  const files: ArchiveFile[] = []
  let remaining = limits.expanded
  async function visit(relative: string) {
    for (const entry of await fs.readdir(path.join(folder, relative), { withFileTypes: true })) {
      const name = relative ? relative + '/' + entry.name : entry.name
      if (name === 'node_modules' && !server) continue
      if (entry.isDirectory()) {
        if (Buffer.byteLength(name) > limits.path || name.split('/').length >= 64) throw archiveError('limit')
        await visit(name)
      } else {
        if (!entry.isFile()) throw archiveError('portable')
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

  async function finish(owner: number, token: string, approve: boolean) {
    const item = pending.get(owner)
    if (!item || item.review.token !== token) throw new Error(t('extensions:transfer.stale'))
    forget(owner)
    if (!approve) return { kind: 'cancelled' } as const
    // Recreate only the bytes held in main. Neither the picked file nor a mutable preview folder is trusted.
    const source = await materialize(path.join(dir, 'imports'), item.files)
    const { id, version } = item.review
    try {
      await registry.importReviewed(source, id, item.previous, version)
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
    const files = await collect(folder, !!entry.declaration.server)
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
