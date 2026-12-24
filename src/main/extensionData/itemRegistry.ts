// =============================================================================
// The item registry of one workspace: `.cooperate/extensions/registry.json`
// (REQ-028.4, §7.1). It is the source for `data list`, Open…, search scope and
// links. A corrupt file is set aside and the registry is rebuilt by scanning.
// =============================================================================

import { EXTENSION_DATA_DIR, ITEM_ID_PATTERN, ITEM_REGISTRY_FILE, type ItemRegistry, type ItemRegistryEntry } from '../../shared/extensionData'
import type { ItemFs } from './itemFs'

function isEntry(value: unknown): value is ItemRegistryEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<ItemRegistryEntry>
  return typeof entry.extension === 'string' && typeof entry.kind === 'string' && isStoredPath(entry.path)
    && (entry.savedIn === 'workspace' || entry.savedIn === 'folder') && (entry.archivedAt === null || typeof entry.archivedAt === 'string') && typeof entry.updatedAt === 'string'
}

/** A path as the registry keeps one: workspace-relative with `/`, no `.` or `..` part, nothing absolute. */
export function isStoredPath(value: unknown): value is string {
  if (typeof value !== 'string' || value === '' || value.includes('\\') || value.includes('\0') || /^[A-Za-z]:/.test(value)) return false
  return value.split('/').every(part => part !== '' && part !== '.' && part !== '..')
}

/** The folder paths still legible in a registry file that can't be trusted, so items kept
 *  in ordinary workspace folders are looked for where they were (REQ-028 failure mode). */
export function recoverStoredPaths(text: string): string[] {
  const paths = new Set<string>()
  for (const match of text.matchAll(/"path"\s*:\s*("(?:[^"\\]|\\.)*")/g)) {
    try { const path: unknown = JSON.parse(match[1]!); if (isStoredPath(path)) paths.add(path) } catch { /* not a string after all */ }
  }
  return [...paths]
}

/** The registry in a file's text, or null when the file can't be trusted. */
export function parseRegistry(text: string): ItemRegistry | null {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return null }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const registry: ItemRegistry = {}
  for (const [id, entry] of Object.entries(parsed)) {
    if (!ITEM_ID_PATTERN.test(id) || !isEntry(entry)) return null
    registry[id] = entry
  }
  return registry
}

export class ItemRegistryFile {
  private entries: ItemRegistry = {}
  private saving: Promise<void> = Promise.resolve()
  /** Folders a set-aside registry named: where to look for items when rebuilding. */
  recoveredPaths: string[] = []
  readonly dataDir: string
  readonly file: string

  constructor(private readonly fs: ItemFs, private readonly workspacePath: string, private readonly logger: Pick<Console, 'warn' | 'error'> = console) {
    this.dataDir = fs.join(workspacePath, ...EXTENSION_DATA_DIR.split('/'))
    this.file = fs.join(this.dataDir, ITEM_REGISTRY_FILE)
  }

  /** Read the file. `rebuilt` says it was missing or set aside, so the caller scans for items. */
  async load(stamp: string): Promise<{ rebuilt: boolean }> {
    const text = await this.fs.readText(this.file)
    if (text === null) { this.entries = {}; return { rebuilt: true } }
    const parsed = parseRegistry(text)
    if (parsed) { this.entries = parsed; return { rebuilt: false } }
    const aside = `${this.file}.corrupt-${stamp.replace(/[^0-9A-Za-z]/g, '')}`
    this.logger.warn(`[extension data] ${this.file} could not be read; kept as ${this.fs.basename(aside)} and rebuilt from the item folders`)
    try { await this.fs.rename(this.file, aside) } catch (error) { this.logger.error('[extension data] could not set the corrupt registry aside', error) }
    this.recoveredPaths = recoverStoredPaths(text)
    this.entries = {}
    return { rebuilt: true }
  }

  get(id: string): ItemRegistryEntry | undefined { return this.entries[id] }
  has(id: string): boolean { return id in this.entries }
  ids(): string[] { return Object.keys(this.entries) }
  all(): Array<[string, ItemRegistryEntry]> { return Object.entries(this.entries) }

  set(id: string, entry: ItemRegistryEntry): void { this.entries[id] = entry }
  update(id: string, patch: Partial<ItemRegistryEntry>): void {
    const entry = this.entries[id]
    if (!entry) return
    const next = { ...entry, ...patch }
    for (const key of ['missing', 'upgradeFailed'] as const) if (next[key] === undefined || next[key] === false) delete next[key]
    this.entries[id] = next
  }
  delete(id: string): void { delete this.entries[id] }

  /** Write the file. Saves follow each other, so the newest state lands last. */
  save(): Promise<void> {
    const next = this.saving.then(() => this.fs.writeText(this.file, `${JSON.stringify(this.entries, null, 2)}\n`))
    this.saving = next.catch(() => undefined)
    return next
  }

  /** The absolute folder of an entry. */
  folderOf(entry: Pick<ItemRegistryEntry, 'path'>): string { return this.fs.join(this.workspacePath, ...entry.path.split('/')) }
  /** A folder as the registry keeps it: workspace-relative, with `/`. */
  storedPath(folder: string): string { return this.fs.relative(this.workspacePath, folder).split(/[\\/]/).join('/') }
}
