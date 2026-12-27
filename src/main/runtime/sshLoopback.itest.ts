// =============================================================================
// Hermetic system-OpenSSH integration test. Starts an unprivileged sshd on
// loopback with throwaway keys/config and drives the real SshTransport through:
//
//   Include -> Host alias -> ProxyCommand -> certificate sidecar -> ssh/scp
//
// No external host or user SSH files are used. Opt in with CATE_LOCAL_SSH_E2E=1;
// CI runs this on macOS and Linux, where an OpenSSH server is available.
//
// Phase 20 (CoOperate Rename), REQ-004 and REQ-025 (T-I-20.1.01): the install
// lands in <remote home>/<homeDirName>/runtime/<version>/<target>/ and other
// version folders there are removed. Test Plan:
// cooperate-rename
//
// Phase 23 (Remote Workspaces), sub-phase 1, REQ-007 and REQ-008 (T-I-23.1.07,
// T-I-23.1.09): Remove keeps the server's own copy; an own copy at another
// release with the same contract is started with nothing uploaded. Test Plan:
// remote-connection
//
// Phase 23 sub-phase 2 (Always-On Server), REQ-001 AC5, INV-01, INV-06
// (T-I-23.2.04): through the real sshd the joining app runs only the bridge
// launcher, which connects its stdio to the server app's join socket; the
// server's one back end answers and no other is started. Test Plan:
// always-on-server
// =============================================================================

import { execFileSync, spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer, connect } from 'node:net'
import { userInfo } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'
import { afterAll, beforeAll, describe, expect, test, vi, it } from 'vitest'

const H = vi.hoisted(() => ({ archive: '' }))

vi.mock('../../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('./runtimeArtifacts', () => ({
  ensureLocalTarball: async () => H.archive,
  isRuntimeDevMode: () => false,
  isRuntimeTarget: (target: string) => ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'].includes(target),
  localTarballIfPresent: () => null,
  releaseUrl: () => 'http://127.0.0.1:1/cate-loopback-no-download',
  tarballHash: async () => 'loopback',
  localRuntimeBundlePath: () => null,
  RUNTIME_TARGETS: ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'],
  canSupplyServerProgram: () => true,
  shippedRuntimeTarget: () => `${process.platform}-${process.arch}`,
}))

import { SshTransport } from './transports/sshTransport'
import { BRAND } from '../../shared/brand'
import { RUNTIME_FEATURES, RUNTIME_PROTOCOL_VERSION } from '../../runtime/protocol'
import { RuntimeManager } from './runtimeManager'
import { LocalSubprocessTransport } from './transports/localTransport'
import { RuntimeRpcClient } from './rpcClient'
import { RemoteRuntime } from './RemoteRuntime'
import type { RuntimeChannel } from './transports/transport'
import { build } from 'esbuild'
import { createJoinServer, bridgeLauncherScript, type JoinServer } from '../serve/joinServer'
import { ensureServerId } from '../serve/serverIdentity'
import { serveSocketPath } from '../serve/serveRoot'
import { joinOverChannel } from '../serve/joinClient'
import { BRIDGE_EXIT, BRIDGE_NOT_RUNNING } from '../../runtime/joinBridge'

import { ENV_NAMES } from '../../shared/processEnvNames'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import { PiRpcClient } from '../../agent/main/piRpcClient'
import { AgentJournal } from '../../agent/main/agentJournal'
import { JournalWriter } from '../journal/journalWriter'
import { cliJournalEvents } from '../journal/cliJournal'
import { journalRunFiles, journalRunLines } from '../journal/runRecovery'
import { stageLauncher } from '../../test/piHarness/harness'
import { writeFauxExtension } from '../../test/piHarness/fauxExtension'
import { makeTestTemp } from '../../test/testTempFolder'

const ENABLED = process.env.CATE_LOCAL_SSH_E2E === '1' && process.platform !== 'win32'
const VERSION = '0.0.0-loopback'
const TARGET_ALIAS = 'loopback-target'

interface Fixture {
  root: string
  remoteHome: string
  clientConfig: string
  sshd: ChildProcess
  sshdLog: () => string
}

let fixture: Fixture | null = null
let transport: SshTransport | null = null

function command(file: string, args: string[]): void {
  execFileSync(file, args, { stdio: 'pipe' })
}

async function unusedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('failed to allocate a loopback port')
  await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()))
  return address.port
}

async function portIsOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1')
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })
}

async function waitForSshd(port: number, child: ChildProcess, log: () => string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode != null) throw new Error(`loopback sshd exited during startup:\n${log()}`)
    if (await portIsOpen(port)) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`loopback sshd did not listen on port ${port}:\n${log()}`)
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

async function createFixture(): Promise<Fixture> {
  const root = makeTestTemp('ssh-loopback-')
  const keys = join(root, 'keys')
  const included = join(root, 'config.d')
  const remoteHome = join(root, 'remote-home')
  const payload = join(root, 'payload')
  const clientConfig = join(root, 'ssh_config')
  const serverConfig = join(root, 'sshd_config')
  const knownHosts = join(root, 'known_hosts')
  const archive = join(root, 'runtime.tgz')
  await Promise.all([
    mkdir(keys),
    mkdir(included),
    mkdir(remoteHome),
    mkdir(join(payload, 'runtime', 'bin'), { recursive: true }),
  ])

  const hostKey = join(keys, 'host_ed25519')
  const identity = join(keys, 'identity_ed25519')
  const userCa = join(keys, 'user_ca_ed25519')
  command('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', hostKey])
  command('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', identity])
  command('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', userCa])

  const username = userInfo().username
  command('ssh-keygen', [
    '-q', '-s', userCa, '-I', 'cate-loopback', '-n', username,
    '-V', '-1m:+10m', identity + '.pub',
  ])

  const nodeShim = join(payload, 'runtime', 'bin', 'node')
  await writeFile(nodeShim, `#!/bin/sh\nexec ${shellQuote(process.execPath)} "$@"\n`)
  await chmod(nodeShim, 0o755)
  await writeFile(
    join(payload, 'runtime.cjs'),
    "process.stdout.write('CATE_LOOPBACK_READY\\n'); process.stdin.on('data', c => process.stdout.write(c))\n",
  )
  command('tar', ['-czf', archive, '-C', payload, '.'])
  H.archive = archive

  const port = await unusedPort()
  const sshdPath = process.env.CATE_SSHD_PATH || (existsSync('/usr/sbin/sshd') ? '/usr/sbin/sshd' : 'sshd')
  await writeFile(serverConfig, [
    `Port ${port}`,
    'ListenAddress 127.0.0.1',
    `HostKey ${hostKey}`,
    `PidFile ${join(root, 'sshd.pid')}`,
    'AuthorizedKeysFile none',
    `TrustedUserCAKeys ${userCa}.pub`,
    'AuthenticationMethods publickey',
    'PasswordAuthentication no',
    'KbdInteractiveAuthentication no',
    'UsePAM no',
    'StrictModes no',
    `AllowUsers ${username}`,
    'AllowTcpForwarding yes',
    'X11Forwarding no',
    'PrintMotd no',
    `SetEnv HOME=${remoteHome}`,
    'Subsystem sftp internal-sftp',
    'LogLevel VERBOSE',
    '',
  ].join('\n'))

  const aliases = join(included, 'loopback.conf')
  await writeFile(aliases, [
    'Host cate-loopback-bastion',
    '  HostName 127.0.0.1',
    `  Port ${port}`,
    `  User ${username}`,
    `  IdentityFile ${identity}`,
    '  IdentitiesOnly yes',
    '',
    `Host ${TARGET_ALIAS}`,
    '  HostName cate-direct-route-must-not-resolve.invalid',
    `  User ${username}`,
    `  IdentityFile ${identity}`,
    '  IdentitiesOnly yes',
    `  ProxyCommand ssh -F ${clientConfig} -W 127.0.0.1:${port} cate-loopback-bastion`,
    '',
  ].join('\n'))
  await writeFile(clientConfig, [
    `Include ${included}/*`,
    'Host *',
    `  UserKnownHostsFile ${knownHosts}`,
    '  GlobalKnownHostsFile /dev/null',
    '  StrictHostKeyChecking accept-new',
    '  BatchMode yes',
    '  IdentityAgent none',
    '  LogLevel ERROR',
    '',
  ].join('\n'))
  await chmod(clientConfig, 0o600)
  // The transport checks the server's identity strictly (Remote Works Like Local
  // REQ-013 AC6): the throwaway sshd's key is known before the first connection.
  const hostPublic = (await readFile(`${hostKey}.pub`, 'utf8')).trim().split(/\s+/).slice(0, 2).join(' ')
  await writeFile(knownHosts, `cate-direct-route-must-not-resolve.invalid ${hostPublic}\n[127.0.0.1]:${port} ${hostPublic}\n`)

  command(sshdPath, ['-t', '-f', serverConfig])
  const sshd = nodeSpawn(sshdPath, ['-D', '-e', '-f', serverConfig], {
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  sshd.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
  const sshdLog = () => stderr
  await waitForSshd(port, sshd, sshdLog)
  return { root, remoteHome, clientConfig, sshd, sshdLog }
}

beforeAll(async () => {
  if (ENABLED) fixture = await createFixture()
}, 30_000)

afterAll(async () => {
  await transport?.dispose()
  if (!fixture) return
  if (fixture.sshd.exitCode == null) {
    fixture.sshd.kill('SIGTERM')
    await Promise.race([
      once(fixture.sshd, 'close'),
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ])
  }
  await rm(fixture.root, { recursive: true, force: true })
})

describe.skipIf(!ENABLED)('SshTransport loopback OpenSSH E2E', () => {
  it('T-I-20.1.01 connects through included ProxyCommand config with a certificate, scp, and live channel; installs under the registry home folder and drops older versions', async () => {
    if (!fixture) throw new Error('loopback fixture was not created')
    const configSpawn = ((
      file: string,
      args: string[] = [],
      options: SpawnOptions = {},
    ) => nodeSpawn(file, ['-F', fixture!.clientConfig, ...args], options)) as unknown as typeof nodeSpawn

    transport = new SshTransport({
      host: TARGET_ALIAS,
      user: '',
      root: fixture.remoteHome,
      id: 'ssh-loopback-e2e',
      useAgent: false,
      env: process.env,
      spawn: configSpawn,
    })

    // An older version already on the host (REQ-025).
    const runtimeRoot = join(fixture.remoteHome, BRAND.pinned.homeDirName, 'runtime')
    const oldVersion = join(runtimeRoot, '0.0.0-older', 'linux-x64')
    await mkdir(oldVersion, { recursive: true })
    await writeFile(join(oldVersion, 'runtime.cjs'), 'old')

    await expect(transport.isInstalled(VERSION)).resolves.toBe(false)
    await expect(transport.bootstrap(VERSION)).resolves.toBeUndefined()
    await expect(transport.isInstalled(VERSION)).resolves.toBe(true)

    const target = `${process.platform === 'darwin' ? 'darwin' : 'linux'}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`
    const installedBundle = join(runtimeRoot, VERSION, target, 'runtime.cjs')
    await expect(readFile(installedBundle, 'utf8')).resolves.toContain('CATE_LOOPBACK_READY')
    // T-I-20.1.01: only this version is left under <home folder>/runtime.
    expect(existsSync(join(runtimeRoot, '0.0.0-older'))).toBe(false)

    const channel = await transport.launch()
    let output = ''
    channel.onData((chunk) => { output += chunk.toString() })
    channel.write('CATE_LOOPBACK_ECHO\n')
    await vi.waitFor(() => {
      expect(output).toContain('CATE_LOOPBACK_READY\n')
      expect(output).toContain('CATE_LOOPBACK_ECHO\n')
    }, { timeout: 10_000 })
    channel.kill()

    await expect(transport.uninstall()).resolves.toBeUndefined()
  }, 60_000)
})

describe.skipIf(!ENABLED)('SshTransport loopback: the server\'s own copies (phase 23)', () => {
  const target = `${process.platform === 'darwin' ? 'darwin' : 'linux'}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`
  const runtimeRoot = () => join(fixture!.remoteHome, BRAND.pinned.homeDirName, 'runtime')
  const uploads: string[] = []

  function loopbackTransport(id: string): SshTransport {
    const configSpawn = ((file: string, args: string[] = [], options: SpawnOptions = {}) => {
      if (file === 'scp' || file.endsWith('/scp')) uploads.push(args.join(' '))
      return nodeSpawn(file, ['-F', fixture!.clientConfig, ...args], options)
    }) as unknown as typeof nodeSpawn
    return new SshTransport({ host: TARGET_ALIAS, user: '', root: fixture!.remoteHome, id, useAgent: false, env: process.env, spawn: configSpawn })
  }

  /** A complete copy on the server, as an install leaves it. */
  async function placeCopy(release: string, folder: string, banner: string, program?: string): Promise<string> {
    const dir = join(runtimeRoot(), release, folder)
    await mkdir(join(dir, 'runtime', 'bin'), { recursive: true })
    const node = join(dir, 'runtime', 'bin', 'node')
    await writeFile(node, `#!/bin/sh\nexec ${shellQuote(process.execPath)} "$@"\n`)
    await chmod(node, 0o755)
    await writeFile(join(dir, 'runtime.cjs'), program ?? `process.stdout.write('${banner}\\n'); process.stdin.on('data', c => process.stdout.write(c))\n`)
    await writeFile(join(dir, 'contract.json'), JSON.stringify({ release, contract: RUNTIME_PROTOCOL_VERSION, features: [], processor: target }))
    await writeFile(join(dir, '.ok'), `${release}:loopback\n`)
    return dir
  }

  it('T-I-23.1.07 Remove deletes the set-up copy and keeps the server\'s own copy', async () => {
    if (!fixture) throw new Error('loopback fixture was not created')
    await rm(runtimeRoot(), { recursive: true, force: true })
    const setUp = await placeCopy('0.0.8-setup', target, 'SETUP')
    const own = await placeCopy('0.0.8-setup', `${target}-0123456789abcdef`, 'OWN')
    const onlySetUp = await placeCopy('0.0.7-old', target, 'OLD')
    const t = loopbackTransport('ssh-loopback-remove')
    try {
      await expect(t.uninstall()).resolves.toBeUndefined()
    } finally {
      await t.dispose()
    }
    expect(existsSync(setUp)).toBe(false)
    expect(existsSync(onlySetUp)).toBe(false)
    expect(existsSync(join(runtimeRoot(), '0.0.7-old'))).toBe(false) // its release folder is empty, so it goes too
    expect(existsSync(join(own, 'runtime.cjs'))).toBe(true)
  }, 60_000)

  it('T-I-23.1.09 connecting to a server with an own copy at another release (same contract) starts it: connected, nothing uploaded, never "not set up"', async () => {
    if (!fixture) throw new Error('loopback fixture was not created')
    await rm(runtimeRoot(), { recursive: true, force: true })
    // A stand-in server program that answers the handshake as release 0.0.9-own,
    // speaking this app's contract.
    const hello = JSON.stringify({
      t: 'hello', runtimeVersion: '0.0.9-own', protocolVersion: RUNTIME_PROTOCOL_VERSION, features: [...RUNTIME_FEATURES],
      node: { version: process.version, modules: 0 }, os: { platform: process.platform, arch: process.arch, libc: 'unknown' },
    })
    const own = await placeCopy('0.0.9-own', `${target}-0123456789abcdef`, 'OWN',
      `process.stdout.write(${JSON.stringify(hello + '\n')}); process.stdin.resume()\n`)
    uploads.length = 0
    const manager = new RuntimeManager()
    const phases: string[] = []
    let server: unknown = null
    manager.setStatusListener((id, phase, _message, _ref, event) => {
      if (id !== 'srv_loopback_own') return
      phases.push(phase)
      if (phase === 'connected') server = event?.server
    })
    try {
      const runtime = await manager.connect('srv_loopback_own', loopbackTransport('srv_loopback_own'))
      expect(runtime.id).toBe('srv_loopback_own')
      expect(server).toMatchObject({ serverRelease: '0.0.9-own', setUpCopy: false })
    } finally {
      await manager.disposeAll()
    }
    expect(phases).toStrictEqual(['connecting', 'connected'])
    expect(phases).not.toContain('missing')
    expect(phases).not.toContain('installing')
    expect(uploads).toStrictEqual([])
    // Nothing new was written next to the own copy.
    expect(existsSync(join(runtimeRoot(), '0.0.9-own', target))).toBe(false)
    expect(existsSync(own)).toBe(true)
  }, 60_000)
})

describe.skipIf(!ENABLED)('the join channel over the real sshd (Always-On Server)', () => {
  let buildDir = ''
  let bundle = ''
  let manager: RuntimeManager | null = null
  let server: JoinServer | null = null
  let launches = 0
  let serveRoot = ''
  let folder = ''

  /** `ssh … <command>` as the joining app runs it: stdio is the channel. */
  function sshChannel(remoteCommand: string): { channel: RuntimeChannel; exit: Promise<number | null>; stderr: () => string; args: string[] } {
    const args = ['-F', fixture!.clientConfig, '-T', TARGET_ALIAS, remoteCommand]
    const child = nodeSpawn('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr!.on('data', (d: Buffer) => { stderr += String(d) })
    child.stdin!.on('error', () => {})
    const exit = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
    return {
      args,
      exit,
      stderr: () => stderr,
      channel: {
        write: (line) => { child.stdin!.write(line) },
        onData: (cb) => { child.stdout!.on('data', cb) },
        onStderr: (cb) => { child.stderr!.on('data', cb) },
        onClose: (cb) => { child.once('close', (code) => cb({ code })) },
        kill: () => { child.stdin!.end(); child.kill('SIGTERM') },
      },
    }
  }

  beforeAll(async () => {
    if (!fixture) return
    buildDir = await mkdtemp(join(process.cwd(), 'join-ssh-build-'))
    bundle = join(buildDir, 'runtime.cjs')
    await build({
      entryPoints: [resolvePath(__dirname, '../../runtime/index.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      outfile: bundle,
      external: ['fsevents', 'node-pty', '@parcel/watcher', 'electron', 'pdfjs-dist', 'file-type', 'tesseract.js'],
      logLevel: 'silent',
    })
    const home = await realpath(fixture.remoteHome)
    folder = join(home, 'project')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'over-ssh.txt'), 'x\n')
    serveRoot = join(fixture.root, 'serve')
    manager = new RuntimeManager()
    const transport = new LocalSubprocessTransport({ nodePath: process.execPath, bundlePath: bundle, root: home, id: 'local' })
    const launch = transport.launch.bind(transport)
    transport.launch = async () => { launches += 1; return launch() }
    await manager.connect('local', transport)
    const serverId = ensureServerId(serveRoot)
    server = createJoinServer({
      root: serveRoot,
      serverId,
      release: '0.0.0-loopback',
      socketPath: serveSocketPath(serverId, { root: serveRoot }),
      backEnd: () => manager!.resolve('local'),
      backEndScope: 'local',
      backEndHello: () => manager!.backEndHello('local'),
      bridgeProgram: { node: process.execPath, program: bundle },
      ensureWorkspace: async () => {},
    })
    await server.start()
  }, 60_000)

  afterAll(async () => {
    await server?.stop()
    await manager?.disposeAll()
    if (buildDir) await rm(buildDir, { recursive: true, force: true })
  })

  it('T-I-23.2.04 the bridge connects stdio to the join socket through sshd; the client runs only the launcher and spawns no back end', async () => {
    const launcher = join(serveRoot, 'bridge')
    const ssh = sshChannel(shellQuote(launcher))
    // The one program run over SSH is the launcher: no server program, no --root.
    expect(ssh.args.at(-1)).toBe(shellQuote(launcher))
    expect(ssh.args.join(' ')).not.toContain('--root')
    const joined = await joinOverChannel(ssh.channel, { folder, screen: { name: 'loopback laptop', kind: 'computer' }, runtimeId: 'srv_ssh' }, { timeoutMs: 20_000 })
    const rpc = new RuntimeRpcClient((line) => joined.channel.write(line))
    joined.channel.onData((chunk) => rpc.handleChunk(chunk))
    joined.channel.onClose(() => rpc.dispose())
    await rpc.ready
    const runtime = new RemoteRuntime('srv_ssh', rpc)
    expect((await runtime.file.readDir(folder)).map((n) => n.name)).toStrictEqual(['over-ssh.txt'])
    // The server's one back end answered: still one launch.
    expect(launches).toBe(1)
    expect(server!.screens()).toHaveLength(1)
    rpc.dispose()
    joined.channel.kill()
    await ssh.exit
    await vi.waitFor(() => expect(server!.screens()).toHaveLength(0), { timeout: 10_000 })
  }, 60_000)

  // Requirement: REQ-008: The owner shall migrate once and share portable data with joining clients.
  it('T-I-955 reads a migrated workspace over a system SSH bridge', async () => {
    const { prepareWorkspaceFormat } = await import('../workspaceFormat')
    const { PROJECT_DIR, PROJECT_AGENT_DIR } = await import('../../shared/brandFolders')
    const destination = join(folder, 'moved workspace')
    const root = join(destination, PROJECT_DIR)
    const session = PROJECT_AGENT_DIR + '/sessions/--old--/first.jsonl'
    await mkdir(join(destination, PROJECT_AGENT_DIR, 'sessions', '--old--'), { recursive: true })
    await writeFile(join(destination, session), '{"type":"session","id":"first"}\n')
    await writeFile(join(root, 'workspace.json'), JSON.stringify({ version: 1, name: 'Moved', color: '' }))
    await writeFile(join(root, 'chats.json'), JSON.stringify({ chats: [{ id: 'chat', sessionFile: '/old/' + session }] }))
    const owner = manager!.resolve('local')
    await prepareWorkspaceFormat(owner.file, destination, 'test')
    const ssh = sshChannel(shellQuote(join(serveRoot, 'bridge')))
    try {
      const joined = await joinOverChannel(ssh.channel, { folder, screen: { name: 'reader', kind: 'computer' }, runtimeId: 'srv_ssh' }, { timeoutMs: 20_000 })
      const rpc = new RuntimeRpcClient(line => joined.channel.write(line))
      joined.channel.onData(chunk => rpc.handleChunk(chunk))
      joined.channel.onClose(() => rpc.dispose())
      await rpc.ready
      const remote = new RemoteRuntime('srv_ssh', rpc)
      const marker = JSON.parse(await remote.file.readFile(join(root, 'format.json')))
      const chats = JSON.parse(await remote.file.readFile(join(root, 'chats.json')))
      expect(marker.migrations).toMatchObject([{ from: 1, to: 2 }])
      expect(chats.chats[0].sessionFile).toBe(session)
      expect(JSON.parse(await remote.file.readFile(join(destination, chats.chats[0].sessionFile))).id).toBe('first')
      expect(launches).toBe(1)
      rpc.dispose()
    } finally {
      ssh.channel.kill()
      await ssh.exit
      await rm(destination, { recursive: true, force: true })
    }
  }, 60_000)

  it('T-I-24.1.07 real SSH carries a Bash failure and its verified CLI tool-call link', async () => {
    const remote = join(fixture!.remoteHome, 'capture-fixture')
    const journal = join(fixture!.root, 'capture-journal')
    const bin = join(remote, 'bin')
    await Promise.all([mkdir(bin, { recursive: true }), mkdir(journal)])
    const cli = join(bin, 'cli.cjs')
    const daemon = join(buildDir, 'capture-runtime.cjs')
    const piCli = await stageLauncher(remote)
    const shell = resolvePath('src/agent/extensions/cooperate-shell-capture/index.ts')
    const faux = await writeFauxExtension(remote, [{
      type: 'tool', name: 'bash', args: { command: 'cooperate panel list; exit 7' }, resultIncludes: 'Command exited with code 7', then: 'Synthetic SSH turn finished',
    }], 100, 8)
    await writeFile(faux, (await readFile(faux, 'utf8')).replace(
      "from '@earendil-works/pi-ai'",
      `from ${JSON.stringify(resolvePath('node_modules/@earendil-works/pi-ai/dist/index.js'))}`,
    ))
    await build({ entryPoints: [resolvePath('src/cli/workspaceCli.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: cli, logLevel: 'silent' })
    const launcher = join(bin, BRAND.pinned.cliCommand)
    await writeFile(launcher, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(cli)} "$@"\n`, { mode: 0o700 })
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
          import { createAgentCapability } from './src/runtime/capabilities/agent'
          import { RpcServer } from './src/runtime/rpcServer'
          const agent = createAgentCapability({
            ensurePi: async () => {},
            piCliPath: () => ${JSON.stringify(piCli)},
            nodeBin: () => process.execPath,
            baseEnv: () => ({ HOME: ${JSON.stringify(remote)}, PATH: "/usr/bin:/bin", PI_OFFLINE: "1" }),
          })
          const daemon = new RpcServer({ id: "srv_capture_fixture", agent }, line => process.stdout.write(line))
          daemon.start()
          process.stdin.on("data", chunk => daemon.handleChunk(chunk))
          process.stdin.on("end", () => daemon.dispose())
        `,
      },
      bundle: true, platform: 'node', format: 'cjs', outfile: daemon, logLevel: 'silent',
    })
    const writer = new JournalWriter({
      userData: fixture!.root,
      build: { version: VERSION, commit: 'synthetic', build: 'test', electron: 'test', node: 'test', pi: 'test', os: 'test', computer: 'Synthetic SSH computer', role: 'computer' },
      onFailure: code => { throw new Error(code) },
    })
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: journal })
    const agent = new AgentJournal({
      ws: 'synthetic-ssh-workspace', panel: () => 'synthetic-ssh-panel', actor: 'synthetic-ssh-agent', runtime: 'srv_capture_fixture',
      write: event => writer.record(event), recording: () => writer.status === 'recording',
    })
    agent.start({
      sessionId: 'synthetic-ssh-session', transcript: 'cooperate-runtime://srv_capture_fixture/synthetic.jsonl',
      model: 'faux', role: 'main', title: 'Synthetic SSH session', goal: 'Check the Bash marker', guidanceHash: '',
    })
    const marked = Promise.withResolvers<{ method: string; toolCall: string; marker: unknown }>()
    const api = createHttpServer(async (request, response) => {
      try {
        let body = ''
        for await (const chunk of request) body += chunk
        const { method } = JSON.parse(body) as { method: string }
        const toolCall = String(request.headers[BRAND.pinned.toolCallHeader.toLowerCase()] ?? '')
        const marker = request.headers[BRAND.pinned.cliMarkerHeader.toLowerCase()]
        const reply = { result: [] }
        for (const event of cliJournalEvents({
          ws: 'synthetic-ssh-workspace', method, requestStart: 0, toolCall, toolContext: agent.runningBash(toolCall), terminal: false,
        }, 200, reply, 1)) writer.record(event)
        marked.resolve({ method, toolCall, marker })
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply))
      } catch (error) {
        marked.reject(error)
        response.writeHead(500).end()
      }
    })
    api.listen(0, '127.0.0.1')
    await once(api, 'listening')
    const address = api.address()
    if (!address || typeof address === 'string') throw new Error('Missing test RPC listener')
    const ssh = sshChannel(`${shellQuote(process.execPath)} ${shellQuote(daemon)}`)
    const rpc = new RuntimeRpcClient(line => ssh.channel.write(line))
    ssh.channel.onData(chunk => rpc.handleChunk(chunk))
    ssh.channel.onClose(() => rpc.dispose())
    const runtime = new RemoteRuntime('srv_capture_fixture', rpc)
    const pi = new PiRpcClient(runtime, {
      cwd: remote, provider: 'faux', model: 'faux-1',
      env: {
        HOME: remote, PI_CODING_AGENT_DIR: remote, PATH: `${bin}:/usr/bin:/bin`, PI_OFFLINE: '1',
        [ENV_NAMES.API]: `http://127.0.0.1:${address.port}`, [ENV_NAMES.TOKEN]: 'synthetic-fixture-token',
      },
      args: ['-e', faux, '-e', shell, '--no-context-files'],
    }, async request => request.operation === 'list' ? [{ providerId: 'faux', type: 'api_key' }]
      : request.providerId === 'faux' ? { type: 'api_key', key: 'synthetic-offline-faux-key' } : undefined)
    const observed: string[] = []
    const assistantErrors: unknown[] = []
    let bash: Record<string, unknown> | undefined
    let exit: string | undefined
    pi.onExit((code, stderr) => { exit = `Pi exited with ${code}: ${stderr ?? ''}` })
    pi.onEvent(event => {
      const row = event as Record<string, unknown> & { type: string }
      observed.push(row.type)
      if (row.type === 'message_end') {
        const message = row.message as { stopReason?: string; errorMessage?: string }
        if (message.stopReason === 'error') assistantErrors.push(message.errorMessage)
      }
      agent.observe(row)
      if (row.type === 'tool_execution_end' && row.toolName === 'bash') bash = row
    })
    try {
      expect((await rpc.ready).features).toContain('cli.marker')
      await pi.start()
      await pi.prompt('Try the synthetic SSH shell call')
      await vi.waitFor(() => {
        expect(exit, ssh.stderr()).toBeUndefined()
        expect(bash, `Pi events: ${observed.join(', ')}\n${assistantErrors.join('\n')}\n${ssh.stderr()}`).toBeDefined()
      }, { timeout: 12_000 })
      const request = await Promise.race([marked.promise, new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error(`The remote CLI sent no request: ${JSON.stringify(bash?.result)}`)), 2_000)
        timer.unref()
      })])
      expect(request).toStrictEqual({ method: 'cate.panel.list', toolCall: bash?.toolCallId, marker: 'cli' })
      await writer.flush()
      const written = []
      for await (const run of journalRunFiles(journal)) {
        for await (const event of journalRunLines(run.file)) written.push(event)
      }
      expect(written).toContainEqual(expect.objectContaining({
        kind: 'agent.tool.call', ref: expect.objectContaining({ toolCall: request.toolCall }),
        data: expect.objectContaining({ shell: expect.objectContaining({ exitCode: 7, outcome: 'failure' }) }),
      }))
      expect(written).toContainEqual(expect.objectContaining({
        kind: 'cli.call', ref: expect.objectContaining({ toolCall: request.toolCall }),
      }))
    } finally {
      await pi.stop().catch(() => {})
      await writer.stop('quit')
      rpc.dispose()
      ssh.channel.kill()
      await ssh.exit
      await new Promise<void>((resolve) => api.close(() => resolve()))
    }
  }, 60_000)

  it('T-I-23.2.04 no server answering: the marker and exit code come back through ssh; nothing is started', async () => {
    const launcher = join(fixture!.root, 'dead-bridge')
    await writeFile(launcher, bridgeLauncherScript(process.execPath, bundle, join(fixture!.root, 'no-server.sock')))
    await chmod(launcher, 0o700)
    const ssh = sshChannel(shellQuote(launcher))
    await expect(ssh.exit).resolves.toBe(BRIDGE_EXIT.notRunning)
    expect(ssh.stderr()).toContain(BRIDGE_NOT_RUNNING)
    expect(launches).toBe(1)
  }, 60_000)
})
