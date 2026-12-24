import { parse, stringify } from 'yaml'
import type { CardComment, CardFrontmatter, CardRecord, CardSummary, NodeFrontmatter, NodeRecord } from '../../shared/boards'
import { isActorId } from '../../shared/actorIds'
import { badArgs } from './errors'
import { ORDER_PATTERN } from './ordering'

export const COMMENT_HEADER = /^### (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) — (\S+)$/
export function validBlockedOn(value: unknown): value is string | null {
  return value === null || value === 'human' || value === 'external' || isActorId(value)
}
function splitFile(text: string): { frontmatter: NodeFrontmatter; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  if (!match) badArgs('Card has no YAML frontmatter')
  const raw = parse(match[1])
  if (!raw || typeof raw !== 'object') badArgs('Card frontmatter must be a mapping')
  const hasStatus = Object.hasOwn(raw, 'status'); const hasParent = Object.hasOwn(raw, 'parent')
  if (hasStatus === hasParent) badArgs('Exactly one of status or parent is required')
  if (hasStatus && (typeof raw.status !== 'string' || !raw.status)) badArgs('Invalid card status')
  if (hasParent && raw.parent !== null && !/^nod_[a-f0-9]{6}$/.test(raw.parent)) badArgs('Invalid node parent')
  for (const key of ['id', 'order', 'title', 'created_at', 'updated_at']) {
    if (typeof raw[key] !== 'string' || (key !== 'title' && !raw[key])) badArgs(`Invalid card ${key}`)
  }
  if (!ORDER_PATTERN.test(raw.order)) badArgs('Invalid card order')
  if (!(hasStatus ? /^crd_[a-f0-9]{6}$/ : /^nod_[a-f0-9]{6}$/).test(raw.id)) badArgs('Invalid card id')
  if (hasStatus) {
  delete raw.priority; delete raw.tags
  for (const key of ['entered_column_at', 'last_activity_at']) if (typeof raw[key] !== 'string' || !raw[key]) badArgs(`Invalid card ${key}`)
  for (const key of ['blocks', 'waits_for', 'linked_interrupts']) {
    if (!Array.isArray(raw[key]) || raw[key].some((v: unknown) => typeof v !== 'string')) badArgs(`Invalid card ${key}`)
  }
  if (raw.assignee !== null && typeof raw.assignee !== 'string') badArgs('Invalid card assignee')
  if (!validBlockedOn(raw.blocked_on)) badArgs('Invalid blocked_on: use human, a full actor id, external, or null')
  for (const key of ['archived_at', 'work_started_at']) if (raw[key] != null && typeof raw[key] !== 'string') badArgs(`Invalid card ${key}`)
  }
  if (hasParent) {
    const keys = new Set(['id', 'parent', 'order', 'title', 'links', 'created_at', 'updated_at', 'archived_at', 'open'])
    for (const key of Object.keys(raw)) if (!keys.has(key)) badArgs(`Unknown node field ${key}`)
    if (!Array.isArray(raw.links) || raw.links.some((link: unknown) => {
      if (!link || typeof link !== 'object' || Array.isArray(link)) return true
      const value = link as Record<string, unknown>
      return typeof value.other !== 'string' || !/^nod_[0-9a-f]{6}$/.test(value.other) || (value.note !== undefined && typeof value.note !== 'string') || Object.keys(value).some(key => key !== 'other' && key !== 'note')
    })) badArgs('Invalid node links')
    if (raw.open !== undefined && raw.open !== true) badArgs('Invalid node open hint')
    if (raw.archived_at != null && (typeof raw.archived_at !== 'string' || !raw.archived_at)) badArgs('Invalid node archived_at')
  }
  return { frontmatter: { ...raw, ...(hasStatus ? { work_started_at: raw.work_started_at ?? null } : {}), archived_at: raw.archived_at ?? null }, body: text.slice(match[0].length) }
}
function escapeBody(text: string): string {
  return text.split('\n').map((line) => COMMENT_HEADER.test(line) || /^\\*## Comments$/.test(line) || /^\\+### /.test(line) ? `\\${line}` : line).join('\n')
}
function unescapeBody(text: string): string {
  return text.split('\n').map((line) => line.startsWith('\\') && (COMMENT_HEADER.test(line.slice(1)) || /^\\*## Comments$/.test(line.slice(1)) || /^\\+### /.test(line.slice(1))) ? line.slice(1) : line).join('\n')
}
export function parseCardBody(body: string): { description: string; comments: CardComment[] } {
  const lines = body.split('\n')
  const split = lines.indexOf('## Comments')
  const description = split < 0 ? body.replace(/\n$/, '') : lines.slice(0, split).join('\n').replace(/\n$/, '')
  const comments: CardComment[] = []
  if (split >= 0) {
    let current: CardComment | undefined
    let content: string[] = []
    const flush = (last = false) => { if (current) { current.text = unescapeBody(content.join('\n').replace(last ? /\n\n$/ : /\n$/, '')); comments.push(current) } }
    for (const line of lines.slice(split + 1)) {
      const header = COMMENT_HEADER.exec(line)
      if (header) { flush(); current = { timestamp: header[1], author: header[2], text: '' }; content = [] }
      else if (current) content.push(line)
    }
    flush(true)
  }
  return { description: unescapeBody(description), comments }
}
export function parseNode(text: string, filename = ''): NodeRecord {
  const { frontmatter, body } = splitFile(text)
  return { ...frontmatter, ...parseCardBody(body), filename }
}
export function parseCard(text: string, filename = ''): CardRecord {
  const node = parseNode(text, filename)
  if (!node.status) badArgs('A board card requires status')
  return node as CardRecord
}
export function readCardFrontmatter(text: string, filename = ''): CardSummary {
  const { frontmatter, body } = splitFile(text)
  if (!frontmatter.status) badArgs('A board card requires status')
  const lines = body.split('\n'); const split = lines.indexOf('## Comments')
  return { ...frontmatter as CardFrontmatter, filename, comment_count: split < 0 ? 0 : lines.slice(split + 1).filter((line) => COMMENT_HEADER.test(line)).length }
}
export function serializeCard(card: NodeRecord): string {
  const { filename: _filename, description, comments, ...frontmatter } = card
  let body = `${escapeBody(description)}\n\n## Comments\n\n`
  for (const comment of comments) body += `### ${comment.timestamp} — ${comment.author}\n${escapeBody(comment.text)}\n\n`
  return `---\n${stringify(frontmatter, { lineWidth: 0 })}---\n${body}`
}

export const serializeNode = serializeCard

/** Validate containment against a complete store snapshot, including hand-edited files. */
export function validateNodeParents(nodes: readonly NodeFrontmatter[]): string[] {
  const byId = new Map(nodes.map(node => [node.id, node])); const orphans = new Set<string>()
  for (const node of nodes) {
    if (!('parent' in node) || node.parent === undefined) continue
    const chain = [node.id]; let current = node
    while (current.parent !== null && current.parent !== undefined) {
      const parent = current.parent
      const record = byId.get(parent)
      if (!record || !('parent' in record) || record.parent === undefined) { orphans.add(current.id); break }
      const cycleStart = chain.indexOf(parent)
      if (cycleStart >= 0) badArgs(`Node containment cycle: ${chain.slice(cycleStart).join(' -> ')} -> ${parent}`)
      chain.push(parent); current = record
    }
  }
  return [...orphans]
}
