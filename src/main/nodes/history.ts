import fs from 'fs/promises'
import path from 'path'
import { requireBoardPath } from './paths'
import type { BoardConfig, BoardEventInput, BoardHistoryEvent, CardFrontmatter } from '../../shared/boards'

/** Future writes stay in the last segment if the wall clock crosses backwards. */
export async function historyAppendPath(folder: string, timestamp: string): Promise<string> {
  const dir = path.join(folder, '.history')
  await requireBoardPath(folder, dir)
  let names: string[] = []
  try { names = await fs.readdir(dir) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  const latest = names.filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort().at(-1)
  const dated = `${timestamp.slice(0, 10)}.jsonl`
  return path.join(dir, latest && latest > dated ? latest : dated)
}
export async function appendHistory<T extends { actor: string; action: string } = BoardEventInput>(folder: string, event: T, clock: () => number = Date.now): Promise<T & { ts: string }> {
  const row = { ...event, ts: new Date(clock()).toISOString() } as T & { ts: string }
  const dir = path.join(folder, '.history')
  await fs.mkdir(folder, { recursive: true })
  await requireBoardPath(folder, dir)
  await fs.mkdir(dir, { recursive: true })
  const file = await historyAppendPath(folder, row.ts)
  await requireBoardPath(folder, file)
  await fs.appendFile(file, `${JSON.stringify(row)}\n`, 'utf8')
  return row
}
export async function readHistory<T extends { ts: string } = BoardHistoryEvent>(board: string | { folder: string }, range: { since?: string; until?: string } = {}): Promise<T[]> {
  const folder = typeof board === 'string' ? board : board.folder
  const dir = path.join(folder, '.history')
  await requireBoardPath(folder, dir)
  let names: string[]
  try { names = await fs.readdir(dir) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error }
  const events: T[] = []
  for (const name of names.filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort()) {
    await requireBoardPath(folder, path.join(dir, name))
    for (const line of (await fs.readFile(path.join(dir, name), 'utf8')).split('\n')) {
      if (!line.trim()) continue
      const event = JSON.parse(line) as T
      if ((!range.since || event.ts >= range.since) && (!range.until || event.ts <= range.until)) events.push(event)
    }
  }
  return events.sort((a, b) => a.ts.localeCompare(b.ts))
}
export function deriveCardTiming(board: BoardConfig, card: CardFrontmatter, events: BoardHistoryEvent[], now = Date.now()) {
  const first = [...board.columns].sort((a, b) => a.order - b.order)[0]?.id
  const terminal = new Set(board.columns.filter((column) => column.terminal).map((column) => column.id))
  const relevant = events.filter((event) => event.card === card.id).sort((a, b) => a.ts.localeCompare(b.ts))
  const created = relevant.find((event) => event.action === 'card-created')
  const firstMove = relevant.find((event) => event.action === 'card-moved')
  let status = String(created?.status ?? firstMove?.from ?? card.status)
  let blocked: unknown = created?.blocked_on ?? null
  let previous = Date.parse(card.created_at); let inFlightMs = 0; let blockedMs = 0
  const columnMs: Record<string, number> = {}
  const add = (until: number) => {
    const span = Math.max(0, until - previous)
    columnMs[status] = (columnMs[status] ?? 0) + span
    if (status !== first && !terminal.has(status)) inFlightMs += span
    if (blocked != null) blockedMs += span
    previous = until
  }
  for (const event of relevant) {
    add(Date.parse(event.ts))
    if (event.action === 'card-moved' || event.action === 'card-restored') status = String(event.to)
    if (event.action === 'blocked-set') blocked = event.blocked_on
    if (event.action === 'blocked-cleared') blocked = null
  }
  add(now)
  // updated_at changes on comments/edits too; entered_column_at is the stable terminal-entry clock.
  const end = terminal.has(card.status) ? Date.parse(card.entered_column_at) : now
  return { columnMs, inFlightMs, blockedMs, elapsedMs: card.work_started_at ? Math.max(0, end - Date.parse(card.work_started_at)) : null, inColumnMs: Math.max(0, now - Date.parse(card.entered_column_at)) }
}
