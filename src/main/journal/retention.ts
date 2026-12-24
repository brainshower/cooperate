import { rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { CONTENT_TREES, DAY_PATTERN, EVIDENCE_FILE, checkJournalDirectories, journalDirectoryExists, listDirectory, missingFile } from './journalFiles'
import { journalFlagBytes } from './flags'
import { journalRunFiles, runIsLive } from './runRecovery'
import { journalContentPath, journalDayContents, removeEmptyJournalDay, removeJournalContent, type JournalDayEntry } from './dayContents'

export async function fileSize(file: string): Promise<number> {
  try { return (await stat(file)).size }
  catch (err) { if (missingFile(err)) return 0; throw err }
}

async function directoryBytes(folder: string): Promise<number> {
  let bytes = 0
  for (const child of await listDirectory(folder)) {
    const file = path.join(folder, child.name)
    if (child.isDirectory()) bytes += await directoryBytes(file)
    if (child.isFile()) bytes += await fileSize(file)
  }
  return bytes
}

export async function journalDayBytes(root: string): Promise<Map<string, number>> {
  await checkJournalDirectories(root)
  const days = new Map<string, number>()
  for (const kind of CONTENT_TREES) {
    const folder = path.join(root, kind)
    for (const entry of await listDirectory(folder)) {
      const isFlagFile = kind === 'flags' && entry.isFile() && entry.name.endsWith('.md')
      const day = isFlagFile ? entry.name.slice(0, -3) : entry.name
      if (!DAY_PATTERN.test(day) || (kind === 'flags' ? !isFlagFile : !entry.isDirectory())) continue
      const file = path.join(folder, entry.name)
      const size = isFlagFile ? await journalFlagBytes(file) : await directoryBytes(file)
      if (size !== undefined) days.set(day, (days.get(day) ?? 0) + size)
    }
  }
  return days
}

export interface JournalPruneRecord {
  from: string
  to: string
  bytes: number
  reason: 'retention' | 'size'
  capMet?: boolean
}

export async function pruneJournal(root: string, today: string, now: number, keepDays: number, sizeCapBytes: number) {
  const days = await journalDayBytes(root)
  const runsByDay = new Map<string, Array<{ run: string; file: string }>>()
  for await (const { day, run, file } of journalRunFiles(root)) {
    const runs = runsByDay.get(day) ?? []
    runs.push({ run, file })
    runsByDay.set(day, runs)
  }
  const removedDays = new Set<string>()
  let total = [...days.values()].reduce((sum, bytes) => sum + bytes, 0)
  const ordered = [...days.keys()].sort()
  const cutoff = new Date(Date.parse(today) - keepDays * 86_400_000).toISOString().slice(0, 10)
  const contentsFor = (day: string) => journalDayContents(root, day, (runsByDay.get(day) ?? []).map(({ file }) => file))
  const contentBytes = (day: string, entry: JournalDayEntry) => {
    const file = path.join(root, journalContentPath(day, entry))
    return entry.directory ? directoryBytes(file) : fileSize(file)
  }

  async function remove(day: string): Promise<number | undefined> {
    if (day >= today || removedDays.has(day)) return
    const runs = runsByDay.get(day) ?? []
    const live = await Promise.all(runs.map(({ run }) => runIsLive(root, run, now)))
    if (live.some(Boolean)) return
    const contents = await contentsFor(day)
    if (!contents.length) return
    let bytes = 0
    for (const entry of contents) {
      bytes += await contentBytes(day, entry)
      await removeJournalContent(root, day, entry)
    }
    await removeEmptyJournalDay(root, day)
    removedDays.add(day)
    return bytes
  }

  const records: JournalPruneRecord[] = []
  for (const reason of ['retention', 'size'] as const) {
    if (reason === 'size' && total > sizeCapBytes) {
      // The rough directory total includes unowned entries. Count just journal
      // data before removing days that are still inside the retention window.
      total = 0
      for (const day of ordered) {
        if (removedDays.has(day)) continue
        for (const entry of await contentsFor(day)) total += await contentBytes(day, entry)
      }
    }
    const pruned: string[] = []
    let bytes = 0
    for (const day of ordered) {
      if (reason === 'size' ? total <= sizeCapBytes : day >= cutoff) break
      const deleted = await remove(day)
      if (deleted === undefined) continue
      pruned.push(day)
      bytes += deleted
      total -= deleted
    }
    if (pruned.length || reason === 'size' && total > sizeCapBytes) {
      records.push({
        from: pruned[0] ?? today, to: pruned.at(-1) ?? today, reason, bytes,
        ...(reason === 'size' ? { capMet: total <= sizeCapBytes } : {})
      })
    }
  }
  return { records, days: removedDays.size }
}

/** The most the evidence folder holds (REQ-075 AC4). */
export const EVIDENCE_CAP_BYTES = 200 * 1024 * 1024

/** Keeps `evidence/` under its cap, removing the oldest saved files first (today's too: the day's
 *  pruning never removes today). Journal lines that name a removed file keep their summary. */
export async function capJournalEvidence(root: string, capBytes = EVIDENCE_CAP_BYTES): Promise<number> {
  const folder = path.join(root, 'evidence')
  if (!await journalDirectoryExists(folder)) return 0
  const files: Array<{ file: string; bytes: number; at: number }> = []
  for (const day of await listDirectory(folder)) {
    if (!day.isDirectory() || !DAY_PATTERN.test(day.name)) continue
    for (const entry of await listDirectory(path.join(folder, day.name))) {
      if (!entry.isFile() || !EVIDENCE_FILE.test(entry.name)) continue
      const file = path.join(folder, day.name, entry.name)
      try { const info = await stat(file); files.push({ file, bytes: info.size, at: info.mtimeMs }) }
      catch (err) { if (!missingFile(err)) throw err }
    }
  }
  let total = files.reduce((sum, entry) => sum + entry.bytes, 0)
  let removed = 0
  for (const entry of files.sort((a, b) => a.at - b.at || a.file.localeCompare(b.file))) {
    if (total <= capBytes) break
    await rm(entry.file, { force: true })
    total -= entry.bytes
    removed++
  }
  return removed
}

/** How many saved files of `suffix` today's evidence folder holds. */
export async function countJournalEvidence(root: string, day: string, suffix: string): Promise<number> {
  return (await listDirectory(path.join(root, 'evidence', day))).filter(entry => entry.isFile() && EVIDENCE_FILE.test(entry.name) && entry.name.endsWith(suffix)).length
}
