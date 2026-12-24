// =============================================================================
// A record is one markdown file: its kind and fields in YAML frontmatter, its
// text in the body (REQ-029.1, §7.1).
// =============================================================================

import { randomBytes } from 'crypto'
import { parse } from 'yaml'
import { RESERVED_FIELD_NAMES } from '../../shared/extensionDeclaration'
import type { By } from '../../shared/extensionData'
import { cantHold, frontmatterLayout } from './frontmatterText'
import type { ItemFs } from './itemFs'

export const RECORD_ID_PATTERN = /^([a-z][a-z0-9]*)_([0-9a-f]{6})$/
/** The longest record id: it becomes a file name, which some disks keep short. */
export const MAX_RECORD_ID = 100
/** Names Windows keeps for devices: a file can't have them, whatever its extension. */
export const isDeviceName = (id: string): boolean => /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id)
/** An id that can be a file name on every computer. */
export const portableRecordId = (id:string):boolean =>
  id.length <= MAX_RECORD_ID && /^[a-z0-9][a-z0-9_-]*$/i.test(id) && !isDeviceName(id)
export const RECORDS_DIR = 'records'
export const FILES_DIR = 'files'

export interface StoredRecord {
  id: string
  kind: string
  /** The declared fields as stored (and any others a hand edit added). */
  fields: Record<string, unknown>
  created: string
  updated: string
  updatedBy: By | null
  body: string
  /** The frontmatter couldn't be read; the body is everything that could. */
  malformed?: boolean
}

export const hexId = (): string => randomBytes(3).toString('hex')

export function newRecordId(kind: string, taken: (id: string) => boolean): string {
  for (;;) {
    const id = `${kind}_${hexId()}`
    if (!taken(id)) return id
  }
}

export const kindOfRecordId = (id: string): string | null => RECORD_ID_PATTERN.exec(id)?.[1] ?? null
export const recordPath = (fs: ItemFs, folder: string, id: string): string => fs.join(folder, RECORDS_DIR, `${id}.md`)
export const recordFilesDir = (fs: ItemFs, folder: string, id: string): string => fs.join(folder, FILES_DIR, id)

/** The body's first line with text in it. */
export function summaryOf(body: string): string {
  const line = body.split('\n').find(candidate => candidate.trim() !== '')?.trim() ?? ''
  return line.length > 160 ? `${line.slice(0, 159)}…` : line
}

const isBy = (value: unknown): value is By => !!value && typeof value === 'object' && typeof (value as { kind?: unknown }).kind === 'string'

export function parseRecord(text: string, id: string): StoredRecord {
  const broken = (body: string): StoredRecord => ({ id, kind: kindOfRecordId(id) ?? '', fields: {}, created: '', updated: '', updatedBy: null, body, malformed: true })
  const normalized = text.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) return broken(normalized.replace(/\n$/, ''))
  const end = normalized.indexOf('\n---', 3)
  if (end === -1) return broken(normalized.replace(/\n$/, ''))
  const afterMarker = normalized.indexOf('\n', end + 4)
  const body = (afterMarker === -1 ? '' : normalized.slice(afterMarker + 1)).replace(/\n$/, '')
  let front: unknown
  try { front = parse(normalized.slice(4, end + 1)) } catch { return broken(body) }
  if (!front || typeof front !== 'object' || Array.isArray(front)) return broken(body)
  const raw = front as Record<string, unknown>
  const fields: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(raw)) {
    if (!(RESERVED_FIELD_NAMES as readonly string[]).includes(name) && value !== null && value !== undefined) fields[name] = value
  }
  return {
    id, kind: typeof raw.kind === 'string' ? raw.kind : kindOfRecordId(id) ?? '', fields,
    created: typeof raw.created === 'string' ? raw.created : '', updated: typeof raw.updated === 'string' ? raw.updated : '',
    updatedBy: isBy(raw.updatedBy) ? raw.updatedBy : null, body,
  }
}

/** Frontmatter `kind`, `id`, the fields in declared order, `created`, `updated`, `updatedBy`; then the text. */
export function serializeRecord(record: StoredRecord, fieldOrder: readonly string[] = []): string {
  const front: Record<string, unknown> = { kind: record.kind, id: record.id }
  for (const name of fieldOrder) if (record.fields[name] !== undefined) front[name] = record.fields[name]
  for (const [name, value] of Object.entries(record.fields)) if (!(name in front) && value !== undefined) front[name] = value
  front.created = record.created
  front.updated = record.updated
  if (record.updatedBy) front.updatedBy = record.updatedBy
  const body = record.body.replace(/\r\n/g, '\n')
  const { text, unheld } = frontmatterLayout(front)
  if (unheld !== undefined) throw cantHold(record.id, unheld)
  return `---\n${text}---\n${body}${body.endsWith('\n') || body === '' ? '' : '\n'}`
}

export async function listRecordIds(fs: ItemFs, folder: string): Promise<string[]> {
  const entries = await fs.list(fs.join(folder, RECORDS_DIR))
  return entries.filter(entry => !entry.isDirectory && entry.name.endsWith('.md') && portableRecordId(entry.name.slice(0, -3))).map(entry => entry.name.slice(0, -3))
}

export async function readRecord(fs: ItemFs, folder: string, id: string): Promise<StoredRecord | null> {
  if (!portableRecordId(id)) return null
  const text = await fs.readText(recordPath(fs, folder, id))
  return text === null ? null : parseRecord(text, id)
}

/** Every record of an item, in creation order. */
export async function readRecords(fs: ItemFs, folder: string): Promise<StoredRecord[]> {
  const records: StoredRecord[] = []
  for (const id of await listRecordIds(fs, folder)) {
    const record = await readRecord(fs, folder, id)
    if (record) records.push(record)
  }
  return records.sort((a, b) => (a.created < b.created ? -1 : a.created > b.created ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}
