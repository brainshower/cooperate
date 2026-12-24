// =============================================================================
// This computer's key (Remote Works Like Local REQ-017 AC1, AC3, AC8). Test Plan
// T-U-23.4.20:
// remote-works-like-local §4.3.6
//
// Made by the real `ssh-keygen` in a temporary data folder (never ~/.ssh,
// INV-08), with `safeStorage` stubbed: one ed25519 key made once, its secret
// half locked with a passphrase kept only as ciphertext; no safeStorage, nothing
// made; and the mark's text.
// =============================================================================

import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { canKeepComputerKey, computerKeyPaths, ensureComputerKey, readComputerKey, runKeygen, type SecretBox } from './computerKey'
import { keyMark, markedKeyLine } from '../serve/authorizedComputers'

/** A stand-in for safeStorage: "encrypts" by reversing and marking, so the file never holds the passphrase as is. */
function box(available = true): SecretBox & { sealed: string[] } {
  const sealed: string[] = []
  return {
    sealed,
    isEncryptionAvailable: () => available,
    encryptString: text => { sealed.push(text); return Buffer.from(`sealed:${[...text].reverse().join('')}`) },
    decryptString: data => [...data.toString().replace(/^sealed:/, '')].reverse().join(''),
  }
}

let dirs: string[] = []
const dataDir = async () => { const dir = await mkdtemp(join(tmpdir(), 'computer-key-')); dirs.push(dir); return dir }
afterEach(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  dirs = []
})

describe('T-U-23.4.20 this computer\'s key', () => {
  it('is one ed25519 key made once in the data folder, locked with a passphrase kept only through safeStorage (AC1)', async () => {
    const dir = await dataDir()
    const secrets = box()
    // The real ssh-keygen, watched: its arguments never hold the passphrase (GAP-007).
    const argsSeen: string[][] = []
    const key = await ensureComputerKey({ dataDir: dir, safeStorage: secrets, keygen: (args, passphrase) => { argsSeen.push(args); return runKeygen(args, passphrase) } })
    const paths = computerKeyPaths(dir)
    expect(argsSeen).toHaveLength(1)
    expect(argsSeen[0].join(' ')).not.toContain(key.passphrase)
    expect(argsSeen[0]).not.toContain('-N')
    expect(key.keyPath).toBe(join(dir, 'ssh', 'cooperate_ed25519'))
    expect(key.publicKey).toMatch(/^ssh-ed25519 [A-Za-z0-9+/=]+$/)
    expect((await stat(paths.dir)).mode & 0o777).toBe(0o700)
    expect((await stat(paths.key)).mode & 0o777).toBe(0o600)
    // Locked: the passphrase unlocks it, and no passphrase doesn't.
    expect(execFileSync('ssh-keygen', ['-y', '-P', key.passphrase, '-f', paths.key], { encoding: 'utf8' }).trim().split(/\s+/).slice(0, 2).join(' ')).toBe(key.publicKey)
    expect(() => execFileSync('ssh-keygen', ['-y', '-P', '', '-f', paths.key], { stdio: 'pipe' })).toThrow()
    // Kept only as safeStorage's ciphertext.
    expect(secrets.sealed).toStrictEqual([key.passphrase])
    const kept = await readFile(paths.secret, 'utf8')
    expect(kept).not.toContain(key.passphrase)
    expect((await stat(paths.secret)).mode & 0o777).toBe(0o600)
    // One per computer: asked again, the same key.
    const again = await ensureComputerKey({ dataDir: dir, safeStorage: secrets })
    expect(again).toStrictEqual(key)
    expect(secrets.sealed).toHaveLength(1)
  }, 30_000)

  it('deleted on this computer, it is made again on the next sign-in (REQ-017 failure modes)', async () => {
    const dir = await dataDir()
    const first = await ensureComputerKey({ dataDir: dir, safeStorage: box() })
    await rm(first.keyPath)
    await expect(readComputerKey({ dataDir: dir, safeStorage: box() })).resolves.toBeNull()
    const second = await ensureComputerKey({ dataDir: dir, safeStorage: box() })
    expect(second.publicKey).not.toBe(first.publicKey)
  }, 30_000)

  it('without safeStorage nothing is made or saved, and the stop says this computer can\'t keep a key (AC8)', async () => {
    const dir = await dataDir()
    const secrets = box(false)
    expect(canKeepComputerKey({ safeStorage: secrets })).toBe(false)
    await expect(ensureComputerKey({ dataDir: dir, safeStorage: secrets })).rejects.toMatchObject({ code: 'secure-storage-unavailable' })
    await expect(readdir(dir)).resolves.toStrictEqual([])
  })

  it('the mark: "cooperate: <computer name>, added <YYYY-MM-DD>" on the key\'s own line (AC3)', () => {
    expect(keyMark('Sam’s MacBook Pro', new Date(2026, 11, 14, 23, 30))).toBe('cooperate: Sam’s MacBook Pro, added 2026-12-14')
    expect(keyMark('studio\nbox', new Date(2026, 0, 5))).toBe('cooperate: studio box, added 2026-01-05')
    expect(markedKeyLine('ssh-ed25519 AAAAC3Nza cooperate', 'Sam’s MacBook Pro', new Date(2026, 11, 14)))
      .toBe('ssh-ed25519 AAAAC3Nza cooperate: Sam’s MacBook Pro, added 2026-12-14')
  })
})
