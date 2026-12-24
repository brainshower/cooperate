// =============================================================================
// The folder of an extension's item, read as search items.
//
// An item folder holds item.yaml (the item's id, extension, kind and name) and
// one markdown file per record in records/. The item itself is one entry,
// found by its name. Each record becomes one entry: its text is one section
// and each field value another, so search can say what matched. Numbers are
// left out (a note's x and y are not what anyone searches for); so are
// frontmatter keys, ids, dates CoOperate sets and links to other records.
//
// Nothing else in the folder is read: not the rest of item.yaml, README.md,
// .history/, .backups/ or the attached files in files/. A record whose
// frontmatter does not parse is still a record: its text is searched.
// =============================================================================

import fs from 'node:fs/promises'
import path from 'node:path'
import { parse } from 'yaml'
import XXH from 'xxhashjs'
import { ITEM_ID_PATTERN } from '../../shared/extensionData'
import { parseRecord, RECORD_ID_PATTERN, RECORDS_DIR, summaryOf } from '../../main/extensionData/records'
import type { WorkspaceSearchExtensionItem } from '../../shared/workspaceSearch'

/** What the index keeps about one entry: the hit's item without the matched part and, for a record,
 *  the record's id (with its kind and summary). The item's own entry has no record. */
export type ExtensionRecordMeta = Omit<WorkspaceSearchExtensionItem, 'part' | 'extensionName' | 'icon' | 'removed' | 'recordLabel' | 'kindLabel'> & { record?: string }

export interface ExtensionRecordPart {
  /** Section id: `body`, `field-<name>`, or `name` for the item's own name. */
  section: string
  /** What matched: `body`, the field's name, or `name`. */
  label: string
  kind: 'body' | 'field' | 'name'
  text: string
}

export interface ExtensionRecordEntry {
  /** Absolute path of the record's file. */
  path: string
  meta: ExtensionRecordMeta
  parts: ExtensionRecordPart[]
}

export interface ExtensionItemFolderListing {
  /** Absolute paths of item.yaml and the record files. */
  files: string[]
  hash: string
}

/** The file that makes a folder an item (as `main/extensionData/itemStore.ts` writes it). */
const ITEM_FILE = 'item.yaml'

/** What search needs of item.yaml, or null when it is not an item's. */
function readItemFile(raw: string): { id: string; extension: string; kind: string; name: string; named: boolean; archived: boolean } | null {
  let value: unknown
  try { value = parse(raw) } catch { return null }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const item = value as Record<string, unknown>
  if (typeof item.id !== 'string' || !ITEM_ID_PATTERN.test(item.id) || typeof item.extension !== 'string' || !item.extension || typeof item.kind !== 'string') return null
  const named = typeof item.name === 'string' && item.name.trim() !== ''
  return {
    id: item.id, extension: item.extension, kind: item.kind,
    name: named ? item.name as string : 'Untitled', named,
    archived: typeof item.archivedAt === 'string',
  }
}

/** Above this a record file is not read (a record's text is at most 1 MB). */
const MAX_RECORD_BYTES = 8 * 1024 * 1024
/** A link to another record: its id, or `<item id>/<record id>`. Not text anyone searches for. */
const LINK_VALUE = /^(itm_[0-9a-f]{6}\/)?[a-z][a-z0-9]*_[0-9a-f]{6}$/

/** item.yaml and the record files of an item folder, and a hash over their
 *  names and contents. Symlinks are never listed. */
export async function listExtensionItemFolder(folder: string): Promise<ExtensionItemFolderListing> {
  const files: string[] = []
  const itemFile = path.join(folder, ITEM_FILE)
  if ((await fs.lstat(itemFile)).isFile()) files.push(itemFile)
  const records = path.join(folder, RECORDS_DIR)
  let entries: import('node:fs').Dirent[] = []
  try {
    if ((await fs.lstat(records)).isDirectory()) entries = await fs.readdir(records, { withFileTypes: true })
  } catch { /* an item with no record yet */ }
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.md') && RECORD_ID_PATTERN.test(entry.name.slice(0, -3))) files.push(path.join(records, entry.name))
  }
  files.sort()
  const hash = XXH.h64(0)
  for (const file of files) {
    const stat = await fs.lstat(file)
    hash.update(`${path.relative(folder, file)}\0${stat.size}\0`)
    if (stat.size <= MAX_RECORD_BYTES) hash.update(await fs.readFile(file))
    hash.update('\0')
  }
  return { files, hash: hash.digest().toString(16) }
}

const clean = (value: string): string => value.replace(/\r\n?/g, '\n').trim()

/** A field's value as text: text and dates as written, a list one entry a line. A number is text
 *  only where `numbers` says so (a summary line may show one; search never finds one). */
function fieldText(value: unknown, numbers = false): string {
  if (typeof value === 'string') return LINK_VALUE.test(value.trim()) ? '' : clean(value)
  if (typeof value === 'number' && Number.isFinite(value)) return numbers ? String(value) : ''
  if (Array.isArray(value)) return value.map(entry => fieldText(entry, numbers)).filter(Boolean).join('\n')
  return ''
}

/** A record's one-line summary: the first line of its text; for a record with
 *  no text, its name or title, else its first field with text in it. */
export function recordSummary(body: string, fields: Record<string, unknown>): string {
  const fromBody = summaryOf(body)
  if (fromBody) return fromBody
  const texts = [fields.name, fields.title, ...Object.values(fields)].map(value => fieldText(value, true)).filter(Boolean)
  const line = texts[0]?.split('\n')[0] ?? ''
  return line.length > 160 ? `${line.slice(0, 159)}…` : line
}

/** Read an item folder whose files were listed by `listExtensionItemFolder`.
 *  `folder` is absolute; `relative` is how the item names its folder. Without a
 *  readable item.yaml there is no item, and nothing is returned. */
export async function readExtensionItemFolder(folder: string, relative: string, files: string[]): Promise<ExtensionRecordEntry[]> {
  const contents = new Map<string, string>()
  for (const file of files) {
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.size > MAX_RECORD_BYTES) continue
    const bytes = await fs.readFile(file)
    if (bytes.includes(0)) continue
    contents.set(file, bytes.toString('utf8'))
  }
  const itemPath = path.join(folder, ITEM_FILE)
  const item = contents.has(itemPath) ? readItemFile(contents.get(itemPath)!) : null
  if (!item) return []
  const { named, ...shown } = item
  // The item itself, found by its name. One that was never named has no name to find.
  const entries: ExtensionRecordEntry[] = named
    ? [{ path: itemPath, meta: { ...shown, folder: relative }, parts: [{ section: 'name', label: 'name', kind: 'name', text: clean(item.name) }] }]
    : []
  for (const [file, raw] of contents) {
    if (file === itemPath) continue
    const id = path.basename(file, '.md')
    const record = parseRecord(raw, id)
    const parts: ExtensionRecordPart[] = []
    if (clean(record.body)) parts.push({ section: 'body', label: 'body', kind: 'body', text: clean(record.body) })
    for (const [name, value] of Object.entries(record.fields)) {
      const text = fieldText(value)
      if (text) parts.push({ section: `field-${name}`, label: name, kind: 'field', text })
    }
    entries.push({
      path: file,
      meta: {
        id: item.id, extension: item.extension, kind: item.kind, name: item.name, archived: item.archived, folder: relative,
        record: id, recordKind: record.kind || (RECORD_ID_PATTERN.exec(id)?.[1] ?? ''), summary: recordSummary(record.body, record.fields) || id,
      },
      parts,
    })
  }
  return entries
}
