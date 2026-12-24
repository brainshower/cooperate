import { lstat, rm, rmdir } from 'node:fs/promises'
import path from 'node:path'
import { journalFlagBytes } from './flags'
import { EVIDENCE_FILE, journalDirectoryExists, listDirectory, missingFile } from './journalFiles'
import { journalRunLines } from './runRecovery'

export interface JournalDayEntry {
  tree: 'runs' | 'archive' | 'details' | 'flags' | 'evidence'
  name: string
  directory: boolean
}

export async function journalDayContents(root: string, day: string, runs: string[]): Promise<JournalDayEntry[]> {
  const archives = new Set<string>()
  const prefix = `archive/${day}/`
  const archiveFolder = path.join(root, 'archive', day)
  const detailsFolder = path.join(root, 'details', day)
  const entries = async (folder: string) => {
    const entry = await lstat(folder).catch(error => { if (!missingFile(error)) throw error })
    return entry?.isDirectory() ? listDirectory(folder) : []
  }
  const archiveEntries = await entries(archiveFolder)
  if (archiveEntries.length) {
    for (const file of runs) {
      for await (const event of journalRunLines(file)) {
        const archive = event?.kind === 'agent.transcript.archived' && event.data?.copied && event.data.archive
        if (typeof archive !== 'string' || !archive.startsWith(prefix)) continue
        const name = archive.slice(prefix.length)
        if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name)) continue
        archives.add(name)
        if (event?.data?.reason === 'session-deleted') archives.add(name + '.events.jsonl')
      }
    }
  }
  const contents: JournalDayEntry[] = []
  for (const entry of archiveEntries) {
    if (archives.has(entry.name) && (entry.isFile() || entry.isDirectory())) {
      contents.push({ tree: 'archive', name: entry.name, directory: entry.isDirectory() })
    }
  }
  for (const entry of await entries(detailsFolder)) {
    if (entry.isFile() && /^evt_[0-9A-HJKMNP-TV-Z]{26}\.json$/.test(entry.name)) {
      contents.push({ tree: 'details', name: entry.name, directory: false })
    }
  }
  for (const entry of await entries(path.join(root, 'evidence', day))) {
    if (entry.isFile() && EVIDENCE_FILE.test(entry.name)) contents.push({ tree: 'evidence', name: entry.name, directory: false })
  }
  const name = day + '.md'
  if (await journalFlagBytes(path.join(root, 'flags', name)) !== undefined) {
    contents.push({ tree: 'flags', name, directory: false })
  }
  for (const file of runs) contents.push({ tree: 'runs', name: path.basename(file), directory: false })
  return contents
}

export function journalContentPath(day: string, content: JournalDayEntry): string {
  const { tree, name } = content
  return tree === 'flags' ? path.join(tree, name) : path.join(tree, day, name)
}

export async function removeJournalContent(root: string, day: string, content: JournalDayEntry): Promise<void> {
  const rel = journalContentPath(day, content)
  const parent = path.join(root, path.dirname(rel))
  if (!await journalDirectoryExists(root) || !await journalDirectoryExists(path.join(root, content.tree)) ||
      !await journalDirectoryExists(parent)) return
  const file = path.join(root, rel)
  const entry = await lstat(file).catch(error => { if (!missingFile(error)) throw error })
  if (content.directory ? !entry?.isDirectory() : !entry?.isFile()) return
  await rm(file, { force: true, recursive: content.directory })
}

export async function removeEmptyJournalDay(root: string, day: string): Promise<void> {
  for (const tree of ['runs', 'archive', 'details', 'evidence']) {
    if (!await journalDirectoryExists(path.join(root, tree))) continue
    const folder = path.join(root, tree, day)
    try { await rmdir(folder) }
    catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
  }
}
