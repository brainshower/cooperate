// T-U-23.4.12: a server's folders before joining (Remote Works Like Local REQ-009, and the
// workspace made in a folder, REQ-010 AC2, AC3, AC6). Test Plan:
// remote-works-like-local §4.2.2. Everything is in a temporary folder of the test's own.
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { checkFolder, folderNameAllowed, homeFolder, listFolders, makeFolder, makeWorkspaceFolder } from './serverFolders'

let root = ''
const runsAsRoot = process.getuid?.() === 0

beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'server-folders-')) })
afterEach(async () => {
  await chmod(root, 0o700).catch(() => {})
  await rm(root, { recursive: true, force: true })
})

async function workspaceIn(folder: string): Promise<void> {
  await mkdir(path.join(folder, PROJECT_DIR), { recursive: true })
  await writeFile(path.join(folder, PROJECT_DIR, 'workspace.json'), '{"version":1,"name":"x","color":""}')
}

describe('T-U-23.4.12 the server\'s folders before joining (REQ-009)', () => {
  it('gives the account\'s home folder (AC1)', () => {
    expect(homeFolder(() => '/home/sam')).toBe('/home/sam')
  })

  it('lists folders only, sorted by name, hidden ones left out, each with its workspace mark (AC2, AC6)', async () => {
    for (const name of ['website-redesign', 'Archive', 'notes', '.hidden', '10-later', '2-sooner']) await mkdir(path.join(root, name))
    await writeFile(path.join(root, 'a-file.txt'), 'x')
    await workspaceIn(path.join(root, 'website-redesign'))
    const answer = await listFolders(root)
    expect(answer).toStrictEqual({
      ok: true,
      truncated: false,
      folders: [
        { name: '2-sooner', path: path.join(root, '2-sooner'), hasWorkspace: false },
        { name: '10-later', path: path.join(root, '10-later'), hasWorkspace: false },
        { name: 'Archive', path: path.join(root, 'Archive'), hasWorkspace: false },
        { name: 'notes', path: path.join(root, 'notes'), hasWorkspace: false },
        { name: 'website-redesign', path: path.join(root, 'website-redesign'), hasWorkspace: true },
      ],
    })
  })

  it('checks only that folder: a workspace above or below doesn\'t mark it (AC5)', async () => {
    await workspaceIn(root)
    const middle = path.join(root, 'middle')
    await mkdir(path.join(middle, 'below'), { recursive: true })
    await workspaceIn(path.join(middle, 'below'))
    await expect(checkFolder(middle)).resolves.toStrictEqual({ ok: true, hasWorkspace: false })
    await expect(checkFolder(path.join(middle, 'below'))).resolves.toStrictEqual({ ok: true, hasWorkspace: true })
    // A `.cooperate` folder with no saved workspace in it isn't a workspace.
    await mkdir(path.join(middle, PROJECT_DIR))
    await expect(checkFolder(middle)).resolves.toStrictEqual({ ok: true, hasWorkspace: false })
  })

  it('follows a link to a folder, as the system dialog does, and leaves out a link to a file', async () => {
    await mkdir(path.join(root, 'real'))
    await writeFile(path.join(root, 'file.txt'), 'x')
    await symlink(path.join(root, 'real'), path.join(root, 'linked'))
    await symlink(path.join(root, 'file.txt'), path.join(root, 'file-link'))
    const answer = await listFolders(root)
    expect(answer.ok && answer.folders.map(folder => folder.name)).toStrictEqual(['linked', 'real'])
  })

  it.skipIf(runsAsRoot)('says "can\'t open" for a folder the account can\'t read, not an empty list (AC3)', async () => {
    const locked = path.join(root, 'locked')
    await mkdir(locked)
    await chmod(locked, 0o000)
    try {
      await expect(listFolders(locked)).resolves.toStrictEqual({ ok: false, reason: 'cant-open' })
    } finally {
      await chmod(locked, 0o700)
    }
  })

  it('says "not found" for a folder that isn\'t there or isn\'t absolute', async () => {
    await expect(listFolders(path.join(root, 'gone'))).resolves.toStrictEqual({ ok: false, reason: 'not-found' })
    await expect(listFolders('relative/folder')).resolves.toStrictEqual({ ok: false, reason: 'not-found' })
    await expect(checkFolder(path.join(root, 'gone'))).resolves.toStrictEqual({ ok: false, reason: 'not-found' })
  })

  it('makes a folder and returns its path (AC4)', async () => {
    const answer = await makeFolder(root, 'website-redesign')
    expect(answer).toStrictEqual({ ok: true, path: path.join(root, 'website-redesign') })
    expect(existsSync(path.join(root, 'website-redesign'))).toBe(true)
  })

  it('refuses a name that exists, or one that isn\'t allowed, with the reason (AC4)', async () => {
    await mkdir(path.join(root, 'taken'))
    await expect(makeFolder(root, 'taken')).resolves.toStrictEqual({ ok: false, reason: 'exists' })
    for (const bad of ['', '  padded ', 'a/b', '..', '.hidden', 'x\u0000y', 'x'.repeat(256), 42]) {
      await expect(makeFolder(root, bad)).resolves.toStrictEqual({ ok: false, reason: 'bad-name' })
    }
    expect(folderNameAllowed('Quarterly report 2026')).toBe(true)
    await expect(makeFolder(path.join(root, 'gone'), 'x')).resolves.toStrictEqual({ ok: false, reason: 'not-found' })
  })

  it.skipIf(runsAsRoot)('refuses to make a folder where the account can\'t write (AC4)', async () => {
    const readOnly = path.join(root, 'read-only')
    await mkdir(readOnly)
    await chmod(readOnly, 0o500)
    try {
      await expect(makeFolder(readOnly, 'new')).resolves.toStrictEqual({ ok: false, reason: 'cant-write' })
    } finally {
      await chmod(readOnly, 0o700)
    }
  })
})

describe('T-U-23.4.12 a workspace made in a folder on the server (REQ-010 AC2, AC3, AC6)', () => {
  it('writes .cooperate/workspace.json named after the folder, at once', async () => {
    const folder = path.join(root, 'website-redesign')
    await mkdir(folder)
    await expect(makeWorkspaceFolder(folder)).resolves.toStrictEqual({ ok: true, made: true })
    const saved = JSON.parse(await readFile(path.join(folder, PROJECT_DIR, 'workspace.json'), 'utf8'))
    expect(saved).toStrictEqual({ version: 1, name: 'website-redesign', color: '' })
    expect(existsSync(path.join(folder, PROJECT_DIR, '.gitignore'))).toBe(true)
    await expect(checkFolder(folder)).resolves.toStrictEqual({ ok: true, hasWorkspace: true })
  })

  it('leaves a saved workspace as it is (it opens as saved)', async () => {
    const folder = path.join(root, 'saved')
    await mkdir(folder)
    await workspaceIn(folder)
    await expect(makeWorkspaceFolder(folder)).resolves.toStrictEqual({ ok: true, made: false })
    await expect(readFile(path.join(folder, PROJECT_DIR, 'workspace.json'), 'utf8')).resolves.toBe('{"version":1,"name":"x","color":""}')
  })

  it.skipIf(runsAsRoot)('fails with "can\'t write" and makes nothing in a folder it can\'t write', async () => {
    const folder = path.join(root, 'read-only')
    await mkdir(folder)
    await chmod(folder, 0o500)
    try {
      await expect(makeWorkspaceFolder(folder)).resolves.toStrictEqual({ ok: false, reason: 'cant-write' })
      expect(existsSync(path.join(folder, PROJECT_DIR))).toBe(false)
    } finally {
      await chmod(folder, 0o700)
    }
  })

  it('says "not found" for a folder removed since it was chosen', async () => {
    await expect(makeWorkspaceFolder(path.join(root, 'vanished'))).resolves.toStrictEqual({ ok: false, reason: 'not-found' })
  })
})
