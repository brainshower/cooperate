// Test Plan: optimization-capture §4.1.2, optimization-capture §4.1.3
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, vi, test } from 'vitest'
import { fileManagerLabel } from '../../renderer/lib/fileManagerLabel'
import { englishT } from '../../shared/i18n'
import { journalFolderNotes, journalFolderWritable, suggestedJournalFolder } from './folderChecks'

vi.mock('../logger', () => ({ default: { warn: vi.fn() } }))

test('T-U-24.1.04 uses the platform’s home and reveal label, and accepts a writable git folder outside the profile', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-folder-choices-'))
  try {
    const home = path.join(root, 'home')
    const repo = path.join(root, 'synthetic-project')
    await Promise.all([mkdir(home), mkdir(repo)])
    const suggested = suggestedJournalFolder(home)
    expect(suggested).toBe(path.join(home, 'CoOperate Harness Journal'))
    execFileSync('git', ['init', '--quiet', repo], { cwd: root })
    await expect(journalFolderWritable(repo)).resolves.toBe(true)
    await expect(journalFolderWritable(suggested)).resolves.toBe(false)
    await writeFile(suggested, 'existing fixture file')
    await expect(journalFolderWritable(suggested)).resolves.toBe(false)
    await expect(journalFolderWritable('relative')).resolves.toBe(false)
    expect(fileManagerLabel(englishT, 'darwin')).toBe('Reveal in Finder')
    expect(fileManagerLabel(englishT, 'linux')).toBe('Open Containing Folder')
    expect(fileManagerLabel(englishT, 'win32')).toBe('Reveal in File Explorer')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.05 records cloud providers by platform and reports workspace and git notes without leaking paths', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-folder-notes-'))
  try {
    const home = path.join(root, 'home')
    const alias = path.join(root, 'home-alias')
    await mkdir(home)
    await symlink(home, alias, 'junction')
    const providerFolders = [
      ['Dropbox', 'Dropbox'],
      ['Google Drive', 'Google Drive'],
      ['OneDrive', 'OneDrive'],
      [path.join('Library', 'Mobile Documents'), 'iCloud Drive'],
      [path.join('Library', 'CloudStorage', 'GoogleDrive-fixture'), 'Google Drive'],
    ]
    for (const [subpath, provider] of providerFolders) {
      const folder = path.join(home, subpath, 'synthetic-journal')
      await mkdir(folder, { recursive: true })
      await expect(journalFolderNotes(folder, alias, 'darwin', [])).resolves.toStrictEqual([{ kind: 'cloud-sync', provider }])
      if (subpath.startsWith('Library')) await expect(journalFolderNotes(folder, alias, 'linux', [])).resolves.toStrictEqual([])
      else for (const platform of ['linux', 'win32'] as const) {
        await expect(journalFolderNotes(folder, alias, platform, [])).resolves.toStrictEqual([{ kind: 'cloud-sync', provider }])
      }
    }
    const workspace = path.join(home, 'Dropbox', 'synthetic-journal')
    execFileSync('git', ['init', '--quiet', workspace], { cwd: root })
    execFileSync('git', ['-C', workspace, 'remote', 'add', 'origin', 'https://example.invalid/synthetic-repository'], { cwd: root })
    await expect(journalFolderNotes(workspace, alias, 'darwin', [{ name: 'Fixture workspace', rootPath: path.join(alias, 'Dropbox', 'synthetic-journal') }])).resolves
      .toStrictEqual([{ kind: 'in-workspace', workspace: 'Fixture workspace' }, { kind: 'git-remote' }, { kind: 'cloud-sync', provider: 'Dropbox' }])
    await expect(journalFolderNotes(home, alias, 'darwin', [])).resolves.toStrictEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.05 with git missing there is no git note and one log line however often the folder is checked', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-folder-no-git-'))
  const pathBefore = process.env.PATH
  try {
    const { default: log } = await import('../logger')
    vi.mocked(log.warn).mockClear()
    const folder = path.join(root, 'journal')
    await mkdir(folder)
    process.env.PATH = path.join(root, 'no-binaries')
    for (let i = 0; i < 3; i++) await expect(journalFolderNotes(folder, path.join(root, 'home'), 'linux', [])).resolves.toStrictEqual([])
    expect(vi.mocked(log.warn).mock.calls).toStrictEqual([['[journal] folder-git-check-failed']])
  } finally {
    process.env.PATH = pathBefore
    await rm(root, { recursive: true, force: true })
  }
})
