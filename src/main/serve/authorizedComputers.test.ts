// =============================================================================
// The server's computers (Remote Works Like Local REQ-019 AC1–AC3, REQ-018 AC1;
// INV-03). Test Plan T-U-23.4.22:
// remote-works-like-local §4.3.8
//
// Over made-up `authorized_keys` files in a temporary folder (never the real
// ~/.ssh, INV-08): marked lines listed as name and date; unmarked lines never
// listed or changed; Remove takes out one line and leaves every other byte; an
// unreadable file says so and nothing is removed.
// =============================================================================

import { appendFile, chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAuthorizedComputers, keyFingerprint, listAuthorizedComputers, removeComputerById, removeComputerByKey } from './authorizedComputers'

const LAPTOP = 'AAAAC3NzaC1lZDI1NTE5AAAAIExhcHRvcC1rZXktb2YtYS10ZXN0LTAwMDAwMDAwMDE='
const STUDIO = 'AAAAC3NzaC1lZDI1NTE5AAAAIFN0dWRpby1rZXktb2YtYS10ZXN0LTAwMDAwMDAwMDI='
const PERSON = 'AAAAC3NzaC1lZDI1NTE5AAAAIFBlcnNvbnMtb3duLWtleS1vZi1hLXRlc3QtMDAwMDM='

/** A file as a person might have it: their own lines, a comment, options, CRLF, no newline at the end. */
const FILE = [
  '# my keys',
  `ssh-ed25519 ${PERSON} sam@old-laptop`,
  `ssh-ed25519 ${LAPTOP} cooperate: Sam’s MacBook Pro, added 2026-12-14`,
  `from="10.0.0.*" ssh-ed25519 ${STUDIO} cooperate: Studio, added 2026-11-02`,
  `ssh-ed25519 ${STUDIO} cooperate: Studio, added 2026-11-02\r`,
  `ssh-ed25519 ${PERSON} cooperate notes, not a mark`,
].join('\n')

let dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs) { await chmod(dir, 0o700).catch(() => {}); await rm(dir, { recursive: true, force: true }) }
  dirs = []
})

describe('T-U-23.4.22 the server\'s marked computers', () => {
  it('lists marked lines as name and date; unmarked lines, and lines with options, are not listed (AC1, AC3)', () => {
    expect(listAuthorizedComputers(FILE)).toStrictEqual([
      { id: keyFingerprint(LAPTOP), name: 'Sam’s MacBook Pro', added: '2026-12-14' },
      { id: keyFingerprint(STUDIO), name: 'Studio', added: '2026-11-02' },
    ])
    expect(listAuthorizedComputers('')).toStrictEqual([])
  })

  it('Remove takes out that computer\'s marked line only; every other byte stays (AC2, INV-03)', () => {
    const { text, removed } = removeComputerById(FILE, keyFingerprint(LAPTOP))
    expect(removed).toBe(1)
    expect(text).toBe(FILE.replace(`ssh-ed25519 ${LAPTOP} cooperate: Sam’s MacBook Pro, added 2026-12-14\n`, ''))
    // The studio's marked line goes; its line with options (not ours to touch) stays, and so does the file's last line, with no newline added.
    const studio = removeComputerById(FILE, keyFingerprint(STUDIO))
    expect(studio.removed).toBe(1)
    expect(studio.text).toContain(`from="10.0.0.*" ssh-ed25519 ${STUDIO}`)
    expect(studio.text.endsWith('cooperate notes, not a mark')).toBe(true)
    // Nothing of an unknown id, or of a key on unmarked lines only.
    expect(removeComputerById(FILE, 'SHA256:nothing')).toStrictEqual({ text: FILE, removed: 0 })
    expect(removeComputerByKey(FILE, `ssh-ed25519 ${PERSON}`)).toStrictEqual({ text: FILE, removed: 0 })
  })

  it('a marked last line without a newline goes without touching the line before', () => {
    const text = `ssh-ed25519 ${PERSON} sam@old-laptop\nssh-ed25519 ${LAPTOP} cooperate: Laptop, added 2026-12-14`
    expect(removeComputerByKey(text, `ssh-ed25519 ${LAPTOP}`).text).toBe(`ssh-ed25519 ${PERSON} sam@old-laptop\n`)
  })

  it('the file: listed and changed in place with its mode; a missing file is no computers; an unreadable one says so and nothing is removed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'authorized-computers-'))
    dirs.push(dir)
    const path = join(dir, 'authorized_keys')
    const computers = createAuthorizedComputers({ path })
    await expect(computers.list()).resolves.toStrictEqual([])
    await expect(computers.remove(keyFingerprint(LAPTOP))).resolves.toBe(false)
    await writeFile(path, FILE, { mode: 0o600 })
    expect((await computers.list()).map(computer => computer.name)).toStrictEqual(['Sam’s MacBook Pro', 'Studio'])
    await expect(computers.removeKey(`ssh-ed25519 ${LAPTOP}`)).resolves.toBe(true)
    await expect(readFile(path, 'utf8')).resolves.toBe(removeComputerByKey(FILE, `ssh-ed25519 ${LAPTOP}`).text)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    await expect(computers.removeKey(`ssh-ed25519 ${LAPTOP}`)).resolves.toBe(false)

    await chmod(path, 0o000)
    await expect(computers.list()).rejects.toMatchObject({ reason: 'cant-read' })
    await expect(computers.remove(keyFingerprint(STUDIO))).rejects.toMatchObject({ reason: 'cant-read' })
    await chmod(path, 0o600)
    expect((await computers.list()).map(computer => computer.name)).toStrictEqual(['Studio'])
  })

  it('a linked file (dotfiles) stays a link: its target loses only the marked line, with its mode (INV-03; GAP-006)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'authorized-computers-'))
    dirs.push(dir)
    await mkdir(join(dir, 'dotfiles'))
    const target = join(dir, 'dotfiles', 'authorized_keys')
    const path = join(dir, 'authorized_keys')
    await writeFile(target, FILE, { mode: 0o600 })
    await symlink(target, path)
    await expect(createAuthorizedComputers({ path }).removeKey(`ssh-ed25519 ${LAPTOP}`)).resolves.toBe(true)
    expect((await lstat(path)).isSymbolicLink()).toBe(true)
    await expect(readFile(target, 'utf8')).resolves.toBe(removeComputerByKey(FILE, `ssh-ed25519 ${LAPTOP}`).text)
    expect((await stat(target)).mode & 0o777).toBe(0o600)
  })

  it('a line added while the change is written (another computer\'s set-up) is kept (INV-03; GAP-006)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'authorized-computers-'))
    dirs.push(dir)
    const path = join(dir, 'authorized_keys')
    await writeFile(path, `${FILE}\n`, { mode: 0o600 })
    const added = `ssh-ed25519 ${PERSON} cooperate: Studio iMac, added 2026-12-14\n`
    let adds = 1
    const computers = createAuthorizedComputers({ path, beforeReplace: async () => { if (adds-- > 0) await appendFile(path, added) } })
    await expect(computers.remove(keyFingerprint(LAPTOP))).resolves.toBe(true)
    await expect(readFile(path, 'utf8')).resolves.toBe(removeComputerByKey(`${FILE}\n${added}`, `ssh-ed25519 ${LAPTOP}`).text)
    // A file that never stops changing is not written over.
    await expect(createAuthorizedComputers({ path, beforeReplace: () => appendFile(path, '# more\n') }).remove(keyFingerprint(STUDIO))).rejects.toMatchObject({ reason: 'cant-write' })
    expect((await computers.list()).map(computer => computer.name)).toStrictEqual(['Studio', 'Studio iMac'])
  })
})
