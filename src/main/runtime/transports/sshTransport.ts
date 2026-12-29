import { englishT } from '../../../shared/i18n'
// =============================================================================
// SshTransport — runs the runtime daemon through the user's system OpenSSH
// client. OpenSSH remains the authority for ~/.ssh/config, Include/Match blocks,
// ProxyCommand/ProxyJump, certificates, IdentityAgent, hardware-backed keys, and
// the known-hosts database. Cate supplies explicit form overrides and checks
// the server's identity strictly (Remote Works Like Local REQ-013 AC6): against
// CoOperate's own known-hosts file and the person's, never adding a key by
// itself (the connection steps confirm it first, serverSignIn.ts). Otherwise SSH
// config is intact.
// =============================================================================

import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile, open as openFile } from 'fs/promises'
import { createHash } from 'crypto'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { ensureLocalTarball, isRuntimeDevMode, isRuntimeTarget, type RuntimeTarget } from '../runtimeArtifacts'
import { MessageError } from '../../../shared/i18n/messageError'
import { shellQuote as shq, bootstrapDevShared, isInstalledShared, bootstrapProdShared, buildExtractCommand, findServerProgramShared, removeOtherRemoteVersions, removeSetUpCopiesShared, type RuntimeChannel, type RuntimeTransport } from './transport'
import type { ServerProgramProbe } from './serverProgramSetup'
import { RUNTIME_VERSION } from '../../../runtime/version'
import { HOME_DIR } from '../../../shared/brandFolders'
import { BRAND } from '../../../shared/brand'
import { ENV_NAMES, SSH_ENV_PATTERN } from '../../../shared/processEnvNames'
import { NO_ANSWER, SSH_NO_ANSWER } from '../../serve/joinFailure'
import { withConnectFailure } from '../../serve/networkBlock'
import { appTempFolder } from '../../../shared/appTempFolder'

export interface SshOptions {
  /** Host name or unmodified OpenSSH Host alias. */
  host: string
  /** Optional explicit user. Empty means OpenSSH resolves User from its config. */
  user: string
  port?: number
  /** Runtime-absolute workspace root on the server. */
  root: string
  id: string
  /** Explicit identity path. OpenSSH automatically discovers its `-cert.pub`. */
  keyPath?: string
  passphrase?: string
  /** False disables both SSH_AUTH_SOCK and configured IdentityAgent use. */
  useAgent?: boolean
  /** `keyPath` is this computer's key (REQ-017 AC5, AC6): it alone may sign in.
   *  `IdentitiesOnly` is set, and the first connection checks that this key, not
   *  one of the person's own, is the one the server took (GAP-004). */
  onlyThisKey?: boolean
  /** Resolved login-shell environment, including SSH_AUTH_SOCK and PATH. */
  env?: NodeJS.ProcessEnv
  /** Idle-suspend of backgrounded terminals (the user's setting); appended as
   *  `--idle-suspend` to the daemon launch args when true — same flag the
   *  local transport passes, so an SSH host honors the setting identically. */
  idleSuspend?: boolean
  /** One SSH connection shared by every channel to this server (Remote Works
   *  Like Local §7.3, REQ-011): the folder of OpenSSH's control sockets
   *  (sshControlDir). None: each channel connects on its own (as on Windows). */
  controlDir?: string
  /** The server's identity (REQ-013 AC6): the known-hosts files OpenSSH checks,
   *  CoOperate's first, then the person's. None: the person's own files as their
   *  SSH config says, still strictly. */
  knownHosts?: SshKnownHosts
  /** Test seam; production always uses child_process.spawn. */
  spawn?: typeof nodeSpawn
}

/**
 * Whether OpenSSH's `-v` output shows the key with `fingerprint` (`SHA256:…`) as
 * the one the server took (REQ-017 AC4, AC6; GAP-004). `IdentitiesOnly` can't
 * keep a person's `IdentityFile` lines out (OpenSSH adds them to `-i`'s), so a
 * check that must sign in with this computer's key alone reads which key it was:
 * the last "Server accepts key" before "Authenticated to", with no other key
 * offered after it (a failed signature moves on to the next key). An older
 * OpenSSH that doesn't name the key there names it on the "Offering" line before.
 */
export function signedInWithKey(stderr: string, fingerprint: string): boolean {
  let offered = ''
  let accepted: string | null = null
  for (const raw of stderr.split(/\r?\n/)) {
    const line = raw.replace(/^debug\d:\s*/, '')
    const offer = /^(?:Offering public key|Trying private key):\s*(.*)$/.exec(line)
    if (offer) { offered = offer[1]; accepted = null; continue }
    const accepts = /^Server accepts key:\s*(.*)$/.exec(line)
    if (accepts) { accepted = accepts[1].includes('SHA256:') ? accepts[1] : offered; continue }
    if (/^Authenticated to /.test(line)) break
  }
  return accepted !== null && accepted.split(/\s+/).includes(fingerprint)
}

/** OpenSSH's output without its `-v` debug lines: what a failure is told from. */
export function withoutDebugLines(stderr: string): string {
  return stderr.split(/\r?\n/).filter(line => !/^debug\d:/.test(line) && !/^OpenSSH_\S+,/.test(line)).join('\n')
}

/** The SHA256 fingerprint of the key whose public half is `${keyPath}.pub`, or null. */
export async function publicKeyFingerprint(keyPath: string): Promise<string | null> {
  const blob = (await readFile(`${keyPath}.pub`, 'utf8').catch(() => '')).trim().split(/\s+/)[1]
  return blob ? `SHA256:${createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64').replace(/=+$/, '')}` : null
}

export interface SshKnownHosts {
  files: string[]
}

// OpenSSH parses -o values as config text even when spawn passes a single argument.
function quoteSshPath(file: string): string {
  return `"${file.replace(/(["\\])/g, '\\$1')}"`
}

function controlPathOption(path: string): string {
  return `ControlPath=${quoteSshPath(path)}`
}

export function knownHostsOption(files: readonly string[]): string {
  return `UserKnownHostsFile=${files.map(quoteSshPath).join(' ')}`
}

/** OpenSSH's options for checking the server's identity (REQ-013 AC6): strictly, always. */
export function hostKeyArgs(knownHosts: SshKnownHosts | undefined): string[] {
  const args = ['-o', 'StrictHostKeyChecking=yes']
  if (knownHosts?.files.length) args.push('-o', knownHostsOption(knownHosts.files))
  return args
}

/** How long the shared connection stays after its last channel closed. */
export const SHARED_CONNECTION_PERSIST_SECONDS = 60

/** The longest control socket path that works on macOS (104 bytes with the NUL)
 *  and so on Linux; OpenSSH binds `<path>.<16 random characters>` first. */
const CONTROL_PATH_MAX_BYTES = 103 - 17
/** A control socket's name: `cm-` and a hash of the server as connected to. */
const CONTROL_HASH_CHARS = 12
const controlName = (server: string) => `cm-${createHash('sha256').update(server).digest('hex').slice(0, CONTROL_HASH_CHARS)}`

/**
 * Where the shared connections' control sockets go (§7.3): `<data folder>/ssh/`,
 * or, when that would make a socket path too long, a short folder in the
 * temporary folder (then `/tmp`), named for the data folder. Null on Windows
 * (no control sockets there) or when nothing fits: then nothing is shared.
 */
export function sshControlDir(dataDir: string, opts: { platform?: NodeJS.Platform; tmpdir?: string } = {}): string | null {
  if ((opts.platform ?? process.platform) === 'win32') return null
  const fits = (dir: string) => Buffer.byteLength(join(dir, controlName(''))) <= CONTROL_PATH_MAX_BYTES
  const own = join(dataDir, 'ssh')
  if (fits(own)) return own
  const short = `${BRAND.pinned.cliCommand}-ssh-${createHash('sha256').update(dataDir).digest('hex').slice(0, 10)}`
  for (const base of [opts.tmpdir ?? tmpdir(), '/tmp']) {
    if (fits(join(base, short))) return join(base, short)
  }
  return null
}

/** Starting a shared connection, by control path and server: one at a time. */
const startingShared = new Map<string, Promise<void>>()

/** How long a shared connection stays after the last transport using it closes,
 *  so a connection made just after (a check, then the workspace) rides it. */
export const SHARED_CONNECTION_LINGER_MS = 3_000

/** The transports using each shared connection, and the end waiting for a control
 *  path none uses (GAP-008): closing the last one ends the connection. */
const sharedUsers = new Map<string, Set<SshTransport>>()
const endingShared = new Map<string, { timer: NodeJS.Timeout; end: () => Promise<void> }>()

/** End now every shared connection whose last transport has closed (app quit). */
export async function endIdleSharedConnections(): Promise<void> {
  const ends = [...endingShared.values()]
  endingShared.clear()
  for (const ending of ends) clearTimeout(ending.timer)
  await Promise.all(ends.map(ending => ending.end()))
}

interface ProcessResult {
  code: number
  stdout: string
  stderr: string
}

function detail(stderr: string): string {
  return stderr.trim().replace(/\s+/g, ' ')
}

/** The kind of failure is decided here, from OpenSSH's own output; that output
 *  rides along as the `detail` parameter and is never matched again. */
export function openSshFailure(binary: string, target: string, stderr: string, cause?: NodeJS.ErrnoException, attempt?: { address: string; elapsedMs?: number }): Error {
  const error = classifySshFailure(binary, target, stderr, cause)
  // The address and the time to fail, for the Local Network rule (networkBlock.ts).
  const message = detail(stderr) || cause?.message
  return attempt && message ? withConnectFailure(error, { address: attempt.address, detail: message, ...(attempt.elapsedMs !== undefined ? { elapsedMs: attempt.elapsedMs } : {}) }) : error
}

/** SSH error codes this file decides, beside the ones in joinFailure.ts. */
export const SSH_NOT_ACCEPTING = 'ssh-not-accepting'
/** The server's identity isn't known yet (strict checking, REQ-013): nothing connects until it is confirmed. */
export const SSH_HOST_UNKNOWN = 'ssh-host-unknown'
/** The server's identity differs from the one saved (INV-02). */
export const SSH_HOST_CHANGED = 'ssh-host-key'

/** Something answers at the address but takes no SSH connection: refused, or a
 *  port open that isn't SSH (REQ-014 AC1, failure modes). */
const NOT_ACCEPTING = /connection refused|kex_exchange_identification|banner exchange|connection (?:closed|reset) by \S+ port \d+/i
const HOST_CHANGED = /remote host identification has changed|host key for \S+ has changed/i
const HOST_UNKNOWN = /host key is known for|host key verification failed/i

/** The systems whose instruction "not accepting connections" gives (REQ-014
 *  AC3): the server's own when known, else both. Windows isn't built now. */
export function notAcceptingInstructions(system: 'darwin' | 'linux' | undefined): Array<'darwin' | 'linux'> {
  return system ? [system] : ['darwin', 'linux']
}

export function classifySshFailure(binary: string, target: string, stderr: string, cause?: NodeJS.ErrnoException): Error {
  if (cause?.code === 'ENOENT') {
    return new MessageError({ key: 'workspace:runtime.errors.ssh.clientMissing', params: { binary } }, 'ssh-client-missing')
  }
  const message = detail(stderr) || cause?.message
  if (!message) {
    return new MessageError({ key: 'workspace:runtime.errors.ssh.failedSilently', params: { target, binary } }, 'ssh-failed')
  }
  if (/permission denied|no supported authentication methods available/i.test(message)) {
    return new MessageError({ key: 'workspace:runtime.errors.ssh.authFailed', params: { target, detail: message } }, 'ssh-auth-failed')
  }
  if (/could not resolve hostname|name or service not known|nodename nor servname/i.test(message)) {
    return new MessageError({ key: 'workspace:runtime.errors.ssh.unresolved', params: { target, detail: message } }, 'ssh-unresolved')
  }
  if (HOST_CHANGED.test(message)) {
    return new MessageError({ key: 'workspace:runtime.errors.ssh.hostKey', params: { target, detail: message } }, SSH_HOST_CHANGED)
  }
  if (HOST_UNKNOWN.test(message)) {
    return new MessageError({ key: 'workspace:runtime.errors.ssh.hostKey', params: { target, detail: message } }, SSH_HOST_UNKNOWN)
  }
  // Nothing answered at all (timeout, no route, host down): the computer may be
  // asleep or off (Always-On Server REQ-003 AC2). Same words; its own code.
  if (NO_ANSWER.test(message)) {
    return new MessageError({ key: 'workspace:runtime.errors.ssh.failed', params: { target, detail: message } }, SSH_NO_ANSWER)
  }
  // Refused, or not SSH there: the server isn't accepting connections (REQ-014).
  // Today's words; its own code, so the connection steps can say what to turn on.
  if (NOT_ACCEPTING.test(message)) {
    return new MessageError({ key: 'workspace:runtime.errors.ssh.failed', params: { target, detail: message } }, SSH_NOT_ACCEPTING)
  }
  return new MessageError({ key: 'workspace:runtime.errors.ssh.failed', params: { target, detail: message } }, 'ssh-failed')
}

export class SshTransport implements RuntimeTransport {
  readonly kind = 'server'
  private target: RuntimeTarget | '' = ''
  /** Where Set up copies this computer's program: `<home>/<dir>/runtime/<ver>/<target>`. */
  private installDir = ''
  /** The copy `launch` starts: the one findServerProgram chose (it may be the
   *  server's own `<processor>-<hash>` copy of another release), or installDir. */
  private launchDir = ''
  private readonly children = new Set<ChildProcessWithoutNullStreams>()
  private askpassDir = ''
  private askpassPromise: Promise<string> | null = null
  /** When the latest long-lived channel was opened (its failure's time to fail). */
  private openedAt: number | null = null

  constructor(private readonly opts: SshOptions) {}

  private get spawn(): typeof nodeSpawn {
    return this.opts.spawn ?? nodeSpawn
  }

  private destination(): string {
    return this.opts.user ? `${this.opts.user}@${this.opts.host}` : this.opts.host
  }

  /** Options shared by ssh/scp. They deliberately do not use IdentitiesOnly
   * (unless `onlyThisKey`): OpenSSH must remain free to offer configured
   * certificates and agent keys. `shared: 'none'` connects on its own. */
  private connectionArgs(portFlag: '-p' | '-P', shared: 'use' | 'start' | 'none' = 'use'): string[] {
    const args = [
      ...hostKeyArgs(this.opts.knownHosts),
      '-o', 'ConnectTimeout=20',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
    ]
    if (this.opts.passphrase) {
      // Askpass unlocks only local public-key identities. Restricting the SSH
      // methods prevents the key passphrase from being reused as a host password.
      args.push('-o', 'BatchMode=no', '-o', 'PreferredAuthentications=publickey')
      // Even a broad user `SendEnv *` must never forward Cate's askpass secret.
      args.push(
        '-o', `SendEnv=-${SSH_ENV_PATTERN}`,
        '-o', 'SendEnv=-NODE_OPTIONS',
        '-o', 'SendEnv=-ELECTRON_RUN_AS_NODE',
      )
    } else {
      args.push('-o', 'BatchMode=yes')
    }
    if (this.opts.useAgent === false) args.push('-o', 'IdentityAgent=none')
    if (this.opts.onlyThisKey && this.opts.keyPath) args.push('-o', 'IdentitiesOnly=yes')
    if (this.opts.keyPath) args.push('-i', this.opts.keyPath)
    if (this.opts.port != null) args.push(portFlag, String(this.opts.port))
    // A channel uses the shared connection when it's up; when it isn't, OpenSSH
    // connects on its own as before (it never starts one itself: sharedConnection does).
    const controlPath = shared === 'none' ? undefined : this.controlPath()
    if (controlPath) args.push('-o', controlPathOption(controlPath), '-o', shared === 'start' ? 'ControlMaster=yes' : 'ControlMaster=no')
    else if (shared === 'none') args.push('-o', 'ControlPath=none', '-o', 'ControlMaster=no')
    return args
  }

  /** This server's control socket (one per account, address and port), or none. */
  private controlPath(): string | undefined {
    if (!this.opts.controlDir) return undefined
    return join(this.opts.controlDir, controlName(`${this.destination()}:${this.opts.port ?? ''}`))
  }

  /**
   * The one connection every channel to this server shares (§7.3): started once
   * (`-M -N -f`, staying ${SHARED_CONNECTION_PERSIST_SECONDS} s after its last
   * channel) with this transport's sign-in, before a command or channel runs.
   * Its own output goes to a file, never a pipe: it outlives this call. A
   * failure to sign in or connect is that failure, as a command's would be.
   */
  private async sharedConnection(): Promise<void> {
    const controlPath = this.controlPath()
    if (!controlPath) { await this.thisKeySignsIn(); return }
    const key = controlPath
    const running = startingShared.get(key)
    if (running) return running
    const starting = (async () => {
      await mkdir(dirname(controlPath), { recursive: true, mode: 0o700 })
      const check = await this.run('ssh', ['-O', 'check', '-o', controlPathOption(controlPath), ...(this.opts.port != null ? ['-p', String(this.opts.port)] : []), this.destination()])
      if (check.code === 0) return
      // The shared connection is checked once, as it starts: every channel rides its sign-in.
      this.keyChecked = null
      await this.thisKeySignsIn()
      const logDir = await mkdtemp(join(appTempFolder(), 'ssh-shared-'))
      const log = await openFile(join(logDir, 'ssh.log'), 'w', 0o600)
      const started = Date.now()
      try {
        const args = ['-M', '-N', '-f', '-o', `ControlPersist=${SHARED_CONNECTION_PERSIST_SECONDS}`, ...this.connectionArgs('-p', 'start'), this.destination()]
        const code = await new Promise<number>((resolve, reject) => {
          let child: ChildProcessWithoutNullStreams
          void this.processEnv().then(env => {
            try {
              child = this.spawn('ssh', args, {
                env, stdio: ['ignore', 'ignore', log.fd], windowsHide: true,
              }) as unknown as ChildProcessWithoutNullStreams
            } catch (err) {
              reject(openSshFailure('ssh', this.destination(), '', err as NodeJS.ErrnoException))
              return
            }
            child.once('error', (err: NodeJS.ErrnoException) => reject(openSshFailure('ssh', this.destination(), '', err)))
            child.once('exit', exitCode => resolve(exitCode ?? 255))
          }, reject)
        })
        if (code !== 0) {
          const stderr = await readFile(join(logDir, 'ssh.log'), 'utf8').catch(() => '')
          throw openSshFailure('ssh', this.destination(), stderr, undefined, this.attempt(Date.now() - started))
        }
      } finally {
        await log.close().catch(() => {})
        await rm(logDir, { recursive: true, force: true }).catch(() => {})
      }
    })()
    startingShared.set(key, starting)
    try { await starting } finally { startingShared.delete(key) }
    this.useShared(key)
  }

  /** This transport rides the shared connection at `controlPath` until it closes. */
  private useShared(controlPath: string): void {
    const ending = endingShared.get(controlPath)
    if (ending) { clearTimeout(ending.timer); endingShared.delete(controlPath) }
    let users = sharedUsers.get(controlPath)
    if (!users) sharedUsers.set(controlPath, users = new Set())
    users.add(this)
  }

  /** This transport closes: the last one to close ends the shared connection,
   *  after a short wait for a connection made just after. */
  private leaveShared(): void {
    const controlPath = this.controlPath()
    const users = controlPath ? sharedUsers.get(controlPath) : undefined
    if (!controlPath || !users?.delete(this) || users.size > 0) return
    sharedUsers.delete(controlPath)
    const end = () => this.endSharedConnection()
    const timer = setTimeout(() => {
      if (endingShared.get(controlPath)?.timer !== timer) return
      endingShared.delete(controlPath)
      void end()
    }, SHARED_CONNECTION_LINGER_MS)
    timer.unref?.()
    endingShared.set(controlPath, { timer, end })
  }

  /** A sign-in refused or an identity changed: nothing more rides the shared
   *  connection signed in before it (GAP-008). */
  private endSharedOn(error: Error): Error {
    const code = (error as { code?: unknown }).code
    if (code === 'ssh-auth-failed' || code === SSH_HOST_CHANGED) void this.endSharedConnection()
    return error
  }

  /** `onlyThisKey`: a connection signs in with this computer's key, not one of the
   *  person's own, or it is refused like any refused key (GAP-004). Once per transport. */
  private keyChecked: Promise<void> | null = null
  private thisKeySignsIn(): Promise<void> {
    if (!this.opts.onlyThisKey || !this.opts.keyPath) return Promise.resolve()
    if (this.keyChecked) return this.keyChecked
    const keyPath = this.opts.keyPath
    const checking = (async () => {
      const fingerprint = await publicKeyFingerprint(keyPath)
      const result = await this.run('ssh', ['-v', '-T', ...this.connectionArgs('-p', 'none'), this.destination(), 'true'])
      if (result.code === 255) throw openSshFailure('ssh', this.destination(), withoutDebugLines(result.stderr), undefined, this.attempt(result.elapsedMs))
      if (!fingerprint || !signedInWithKey(result.stderr, fingerprint)) {
        throw openSshFailure('ssh', this.destination(), `${this.destination()}: Permission denied (publickey).`, undefined, this.attempt(result.elapsedMs))
      }
    })()
    this.keyChecked = checking
    checking.catch(() => { if (this.keyChecked === checking) this.keyChecked = null })
    return checking
  }

  private async ensureAskpass(): Promise<string> {
    if (!this.askpassPromise) {
      this.askpassPromise = (async () => {
        const dir = await mkdtemp(join(appTempFolder(), 'ssh-askpass-'))
        this.askpassDir = dir
        const script = join(dir, 'answer.js')
        await writeFile(
          script,
          `process.stdout.write(process.env.${ENV_NAMES.SSH_PASSPHRASE} || ''); process.exit(0)\n`,
          { mode: 0o600 },
        )
        return script
      })()
    }
    return this.askpassPromise
  }

  private async processEnv(): Promise<NodeJS.ProcessEnv> {
    const env: NodeJS.ProcessEnv = { ...(this.opts.env ?? process.env) }
    if (this.opts.useAgent === false) delete env.SSH_AUTH_SOCK
    if (!this.opts.passphrase) return env
    const askpassScript = await this.ensureAskpass()
    return {
      ...env,
      DISPLAY: env.DISPLAY || 'cate:0',
      ELECTRON_RUN_AS_NODE: '1',
      // Electron becomes a plain Node executable under ELECTRON_RUN_AS_NODE.
      // Preloading the answer script avoids platform-specific shell wrappers;
      // this works for packaged macOS/Linux builds and Windows electron.exe.
      SSH_ASKPASS: process.execPath,
      SSH_ASKPASS_REQUIRE: 'force',
      NODE_OPTIONS: `--require=${askpassScript}`,
      [ENV_NAMES.SSH_ASKPASS_SCRIPT]: askpassScript,
      [ENV_NAMES.SSH_PASSPHRASE]: this.opts.passphrase,
    }
  }

  private track(child: ChildProcessWithoutNullStreams): void {
    this.children.add(child)
    child.once('close', () => this.children.delete(child))
  }

  private async run(binary: 'ssh' | 'scp', args: string[]): Promise<ProcessResult & { elapsedMs: number }> {
    const env = await this.processEnv()
    const started = Date.now()
    return new Promise((resolve, reject) => {
      let child: ChildProcessWithoutNullStreams
      try {
        child = this.spawn(binary, args, {
          env,
          stdio: 'pipe',
          windowsHide: true,
        })
      } catch (err) {
        reject(openSshFailure(binary, this.destination(), '', err as NodeJS.ErrnoException))
        return
      }
      this.track(child)
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
      child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
      child.once('error', (err: NodeJS.ErrnoException) => {
        reject(openSshFailure(binary, this.destination(), stderr, err))
      })
      child.once('close', (code) => resolve({ code: code ?? 255, stdout, stderr, elapsedMs: Date.now() - started }))
    })
  }

  /** The attempt's address and time to fail, for the Local Network rule. */
  private attempt(elapsedMs?: number): { address: string; elapsedMs?: number } {
    return { address: this.opts.host, ...(elapsedMs !== undefined ? { elapsedMs } : {}) }
  }

  /** The server as the person typed it (`user@host` or the alias). */
  get label(): string {
    return this.destination()
  }

  /** Run one command on the server to its end. Throws when SSH itself fails
   *  (exit 255); the command's own failure is ordinary data. */
  async exec(cmd: string): Promise<ProcessResult> {
    await this.sharedConnection()
    const result = await this.run('ssh', [
      '-T',
      ...this.connectionArgs('-p'),
      this.destination(),
      cmd,
    ])
    // OpenSSH reserves 255 for transport/config/authentication failures. Remote
    // command failures use their own exit code and remain ordinary probe data.
    if (result.code === 255) throw this.endSharedOn(openSshFailure('ssh', this.destination(), result.stderr, undefined, this.attempt(result.elapsedMs)))
    return result
  }

  /** Probe the host's platform/arch (and libc) and map to a runtime target. */
  private async probeTarget(): Promise<RuntimeTarget> {
    const { stdout } = await this.exec('uname -s; uname -m; (ldd --version 2>&1 | head -n1) || true')
    const [sys = '', machine = '', libc = ''] = stdout.split('\n').map((s) => s.trim())
    const platform = /linux/i.test(sys) ? 'linux' : /darwin/i.test(sys) ? 'darwin' : null
    const arch = /(aarch64|arm64)/i.test(machine) ? 'arm64' : /(x86_64|amd64)/i.test(machine) ? 'x64' : null
    if (!platform || !arch) {
      throw new MessageError({ key: 'workspace:runtime.errors.install.unsupportedPlatform', params: { platform: `${sys} ${machine}` } })
    }
    if (platform === 'linux' && /musl/i.test(libc)) {
      throw new MessageError({ key: 'workspace:runtime.errors.install.muslUnsupported' })
    }
    const target = `${platform}-${arch}`
    if (!isRuntimeTarget(target)) throw new MessageError({ key: 'workspace:runtime.errors.install.noBuildForTarget', params: { target } })
    return target
  }

  /** Probe + resolve the version-specific install dir. Each operation invokes
   * OpenSSH independently; the long-lived daemon connection is created by launch. */
  private async resolveInstallDir(version: string): Promise<string> {
    if (!this.target) this.target = await this.probeTarget()
    if (!this.installDir) {
      const { stdout: home } = await this.exec('printf %s "$HOME"')
      this.installDir = `${home.trim()}/${HOME_DIR}/runtime/${version}/${this.target}`
    }
    return this.installDir
  }

  async isInstalled(version: string): Promise<boolean> {
    const D = shq(await this.resolveInstallDir(version))
    return isInstalledShared(version, D, this.target as RuntimeTarget, (cmd) => this.exec(cmd))
  }

  /** One look at every copy on the server (phase 23 §7.2): picks the newest
   *  compatible one for launch, or says which card shows. Copies nothing. */
  async findServerProgram(): Promise<ServerProgramProbe> {
    if (!this.target) this.target = await this.probeTarget()
    const probe = await findServerProgramShared(RUNTIME_VERSION, this.target, (cmd) => this.exec(cmd))
    if (!this.installDir) this.installDir = `${probe.home}/${HOME_DIR}/runtime/${RUNTIME_VERSION}/${this.target}`
    this.launchDir = probe.decision.kind === 'use' ? probe.decision.dir : ''
    return { decision: probe.decision, server: probe.server }
  }

  /** Remove the copies connecting computers made (phase 23 REQ-007); the
   *  server's own copies stay (INV-08). Throws when the server can't be reached. */
  async uninstall(): Promise<void> {
    await removeSetUpCopiesShared((cmd) => this.exec(cmd))
    this.launchDir = ''
  }

  async bootstrap(version: string, force?: boolean): Promise<void> {
    const D = shq(await this.resolveInstallDir(version))
    // Set up always copies into this release's set-up folder, never into the
    // copy a probe chose (that may be the server's own, INV-08).
    this.launchDir = ''
    if (force) await this.exec(`rm -rf ${D}`)

    if (isRuntimeDevMode()) {
      await this.bootstrapDev(version, D)
      await removeOtherRemoteVersions('ssh', this.installDir, version, (cmd) => this.exec(cmd))
      return
    }

    await bootstrapProdShared(version, D, {
      tag: 'ssh',
      target: this.target as RuntimeTarget,
      installDir: this.installDir,
      exec: (cmd) => this.exec(cmd),
      pushTarball: (v, marker) => this.pushTarball(v, marker),
      pullFallbackLabel: '[runtime:ssh] remote pull unavailable (%s); falling back to OpenSSH file transfer',
    })
    await removeOtherRemoteVersions('ssh', this.installDir, version, (cmd) => this.exec(cmd))
  }

  private bootstrapDev(version: string, D: string): Promise<void> {
    return bootstrapDevShared(version, D, {
      tag: 'ssh',
      processor: this.target,
      exec: (cmd) => this.exec(cmd),
      pushTarball: (v, marker) => this.pushTarball(v, marker),
      pushBundle: async (bundle, hash, quotedDir) => {
        await this.exec(`mkdir -p ${quotedDir}`)
        await this.upload(bundle, `${this.installDir}/runtime.cjs`)
        await this.exec(`printf %s ${shq(hash)} > ${quotedDir}/.cjs.ok`)
      },
    })
  }

  private async pushTarball(version: string, marker: string): Promise<void> {
    if (!this.target) throw new Error(englishT('main:sshTransport.probeBeforePush'))
    const localTar = await ensureLocalTarball(version, this.target)
    const D = shq(this.installDir)
    const remoteTar = `${this.installDir}/pkg.tgz`
    await this.exec(`mkdir -p ${D}`)
    await this.upload(localTar, remoteTar)
    const extract = await this.exec(`cd ${D} && ${buildExtractCommand(shq(marker), 'CATE_EXTRACT_OK', this.target)}`)
    if (!extract.stdout.includes('CATE_EXTRACT_OK')) {
      throw new MessageError({ key: 'workspace:runtime.errors.install.extractFailed', params: { detail: extract.stderr || extract.stdout } })
    }
  }

  /** scp uses OpenSSH's SFTP protocol by default on current clients while also
   * preserving the exact Host alias/configuration used by ssh. */
  private async upload(localPath: string, remotePath: string): Promise<void> {
    await this.sharedConnection()
    const result = await this.run('scp', [
      ...this.connectionArgs('-P'),
      '--',
      localPath,
      `${this.destination()}:${remotePath}`,
    ])
    if (result.code !== 0) throw openSshFailure('scp', this.destination(), result.stderr)
  }

  async launch(): Promise<RuntimeChannel> {
    const dir = this.launchDir || this.installDir
    const nodeBin = `${dir}/runtime/bin/node`
    const args = `--root ${shq(this.opts.root)} --id ${shq(this.opts.id)}` +
      (this.opts.idleSuspend ? ' --idle-suspend' : '')
    return this.open(`${shq(nodeBin)} ${shq(`${dir}/runtime.cjs`)} ${args}`)
  }

  /** The failure SSH's own output on a closed channel stands for. */
  failure(stderr: string): Error {
    return this.endSharedOn(openSshFailure('ssh', this.destination(), stderr, undefined, this.attempt(this.openedAt === null ? undefined : Date.now() - this.openedAt)))
  }

  /** Run a long-lived command on the server whose stdio is the returned
   *  channel (the back end, or the join bridge's launcher). */
  async open(cmd: string): Promise<RuntimeChannel> {
    await this.sharedConnection()
    const env = await this.processEnv()
    this.openedAt = Date.now()
    let child: ChildProcessWithoutNullStreams
    try {
      child = this.spawn('ssh', [
        '-T',
        ...this.connectionArgs('-p'),
        this.destination(),
        cmd,
      ], { env, stdio: 'pipe', windowsHide: true })
    } catch (err) {
      throw openSshFailure('ssh', this.destination(), '', err as NodeJS.ErrnoException)
    }
    this.track(child)

    // Attach buffering before awaiting spawn so an immediate auth failure or
    // fast daemon hello cannot race RuntimeManager's listener registration.
    const dataQueue: Buffer[] = []
    const stderrQueue: Buffer[] = []
    let dataListener: ((chunk: Buffer) => void) | null = null
    let stderrListener: ((chunk: Buffer) => void) | null = null
    let closeListener: ((info: { code: number | null }) => void) | null = null
    let closed: { code: number | null } | null = null
    child.stdout.on('data', (chunk: Buffer) => dataListener ? dataListener(chunk) : dataQueue.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => stderrListener ? stderrListener(chunk) : stderrQueue.push(chunk))
    child.stdin.on('error', () => { /* EPIPE after ssh exits (a dropped connection) is reported via close */ })
    child.once('close', (code) => {
      closed = { code }
      closeListener?.(closed)
    })

    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', (err: NodeJS.ErrnoException) => {
        reject(openSshFailure('ssh', this.destination(), '', err))
      })
    })

    return {
      write: (line) => { child.stdin.write(line) },
      onData: (cb) => {
        dataListener = cb
        for (const chunk of dataQueue.splice(0)) cb(chunk)
      },
      onStderr: (cb) => {
        stderrListener = cb
        for (const chunk of stderrQueue.splice(0)) cb(chunk)
      },
      onClose: (cb) => {
        closeListener = cb
        if (closed) queueMicrotask(() => cb(closed!))
      },
      kill: () => { try { child.kill() } catch { /* already exited */ } },
    }
  }

  /** End this server's shared connection now (Forget, REQ-018): a later
   *  connection signs in afresh instead of riding the old one. */
  async endSharedConnection(): Promise<void> {
    const controlPath = this.controlPath()
    if (!controlPath) return
    await this.run('ssh', ['-O', 'exit', '-o', controlPathOption(controlPath), ...(this.opts.port != null ? ['-p', String(this.opts.port)] : []), this.destination()]).catch(() => {})
  }

  async dispose(): Promise<void> {
    for (const child of this.children) {
      try { child.kill() } catch { /* already exited */ }
    }
    this.children.clear()
    this.leaveShared()
    if (this.askpassDir) await rm(this.askpassDir, { recursive: true, force: true }).catch(() => {})
    this.askpassDir = ''
    this.askpassPromise = null
  }
}
