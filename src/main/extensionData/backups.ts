// =============================================================================
// Copies of an item from before each upgrade (REQ-046):
// `.cooperate/extensions/<extension>/.backups/<item id>/<formatVersion>-<timestamp>/`,
// the five most recent kept. `backups.json` beside them maps ids to folders.
// =============================================================================

import { BACKUPS_KEPT, EXTENSION_DATA_DIR } from '../../shared/extensionData'
import type { ItemFs } from './itemFs'
import { hexId } from './records'

export interface BackupInfo { id: string; folder: string; formatVersion: number; at: string }

export const BACKUPS_DIR = '.backups'
const INDEX_FILE = 'backups.json'
const FOLDER_NAME = /^(\d+)-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z(?:-\d+)?$/

export function backupsDir(fs: ItemFs, workspacePath: string, extension: string, itemId: string): string {
  return fs.join(workspacePath, ...EXTENSION_DATA_DIR.split('/'), extension, BACKUPS_DIR, itemId)
}

const newBackupId = (taken: readonly BackupInfo[]): string => {
  for (;;) {
    const id = `bk_${hexId()}`
    if (!taken.some(backup => backup.id === id)) return id
  }
}

const newestFirst = (backups: BackupInfo[]): BackupInfo[] => [...backups].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.folder < b.folder ? 1 : -1))

async function readIndex(fs: ItemFs, dir: string): Promise<BackupInfo[]> {
  try {
    const parsed: unknown = JSON.parse((await fs.readText(fs.join(dir, INDEX_FILE))) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry): entry is BackupInfo => !!entry && typeof entry === 'object' && typeof (entry as BackupInfo).id === 'string'
      && typeof (entry as BackupInfo).folder === 'string' && typeof (entry as BackupInfo).formatVersion === 'number' && typeof (entry as BackupInfo).at === 'string')
  } catch { return [] }
}

/** The backups that are really there, newest first. Folders without an id get one; ids without a folder go. */
export async function listBackups(fs: ItemFs, dir: string): Promise<BackupInfo[]> {
  const folders = (await fs.list(dir)).filter(entry => entry.isDirectory && FOLDER_NAME.test(entry.name)).map(entry => entry.name)
  if (folders.length === 0) return []
  const index = await readIndex(fs, dir)
  const backups = index.filter(backup => folders.includes(backup.folder))
  let changed = backups.length !== index.length
  for (const folder of folders) {
    if (backups.some(backup => backup.folder === folder)) continue
    const match = FOLDER_NAME.exec(folder)!
    backups.push({ id: newBackupId(backups), folder, formatVersion: Number(match[1]), at: `${match[2]}-${match[3]}-${match[4]}T${match[5]}:${match[6]}:${match[7]}Z` })
    changed = true
  }
  const sorted = newestFirst(backups)
  if (changed) await fs.writeText(fs.join(dir, INDEX_FILE), `${JSON.stringify(sorted, null, 2)}\n`).catch(() => undefined)
  return sorted
}

/** Copy `sourceFolder` in as a new backup, and keep only the newest five. */
export async function addBackup(fs: ItemFs, dir: string, sourceFolder: string, formatVersion: number, at: string): Promise<BackupInfo> {
  const existing = await listBackups(fs, dir)
  const stamp = `${at.slice(0, 19).replace(/[-:]/g, '')}Z`
  let folder = `${formatVersion}-${stamp}`
  for (let number = 2; existing.some(backup => backup.folder === folder) || (await fs.kind(fs.join(dir, folder))) !== null; number += 1) folder = `${formatVersion}-${stamp}-${number}`
  await fs.copyDir(sourceFolder, fs.join(dir, folder))
  const backup: BackupInfo = { id: newBackupId(existing), folder, formatVersion, at }
  const all = newestFirst([...existing, backup])
  for (const old of all.slice(BACKUPS_KEPT)) await fs.remove(fs.join(dir, old.folder))
  await fs.writeText(fs.join(dir, INDEX_FILE), `${JSON.stringify(all.slice(0, BACKUPS_KEPT), null, 2)}\n`)
  return backup
}
