import fs from 'fs/promises'
import path from 'path'
import type { BoardHistoryEvent } from '../../shared/boards'
import { badArgs } from './errors'
import { requireBoardPath } from './paths'

/** Opaque to callers. Positions use physical, one-based lines, never event timestamps. */
export type HistoryCursor = string
export interface ChangesOptions { since?: HistoryCursor; releaseMarker?: HistoryCursor; limit?: number }
export const EMPTY_CURSOR = '0000-00-00:0'
export function cursorPosition(cursor: string): [string, number] {
  const match = /^(\d{4}-\d{2}-\d{2}):(0|[1-9]\d*)$/.exec(cursor)
  if (!match || !Number.isSafeInteger(Number(match[2]))) badArgs('Invalid history cursor')
  return [match[1], Number(match[2])]
}
export function afterCursor(value: string, boundary: string): boolean {
  const [day, line] = cursorPosition(value); const [otherDay, otherLine] = cursorPosition(boundary)
  return day > otherDay || (day === otherDay && line > otherLine)
}
export function pageSize(limit = 100): number {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) badArgs('limit must be between 1 and 500')
  return limit
}
/** Read positions separately from the display-history timestamp sort. Never writes. */
export async function readJournal<T = BoardHistoryEvent>(folder: string): Promise<Array<{ cursor: string; event: T }>> {
  const dir = path.join(folder, '.history')
  await requireBoardPath(folder, dir)
  let names: string[]
  try { names = await fs.readdir(dir) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    names = []
  }
  const rows: Array<{ cursor: string; event: T }> = []
  for (const name of names.filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort()) {
    const file = path.join(dir, name)
    await requireBoardPath(folder, file)
    const lines = (await fs.readFile(file, 'utf8')).split('\n')
    for (let index = 0; index < lines.length; index++) {
      if (lines[index].trim()) rows.push({ cursor: `${name.slice(0, 10)}:${index + 1}`, event: JSON.parse(lines[index]) as T })
    }
  }
  return rows
}
export async function readChanges<T = BoardHistoryEvent>(folder: string, options: ChangesOptions = {}): Promise<{ cursor: HistoryCursor; events: T[]; pending: number }> {
  const since = options.since ?? options.releaseMarker
  if (since !== undefined) cursorPosition(since)
  const limit = pageSize(options.limit)
  const rows = await readJournal<T>(folder)
  if (since === undefined) return { cursor: rows.at(-1)?.cursor ?? EMPTY_CURSOR, events: [], pending: 0 }
  const later = rows.filter(row => afterCursor(row.cursor, since)); const page = later.slice(0, limit)
  return { cursor: page.at(-1)?.cursor ?? since, events: page.map(row => row.event), pending: later.length - page.length }
}
