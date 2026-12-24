import { englishT } from '../../shared/i18n'
// =============================================================================
// Board and map folders, read as search items.
//
// A board folder holds board.yaml plus one *.card.md per card; a map folder
// holds map.yaml plus one *.node.md per item. Each board or map becomes one
// entry (its name and description), and each card or map item becomes one
// entry whose parts — title, description, link notes, comments — are separate
// sections, so search can say which part matched. Frontmatter (ids, dates,
// order keys, status) is never part of the text.
//
// Only the config and item files directly in the folder (and a board's
// archived/ cards) are read: dot entries (.history, .seen) and other files are
// left alone. A card or item file that does not
// parse is returned as plain text, so its words can still be found.
// =============================================================================

import fs from 'node:fs/promises'
import path from 'node:path'
import { parse } from 'yaml'
import XXH from 'xxhashjs'
import { parseNode } from '../../main/nodes/nodeFile'
import type { NodeRecord } from '../../shared/boards'
import type { SearchItemPart, WorkspaceSearchItem } from '../../shared/workspaceSearch'

export type ItemFolderKind = 'board' | 'map'
/** What an entry is, without the matched part. */
export type ItemMeta = Omit<WorkspaceSearchItem, 'part' | 'comment'>

export interface ItemPart {
  /** Section id: name, title, description, link-<n> or comment-<n>. */
  section: string
  part: SearchItemPart
  text: string
}

export interface ItemEntry {
  /** Absolute path of the file the entry came from. */
  path: string
  meta: ItemMeta
  parts: ItemPart[]
  /** Author and time of each comment, by comment index. */
  comments: Array<[authorId: string, at: string]>
}

export interface PlainEntry {
  path: string
  text: string
}

export interface ItemFolderListing {
  changed?: number
  /** Absolute paths of the item files the folder owns. */
  files: string[]
  hash: string
}

export interface ItemFolderRead {
  items: ItemEntry[]
  /** Item files that did not parse, searched as plain text. */
  plain: PlainEntry[]
}

const CONFIG = { board: 'board.yaml', map: 'map.yaml' } as const
const ITEM_SUFFIX = { board: '.card.md', map: '.node.md' } as const
/** Above this an item file is not read (as for files, see index.ts). */
const MAX_ITEM_BYTES = 8 * 1024 * 1024

function owned(kind: ItemFolderKind, name: string): boolean {
  return !name.startsWith('.') && (name === CONFIG[kind] || name.endsWith(ITEM_SUFFIX[kind]))
}

/** The item files directly in a folder, and a hash over their names and
 *  contents. Symlinks and dot entries are never listed. */
export async function listItemFolder(folder: string, kind: ItemFolderKind): Promise<ItemFolderListing> {
  const entries = await fs.readdir(folder, { withFileTypes: true })
  const files = entries.filter(entry => entry.isFile() && owned(kind, entry.name)).map(entry => path.join(folder, entry.name))
  // A board keeps its archived cards in archived/ (src/main/nodes/store.ts).
  const archived = entries.find(entry => kind === 'board' && entry.name === 'archived' && entry.isDirectory())
  if (archived) {
    for (const entry of await fs.readdir(path.join(folder, 'archived'), { withFileTypes: true })) {
      if (entry.isFile() && !entry.name.startsWith('.') && entry.name.endsWith(ITEM_SUFFIX.board)) files.push(path.join(folder, 'archived', entry.name))
    }
  }
  files.sort()
  let changed = 0
  const hash = XXH.h64(0)
  for (const file of files) {
    const stat = await fs.lstat(file)
    changed = Math.max(changed, stat.mtimeMs)
    hash.update(`${path.relative(folder, file)}\0${stat.size}\0`)
    if (stat.size <= MAX_ITEM_BYTES) hash.update(await fs.readFile(file))
    hash.update('\0')
  }
  return { files, changed, hash: hash.digest().toString(16) }
}

function text(value: string): string {
  return value.replace(/\r\n?/g, '\n').trim()
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

interface FolderConfig {
  id: string
  name: string
  description: string
  archived: boolean
  columns: Map<string, string>
}

function readConfig(raw: string): FolderConfig | null {
  let value: unknown
  try { value = parse(raw) } catch { return null }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const config = value as Record<string, unknown>
  const id = stringField(config.id), name = stringField(config.name)
  if (!id || !name) return null
  const columns = new Map<string, string>()
  if (Array.isArray(config.columns)) {
    for (const column of config.columns) {
      if (column && typeof column === 'object' && typeof column.id === 'string' && typeof column.name === 'string') columns.set(column.id, column.name)
    }
  }
  return { id, name, description: stringField(config.description), archived: Boolean(config.archived_at), columns }
}

function parts(title: string, description: string, links: Array<{ note?: string }>, comments: Array<{ text: string }>, titlePart: 'name' | 'title'): ItemPart[] {
  const out: ItemPart[] = []
  if (text(title)) out.push({ section: titlePart, part: titlePart, text: text(title) })
  if (text(description)) out.push({ section: 'description', part: 'description', text: text(description) })
  links.forEach((link, index) => { if (link.note && text(link.note)) out.push({ section: `link-${index}`, part: 'linkNote', text: text(link.note) }) })
  comments.forEach((comment, index) => { if (text(comment.text)) out.push({ section: `comment-${index}`, part: 'comment', text: text(comment.text) }) })
  return out
}

/** Read an item folder whose files were listed by `listItemFolder`. `folder`
 *  is absolute; `relative` is how the item names its folder. */
export async function readItemFolder(folder: string, relative: string, kind: ItemFolderKind, files: string[]): Promise<ItemFolderRead> {
  const contents = new Map<string, string>()
  for (const file of files) {
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.size > MAX_ITEM_BYTES) continue
    const bytes = await fs.readFile(file)
    if (bytes.includes(0)) continue
    contents.set(file, bytes.toString('utf8'))
  }
  const configPath = path.join(folder, CONFIG[kind])
  const config = contents.has(configPath) ? readConfig(contents.get(configPath)!) : null
  // Without a readable config there is no board or map: everything is plain.
  if (!config) return { items: [], plain: [...contents].map(([file, body]) => ({ path: file, text: body })) }

  const container = { kind, id: config.id, name: config.name }
  const plain: PlainEntry[] = []
  const records: Array<{ file: string; node: NodeRecord }> = []
  for (const [file, body] of contents) {
    if (file === configPath) continue
    try {
      const node = parseNode(body, path.basename(file))
      // A card needs a column; a map item needs a parent field.
      if (kind === 'board' ? !('status' in node && node.status) : !('parent' in node)) throw new Error(englishT('sources:searchWorkItems.wrongType'))
      records.push({ file, node })
    } catch {
      plain.push({ path: file, text: body })
    }
  }

  const parentOf = (node: NodeRecord): string | null => 'parent' in node && typeof node.parent === 'string' ? node.parent : null
  const byId = new Map(records.map(record => [record.node.id, record.node]))
  const archivedNode = (node: NodeRecord): boolean => {
    const seen = new Set<string>()
    let current: NodeRecord | undefined = node
    while (current && !seen.has(current.id)) {
      if (current.archived_at) return true
      seen.add(current.id)
      const parent = parentOf(current)
      current = parent ? byId.get(parent) : undefined
    }
    return false
  }
  const items: ItemEntry[] = records.map(({ file, node }) => {
    const parentId = parentOf(node)
    const parent = parentId ? byId.get(parentId) : undefined
    const status = 'status' in node && typeof node.status === 'string' ? node.status : ''
    const location = kind === 'board' ? config.columns.get(status) ?? status : parent?.title
    const links = 'links' in node && Array.isArray(node.links) ? node.links as Array<{ note?: string }> : []
    return {
      path: file,
      meta: {
        kind: kind === 'board' ? 'card' : 'mapItem',
        container,
        id: node.id,
        title: node.title,
        ...(location ? { location } : {}),
        archived: config.archived || (kind === 'board' ? Boolean(node.archived_at) : archivedNode(node)),
        folder: relative,
      },
      parts: parts(node.title, node.description, links, node.comments, 'title'),
      comments: node.comments.map(comment => [comment.author, comment.timestamp]),
    }
  })
  items.unshift({
    path: configPath,
    meta: {
      kind,
      container,
      title: config.name,
      count: items.filter(item => !item.meta.archived).length,
      archived: config.archived,
      folder: relative,
    },
    parts: parts(config.name, config.description, [], [], 'name'),
    comments: [],
  })
  return { items, plain }
}
