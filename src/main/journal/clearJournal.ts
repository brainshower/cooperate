import { rm } from 'node:fs/promises'
import path from 'node:path'
import { CONTENT_TREES, DAY_PATTERN, journalDirectoryExists, listDirectory, RUN_PATTERN } from './journalFiles'
import { journalRunFiles, liveMarker, runIsLive } from './runRecovery'
import { checkJournalFolder } from './journalAssets'
import { journalContentPath, journalDayContents, removeJournalContent } from './dayContents'

export async function clearJournalFiles(root: string, now: number): Promise<string[]> {
  await checkJournalFolder(root)
  // Only another live instance's run files and their markers are kept (REQ-035 AC2).
  // Every run file of a day, live or not, still names the transcript copies to delete.
  const liveRuns = new Set<string>()
  const dayRuns = new Map<string, string[]>()
  for await (const { day, run, file } of journalRunFiles(root)) {
    if (await runIsLive(root, run, now)) liveRuns.add(path.basename(file))
    dayRuns.set(day, [...(dayRuns.get(day) ?? []), file])
  }
  const failed: string[] = []
  const days = new Set(dayRuns.keys())
  for (const tree of CONTENT_TREES) {
    if (tree === 'runs') continue
    for (const entry of await listDirectory(path.join(root, tree))) {
      const day = tree === 'flags' && entry.name.endsWith('.md') ? entry.name.slice(0, -3) : entry.name
      if (DAY_PATTERN.test(day)) days.add(day)
    }
  }
  for (const day of days) {
    for (const content of await journalDayContents(root, day, dayRuns.get(day) ?? [])) {
      if (content.tree === 'runs' && liveRuns.has(content.name)) continue
      try { await removeJournalContent(root, day, content) }
      catch { failed.push(journalContentPath(day, content)) }
    }
  }
  if (await journalDirectoryExists(path.join(root, 'index')) && await journalDirectoryExists(path.join(root, 'index', 'live'))) {
    for (const entry of await listDirectory(path.join(root, 'index', 'live'))) {
      if (!entry.isFile() || !RUN_PATTERN.test(entry.name) || await runIsLive(root, entry.name, now)) continue
      try { await rm(liveMarker(root, entry.name), { force: true }) }
      catch { failed.push(path.join('index', 'live', entry.name)) }
    }
  }
  // These are the paths the journal owns. A chosen directory may also contain
  // unrelated files, which remain with their owner.
  // Keep the README as the ownership indicator while rebuilding, including
  // when other live runs still have files in the reserved directories.
  for (const file of ['schema/events.schema.json', 'schema/kinds.md', 'index/runs.jsonl',
    'index/sessions.jsonl', 'index/fingerprints.jsonl', 'index/days.jsonl', 'tools/journal', 'tools/journal.mjs', 'tools/journal.cmd']) {
    try {
      if (await journalDirectoryExists(path.join(root, path.dirname(file)))) await rm(path.join(root, file), { force: true })
    } catch { failed.push(file) }
  }
  return failed
}
