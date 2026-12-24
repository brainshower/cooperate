// =============================================================================
// Extension versions (Extensions Requirements REQ-010). A version is a whole
// number naming one state of an extension's code. CoOperate sets it from a
// fingerprint of the source folder; it never goes down.
// =============================================================================

import { createHash } from 'crypto'
import { constants } from 'fs'
import fs from 'fs/promises'
import path from 'path'
import { MANIFEST_FILE } from '../../shared/extensionDeclaration'
import type { InstalledExtension } from '../../shared/extensionData'

/** Folders whose contents are not the extension's code. */
function skipped(name: string, isDirectory: boolean): boolean {
  return isDirectory ? name === 'node_modules' || name.startsWith('.') : name === '.DS_Store'
}

/** Every file that is the extension's code, as paths relative to `root`, in a fixed order. */
export async function codeFiles(root: string, relative = ''): Promise<string[]> {
  const entries = await fs.readdir(path.join(root, relative), { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (skipped(entry.name, entry.isDirectory())) continue
    const child = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.isDirectory()) files.push(...await codeFiles(root, child))
    else if (entry.isFile()) files.push(child)
  }
  return files
}

/** A value with every object's keys in one order, so two spellings of the same JSON read the same. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (!value || typeof value !== 'object') return value
  const from = value as Record<string, unknown>
  return Object.fromEntries(Object.keys(from).sort().map(key => [key, sorted(from[key])]))
}

/** The manifest without the version CoOperate writes into it, in a form that
 *  doesn't depend on the order of its keys or on how the file is laid out:
 *  writing the version back moves keys, and that is not a change to the code. */
function manifestForFingerprint(raw: Buffer): Buffer {
  try {
    const parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return raw
    const { version: _version, ...rest } = parsed
    return Buffer.from(JSON.stringify(sorted(rest)))
  } catch { return raw }
}

/** A hash over every file in the folder except `node_modules/`, dot-folders
 *  and the manifest's `version` field (REQ-010.2). Throws when a file can't be read. */
export async function fingerprintFolder(folder: string): Promise<string> {
  const hash = createHash('sha256')
  for (const file of await codeFiles(folder)) {
    const bytes = await fs.readFile(path.join(folder, file))
    const content = file === MANIFEST_FILE ? manifestForFingerprint(bytes) : bytes
    hash.update(`${file}\0${content.length}\0`)
    hash.update(content)
  }
  return hash.digest('hex')
}

export type VersionDecision =
  | { kind: 'unchanged'; version: number }
  | { kind: 'older'; version: number; installed: number }
  | { kind: 'install'; version: number }

/** Which number the code in a folder gets (REQ-010.1, .3 – .7).
 *  `entry` is what CoOperate keeps for the id, also after a Remove. */
export function decideVersion(entry: Pick<InstalledExtension, 'version' | 'fingerprint' | 'removedAt' | 'history' | 'source'> | undefined,
  fingerprint: string, folder: { source: string; manifestVersion: unknown }): VersionDecision {
  if (!entry) return { kind: 'install', version: 1 }
  if (entry.fingerprint === fingerprint) {
    // Removed, and the same code comes back: it keeps its number.
    return entry.removedAt ? { kind: 'install', version: entry.version } : { kind: 'unchanged', version: entry.version }
  }
  // Another folder holding code CoOperate numbered lower than what is installed
  // is an older copy; it is never installed over the newer one. Going back in
  // the installed source folder itself is a new version. After a Remove nothing
  // is installed, so there is nothing to be older than.
  return olderCopy(entry, fingerprint, folder) ?? { kind: 'install', version: entry.version + 1 }
}

/** The refusal for a folder that is an older copy: another folder than the installed one, holding
 *  code CoOperate numbered lower than what is installed, under the number its manifest carries.
 *  Two versions can have the same code (a change only to a server-backed extension's dependencies
 *  is a version), so the number is matched along with the fingerprint. */
export function olderCopy(entry: Pick<InstalledExtension, 'version' | 'removedAt' | 'history' | 'source'>, fingerprint: string,
  folder: { source: string; manifestVersion: unknown }): Extract<VersionDecision, { kind: 'older' }> | null {
  if (entry.removedAt || path.resolve(folder.source) === path.resolve(entry.source)) return null
  const numbered = entry.history.find(past => past.fingerprint === fingerprint && past.version === folder.manifestVersion)
  return numbered && numbered.version < entry.version ? { kind: 'older', version: numbered.version, installed: entry.version } : null
}

/** Record the number in the source folder's manifest (REQ-010.1), leaving the
 *  rest of the file as written. */
export async function writeManifestVersion(folder: string, version: number): Promise<void> {
  const file = path.join(folder, MANIFEST_FILE)
  const text = await fs.readFile(file, 'utf8')
  const parsed = JSON.parse(text) as Record<string, unknown>
  if (parsed.version === version) return
  const indent = /^(\s+)"/m.exec(text)?.[1]?.replace(/\n/g, '') ?? '  '
  const { version: _old, id, name, ...rest } = parsed
  await fs.writeFile(file, `${JSON.stringify({ id, name, version, ...rest }, null, indent)}\n`)
}

/** Copy the extension's code (the files the fingerprint covers) from `source` into the new folder `destination`. */
export async function copyCode(source: string, destination: string): Promise<void> {
  await fs.mkdir(destination, { recursive: true })
  for (const file of await codeFiles(source)) {
    const target = path.join(destination, file)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.copyFile(path.join(source, file), target)
  }
}

/** What a `node_modules` folder holds, as far as a version is concerned: the `name@version` of
 *  every package at its top (and under a scope), in a fixed order. Empty when there is no such
 *  folder. This is not the fingerprint (REQ-010.2 leaves `node_modules` out of that): it only
 *  tells the dependencies an installed version was copied with from the ones in a folder now.
 *  A link that leads nowhere is no package: it is not named, in the source folder (where
 *  `copyDependencies` leaves it out of the copy) or in a copy, so the two read the same. */
export async function dependenciesFingerprint(nodeModules: string): Promise<string> {
  const packages: string[] = []
  const look = async (folder: string, scope: string): Promise<void> => {
    let names: string[]
    try { names = await fs.readdir(folder) } catch { return }
    for (const name of names.sort()) {
      if (name.startsWith('.')) continue
      try { await fs.stat(path.join(folder, name)) } catch { continue }
      if (!scope && name.startsWith('@')) { await look(path.join(folder, name), `${name}/`); continue }
      let version = '?'
      try {
        const parsed = JSON.parse(await fs.readFile(path.join(folder, name, 'package.json'), 'utf8')) as { version?: unknown }
        if (typeof parsed?.version === 'string') version = parsed.version
      } catch { /* a package with no readable package.json is still named */ }
      packages.push(`${scope}${name}@${version}`)
    }
  }
  await look(nodeModules, '')
  return packages.join('\n')
}

/** Copy a server-backed extension's `node_modules` beside its installed code, so the installed
 *  version runs the dependencies it was installed with, whatever is written to the source folder
 *  afterwards (REQ-007.6, INV-12). Files are cloned where the disk can (no bytes copied until one
 *  side changes) and copied where it can't; never hard-linked, which an edit in place would follow.
 *  A link that stays inside the folder is kept as a relative link, so it leads to the copy's own
 *  files wherever the copy is; one written as a full path is rewritten that way. A link that
 *  leaves the folder (a package installed from a local folder) is replaced by a copy of what it
 *  points at, so nothing in the copy is live. A link that leads nowhere is left out. */
export async function copyDependencies(source: string, destination: string): Promise<void> {
  await fs.cp(source, destination, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
  const inside = (target: string): boolean => { const relative = path.relative(source, target); return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative) }
  const settle = async (relative: string): Promise<void> => {
    for (const entry of await fs.readdir(path.join(destination, relative), { withFileTypes: true })) {
      const child = path.join(relative, entry.name)
      if (entry.isDirectory()) { await settle(child); continue }
      if (!entry.isSymbolicLink()) continue
      const copy = path.join(destination, child)
      const written = await fs.readlink(copy)
      // Where the link led from its own place in the source folder.
      const target = path.resolve(path.dirname(path.join(source, child)), written)
      if (inside(target)) {
        if (!path.isAbsolute(written)) continue
        // A full path into the source folder would lead the copy back there: the same place in the copy instead.
        await fs.rm(copy, { force: true })
        await fs.symlink(path.relative(path.dirname(path.join(source, child)), target), copy)
        continue
      }
      await fs.rm(copy, { force: true })
      // What the link points at is gone: there is nothing to run, so nothing is kept.
      try { await fs.stat(target) } catch { continue }
      await fs.cp(target, copy, { recursive: true, dereference: true, mode: constants.COPYFILE_FICLONE,
        // A local package's repository is not part of what runs.
        filter: from => path.basename(from) !== '.git' })
    }
  }
  await settle('')
}
