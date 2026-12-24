// Board and map folders in the real on-disk format, for search tests.
import fs from 'node:fs/promises'
import path from 'node:path'

export interface CardInput {
  id: string
  title: string
  status: string
  description?: string
  comments?: Array<{ at: string; author: string; text: string }>
  archived?: boolean
  file?: string
  /** Raw extra body appended to the description. */
  body?: string
}

export interface NodeInput {
  id: string
  title: string
  parent: string | null
  description?: string
  links?: Array<{ other: string; note?: string }>
  comments?: Array<{ at: string; author: string; text: string }>
  archived?: boolean
  file?: string
}

const STAMP = '2026-11-02T17:00:40.099Z'

function commentsBlock(comments: CardInput['comments'] = []): string {
  return `## Comments\n\n${comments.map(comment => `### ${comment.at} — ${comment.author}\n${comment.text}\n\n`).join('')}`
}

export async function writeBoard(root: string, folder: string, board: { id: string; name: string; description?: string; archived?: boolean; columns?: Array<{ id: string; name: string }>; visibility?: 'private' | 'workspace' }, cards: CardInput[] = []): Promise<string> {
  const dir = path.join(root, folder)
  await fs.mkdir(dir, { recursive: true })
  const columns = board.columns ?? [{ id: 'to-do', name: 'To-do' }, { id: 'done', name: 'Done' }]
  await fs.writeFile(path.join(dir, 'board.yaml'), [
    `id: ${board.id}`,
    `name: ${board.name}`,
    'slug: board',
    'owner: cate-agent:owner',
    'created_by: cate-agent:owner',
    `created_at: ${STAMP}`,
    `updated_at: ${STAMP}`,
    `archived_at: ${board.archived ? STAMP : 'null'}`,
    `visibility: ${board.visibility ?? 'workspace'}`,
    'participants: []',
    'columns:',
    ...columns.flatMap((column, order) => [`  - name: ${column.name}`, `    id: ${column.id}`, `    order: ${order}`]),
    ...(board.description ? [`description: ${board.description}`] : []),
    '',
  ].join('\n'))
  for (const card of cards) await writeCard(root, folder, card)
  return dir
}

export async function writeCard(root: string, folder: string, card: CardInput): Promise<string> {
  const file = path.join(root, folder, card.file ?? `k#a6cb15-${card.id}.card.md`)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, [
    '---',
    `id: ${card.id}`,
    `title: ${card.title}`,
    `status: ${card.status}`,
    'order: k#a6cb15',
    'assignee: null',
    'blocks: []',
    'waits_for: []',
    'blocked_on: null',
    'linked_interrupts: []',
    `created_at: ${STAMP}`,
    `updated_at: ${STAMP}`,
    'work_started_at: null',
    `entered_column_at: ${STAMP}`,
    `last_activity_at: ${STAMP}`,
    `archived_at: ${card.archived ? STAMP : 'null'}`,
    '---',
    `${card.description ?? ''}${card.body ?? ''}`,
    '',
    commentsBlock(card.comments),
  ].join('\n'))
  return file
}

export async function writeMap(root: string, folder: string, map: { id: string; name: string; description?: string; archived?: boolean; visibility?: 'private' | 'workspace' }, nodes: NodeInput[] = []): Promise<string> {
  const dir = path.join(root, folder)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'map.yaml'), [
    `id: ${map.id}`,
    `name: ${map.name}`,
    'slug: map',
    'owner: cate-agent:owner',
    'created_by: cate-agent:owner',
    'participants: []',
    `visibility: ${map.visibility ?? 'workspace'}`,
    `created_at: ${STAMP}`,
    `updated_at: ${STAMP}`,
    `archived_at: ${map.archived ? STAMP : 'null'}`,
    ...(map.description ? [`description: ${map.description}`] : []),
    '',
  ].join('\n'))
  for (const node of nodes) await writeNode(root, folder, node)
  return dir
}

export async function writeNode(root: string, folder: string, node: NodeInput): Promise<string> {
  const file = path.join(root, folder, node.file ?? `${node.id}.node.md`)
  const links = node.links ?? []
  await fs.writeFile(file, [
    '---',
    `id: ${node.id}`,
    `parent: ${node.parent ?? 'null'}`,
    `title: ${node.title}`,
    'order: k#a6cb15',
    ...(links.length ? ['links:', ...links.flatMap(link => [`  - other: ${link.other}`, ...(link.note ? [`    note: ${link.note}`] : [])])] : ['links: []']),
    `created_at: ${STAMP}`,
    `updated_at: ${STAMP}`,
    `archived_at: ${node.archived ? STAMP : 'null'}`,
    '---',
    node.description ?? '',
    '',
    commentsBlock(node.comments),
  ].join('\n'))
  return file
}
