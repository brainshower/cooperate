// =============================================================================
// Changes shows an artifact or an extension item as one entry, as Files does:
// the files git lists inside a thing's folder (each record, its item.yaml, its
// history) become one row named for the thing. Everything else stays a file.
// Pure, so the grouping can be tested without git or the DOM.
// =============================================================================

import type { Thing } from '../nav/workspaceThings'

export interface ChangedFile { path: string; index: string; working_dir: string }

export type ChangeEntry<F extends ChangedFile = ChangedFile> =
  | { kind: 'file'; file: F }
  | { kind: 'thing'; thing: Thing; /** Its folder, relative to the repo. */ folder: string; files: F[] }

const trim = (path: string) => String(path ?? '').replace(/\/+$/, '')

/** The repo-relative folder of each thing inside this repo. `workspaceRoot` and
 *  `repoRoot` are spelled the same way (both paths, or both locators). */
export function thingFoldersInRepo(things: Thing[], workspaceRoot: string, repoRoot: string): Array<{ thing: Thing; folder: string }> {
  const repo = trim(repoRoot)
  const out: Array<{ thing: Thing; folder: string }> = []
  for (const thing of things) {
    const folder = trim(thing.folder).replace(/^\/+/, '')
    if (!folder) continue
    const absolute = `${trim(workspaceRoot)}/${folder}`
    if (absolute.startsWith(`${repo}/`)) out.push({ thing, folder: absolute.slice(repo.length + 1) })
  }
  // The deepest folder first, so a thing inside another folder that is a thing (never expected) still finds its own.
  return out.sort((a, b) => b.folder.length - a.folder.length)
}

/** One entry per file, except the files inside a thing's folder, which make one
 *  entry for the thing, where its first file was. A folder git lists whole
 *  (`planning/board/`) counts as inside it too. */
export function groupChangedThings<F extends ChangedFile>(files: F[], folders: Array<{ thing: Thing; folder: string }>): ChangeEntry<F>[] {
  const entries: ChangeEntry<F>[] = []
  const byThing = new Map<string, Extract<ChangeEntry<F>, { kind: 'thing' }>>()
  for (const file of files) {
    const path = trim(file.path)
    const owner = folders.find(({ folder }) => path === folder || path.startsWith(`${folder}/`))
    if (!owner) { entries.push({ kind: 'file', file }); continue }
    const key = `${owner.thing.kind}:${owner.thing.id}`
    const existing = byThing.get(key)
    if (existing) { existing.files.push(file); continue }
    const entry = { kind: 'thing' as const, thing: owner.thing, folder: owner.folder, files: [file] }
    byThing.set(key, entry)
    entries.push(entry)
  }
  return entries
}

/** The one letter a thing's row shows: the files' own when they agree, else M. */
export function thingStatusChar(chars: string[]): string {
  const distinct = [...new Set(chars.filter(char => char && char !== ' '))]
  return distinct.length === 1 ? distinct[0] : 'M'
}

/** How many entries Changes lists, a thing counting once however many of its files changed. */
export function changeEntryCount(files: ChangedFile[], folders: Array<{ thing: Thing; folder: string }>): number {
  return folders.length ? groupChangedThings(files, folders).length : files.length
}
