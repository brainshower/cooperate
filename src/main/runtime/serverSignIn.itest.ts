// =============================================================================
// The connection steps over a real sshd (Remote Works Like Local REQ-013,
// REQ-014, REQ-015 AC1, REQ-017, REQ-018 AC1; INV-02, INV-03). Test Plan
// T-I-23.4.07, 08, 09, 11, 14, 15, 16 (sshd):
// remote-works-like-local §4.3
//
// A throwaway sshd on loopback (its own host key, public key sign-in only) with
// the server's home a temporary folder (`SetEnv HOME`, checked before anything is
// written there), the person's own key in a throwaway ssh-agent, and the client
// reading only the test's `-F` config: its own "person's" known-hosts file, no
// default identities. Nothing touches the real ~/.ssh (INV-08). The steps run
// through the test driver with the real OpenSSH effects; Forget's removal goes
// through a real join server's session, over the same sshd.
// Opt in with CATE_LOCAL_SSH_E2E=1 (`npm run test:ssh:loopback`); macOS and Linux.
// =============================================================================

import { execFileSync, spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createServer, connect } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'
import { afterAll, beforeAll, describe, expect, test, vi, it } from 'vitest'
import { build } from 'esbuild'

vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('./runtimeArtifacts', () => ({
  ensureLocalTarball: async () => '',
  isRuntimeDevMode: () => false,
  isRuntimeTarget: () => true,
  localTarballIfPresent: () => null,
  releaseUrl: () => 'http://127.0.0.1:1/no-download',
  tarballHash: async () => 'loopback',
  localRuntimeBundlePath: () => null,
  RUNTIME_TARGETS: ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'],
  canSupplyServerProgram: () => true,
  shippedRuntimeTarget: () => `${process.platform}-${process.arch}`,
}))

import { SshTransport } from './transports/sshTransport'
import { retryClass } from './remoteReconnect'
import { signInStateOfFailure } from './serverSignIn'
import { sshSignInEffects } from './serverSignInSsh'
import { readComputerKey, type SecretBox } from './computerKey'
import { cooperateKnownHostsPath } from './knownHosts'
import { forgetServer, keepSignedInServer, removeComputerKeyThere, EMPTY_SERVER_RECORDS } from './serverRecords'
import { COMPUTER_KEYS_FEATURE } from '../serve/joinContract'
import { driveSignIn } from './test-support/signInDriver'
import { createJoinServer, type JoinServer } from '../serve/joinServer'
import { createAuthorizedComputers } from '../serve/authorizedComputers'
import { ensureServerId } from '../serve/serverIdentity'
import { serveSocketPath } from '../serve/serveRoot'
import { openServerSession } from '../serve/serverSession'

const ENABLED = process.env.CATE_LOCAL_SSH_E2E === '1' && process.platform !== 'win32'

const secrets: SecretBox = {
  isEncryptionAvailable: () => true,
  encryptString: text => Buffer.from(`sealed:${[...text].reverse().join('')}`),
  decryptString: data => [...data.toString().replace(/^sealed:/, '')].reverse().join(''),
}

interface Fixture {
  root: string
  remoteHome: string
  hostKey: string
  personKey: string
  personKnownHosts: string
  clientConfig: string
  agentSocket: string
  agent: ChildProcess
  port: number
  user: string
  sshd: ChildProcess | null
  sshdLog: string
}

let fx: Fixture
let buildDir = ''
let joinServer: JoinServer | null = null
let serveRoot = ''

async function unusedPort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve) })
  const address = probe.address()
  if (!address || typeof address === 'string') throw new Error('no loopback port')
  await new Promise<void>(resolve => probe.close(() => resolve()))
  return address.port
}

async function listening(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect(port, '127.0.0.1')
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })
}

const sshdPath = () => process.env.CATE_SSHD_PATH || (existsSync('/usr/sbin/sshd') ? '/usr/sbin/sshd' : 'sshd')

/** Start the sshd (again), with whatever host key is in `fx.hostKey` now. */
async function startSshd(): Promise<void> {
  const serverConfig = join(fx.root, 'sshd_config')
  const lines = [
    `Port ${fx.port}`,
    'ListenAddress 127.0.0.1',
    `HostKey ${fx.hostKey}`,
    `PidFile ${join(fx.root, 'sshd.pid')}`,
    // The person's own key, and the account's file a sign-in adds this computer's key to.
    `AuthorizedKeysFile ${join(fx.root, 'person_authorized_keys')} ${join(fx.remoteHome, '.ssh', 'authorized_keys')}`,
    'AuthenticationMethods publickey',
    'PasswordAuthentication no',
    'KbdInteractiveAuthentication no',
    'UsePAM no',
    'StrictModes no',
    `AllowUsers ${fx.user}`,
    'X11Forwarding no',
    'PrintMotd no',
    `SetEnv HOME=${fx.remoteHome}`,
    'LogLevel VERBOSE',
  ]
  // The host key read connects without signing in, many times over a run: OpenSSH 9.8+ would
  // hold that against 127.0.0.1. Older sshd (some Linux) doesn't know the option.
  await writeFile(serverConfig, [...lines, 'PerSourcePenalties no', ''].join('\n'))
  try {
    execFileSync(sshdPath(), ['-t', '-f', serverConfig], { stdio: 'pipe' })
  } catch {
    await writeFile(serverConfig, [...lines, ''].join('\n'))
    execFileSync(sshdPath(), ['-t', '-f', serverConfig], { stdio: 'pipe' })
  }
  const sshd = nodeSpawn(sshdPath(), ['-D', '-e', '-f', serverConfig], { stdio: ['ignore', 'ignore', 'pipe'] })
  sshd.stderr?.on('data', (chunk: Buffer) => { fx.sshdLog += chunk.toString() })
  fx.sshd = sshd
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (sshd.exitCode != null) throw new Error(`sshd exited:\n${fx.sshdLog}`)
    if (await listening(fx.port)) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`sshd did not listen:\n${fx.sshdLog}`)
}

async function stopSshd(): Promise<void> {
  const sshd = fx.sshd
  fx.sshd = null
  if (!sshd || sshd.exitCode != null) return
  sshd.kill('SIGTERM')
  await Promise.race([once(sshd, 'close'), new Promise(resolve => setTimeout(resolve, 3_000))])
  for (let attempt = 0; attempt < 50 && await listening(fx.port); attempt += 1) await new Promise(resolve => setTimeout(resolve, 50))
}

const publicOf = async (key: string) => (await readFile(`${key}.pub`, 'utf8')).trim().split(/\s+/).slice(0, 2).join(' ')
const fingerprintOf = (key: string) => execFileSync('ssh-keygen', ['-l', '-E', 'sha256', '-f', `${key}.pub`], { encoding: 'utf8' }).split(/\s+/)[1]

/** Every `ssh` reads one config of the test's only. */
const spawnWithConfig = (config: () => string) => ((file: string, args: string[] = [], opts: SpawnOptions = {}) =>
  nodeSpawn(file, file === 'ssh' ? ['-F', config(), ...args] : args, opts)) as unknown as typeof nodeSpawn
const configSpawn = spawnWithConfig(() => fx.clientConfig)
/** The person's config naming their own (authorized, unlocked) key as an `IdentityFile` (GAP-004). */
const ownIdentityConfig = () => join(fx.root, 'ssh_config_own_identity')
const ownIdentitySpawn = spawnWithConfig(ownIdentityConfig)

const target = () => ({ user: fx.user, host: '127.0.0.1', port: fx.port })
const env = () => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', SSH_AUTH_SOCK: fx.agentSocket })

/** A copy of CoOperate on this computer: its own data folder, and the effects of one attempt. */
async function copy(spawn: typeof nodeSpawn = configSpawn): Promise<{ dataDir: string; saved: Array<{ hostKeys: unknown[] }>; effects: () => ReturnType<typeof sshSignInEffects> }> {
  const dataDir = await mkdtemp(join(fx.root, 'copy-'))
  const saved: Array<{ hostKeys: unknown[] }> = []
  return {
    dataDir,
    saved,
    effects: () => sshSignInEffects({
      target: target(), dataDir, safeStorage: secrets, env: env(), spawn,
      computerName: async () => 'Loopback laptop', now: () => new Date(2026, 11, 14),
      save: async info => { saved.push(info); return `${fx.user}@127.0.0.1:${fx.port}` },
      copy: () => {},
    }),
  }
}

/** The transport the app builds for a saved server (runtime.ts sshShell): this computer's key alone, strictly. */
async function savedTransport(dataDir: string, controlDir?: string, spawn: typeof nodeSpawn = configSpawn): Promise<SshTransport> {
  const key = await readComputerKey({ dataDir, safeStorage: secrets })
  if (!key) throw new Error('no computer key')
  return new SshTransport({
    host: '127.0.0.1', user: fx.user, port: fx.port, root: fx.remoteHome, id: 'srv_saved',
    keyPath: key.keyPath, passphrase: key.passphrase, useAgent: false, onlyThisKey: true, env: env(), spawn,
    knownHosts: { files: [cooperateKnownHostsPath(dataDir), fx.personKnownHosts] },
    ...(controlDir ? { controlDir } : {}),
  })
}

/** Sign a copy in through the steps (the person's own key in the agent; the fingerprint confirmed if asked). */
async function signIn(c: Awaited<ReturnType<typeof copy>>): Promise<void> {
  const drive = driveSignIn(target(), 'add', c.effects())
  // The fingerprint is asked only while the server's key is new to this copy.
  await vi.waitFor(() => expect(drive.names().some(name => name === 'confirm-fingerprint' || name === 'connected' || name === 'failed')).toBe(true), { timeout: 30_000 })
  if (drive.names().includes('confirm-fingerprint')) drive.answer({ kind: 'confirm' })
  await drive.next('connected')
}

const accountLines = async () => (await readFile(join(fx.remoteHome, '.ssh', 'authorized_keys'), 'utf8').catch(() => '')).split('\n').filter(Boolean)

beforeAll(async () => {
  if (!ENABLED) return
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sign-in-sshd-')))
  const remoteHome = join(root, 'remote-home')
  await mkdir(remoteHome)
  const hostKey = join(root, 'host_ed25519')
  const personKey = join(root, 'person_ed25519')
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', hostKey], { stdio: 'pipe' })
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'sam@laptop', '-f', personKey], { stdio: 'pipe' })
  await writeFile(join(root, 'person_authorized_keys'), await readFile(`${personKey}.pub`, 'utf8'))
  const agentSocket = join(root, 'agent.sock')
  const agent = nodeSpawn('ssh-agent', ['-D', '-a', agentSocket], { stdio: 'ignore' })
  for (let attempt = 0; attempt < 100 && !existsSync(agentSocket); attempt += 1) await new Promise(resolve => setTimeout(resolve, 20))
  execFileSync('ssh-add', ['-q', personKey], { env: { ...process.env, SSH_AUTH_SOCK: agentSocket }, stdio: 'pipe' })
  const personKnownHosts = join(root, 'person_known_hosts')
  const clientConfig = join(root, 'ssh_config')
  await writeFile(clientConfig, [
    'Host *',
    `  UserKnownHostsFile ${personKnownHosts}`,
    '  GlobalKnownHostsFile /dev/null',
    // No default identities of the real account: the person's key comes from the test's agent.
    `  IdentityFile ${join(root, 'no-default-identity')}`,
    '  LogLevel ERROR',
    '',
  ].join('\n'), { mode: 0o600 })
  fx = { root, remoteHome, hostKey, personKey, personKnownHosts, clientConfig, agentSocket, agent, port: await unusedPort(), user: userInfo().username, sshd: null, sshdLog: '' }
  await writeFile(ownIdentityConfig(), [
    'Host *',
    `  UserKnownHostsFile ${personKnownHosts}`,
    '  GlobalKnownHostsFile /dev/null',
    `  IdentityFile ${personKey}`,
    '  LogLevel ERROR',
    '',
  ].join('\n'), { mode: 0o600 })
  await startSshd()
  // Before anything is written there: the server's home is the test's folder (INV-08).
  const home = execFileSync('ssh', ['-F', clientConfig, '-o', `UserKnownHostsFile=${join(root, 'scratch_known_hosts')}`, '-o', 'StrictHostKeyChecking=accept-new', '-o', 'BatchMode=yes', '-p', String(fx.port), `${fx.user}@127.0.0.1`, 'printf %s "$HOME"'], { env: { ...process.env, ...env() }, encoding: 'utf8' })
  if (home !== remoteHome) throw new Error(`the sshd's home is ${home}, not the test's folder: stopping before any write`)

  buildDir = await mkdtemp(join(process.cwd(), 'sign-in-build-'))
  const bundle = join(buildDir, 'runtime.cjs')
  await build({
    entryPoints: [resolvePath(__dirname, '../../runtime/index.ts')],
    bundle: true, platform: 'node', format: 'cjs', target: 'node20', outfile: bundle,
    external: ['fsevents', 'node-pty', '@parcel/watcher', 'electron', 'pdfjs-dist', 'file-type', 'tesseract.js'],
    logLevel: 'silent',
  })
  serveRoot = join(root, 'serve')
  const serverId = ensureServerId(serveRoot)
  joinServer = createJoinServer({
    root: serveRoot, serverId, release: '0.0.0-loopback',
    socketPath: serveSocketPath(serverId, { root: serveRoot }),
    backEnd: () => { throw new Error('a session never joins') }, backEndScope: 'local',
    backEndHello: () => null,
    bridgeProgram: { node: process.execPath, program: bundle },
    ensureWorkspace: async () => { throw new Error('a session never joins') },
    // This account's computers: the sshd's own file in the test's home.
    computers: createAuthorizedComputers({ path: join(remoteHome, '.ssh', 'authorized_keys') }),
  })
  await joinServer.start()
}, 120_000)

afterAll(async () => {
  if (!ENABLED) return
  await joinServer?.stop()
  await stopSshd()
  fx.agent.kill('SIGTERM')
  await rm(fx.root, { recursive: true, force: true })
  if (buildDir) await rm(buildDir, { recursive: true, force: true })
}, 30_000)

describe.skipIf(!ENABLED)('the connection steps over the real sshd (Remote Works Like Local §6.3)', () => {
  it('T-I-23.4.07 first contact: the sshd\'s SHA256 before any password; Cancel saves nothing; Confirm saves it in CoOperate\'s known hosts; a key the person\'s known hosts has skips the step (REQ-013 AC1–AC3)', async () => {
    const c = await copy()
    const first = driveSignIn(target(), 'add', c.effects())
    await expect(first.next('confirm-fingerprint')).resolves.toStrictEqual({ state: 'confirm-fingerprint', server: `${fx.user}@127.0.0.1:${fx.port}`, fingerprint: fingerprintOf(fx.hostKey), keyType: 'ssh-ed25519' })
    expect(first.names()).toStrictEqual(['checking', 'checking', 'confirm-fingerprint'])
    first.answer({ kind: 'cancel' })
    await expect(first.done).resolves.toStrictEqual({ state: 'cancelled' })
    expect(existsSync(cooperateKnownHostsPath(c.dataDir))).toBe(false)

    const second = driveSignIn(target(), 'add', c.effects())
    await second.next('confirm-fingerprint')
    second.answer({ kind: 'confirm' })
    await second.next('connected')
    await expect(readFile(cooperateKnownHostsPath(c.dataDir), 'utf8')).resolves.toBe(`[127.0.0.1]:${fx.port} ${await publicOf(fx.hostKey)}\n`)
    expect(second.names()).not.toContain('password-needed')

    // Known in the person's own known hosts: no fingerprint step for another copy.
    await writeFile(fx.personKnownHosts, `[127.0.0.1]:${fx.port} ${await publicOf(fx.hostKey)}\n`)
    const other = await copy()
    const known = driveSignIn(target(), 'add', other.effects())
    await known.next('connected')
    expect(known.names()).not.toContain('confirm-fingerprint')
    await writeFile(fx.personKnownHosts, '')
  }, 120_000)

  it('T-I-23.4.11 the person\'s own key (in the agent) signs in: no password state at all, straight to set-up (REQ-015 AC1)', async () => {
    const c = await copy()
    const drive = driveSignIn(target(), 'add', c.effects())
    await drive.next('confirm-fingerprint')
    drive.answer({ kind: 'confirm' })
    await drive.next('connected')
    expect(drive.names()).toStrictEqual(['checking', 'checking', 'confirm-fingerprint', 'checking', 'checking', 'setting-up', 'connected'])
  }, 120_000)

  it('T-I-23.4.14 after sign-in the account\'s ~/.ssh (700) and authorized_keys (600) hold one marked line; this computer\'s key alone signs in; signing in again adds no second line (REQ-017 AC2–AC5)', async () => {
    await rm(join(fx.remoteHome, '.ssh'), { recursive: true, force: true })
    const c = await copy()
    await signIn(c)
    expect((await stat(join(fx.remoteHome, '.ssh'))).mode & 0o777).toBe(0o700)
    expect((await stat(join(fx.remoteHome, '.ssh', 'authorized_keys'))).mode & 0o777).toBe(0o600)
    const key = await readComputerKey({ dataDir: c.dataDir, safeStorage: secrets })
    await expect(accountLines()).resolves.toStrictEqual([`${key!.publicKey} cooperate: Loopback laptop, added 2026-12-14`])
    // A later connection: this computer's key alone, nothing asked (the agent is not used).
    const transport = await savedTransport(c.dataDir)
    expect((await transport.exec('printf ok')).stdout).toBe('ok')
    await transport.dispose()
    // Signing in again: no second line.
    await signIn(c)
    await expect(accountLines()).resolves.toHaveLength(1)
    expect(c.saved).toHaveLength(2)
  }, 120_000)

  it('T-I-23.4.15 this computer\'s line removed there: the next connection is "sign-in refused", the reconnect loop stops, nothing asks a password; Sign in again restores it (REQ-017 AC6, AC7)', async () => {
    await rm(join(fx.remoteHome, '.ssh'), { recursive: true, force: true })
    const c = await copy()
    await signIn(c)
    await writeFile(join(fx.remoteHome, '.ssh', 'authorized_keys'), '')
    const transport = await savedTransport(c.dataDir)
    const refused = await transport.exec('true').then(() => null, (error: unknown) => error)
    await transport.dispose()
    expect(refused).toMatchObject({ code: 'ssh-auth-failed' })
    expect(retryClass(refused)).toBe('stop')
    expect(signInStateOfFailure(refused, 'the server')).toStrictEqual({ state: 'sign-in-refused', server: 'the server' })
    // That no password is asked rests on the saved connection being key-only
    // (`PreferredAuthentications=publickey`, checked in sshTransport.test.ts) and the steps'
    // checks being key-only (T-U-23.4.19). This sshd takes keys only, so its log could not
    // show a password attempt either way.

    const again = driveSignIn(target(), 'sign-in-again', c.effects())
    await again.next('sign-in-refused')
    expect(again.names()).not.toContain('password-needed')
    again.answer({ kind: 'sign-in-again' })
    await again.next('connected')
    await expect(accountLines()).resolves.toHaveLength(1)
    const restored = await savedTransport(c.dataDir)
    expect((await restored.exec('printf ok')).stdout).toBe('ok')
    await restored.dispose()
  }, 120_000)

  it('T-I-23.4.15 with the person\'s own authorized key named in their SSH config: this computer\'s line removed, the check and the next connection are refused, not signed in with the person\'s key (REQ-017 AC4, AC6; REQ-019 AC2; GAP-004)', async () => {
    await rm(join(fx.remoteHome, '.ssh'), { recursive: true, force: true })
    const c = await copy(ownIdentitySpawn)
    await signIn(c)
    await expect(accountLines()).resolves.toHaveLength(1)
    // With the line there, this computer's key alone signs in, and so does a later connection.
    await expect(c.effects().probe('computer-key')).resolves.toStrictEqual({ ok: true })
    const working = await savedTransport(c.dataDir, undefined, ownIdentitySpawn)
    expect((await working.exec('printf ok')).stdout).toBe('ok')
    await working.dispose()
    // Removed on the server: the person's key would still sign in, but neither counts it.
    await writeFile(join(fx.remoteHome, '.ssh', 'authorized_keys'), '')
    await expect(c.effects().probe('computer-key')).resolves.toMatchObject({ ok: false, failure: 'refused' })
    const transport = await savedTransport(c.dataDir, undefined, ownIdentitySpawn)
    const refused = await transport.exec('true').then(() => null, (error: unknown) => error)
    await transport.dispose()
    expect(refused).toMatchObject({ code: 'ssh-auth-failed' })
    expect(signInStateOfFailure(refused, 'the server')).toStrictEqual({ state: 'sign-in-refused', server: 'the server' })
    // Signing in again shows "sign-in refused" rather than going on with the person's key.
    const again = driveSignIn(target(), 'sign-in-again', c.effects())
    await again.next('sign-in-refused')
    again.answer({ kind: 'cancel' })
    await again.done
  }, 120_000)

  it('T-I-23.4.16 Forget removes only this computer\'s line, through the server\'s session; an unmarked line and another computer\'s marked line stay byte for byte (REQ-018 AC1; INV-03)', async () => {
    await rm(join(fx.remoteHome, '.ssh'), { recursive: true, force: true })
    const c = await copy()
    await signIn(c)
    const key = await readComputerKey({ dataDir: c.dataDir, safeStorage: secrets })
    const ours = `${key!.publicKey} cooperate: Loopback laptop, added 2026-12-14\n`
    const others = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFBlcnNvbnMtb3duLWtleS1vZi1hLXRlc3QtMDAwMDM= sam@desk\n'
      + 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFN0dWRpby1rZXktb2YtYS10ZXN0LTAwMDAwMDAwMDI= cooperate: Studio, added 2026-11-02'
    const file = join(fx.remoteHome, '.ssh', 'authorized_keys')
    await writeFile(file, `${ours}${others}`)
    const { file: records, id } = keepSignedInServer({ ...EMPTY_SERVER_RECORDS, records: [] }, { user: fx.user, host: '127.0.0.1', port: fx.port }, {})
    const result = await forgetServer(id, {
      record: async wanted => records.records.find(record => record.id === wanted),
      closeOpen: async () => {},
      // As connectionSteps.ts asks it: one question of the server's session (askServer).
      removeKeyOnServer: () => removeComputerKeyThere(key!.publicKey, async question => {
        const transport = await savedTransport(c.dataDir)
        try {
          const session = await openServerSession(await transport.open(`sh ${join(serveRoot, 'bridge')}`), { timeoutMs: 20_000 })
          try { return { ok: true as const, value: await question(session) } } finally { session.close() }
        } catch {
          return { ok: false as const }
        } finally {
          await transport.dispose()
        }
      }, COMPUTER_KEYS_FEATURE),
      forgetHere: async () => [],
    })
    expect(result).toStrictEqual({ forgotten: true, keyStillOnServer: false })
    await expect(readFile(file, 'utf8')).resolves.toBe(others)
    // This computer's next connection is refused.
    const transport = await savedTransport(c.dataDir)
    await expect(transport.exec('true')).rejects.toMatchObject({ code: 'ssh-auth-failed' })
    await transport.dispose()
  }, 120_000)

  it('T-I-23.4.09 a closed port is "not accepting connections"; with the sshd started, Try again goes on (REQ-014 AC1, AC4)', async () => {
    await stopSshd()
    try {
      const c = await copy()
      await writeFile(cooperateKnownHostsPath(c.dataDir), `[127.0.0.1]:${fx.port} ${await publicOf(fx.hostKey)}\n`).catch(async () => {
        await mkdir(join(c.dataDir, 'ssh'), { recursive: true })
        await writeFile(cooperateKnownHostsPath(c.dataDir), `[127.0.0.1]:${fx.port} ${await publicOf(fx.hostKey)}\n`)
      })
      const drive = driveSignIn(target(), 'add', c.effects())
      await expect(drive.next('not-accepting')).resolves.toStrictEqual({ state: 'not-accepting', server: `${fx.user}@127.0.0.1:${fx.port}` })
      await startSshd()
      drive.answer({ kind: 'try-again' })
      await drive.next('connected')
    } finally {
      if (!fx.sshd) await startSshd()
    }
  }, 120_000)

  it('T-I-23.4.08 the sshd\'s key replaced: adding, opening, reconnecting and the list all stop at "identity changed", nothing connects; Clear removes only that host\'s line and starts again at the fingerprint (REQ-013 AC4, AC5; INV-02)', async () => {
    const c = await copy()
    await signIn(c)
    const ours = cooperateKnownHostsPath(c.dataDir)
    const otherHost = 'other-server.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIE90aGVyLXNlcnZlci1rZXktb2YtYS10ZXN0LTAwMDQ=\n'
    await writeFile(ours, `${otherHost}${await readFile(ours, 'utf8')}`)
    const oldKey = await publicOf(fx.hostKey)
    await stopSshd()
    await rm(fx.hostKey, { force: true })
    await rm(`${fx.hostKey}.pub`, { force: true })
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', fx.hostKey], { stdio: 'pipe' })
    await startSshd()
    const commandsBefore = (fx.sshdLog.match(/Accepted publickey/g) ?? []).length

    // Opening a saved workspace, and its reconnect loop.
    const transport = await savedTransport(c.dataDir)
    const opened = await transport.exec('true').then(() => null, (error: unknown) => error)
    await transport.dispose()
    expect(opened).toMatchObject({ code: 'ssh-host-key' })
    expect(signInStateOfFailure(opened, 'the server')).toStrictEqual({ state: 'identity-changed', server: 'the server' })
    expect(retryClass(opened)).toBe('stop')
    // The server's list, over the shared connection a session starts.
    const listing = await savedTransport(c.dataDir, join(fx.root, 'cm'))
    const listed = await listing.open(`sh ${join(serveRoot, 'bridge')}`).then(() => null, (error: unknown) => error)
    await listing.dispose()
    expect(listed).toMatchObject({ code: 'ssh-host-key' })
    // Adding it again.
    const drive = driveSignIn(target(), 'add', c.effects())
    await drive.next('identity-changed')
    expect(drive.names()).not.toContain('setting-up')
    // Nothing signed in past the changed key.
    expect((fx.sshdLog.match(/Accepted publickey/g) ?? [])).toHaveLength(commandsBefore)

    drive.answer({ kind: 'clear-identity' })
    const confirm = await drive.next('confirm-fingerprint')
    expect(confirm.fingerprint).toBe(fingerprintOf(fx.hostKey))
    // Until the new key is confirmed, the saved one stays: a Cancel here changes nothing (REQ-012 AC4, GAP-011).
    await expect(readFile(ours, 'utf8')).resolves.toContain(oldKey.split(' ')[1])
    drive.answer({ kind: 'confirm' })
    await drive.next('connected')
    // Confirmed: only that host's old line went; the other host's line is byte for byte as it was.
    const kept = await readFile(ours, 'utf8')
    expect(kept.startsWith(otherHost)).toBe(true)
    expect(kept).not.toContain(oldKey.split(' ')[1])
    expect(kept).toContain((await readFile(`${fx.hostKey}.pub`, 'utf8')).split(/\s+/)[1])
  }, 120_000)
})
