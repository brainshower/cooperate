// =============================================================================
// This computer's key (Remote Works Like Local REQ-017; Spec §7.5). One ed25519
// key per computer, for every server: `<data folder>/ssh/cooperate_ed25519`
// (+ `.pub`), its secret half locked with a random passphrase that is kept only
// through `safeStorage` (`computer-key.json`, the ciphertext). Made by OpenSSH's
// own `ssh-keygen` (ASSUMPTION-01) the first time a sign-in needs it, and made
// again if it was deleted.
//
// When `safeStorage` can't encrypt, nothing is made or saved (AC8): the caller
// stops adding the server with "this computer can't keep a key safely".
//
// `ssh-keygen` gets the passphrase through the askpass relay (askpassRelay.ts),
// never in its arguments, where any process on this computer could read it
// while the key is made (GAP-007). OpenSSH 8.4 or later asks through askpass
// when `SSH_ASKPASS_REQUIRE=force`.
// =============================================================================

import { execFile } from 'node:child_process'
import { openAskpassRelay } from './askpassRelay'
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { BRAND } from '../../shared/brand'
import { MessageError } from '../../shared/i18n/messageError'
import { writeJsonAtomic } from '../writeJsonAtomic'

export const COMPUTER_KEY_NAME = `${BRAND.pinned.cliCommand}_ed25519`
/** The code a missing `safeStorage` stops with (as sshSecretStore.ts). */
export const SECURE_STORAGE_UNAVAILABLE = 'secure-storage-unavailable'

export interface SecretBox {
  isEncryptionAvailable(): boolean
  encryptString(text: string): Buffer
  decryptString(data: Buffer): string
}

/** Runs `ssh-keygen` with these arguments; its passphrase questions are answered with `passphrase`. */
export type RunKeygen = (args: string[], passphrase: string) => Promise<void>

export interface ComputerKeyDeps {
  /** This computer's data folder (`app.getPath('userData')`, a test's own folder). */
  dataDir: string
  safeStorage: SecretBox
  /** Runs `ssh-keygen` with these arguments. */
  keygen?: RunKeygen
  /** The passphrase for a new key. */
  newPassphrase?: () => string
}

export interface ComputerKey {
  /** The secret half's path (what `-i` gets). */
  keyPath: string
  /** The public half, `ssh-ed25519 AAAA…` (no comment). */
  publicKey: string
  /** The passphrase that unlocks it: in memory only, never logged. */
  passphrase: string
}

export function computerKeyPaths(dataDir: string): { dir: string; key: string; pub: string; secret: string } {
  const dir = join(dataDir, 'ssh')
  return { dir, key: join(dir, COMPUTER_KEY_NAME), pub: join(dir, `${COMPUTER_KEY_NAME}.pub`), secret: join(dir, 'computer-key.json') }
}

export const runKeygen: RunKeygen = async (args, passphrase) => {
  // Both questions ("Enter passphrase", "Enter same passphrase again") get the passphrase.
  const relay = await openAskpassRelay(async () => passphrase)
  try {
    await new Promise<void>((resolve, reject) => {
      execFile('ssh-keygen', args, { timeout: 30_000, cwd: relay.cwd, env: { ...process.env, ...relay.env } }, error => error ? reject(error) : resolve())
    })
  } finally {
    await relay.close()
  }
}

export function cantKeepKeyError(): MessageError {
  return new MessageError({ key: 'workspace:runtime.errors.sshKey.secureStorageUnavailable' }, SECURE_STORAGE_UNAVAILABLE)
}

/** The public half's `type base64`, without the comment. */
function publicPart(text: string): string | null {
  const [type, blob] = text.trim().split(/\s+/)
  return type && blob ? `${type} ${blob}` : null
}

/** This computer's key as it is now, or null when there is none whole (or it can't be unlocked here). */
export async function readComputerKey(deps: ComputerKeyDeps): Promise<ComputerKey | null> {
  const paths = computerKeyPaths(deps.dataDir)
  try {
    const [pub, secret] = await Promise.all([readFile(paths.pub, 'utf8'), readFile(paths.secret, 'utf8'), readFile(paths.key)])
    const publicKey = publicPart(pub)
    const sealed = (JSON.parse(secret) as { passphrase?: unknown }).passphrase
    if (!publicKey || typeof sealed !== 'string' || !deps.safeStorage.isEncryptionAvailable()) return null
    return { keyPath: paths.key, publicKey, passphrase: deps.safeStorage.decryptString(Buffer.from(sealed, 'base64')) }
  } catch {
    return null
  }
}

/** Whether a key can be kept here at all (AC8). */
export function canKeepComputerKey(deps: Pick<ComputerKeyDeps, 'safeStorage'>): boolean {
  try { return deps.safeStorage.isEncryptionAvailable() } catch { return false }
}

/** This computer's key, made now if there is none (AC1). Throws `secure-storage-unavailable` with nothing written. */
export async function ensureComputerKey(deps: ComputerKeyDeps): Promise<ComputerKey> {
  const existing = await readComputerKey(deps)
  if (existing) return existing
  if (!canKeepComputerKey(deps)) throw cantKeepKeyError()
  const paths = computerKeyPaths(deps.dataDir)
  const passphrase = deps.newPassphrase?.() ?? randomBytes(32).toString('base64url')
  const sealed = deps.safeStorage.encryptString(passphrase).toString('base64')
  await mkdir(paths.dir, { recursive: true, mode: 0o700 })
  await chmod(paths.dir, 0o700).catch(() => {})
  // A half-made or deleted key is made again whole (REQ-017 failure modes).
  await Promise.all([paths.key, paths.pub, paths.secret].map(path => rm(path, { force: true })))
  await (deps.keygen ?? runKeygen)(['-q', '-t', 'ed25519', '-a', '64', '-C', BRAND.pinned.cliCommand, '-f', paths.key], passphrase)
  await writeJsonAtomic(paths.secret, { passphrase: sealed }, { mode: 0o600 })
  const key = await readComputerKey(deps)
  if (!key) throw cantKeepKeyError()
  return key
}
