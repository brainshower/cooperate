// The workspace data check (scripts/workspace-data-guard.mjs; Remote Works Like Local, phase 23
// sub-phase 4, REQ-007 AC1, AC2). Test Plan §4.1.7, T-U-23.4.09:
// remote-works-like-local
// Made-up source files are measured against a made-up listing; the last case reads this tree
// and the real listing.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { measure, problems, sourceFiles } from './workspace-data-guard.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const EARLY_RETURN = `export async function listNotes(rootPath: string) {
  if (!isLocalLocator(rootPath)) return []
  return readNotes(rootPath)
}\n`
const LISTING = {
  dataPaths: ['src/main/notes/noteService.ts'],
  localBranches: { 'src/main/ipc/dialogs.ts': { count: 1, reason: 'Local by nature: the system file picker.' } },
  fsImports: { 'src/main/notes/noteFiles.ts': 1 },
}

describe('T-U-23.4.09 the workspace data check', () => {
  it('fails a local-only early return in a data path, and in a new file that isn\'t listed', () => {
    const counts = measure([['src/main/notes/noteService.ts', EARLY_RETURN], ['src/main/notes/noteShelf.ts', EARLY_RETURN]])
    expect(problems(counts, LISTING)).toStrictEqual([
      'src/main/notes/noteService.ts: 1 local-only branch(es) in a workspace data path; ask the server instead',
      'src/main/notes/noteShelf.ts: 1 new local-only branch(es) (isLocalLocator, localFolderOf); go through the workspace\'s server, or list it with why it is local by nature',
    ])
  })

  it('passes a listed exception within its count, and fails one above it, or listed with no reason', () => {
    const picker = 'if (!isLocalLocator(filePath)) throw new Error(remoteFile)\n'
    expect(problems(measure([['src/main/ipc/dialogs.ts', picker]]), LISTING)).toStrictEqual([])
    expect(problems(measure([['src/main/ipc/dialogs.ts', picker + picker]]), LISTING)).toStrictEqual(['src/main/ipc/dialogs.ts: 2 local-only branches, 1 listed; go through the workspace\'s server'])
    expect(problems(measure([['src/main/ipc/dialogs.ts', picker]]), { ...LISTING, localBranches: { 'src/main/ipc/dialogs.ts': { count: 1, reason: ' ' } } }))
      .toStrictEqual(['src/main/ipc/dialogs.ts: listed with no reason'])
  })

  it('refuses a data path listed as an exception', () => {
    const listing = { ...LISTING, localBranches: { ...LISTING.localBranches, 'src/main/notes/noteService.ts': { count: 1, reason: 'Easier' } } }
    expect(problems(measure([]), listing)).toStrictEqual(['src/main/notes/noteService.ts is a workspace data path: it can\'t be listed as an exception'])
  })

  it('counts each way of importing node fs against the file\'s ceiling; a new file\'s is 0', () => {
    const reads = "import fs from 'node:fs/promises'\nimport { readFileSync } from 'fs'\nconst more = await import('node:fs')\nconst old = require('fs/promises')\n"
    expect(measure([['src/main/notes/noteFiles.ts', reads]]).fsImports).toStrictEqual({ 'src/main/notes/noteFiles.ts': 4 })
    expect(problems(measure([['src/main/notes/noteFiles.ts', "import fs from 'node:fs'\n"]]), LISTING)).toStrictEqual([])
    expect(problems(measure([['src/main/notes/noteFiles.ts', reads]]), LISTING)).toStrictEqual(['src/main/notes/noteFiles.ts: 4 node fs import(s), ceiling 1; read workspace data through the runtime'])
    expect(problems(measure([['src/main/notes/noteDraft.ts', "import { writeFile } from 'node:fs/promises'\n"]]), LISTING))
      .toStrictEqual(['src/main/notes/noteDraft.ts: 1 node fs import(s), ceiling 0; read workspace data through the runtime'])
    expect(measure([['src/main/notes/noteFiles.ts', "import { fsWatch } from './fsWatcher'\nimport x from 'fs-extra'\n"]]).fsImports).toStrictEqual({})
  })

  it('counts localFolderOf, the helper that wraps isLocalLocator, as a local-only branch: a data path needs it listed with a reason, another file in localBranches (GAP-001)', () => {
    const helperRefusal = `export async function listNotes(rootPath: string) {
  const root = localFolderOf(rootPath)
  if (!root) throw new Error('local only')
  return readNotes(root)
}\n`
    expect(measure([['src/main/notes/noteService.ts', helperRefusal]])).toMatchObject({ localBranches: { 'src/main/notes/noteService.ts': 1 }, localFolders: { 'src/main/notes/noteService.ts': 1 } })
    // Unlisted: fails, in a data path and in any other file.
    expect(problems(measure([['src/main/notes/noteService.ts', helperRefusal], ['src/main/notes/noteShelf.ts', helperRefusal]]), LISTING)).toStrictEqual([
      'src/main/notes/noteService.ts: 1 localFolderOf call(s) in a workspace data path, none listed; ask the server first, then list it with why',
      'src/main/notes/noteShelf.ts: 1 new local-only branch(es) (isLocalLocator, localFolderOf); go through the workspace\'s server, or list it with why it is local by nature',
    ])
    // Listed for the data path with why the server is asked first: passes within its count, fails above it or with no reason.
    const listed = { ...LISTING, dataPathLocalFolders: { 'src/main/notes/noteService.ts': { count: 1, reason: 'The served route is asked first.' } } }
    expect(problems(measure([['src/main/notes/noteService.ts', helperRefusal]]), listed)).toStrictEqual([])
    expect(problems(measure([['src/main/notes/noteService.ts', helperRefusal + helperRefusal]]), listed))
      .toStrictEqual(['src/main/notes/noteService.ts: 2 localFolderOf calls in a workspace data path, 1 listed; ask the server instead'])
    expect(problems(measure([['src/main/notes/noteService.ts', helperRefusal]]), { ...listed, dataPathLocalFolders: { 'src/main/notes/noteService.ts': { count: 1, reason: '' } } }))
      .toStrictEqual(['src/main/notes/noteService.ts: listed with no reason'])
    // Listing localFolderOf doesn't let isLocalLocator into a data path.
    expect(problems(measure([['src/main/notes/noteService.ts', helperRefusal + EARLY_RETURN]]), listed))
      .toStrictEqual(['src/main/notes/noteService.ts: 1 local-only branch(es) in a workspace data path; ask the server instead'])
    // Only data paths go in dataPathLocalFolders.
    expect(problems(measure([]), { ...LISTING, dataPathLocalFolders: { 'src/main/notes/noteShelf.ts': { count: 1, reason: 'Easier' } } }))
      .toStrictEqual(['src/main/notes/noteShelf.ts is not a workspace data path: list its local-only branches in localBranches'])
    // The helper's own definition is not a branch.
    expect(measure([['src/main/workspaceFolder.ts', 'export function localFolderOf(rootPath: string) {\n  if (!isLocalLocator(rootPath)) return undefined\n}\n']]).localBranches)
      .toStrictEqual({ 'src/main/workspaceFolder.ts': 1 })
  })

  it('this tree: no isLocalLocator in the data paths of boards, maps, artifacts, search and the voice log, their localFolderOf calls each listed with a reason; the check passes', () => {
    const listing = JSON.parse(readFileSync(path.join(root, 'scripts', 'eslint-rules', 'workspace-data-exceptions.json'), 'utf8'))
    const counts = measure(sourceFiles(root).map(file => [file, readFileSync(path.join(root, file), 'utf8')]))
    expect(listing.dataPaths.filter(file => (counts.localBranches[file] ?? 0) > (counts.localFolders[file] ?? 0))).toStrictEqual([])
    expect(listing.dataPaths.length).toBeGreaterThanOrEqual(13)
    const folders = Object.fromEntries(listing.dataPaths.filter(file => counts.localFolders[file]).map(file => [file, counts.localFolders[file]]))
    expect(folders).toStrictEqual({
      'src/main/artifacts/artifactService.ts': 2,
      'src/main/boards/boardService.ts': 1,
      'src/main/maps/mapService.ts': 1,
      'src/main/search/boardMapSearchScope.ts': 1,
      'src/main/search/extensionSearchScope.ts': 1,
      'src/main/voice/turnLog.ts': 1,
    })
    expect(Object.fromEntries(Object.entries(listing.dataPathLocalFolders).map(([file, listed]) => [file, listed.count]))).toStrictEqual(folders)
    expect(problems(counts, listing)).toStrictEqual([])
  })
})
