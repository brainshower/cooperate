import { constants } from 'node:fs'
import { access, lstat, readdir, realpath } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import log from '../logger'
import { BRAND } from '../../shared/brand'
import type { CaptureFolderNote } from '../../shared/optimizationCapture'
import { checkJournalFolder } from './journalAssets'

const git = promisify(execFile)
let reportedGitCheckFailure = false

export const suggestedJournalFolder = (home: string) => path.join(home, BRAND.name + ' Harness Journal')

function contains(root: string, file: string): boolean {
  const rel = path.relative(root, file)
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

export async function journalFolderWritable(folder: string): Promise<boolean> {
  if (!path.isAbsolute(folder)) return false
  try {
    const canonical = await realpath(folder)
    if (!(await lstat(canonical)).isDirectory()) return false
    await access(canonical, constants.W_OK | constants.X_OK)
    await checkJournalFolder(canonical)
    return true
  } catch { return false }
}

export async function journalFolderNotes(folder: string, home: string, platform: NodeJS.Platform, workspaces: { name: string; rootPath: string }[]) {
  const notes: CaptureFolderNote[] = []
  const canonical = await realpath(folder).catch(() => folder)
  for (const workspace of workspaces) {
    if (!path.isAbsolute(workspace.rootPath)) continue
    const root = await realpath(workspace.rootPath).catch(() => workspace.rootPath)
    if (contains(root, canonical)) { notes.push({ kind: 'in-workspace', workspace: workspace.name }); break }
  }
  try {
    const { stdout } = await git('git', ['-C', canonical, 'config', '--name-only', '--get-regexp', '^remote\\..*\\.url$'],
      { timeout: 750, maxBuffer: 16384, windowsHide: true })
    if (stdout.trim()) notes.push({ kind: 'git-remote' })
  } catch (error) {
    const code = (error as { code?: string | number }).code
    if (!reportedGitCheckFailure && code !== 1 && code !== 128) {
      reportedGitCheckFailure = true
      log.warn('[journal] folder-git-check-failed')
    }
  }

  const canonicalHome = await realpath(home).catch(() => home)
  const roots = new Map<string, string>([
    [path.join(canonicalHome, 'Dropbox'), 'Dropbox'],
    [path.join(canonicalHome, 'Google Drive'), 'Google Drive'],
    [path.join(canonicalHome, 'OneDrive'), 'OneDrive'],
  ])
  if (platform === 'darwin') {
    roots.set(path.join(canonicalHome, 'Library', 'Mobile Documents'), 'iCloud Drive')
    const cloud = path.join(canonicalHome, 'Library', 'CloudStorage')
    const canonicalCloud = await realpath(cloud).catch(() => cloud)
    if (contains(canonicalCloud, canonical)) {
      for (const name of await readdir(canonicalCloud).catch(() => [])) {
        const provider = /googledrive/i.test(name) ? 'Google Drive'
          : /dropbox/i.test(name) ? 'Dropbox' : /onedrive/i.test(name) ? 'OneDrive' : undefined
        if (provider) roots.set(path.join(canonicalCloud, name), provider)
      }
    }
  }
  for (const [root, provider] of roots) {
    const canonicalRoot = await realpath(root).catch(() => root)
    if (contains(canonicalRoot, canonical)) { notes.push({ kind: 'cloud-sync', provider }); break }
  }
  return notes
}
