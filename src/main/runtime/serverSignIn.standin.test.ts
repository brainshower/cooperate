// =============================================================================
// The connection steps against the stand-in SSH server (Remote Works Like Local
// REQ-015, REQ-016; INV-01). Test Plan T-I-23.4.10, T-I-23.4.12, T-I-23.4.13:
// remote-works-like-local §2.3, §4.3.4, §4.3.5
//
// The real OpenSSH client and the real askpass relay, driven through the test
// driver, against the stand-in server (test-support/standInSshServer.ts): a made-up
// account `sam` and made-up password, a made-up one-time code, a limit on tries,
// and keys only. Every path is the test's own: the client reads only the test's
// `-F` config (no ~/.ssh, INV-08: its own known-hosts file, no agent, no default
// identities), this computer's data folder and the server's home are temporary
// folders, and safeStorage is stood in for. One T-I-23.4.12 case sends the answers
// through the app's own IPC handlers, wrapped as main/index.ts wraps them, with the
// journal on, and scans the journal and the broadcasts too (GAP-013).
// =============================================================================

import { spawn as nodeSpawn, execFileSync, type SpawnOptions } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const logged = vi.hoisted(() => [] as string[])
vi.mock('../logger', () => {
  const record = (...args: unknown[]) => { logged.push(args.map(arg => typeof arg === 'string' ? arg : JSON.stringify(arg)).join(' ')) }
  return { default: { info: record, warn: record, error: record, debug: record } }
})

// The screens' path for an answer (GAP-013): the app's IPC handlers, each wrapped as
// main/index.ts wraps every handler (journalIpcHandler), with the journal on; what
// the journal and the broadcasts get is kept for the scan.
const ipc = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  journal: [] as string[],
  broadcasts: [] as Array<{ channel: string; payload: unknown }>,
  effects: null as unknown,
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/nonexistent-data-folder' },
  clipboard: { writeText: () => {} },
  safeStorage: { isEncryptionAvailable: () => false },
  ipcMain: { handle: () => {} },
}))
vi.mock('../journal/captureRuntime', () => ({
  optimizationCaptureActive: () => true,
  recordJournalEvent: (input: unknown, details?: unknown) => { ipc.journal.push(JSON.stringify({ input, details })); return true },
}))
vi.mock('../windowRegistry', () => ({ broadcastToAll: (channel: string, payload: unknown) => { ipc.broadcasts.push({ channel, payload }) } }))
vi.mock('../shellEnv', () => ({ getShellEnv: () => ({}) }))
vi.mock('../serve/computerName', () => ({ readComputerName: async () => 'Test laptop' }))
vi.mock('./runtimeManager', () => ({ runtimes: {} }))
vi.mock('../ipc/runtime', () => ({ recordShells: async () => ({ shells: [], serveRoot: '' }) }))
vi.mock('./sshSecretStore', () => ({
  serverRecordForTarget: async () => undefined, serverRecordById: async () => undefined,
  saveSignedInServer: async () => 'saved', forgetServerRecord: async () => {},
}))
vi.mock('./serverSignInSsh', async original => {
  const real = await original<typeof import('./serverSignInSsh')>()
  return { ...real, sshSignInEffects: (opts: Parameters<typeof real.sshSignInEffects>[0]) => (ipc.effects as ReturnType<typeof real.sshSignInEffects> | null) ?? real.sshSignInEffects(opts) }
})

import { startStandInSshServer, type StandInOptions, type StandInServer } from './test-support/standInSshServer'
import { ipcMain } from 'electron'
import { journalIpcHandler } from '../journal/logIngest'
import { registerConnectionStepHandlers } from '../ipc/connectionSteps'
import { SERVER_SIGN_IN_ANSWER, SERVER_SIGN_IN_START, SERVER_SIGN_IN_STATE } from '../../shared/ipc-channels'
import type { SignInState } from '../../shared/serverSignIn'
import { driveSignIn } from './test-support/signInDriver'
import { sshSignInEffects } from './serverSignInSsh'
import { computerKeyPaths, type SecretBox } from './computerKey'
import { cooperateKnownHostsPath } from './knownHosts'
import type { SignInTarget } from '../../shared/serverSignIn'

const PASSWORD = 'made-up-Pw-for-the-stand-in-41'
const CODE = '864213'

interface Harness {
  root: string
  dataDir: string
  home: string
  server: StandInServer
  target: SignInTarget
  copied: string[]
  saved: unknown[]
  effects: ReturnType<typeof sshSignInEffects>
  /** The test's own "person's" known-hosts file (the client config names it). */
  personKnownHosts: string
}

const secrets: SecretBox = {
  isEncryptionAvailable: () => true,
  encryptString: text => Buffer.from(`sealed:${[...text].reverse().join('')}`),
  decryptString: data => [...data.toString().replace(/^sealed:/, '')].reverse().join(''),
}

let harnesses: Harness[] = []
let startedAt = 0

async function harness(options: Omit<StandInOptions, 'home' | 'user' | 'password'> & { identityFile?: string } = {}): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), 'sign-in-standin-'))
  const dataDir = join(root, 'data')
  const home = join(root, 'server-home')
  await mkdir(dataDir)
  await mkdir(home)
  const server = await startStandInSshServer({ user: 'sam', password: PASSWORD, home, ...options })
  const personKnownHosts = join(root, 'person_known_hosts')
  const config = join(root, 'ssh_config')
  await writeFile(config, [
    'Host *',
    `  UserKnownHostsFile ${personKnownHosts}`,
    '  GlobalKnownHostsFile /dev/null',
    '  IdentityAgent none',
    '  IdentitiesOnly yes',
    // No default identities of the real account: one named file (absent, or the test's own key).
    `  IdentityFile ${options.identityFile ?? join(root, 'no-key')}`,
    '  LogLevel ERROR',
    '',
  ].join('\n'), { mode: 0o600 })
  const spawn = ((file: string, args: string[] = [], opts: SpawnOptions = {}) =>
    nodeSpawn(file, file === 'ssh' ? ['-F', config, ...args] : args, opts)) as unknown as typeof nodeSpawn
  const copied: string[] = []
  const saved: unknown[] = []
  const target = { user: 'sam', host: '127.0.0.1', port: server.port }
  const effects = sshSignInEffects({
    target, dataDir, safeStorage: secrets, env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
    computerName: async () => 'Test laptop',
    save: async info => { saved.push(info); return 'sam@127.0.0.1' },
    copy: text => { copied.push(text) },
    spawn,
    now: () => new Date(2026, 11, 14),
  })
  const made: Harness = { root, dataDir, home, server, target, copied, saved, effects, personKnownHosts }
  harnesses.push(made)
  return made
}

/** The stand-in's key in the person's known hosts: no fingerprint step. */
async function knownAlready(h: Harness): Promise<void> {
  await writeFile(h.personKnownHosts, `[127.0.0.1]:${h.server.port} ${h.server.hostPublicKey}\n`)
}

const authorizedLines = async (h: Harness) => (await readFile(join(h.home, '.ssh', 'authorized_keys'), 'utf8').catch(() => '')).split('\n').filter(Boolean)

beforeEach(() => {
  startedAt = Date.now() - 1_000
  logged.length = 0
})

afterEach(async () => {
  for (const h of harnesses) {
    await h.server.close()
    await rm(h.root, { recursive: true, force: true })
  }
  harnesses = []
})

describe('T-I-23.4.10 the password, a second step, a wrong password and tries used up (REQ-015 AC2–AC4)', () => {
  it('no key works: the fingerprint, then the password with the account name; the right one sets up this computer\'s key and connects', async () => {
    const h = await harness()
    const drive = driveSignIn(h.target, 'add', h.effects)
    const fingerprint = await drive.next('confirm-fingerprint')
    expect(fingerprint.fingerprint).toBe(h.server.hostFingerprint)
    expect(drive.names()).not.toContain('password-needed')
    drive.answer({ kind: 'confirm' })
    await expect(drive.next('password-needed')).resolves.toStrictEqual({ state: 'password-needed', server: `sam@127.0.0.1:${h.server.port}`, account: 'sam' })
    drive.answer({ kind: 'password', value: PASSWORD })
    await drive.next('setting-up')
    await drive.next('connected')
    // The fingerprint went into CoOperate's own known hosts, not the person's.
    await expect(readFile(cooperateKnownHostsPath(h.dataDir), 'utf8')).resolves.toBe(`[127.0.0.1]:${h.server.port} ${h.server.hostPublicKey}\n`)
    await expect(readFile(h.personKnownHosts, 'utf8').catch(() => '')).resolves.toBe('')
    // One marked line; the last sign-in was this computer's key alone.
    await expect(authorizedLines(h)).resolves.toStrictEqual([expect.stringMatching(/^ssh-ed25519 \S+ cooperate: Test laptop, added 2026-12-14$/)])
    expect(h.server.events.filter(event => event === 'password accepted')).toHaveLength(1)
    expect(h.server.events.slice(h.server.events.indexOf('password accepted') + 1)).toStrictEqual(['command run', 'publickey accepted', 'command run'])
    expect(h.saved).toStrictEqual([{ target: h.target, system: process.platform === 'darwin' ? 'darwin' : 'linux', hostKeys: [{ type: 'ssh-ed25519', blob: h.server.hostPublicKey.split(' ')[1] }] }])
  }, 60_000)

  it('the server asks a one-time code: asked with the server\'s own words, then connected', async () => {
    const h = await harness({ secondStep: { prompt: 'Verification code: ', code: CODE } })
    await knownAlready(h)
    const drive = driveSignIn(h.target, 'add', h.effects)
    await drive.next('password-needed')
    drive.answer({ kind: 'password', value: PASSWORD })
    const step = await drive.next('second-step-needed')
    expect(step.question).toContain('Verification code: ')
    drive.answer({ kind: 'code', value: CODE })
    await drive.next('connected')
    expect(h.server.events).toContain('second step accepted')
  }, 60_000)

  it('a wrong password: "wrong password", and the right one then connects', async () => {
    const h = await harness()
    await knownAlready(h)
    const drive = driveSignIn(h.target, 'add', h.effects)
    await drive.next('password-needed')
    drive.answer({ kind: 'password', value: 'not-the-password' })
    await expect(drive.next('wrong-password')).resolves.toMatchObject({ account: 'sam' })
    drive.answer({ kind: 'password', value: PASSWORD })
    await drive.next('connected')
    expect(h.server.events.filter(event => event === 'password refused')).toHaveLength(1)
  }, 60_000)

  it('the server stops taking tries: "tries used up", nothing kept', async () => {
    const h = await harness({ maxTries: 2 })
    await knownAlready(h)
    const drive = driveSignIn(h.target, 'add', h.effects)
    await drive.next('password-needed')
    drive.answer({ kind: 'password', value: 'not-the-password' })
    await drive.next('wrong-password')
    drive.answer({ kind: 'password', value: 'still-not-it' })
    await drive.next('tries-used-up')
    expect(h.server.events).toContain('tries used up')
    expect(h.saved).toStrictEqual([])
    await expect(authorizedLines(h)).resolves.toStrictEqual([])
    drive.answer({ kind: 'cancel' })
    await expect(drive.done).resolves.toStrictEqual({ state: 'cancelled' })
  }, 60_000)
})

/** Every file under `dir` (and its folders), with its bytes. */
async function filesUnder(dir: string): Promise<Array<{ path: string; text: string }>> {
  const found: Array<{ path: string; text: string }> = []
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...await filesUnder(path))
    else if (entry.isFile()) found.push({ path, text: (await readFile(path)).toString('latin1') })
  }
  return found
}

describe('T-I-23.4.12 the password is nowhere afterwards (REQ-015 AC5; INV-01)', () => {
  it('after a sign-in with a made-up password and code: not in this computer\'s data folder, the server\'s files, any file the run left in the temporary folder, the logs or the output', async () => {
    const output: string[] = []
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { output.push(String(chunk)); return true })
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(chunk => { output.push(String(chunk)); return true })
    try {
      const h = await harness({ secondStep: { prompt: 'Verification code: ', code: CODE } })
      const drive = driveSignIn(h.target, 'add', h.effects)
      await drive.next('confirm-fingerprint')
      drive.answer({ kind: 'confirm' })
      await drive.next('password-needed')
      drive.answer({ kind: 'password', value: PASSWORD })
      await drive.next('second-step-needed')
      drive.answer({ kind: 'code', value: CODE })
      await drive.next('connected')

      // This computer's data folder: the key, its sealed passphrase, the known hosts.
      const data = await filesUnder(h.dataDir)
      expect(data.map(file => file.path)).toStrictEqual(expect.arrayContaining([computerKeyPaths(h.dataDir).key, cooperateKnownHostsPath(h.dataDir)]))
      // Everything the run left in the temporary folder (the relay's and the host key's folders are gone).
      const left: Array<{ path: string; text: string }> = []
      for (const entry of await readdir(tmpdir(), { withFileTypes: true })) {
        const path = join(tmpdir(), entry.name)
        if (!entry.name.startsWith('cate-')) continue
        const changed = await stat(path).then(info => info.mtimeMs >= startedAt, () => false)
        if (!changed) continue
        left.push(...(entry.isDirectory() ? await filesUnder(path) : [{ path, text: (await readFile(path)).toString('latin1') }]))
      }
      const everything = [...data, ...await filesUnder(h.home), ...left, { path: 'logs', text: logged.join('\n') }, { path: 'output', text: output.join('') }, { path: 'states', text: JSON.stringify(drive.states) }]
      for (const { path, text } of everything) {
        expect(text, `the password is in ${path}`).not.toContain(PASSWORD)
        expect(text, `the code is in ${path}`).not.toContain(CODE)
      }
    } finally {
      stdout.mockRestore()
      stderr.mockRestore()
    }
  }, 60_000)
})

describe('T-I-23.4.12 the password is nowhere afterwards, through the screens\' path (REQ-015 AC5; INV-01; GAP-013)', () => {
  it('answers sent as a screen sends them (the IPC handlers as the app wraps them, the journal on): the password and code are in no journal event, broadcast, log or file', async () => {
    const h = await harness({ secondStep: { prompt: 'Verification code: ', code: CODE } })
    ipc.effects = h.effects
    ipc.journal.length = 0
    ipc.broadcasts.length = 0
    ipc.handlers.clear()
    ;(ipcMain as { handle: unknown }).handle = (channel: string, listener: (...args: unknown[]) => unknown) => {
      ipc.handlers.set(channel, journalIpcHandler(channel, listener) as (...args: unknown[]) => Promise<unknown>)
    }
    try {
      registerConnectionStepHandlers()
      const send = (channel: string, ...args: unknown[]) => ipc.handlers.get(channel)!({}, ...args)
      const started = await send(SERVER_SIGN_IN_START, h.target, 'add') as { ok: boolean; attemptId: string }
      expect(started.ok).toBe(true)
      const states = () => ipc.broadcasts.filter(entry => entry.channel === SERVER_SIGN_IN_STATE).map(entry => (entry.payload as { state: SignInState }).state.state)
      const reach = (name: SignInState['state']) => vi.waitFor(() => expect(states()).toContain(name), { timeout: 30_000, interval: 50 })
      await reach('confirm-fingerprint')
      await expect(send(SERVER_SIGN_IN_ANSWER, started.attemptId, { kind: 'confirm' })).resolves.toBe(true)
      await reach('password-needed')
      // Answers the handler turns away first: another attempt's id, and a malformed answer.
      await expect(send(SERVER_SIGN_IN_ANSWER, 'no-such-attempt', { kind: 'password', value: PASSWORD })).resolves.toBe(false)
      await expect(send(SERVER_SIGN_IN_ANSWER, started.attemptId, { kind: 'password', value: [PASSWORD] })).resolves.toBe(false)
      await expect(send(SERVER_SIGN_IN_ANSWER, started.attemptId, { kind: 'password', value: PASSWORD })).resolves.toBe(true)
      await reach('second-step-needed')
      await expect(send(SERVER_SIGN_IN_ANSWER, started.attemptId, { kind: 'code', value: CODE })).resolves.toBe(true)
      await reach('connected')

      const everything = [
        ...await filesUnder(h.dataDir), ...await filesUnder(h.home),
        { path: 'journal', text: ipc.journal.join('\n') },
        { path: 'broadcasts', text: JSON.stringify(ipc.broadcasts) },
        { path: 'logs', text: logged.join('\n') },
      ]
      for (const { path, text } of everything) {
        expect(text, `the password is in ${path}`).not.toContain(PASSWORD)
        expect(text, `the code is in ${path}`).not.toContain(CODE)
      }
    } finally {
      ipc.effects = null
    }
  }, 60_000)
})

describe('T-I-23.4.13 a server that takes keys only (REQ-016)', () => {
  it('no key works: "keys only"; Copy puts this computer\'s marked line on the clipboard; added there, Try again connects (AC1, AC3, AC4)', async () => {
    const h = await harness({ keysOnly: true })
    await knownAlready(h)
    const drive = driveSignIn(h.target, 'add', h.effects)
    await drive.next('keys-only')
    expect(drive.names()).not.toContain('password-needed')
    drive.answer({ kind: 'copy-key' })
    await expect(drive.next('keys-only')).resolves.toMatchObject({ copied: true })
    expect(h.copied).toStrictEqual([expect.stringMatching(/^ssh-ed25519 \S+ cooperate: Test laptop, added 2026-12-14$/)])
    // Added on the server another way.
    await mkdir(join(h.home, '.ssh'), { recursive: true })
    await appendFile(join(h.home, '.ssh', 'authorized_keys'), `${h.copied[0]}\n`)
    drive.answer({ kind: 'try-again' })
    await drive.next('connected')
    await expect(authorizedLines(h)).resolves.toStrictEqual([h.copied[0]])
  }, 60_000)

  it('a key file with a passphrase signs in, and this computer\'s key is added too; the key file is used for that sign-in only (AC2)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'person-key-'))
    const personKey = join(root, 'work_key')
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', 'person-key-passphrase', '-C', 'sam@work', '-f', personKey])
    const h = await harness({ keysOnly: true })
    harnesses.push({ ...h, root, server: { ...h.server, close: async () => {} } })
    await knownAlready(h)
    await mkdir(join(h.home, '.ssh'), { recursive: true })
    await writeFile(join(h.home, '.ssh', 'authorized_keys'), await readFile(`${personKey}.pub`, 'utf8'))
    const drive = driveSignIn(h.target, 'add', h.effects)
    await drive.next('keys-only')
    drive.answer({ kind: 'key-file', path: personKey, passphrase: 'not-its-passphrase' })
    // The wrong passphrase: the key can't be used, keys only again.
    await drive.next('keys-only')
    drive.answer({ kind: 'key-file', path: personKey, passphrase: 'person-key-passphrase' })
    await drive.next('connected')
    const lines = await authorizedLines(h)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('sam@work')
    expect(lines[1]).toMatch(/cooperate: Test laptop, added 2026-12-14$/)
    expect(JSON.stringify(h.saved)).not.toContain(personKey)
  }, 60_000)
})
