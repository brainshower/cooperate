// =============================================================================
// The change log of one item: `.history/YYYY-MM-DD.jsonl`, one JSON line per
// applied change set, in the item's folder so it travels with it (REQ-033).
// Who and what, never old or new values.
// =============================================================================

import type { HistoryEntry } from '../../shared/extensionData'
import type { ItemFs } from './itemFs'

export const HISTORY_DIR = '.history'
const SEGMENT = /^\d{4}-\d{2}-\d{2}\.jsonl$/

async function segments(fs: ItemFs, folder: string): Promise<string[]> {
  return (await fs.list(fs.join(folder, HISTORY_DIR))).filter(entry => !entry.isDirectory && SEGMENT.test(entry.name)).map(entry => entry.name).sort()
}

/** The file an entry made at `at` goes in. Writes stay in the last file if the clock went backwards. */
async function segmentFor(fs: ItemFs, folder: string, at: string): Promise<string> {
  const latest = (await segments(fs, folder)).at(-1)
  const dated = `${at.slice(0, 10)}.jsonl`
  return fs.join(folder, HISTORY_DIR, latest && latest > dated ? latest : dated)
}

/** Fails when the log can't be written, before anything is changed (REQ-033 failure mode). */
export async function probeHistory(fs: ItemFs, folder: string, at: string): Promise<void> {
  await fs.appendText(await segmentFor(fs, folder, at), '')
}

export async function appendHistory(fs: ItemFs, folder: string, entry: HistoryEntry): Promise<void> {
  await fs.appendText(await segmentFor(fs, folder, entry.at), `${JSON.stringify(entry)}\n`)
}

function isEntry(value: unknown): value is HistoryEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<HistoryEntry>
  return typeof entry.at === 'string' && !!entry.by && typeof entry.by === 'object' && typeof (entry.by as { kind?: unknown }).kind === 'string'
    && Array.isArray(entry.changes) && entry.changes.every(change => !!change && typeof change === 'object' && typeof change.action === 'string')
}

/** Every entry, oldest first; lines that can't be read are counted, not returned. */
export async function readHistory(fs: ItemFs, folder: string): Promise<{ entries: HistoryEntry[]; skipped: number }> {
  const entries: HistoryEntry[] = []
  let skipped = 0
  for (const name of await segments(fs, folder)) {
    const text = await fs.readText(fs.join(folder, HISTORY_DIR, name))
    for (const line of (text ?? '').split('\n')) {
      if (!line.trim()) continue
      try {
        const entry: unknown = JSON.parse(line)
        if (isEntry(entry)) entries.push(entry)
        else skipped += 1
      } catch { skipped += 1 }
    }
  }
  return { entries, skipped }
}

export async function newestEntry(fs: ItemFs, folder: string): Promise<HistoryEntry | null> {
  const { entries } = await readHistory(fs, folder)
  return entries.reduce<HistoryEntry | null>((newest, entry) => (!newest || entry.at >= newest.at ? entry : newest), null)
}
