/** Shared disk fixtures for map E2E and real-Pi tests. No Electron or Playwright dependency. */
import fs from 'node:fs/promises'
import path from 'node:path'
import { parse, stringify } from 'yaml'
import type { MapConfig, MapHistoryEvent, MapNodeRecord } from '../../src/shared/maps'
import { serializeNode } from '../../src/main/nodes/nodeFile'

export interface MapSeedNode {
  id: string
  title: string
  parent?: string | null
  order?: string
  body?: string
  archived_at?: string | null
  links?: MapNodeRecord['links']
  comments?: MapNodeRecord['comments']
}
export async function seedMap(workspace: string, options: {
  owner: string
  folder?: string
  config?: Partial<MapConfig>
  nodes?: MapSeedNode[]
  history?: MapHistoryEvent[]
  seen?: Record<string, Record<string, number>>
}) {
  const stamp = '2026-09-16T12:00:00.000Z'
  const config: MapConfig = { id: 'map_123abc', name: 'Knowledge', slug: 'knowledge', owner: options.owner,
    created_by: options.owner, created_at: stamp, updated_at: stamp, archived_at: null, visibility: 'workspace', participants: [options.owner], ...options.config }
  const folder = path.join(workspace, options.folder ?? 'knowledge')
  await fs.mkdir(folder, { recursive: true })
  await fs.writeFile(path.join(folder, 'map.yaml'), stringify(config))
  for (const [index, node] of (options.nodes ?? []).entries()) {
    const record: MapNodeRecord = { id: node.id, parent: node.parent ?? null, order: node.order ?? `a${index + 1}`, title: node.title,
      created_at: stamp, updated_at: stamp, archived_at: node.archived_at ?? null, links: node.links ?? [],
      description: node.body ?? '', comments: node.comments ?? [], filename: `${node.id}.node.md` }
    await fs.writeFile(path.join(folder, record.filename), serializeNode(record))
  }
  if (options.history?.length) {
    await fs.mkdir(path.join(folder, '.history'), { recursive: true })
    for (const event of options.history) await fs.appendFile(path.join(folder, '.history', `${event.ts.slice(0, 10)}.jsonl`), `${JSON.stringify(event)}\n`)
  }
  if (options.seen) {
    await fs.mkdir(path.join(folder, '.seen'), { recursive: true })
    for (const [actor, marks] of Object.entries(options.seen)) await fs.writeFile(path.join(folder, '.seen', `${actor}.json`), JSON.stringify(marks))
  }
  return { folder, config }
}
/** Independent YAML/JSONL reader: assertions never use the production node parser. */
export async function readMapFiles(folder: string) {
  const map = parse(await fs.readFile(path.join(folder, 'map.yaml'), 'utf8')) as Record<string, unknown>
  const nodes = await Promise.all((await fs.readdir(folder)).filter(name => name.endsWith('.node.md')).sort().map(async filename => {
    const raw = await fs.readFile(path.join(folder, filename), 'utf8')
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw)
    if (!match) throw new Error(`Fixture node lacks frontmatter: ${filename}`)
    return { filename, frontmatter: parse(match[1]) as Record<string, unknown>, body: match[2], raw }
  }))
  const history: Record<string, unknown>[] = []
  try {
    const files = (await fs.readdir(path.join(folder, '.history'))).filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort()
    for (const file of files) history.push(...(await fs.readFile(path.join(folder, '.history', file), 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line)))
  }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  return { map, nodes, history }
}
